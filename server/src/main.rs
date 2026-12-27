//! Standalone HTTP backend for the web build of the waveform viewer.
//!
//! Reuses the same disk-backed `.wfm` wave engine as the native NSH app.
//! The frontend is a static NSH web bundle served from `WEB_DIST_DIR`.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::io::{Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use axum::body::{Body, to_bytes};
use axum::extract::{DefaultBodyLimit, Multipart, Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Semaphore;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use waveform_viewer_native::catalog;
use waveform_viewer_native::wave::{WaveFile, convert_progress};

mod config;
use config::AppConfig;

#[derive(Clone)]
struct AppState {
    data_dir: Arc<PathBuf>,
    upload_dir: Arc<PathBuf>,
    chunk_size: u64,
    max_upload_bytes: u64,
    // Public desktop download page URL handed to browsers via /api/config;
    // validated at startup, None hides the download entry in the UI.
    desktop_download_url: Option<Arc<String>>,
    // Bounded async slots: excess chunk writes wait on the semaphore instead of
    // spawning unlimited blocking work or buffering unlimited request bodies.
    upload_slots: Arc<Semaphore>,
    // Heavy CPU/IO CSV conversions are queued; extra files report "queued".
    conversion_slots: Arc<Semaphore>,
    // Bounded read/query work (trace, stats, FFT, trigger, samples).
    query_slots: Arc<Semaphore>,
    // Same-name uploads must not convert into the same `.wfm` concurrently.
    conversion_locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
    tasks: Arc<Mutex<HashMap<String, TaskInfo>>>,
}

#[derive(Clone, Debug, Serialize)]
struct TaskInfo {
    status: String,
    progress: f64,
    error: Option<String>,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

type ApiResult<T> = Result<Json<T>, ApiError>;

fn sanitize_csv_name(raw: &str) -> Result<String, ApiError> {
    let name = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim()
        .to_owned();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.starts_with('.')
        || name.contains('\0')
    {
        return Err(ApiError::bad_request("invalid waveform file name"));
    }
    Ok(name)
}

fn sanitize_id(raw: &str) -> Result<String, ApiError> {
    sanitize_csv_name(raw)
}

fn csv_path(state: &AppState, name: &str) -> PathBuf {
    state.data_dir.join(name)
}

fn wfm_path(state: &AppState, name: &str) -> PathBuf {
    state.data_dir.join(".waveforms").join(format!("{name}.wfm"))
}

#[derive(Serialize)]
struct PublicConfig {
    #[serde(rename = "chunkSize")]
    chunk_size: u64,
    #[serde(rename = "maxUploadBytes")]
    max_upload_bytes: u64,
    #[serde(rename = "desktopDownloadUrl", skip_serializing_if = "Option::is_none")]
    desktop_download_url: Option<String>,
}

async fn public_config(State(state): State<AppState>) -> Json<PublicConfig> {
    Json(PublicConfig {
        chunk_size: state.chunk_size,
        max_upload_bytes: state.max_upload_bytes,
        desktop_download_url: state.desktop_download_url.as_deref().map(|url| url.clone()),
    })
}

fn hash_upload_id(name: &str, size: u64, last_modified: f64) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in name
        .as_bytes()
        .iter()
        .chain(size.to_le_bytes().iter())
        .chain(last_modified.to_bits().to_le_bytes().iter())
    {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}-{size:x}")
}

fn sanitize_upload_id(raw: &str) -> Result<String, ApiError> {
    if raw.is_empty()
        || raw.len() > 64
        || !raw
            .chars()
            .all(|ch| ch.is_ascii_hexdigit() || ch == '-' || ch == '_')
    {
        return Err(ApiError::bad_request("invalid upload id"));
    }
    Ok(raw.to_owned())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct UploadMeta {
    name: String,
    size: u64,
    chunk_size: u64,
    total_chunks: u64,
    last_modified: f64,
}

fn upload_session_dir(state: &AppState, upload_id: &str) -> PathBuf {
    state.upload_dir.join(upload_id)
}

fn upload_part_path(state: &AppState, upload_id: &str) -> PathBuf {
    upload_session_dir(state, upload_id).join("data.part")
}

fn upload_markers_dir(state: &AppState, upload_id: &str) -> PathBuf {
    upload_session_dir(state, upload_id).join("chunks")
}

fn read_upload_meta(state: &AppState, upload_id: &str) -> Result<UploadMeta, ApiError> {
    let path = upload_session_dir(state, upload_id).join("meta.json");
    let text = std::fs::read_to_string(&path)
        .map_err(|_| ApiError::not_found("upload session not found"))?;
    serde_json::from_str(&text).map_err(|error| ApiError::internal(error.to_string()))
}

fn uploaded_chunk_indices(state: &AppState, upload_id: &str) -> Vec<u64> {
    let dir = upload_markers_dir(state, upload_id);
    let mut indices = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some(stem) = name.strip_suffix(".done") else {
                continue;
            };
            if let Ok(index) = stem.parse::<u64>() {
                indices.push(index);
            }
        }
    }
    indices.sort_unstable();
    indices
}

fn expected_chunk_len(meta: &UploadMeta, index: u64) -> u64 {
    let start = index.saturating_mul(meta.chunk_size);
    if start >= meta.size {
        0
    } else {
        (meta.size - start).min(meta.chunk_size)
    }
}

async fn start_conversion(state: AppState, name: String, csv: PathBuf, wfm: PathBuf, _size: u64) -> Result<(), ApiError> {
    {
        let mut tasks = state.tasks.lock().map_err(|_| ApiError::internal("task lock poisoned"))?;
        tasks.insert(
            name.clone(),
            TaskInfo {
                status: "queued".to_owned(),
                progress: 0.0,
                error: None,
            },
        );
    }
    let task_state = state.clone();
    let task_name = name.clone();
    let csv_string = csv.to_string_lossy().into_owned();
    let wfm_string = wfm.to_string_lossy().into_owned();
    let slots = state.conversion_slots.clone();
    let name_lock = match state.conversion_locks.lock() {
        Ok(mut locks) => locks
            .entry(name)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone(),
        Err(_) => {
            set_task_error(&state, &task_name, "conversion lock poisoned");
            return Ok(());
        }
    };
    tokio::spawn(async move {
        let _name_guard = name_lock.lock().await;
        let permit = match slots.acquire_owned().await {
            Ok(permit) => permit,
            Err(_) => {
                set_task_error(&task_state, &task_name, "conversion queue closed");
                return;
            }
        };
        if let Ok(mut tasks) = task_state.tasks.lock() {
            if let Some(task) = tasks.get_mut(&task_name) {
                task.status = "converting".to_owned();
                task.progress = 0.0;
            }
        }
        let result = match tokio::task::spawn_blocking(move || {
            WaveFile::convert_wave_sync(&csv_string, &wfm_string)
        })
        .await
        {
            Ok(result) => result,
            Err(error) => Err(format!("conversion worker failed: {error}")),
        };
        drop(permit);
        if let Ok(mut tasks) = task_state.tasks.lock() {
            match result {
                Ok(_) => {
                    tasks.insert(
                        task_name,
                        TaskInfo {
                            status: "ready".to_owned(),
                            progress: 1.0,
                            error: None,
                        },
                    );
                }
                Err(error) => {
                    tasks.insert(
                        task_name,
                        TaskInfo {
                            status: "error".to_owned(),
                            progress: 0.0,
                            error: Some(error),
                        },
                    );
                }
            }
        }
    });
    Ok(())
}

fn set_task_error(state: &AppState, name: &str, error: &str) {
    if let Ok(mut tasks) = state.tasks.lock() {
        tasks.insert(
            name.to_owned(),
            TaskInfo {
                status: "error".to_owned(),
                progress: 0.0,
                error: Some(error.to_owned()),
            },
        );
    }
}

fn resolve_reference_path(state: &AppState, reference: &str) -> Option<PathBuf> {
    let trimmed = reference.trim();
    if trimmed.is_empty() {
        return None;
    }
    let file_name = trimmed.rsplit(['/', '\\']).next()?;
    if file_name.is_empty() || file_name == "." || file_name == ".." {
        return None;
    }
    // Source names are always cached as `.waveforms/<source-name>.wfm`; this
    // also covers sources whose own extension is `.wfm`.
    let path = wfm_path(state, file_name);
    if path.is_file() {
        return Some(path);
    }
    // Backward compatibility for callers passing the cache basename directly.
    let cached = state.data_dir.join(".waveforms").join(file_name);
    if cached.is_file() {
        return Some(cached);
    }
    None
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct MathSlot {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    op: f64,
    #[serde(default)]
    a: f64,
    #[serde(default)]
    b: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct ReferenceConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    path: String,
    #[serde(default)]
    channel: f64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct EngineConfig {
    #[serde(default)]
    math: Vec<MathSlot>,
    #[serde(default)]
    reference: Option<ReferenceConfig>,
    /// Per-channel time skews in microseconds (physical, math, reference).
    #[serde(default)]
    skews: Vec<f64>,
}

fn configure_wave(wave: &mut WaveFile, state: &AppState, config: &EngineConfig) {
    wave.set_skews(config.skews.clone());
    for slot in 0..2 {
        if let Some(cfg) = config.math.get(slot) {
            wave.set_math_channel(
                slot as f64,
                if cfg.enabled { 1.0 } else { 0.0 },
                cfg.op,
                cfg.a,
                cfg.b,
            );
        } else {
            wave.set_math_channel(slot as f64, 0.0, 0.0, 0.0, 0.0);
        }
    }
    if let Some(reference) = &config.reference {
        if reference.enabled {
            if let Some(path) = resolve_reference_path(state, &reference.path) {
                wave.set_reference(1.0, path.to_string_lossy().into_owned(), reference.channel);
            } else {
                wave.set_reference(0.0, String::new(), 0.0);
            }
        } else {
            wave.set_reference(0.0, String::new(), 0.0);
        }
    } else {
        wave.set_reference(0.0, String::new(), 0.0);
    }
}

fn open_configured(state: &AppState, name: &str, config: &EngineConfig) -> Result<WaveFile, ApiError> {
    let path = wfm_path(state, name);
    if !path.is_file() {
        return Err(ApiError::not_found("waveform cache is not ready"));
    }
    let mut wave = WaveFile::open_sync(path.to_string_lossy().into_owned())
        .map_err(ApiError::internal)?;
    configure_wave(&mut wave, state, config);
    Ok(wave)
}

fn blocked<T, F>(state: AppState, name: String, config: EngineConfig, work: F) -> impl Future<Output = Result<T, ApiError>>
where
    T: Send + 'static,
    F: FnOnce(&mut WaveFile, &AppState, &EngineConfig) -> Result<T, String> + Send + 'static,
{
    async move {
        let permit = state
            .query_slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| ApiError::internal("query queue closed"))?;
        let result = tokio::task::spawn_blocking(move || -> Result<T, ApiError> {
            let mut wave = open_configured(&state, &name, &config)?;
            work(&mut wave, &state, &config).map_err(ApiError::internal)
        })
        .await
        .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?;
        drop(permit);
        result
    }
}

#[derive(Serialize)]
struct FileInfo {
    name: String,
    size: u64,
    #[serde(rename = "mtimeMs")]
    mtime_ms: f64,
}

#[derive(Serialize)]
struct ListResponse {
    files: Vec<FileInfo>,
}

async fn list_files(State(state): State<AppState>) -> ApiResult<ListResponse> {
    let dir = state.data_dir.as_ref().clone();
    let entries = tokio::task::spawn_blocking(move || std::fs::read_dir(dir))
        .await
        .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
        .map_err(|error| ApiError::internal(error.to_string()))?;
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()).map(|value| value.to_owned()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as f64)
            .unwrap_or(0.0);
        files.push(FileInfo {
            name,
            size: meta.len(),
            mtime_ms,
        });
    }
    files.sort_by(|a, b| {
        b.mtime_ms
            .partial_cmp(&a.mtime_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(Json(ListResponse { files }))
}

#[derive(Serialize)]
struct HealthResponse {
    ok: bool,
}

/// Runs one folder-catalog command (create/rename/move/remove/assign/…) in
/// the server's SQLite library under `data_dir/.waveforms`. Folders are
/// logical: source captures and `.wfm` caches keep their paths, assignments
/// are keyed by file display name, and unassigned files live in the implicit
/// default folder (id 1). Known catalog error strings map to 4xx statuses so
/// clients can localize them.
async fn library_command(
    State(state): State<AppState>,
    Json(command): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let data_dir = state.data_dir.as_ref().clone();
    let result = tokio::task::spawn_blocking(move || {
        let parsed: catalog::Command =
            serde_json::from_value(command).map_err(|error| error.to_string())?;
        catalog::execute(&data_dir, parsed)
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(|message| match message.as_str() {
        "folder_conflict" => ApiError {
            status: StatusCode::CONFLICT,
            message,
        },
        "folder_name" | "folder_missing" | "folder_cycle" | "folder_not_empty" => {
            ApiError::bad_request(message)
        }
        _ => ApiError::internal(message),
    })?;
    Ok(Json(result))
}

/// Best-effort catalog maintenance alongside file uploads, renames and
/// deletes: a failed catalog write never fails the file operation itself.
fn catalog_maintenance(state: &AppState, command: catalog::Command) {
    let data_dir = state.data_dir.as_ref().clone();
    tokio::task::spawn_blocking(move || {
        let _ = catalog::execute(&data_dir, command);
    });
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse { ok: true })
}

#[derive(Serialize)]
struct UploadResponse {
    name: String,
    size: u64,
    status: String,
}

async fn upload_file(State(state): State<AppState>, mut multipart: Multipart) -> Result<Json<UploadResponse>, ApiError> {
    let _permit = state
        .upload_slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| ApiError::internal("upload queue closed"))?;
    let mut uploaded: Option<(String, PathBuf, PathBuf, u64)> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|error| ApiError::bad_request(error.to_string()))?
    {
        let field_name = field.name().unwrap_or_default().to_owned();
        if !field_name.is_empty() && field_name != "file" {
            continue;
        }
        let raw_name = field.file_name().unwrap_or("upload.csv").to_owned();
        let name = sanitize_csv_name(&raw_name)?;
        let csv = csv_path(&state, &name);
        let wfm = wfm_path(&state, &name);
        if let Some(parent) = csv.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| ApiError::internal(error.to_string()))?;
        }
        if let Some(parent) = wfm.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| ApiError::internal(error.to_string()))?;
        }
        static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
        let nonce = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let tmp = state.data_dir.join(format!(
            ".upload-{}-{}-{}.tmp",
            std::process::id(),
            nonce,
            name
        ));
        let mut output = tokio::fs::File::create(&tmp)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
        let mut size = 0u64;
        while let Some(chunk) = field
            .chunk()
            .await
            .map_err(|error| ApiError::bad_request(error.to_string()))?
        {
            size += chunk.len() as u64;
            if state.max_upload_bytes > 0 && size > state.max_upload_bytes {
                drop(output);
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(ApiError::bad_request(format!(
                    "file exceeds maximum upload size of {} bytes",
                    state.max_upload_bytes
                )));
            }
            output
                .write_all(&chunk)
                .await
                .map_err(|error| ApiError::internal(error.to_string()))?;
        }
        output
            .flush()
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
        drop(output);
        tokio::fs::rename(&tmp, &csv)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
        uploaded = Some((name, csv, wfm, size));
        break;
    }
    let Some((name, csv, wfm, size)) = uploaded else {
        return Err(ApiError::bad_request("missing multipart file field"));
    };
    start_conversion(state.clone(), name.clone(), csv, wfm, size).await?;
    Ok(Json(UploadResponse {
        name,
        size,
        status: "converting".to_owned(),
    }))
}

#[derive(Deserialize)]
struct UploadInitRequest {
    name: String,
    size: u64,
    #[serde(default, rename = "lastModified")]
    last_modified: Option<f64>,
}

#[derive(Serialize)]
struct UploadInitResponse {
    #[serde(rename = "uploadId")]
    upload_id: String,
    name: String,
    size: u64,
    #[serde(rename = "chunkSize")]
    chunk_size: u64,
    #[serde(rename = "totalChunks")]
    total_chunks: u64,
    uploaded: Vec<u64>,
}

async fn upload_init(
    State(state): State<AppState>,
    Json(request): Json<UploadInitRequest>,
) -> ApiResult<UploadInitResponse> {
    let name = sanitize_csv_name(&request.name)?;
    if request.size == 0 {
        return Err(ApiError::bad_request("empty waveform file"));
    }
    if state.max_upload_bytes > 0 && request.size > state.max_upload_bytes {
        return Err(ApiError::bad_request(format!(
            "file exceeds maximum upload size of {} bytes",
            state.max_upload_bytes
        )));
    }
    let last_modified = request.last_modified.unwrap_or(0.0);
    let chunk_size = state.chunk_size;
    let total_chunks = request.size.div_ceil(chunk_size);
    let upload_id = hash_upload_id(&name, request.size, last_modified);
    let meta = UploadMeta {
        name: name.clone(),
        size: request.size,
        chunk_size,
        total_chunks,
        last_modified,
    };
    let state_for_io = state.clone();
    let upload_id_for_io = upload_id.clone();
    let meta_for_io = meta.clone();
    let (uploaded, resumed) = tokio::task::spawn_blocking(move || -> Result<(Vec<u64>, bool), String> {
        let dir = upload_session_dir(&state_for_io, &upload_id_for_io);
        let meta_path = dir.join("meta.json");
        let mut resumed = false;
        if meta_path.is_file() {
            if let Ok(text) = std::fs::read_to_string(&meta_path) {
                if let Ok(existing) = serde_json::from_str::<UploadMeta>(&text) {
                    resumed = existing.name == meta_for_io.name
                        && existing.size == meta_for_io.size
                        && existing.chunk_size == meta_for_io.chunk_size
                        && existing.total_chunks == meta_for_io.total_chunks
                        && existing.last_modified == meta_for_io.last_modified;
                }
            }
        }
        let part = upload_part_path(&state_for_io, &upload_id_for_io);
        if !resumed || !part.is_file() {
            if dir.exists() {
                std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
            }
            std::fs::create_dir_all(upload_markers_dir(&state_for_io, &upload_id_for_io))
                .map_err(|e| e.to_string())?;
            let file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
            file.set_len(meta_for_io.size).map_err(|e| e.to_string())?;
            let meta_text = serde_json::to_string(&meta_for_io).map_err(|e| e.to_string())?;
            std::fs::write(&meta_path, meta_text).map_err(|e| e.to_string())?;
        }
        let uploaded = uploaded_chunk_indices(&state_for_io, &upload_id_for_io)
            .into_iter()
            .filter(|index| *index < meta_for_io.total_chunks)
            .collect::<Vec<_>>();
        Ok((uploaded, resumed))
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(ApiError::internal)?;
    let _ = resumed;
    Ok(Json(UploadInitResponse {
        upload_id,
        name,
        size: request.size,
        chunk_size,
        total_chunks,
        uploaded,
    }))
}

#[derive(Serialize)]
struct UploadStatusResponse {
    #[serde(rename = "uploadId")]
    upload_id: String,
    name: String,
    size: u64,
    #[serde(rename = "chunkSize")]
    chunk_size: u64,
    #[serde(rename = "totalChunks")]
    total_chunks: u64,
    uploaded: Vec<u64>,
}

async fn upload_status(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<UploadStatusResponse> {
    let upload_id = sanitize_upload_id(&raw_id)?;
    let state_for_io = state.clone();
    let id_for_io = upload_id.clone();
    let (meta, uploaded) = tokio::task::spawn_blocking(move || -> Result<(UploadMeta, Vec<u64>), String> {
        let meta_path = upload_session_dir(&state_for_io, &id_for_io).join("meta.json");
        let text = std::fs::read_to_string(&meta_path).map_err(|e| e.to_string())?;
        let meta: UploadMeta = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        Ok((meta, uploaded_chunk_indices(&state_for_io, &id_for_io)))
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(|_| ApiError::not_found("upload session not found"))?;
    Ok(Json(UploadStatusResponse {
        upload_id,
        name: meta.name,
        size: meta.size,
        chunk_size: meta.chunk_size,
        total_chunks: meta.total_chunks,
        uploaded,
    }))
}

#[derive(Serialize)]
struct UploadChunkResponse {
    ok: bool,
    index: u64,
    bytes: u64,
    uploaded: usize,
}

async fn upload_chunk(
    State(state): State<AppState>,
    AxumPath((raw_id, index)): AxumPath<(String, u64)>,
    body: Body,
) -> ApiResult<UploadChunkResponse> {
    let upload_id = sanitize_upload_id(&raw_id)?;
    let state_for_meta = state.clone();
    let id_for_meta = upload_id.clone();
    let meta = tokio::task::spawn_blocking(move || read_upload_meta(&state_for_meta, &id_for_meta))
        .await
        .map_err(|error| ApiError::internal(format!("worker failed: {error}")))??;
    if index >= meta.total_chunks {
        return Err(ApiError::bad_request("chunk index out of range"));
    }
    let expected = expected_chunk_len(&meta, index);
    let max_bytes = usize::try_from(meta.chunk_size).map_err(|_| ApiError::internal("chunk size too large"))?;
    // Wait asynchronously for a slot before reading the body: concurrent uploads
    // cannot pile up unbounded buffered chunks, files, or runtime blocking work.
    let permit = state
        .upload_slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| ApiError::internal("upload queue closed"))?;
    let bytes = to_bytes(body, max_bytes)
        .await
        .map_err(|_| ApiError::bad_request("chunk body could not be read or was too large"))?;
    if bytes.len() as u64 != expected {
        return Err(ApiError::bad_request(format!(
            "chunk size mismatch: expected {expected}, got {}",
            bytes.len()
        )));
    }
    let part = upload_part_path(&state, &upload_id);
    let offset = index.saturating_mul(meta.chunk_size);
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .open(&part)
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    file.seek(SeekFrom::Start(offset))
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    file.write_all(bytes.as_ref())
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    file.flush()
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    drop(file);
    let marker = upload_markers_dir(&state, &upload_id).join(format!("{index}.done"));
    tokio::fs::write(&marker, b"")
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    drop(permit);
    let state_for_count = state.clone();
    let id_for_count = upload_id.clone();
    let uploaded_count = tokio::task::spawn_blocking(move || {
        uploaded_chunk_indices(&state_for_count, &id_for_count).len()
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?;
    Ok(Json(UploadChunkResponse {
        ok: true,
        index,
        bytes: expected,
        uploaded: uploaded_count,
    }))
}

#[derive(Serialize)]
struct UploadCompleteResponse {
    name: String,
    size: u64,
    status: String,
}

async fn upload_complete(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<UploadCompleteResponse> {
    let upload_id = sanitize_upload_id(&raw_id)?;
    let permit = state
        .upload_slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| ApiError::internal("upload queue closed"))?;
    let state_for_io = state.clone();
    let id_for_io = upload_id.clone();
    let (meta, csv, wfm) = tokio::task::spawn_blocking(move || -> Result<(UploadMeta, PathBuf, PathBuf), String> {
        let meta = read_upload_meta(&state_for_io, &id_for_io)
            .map_err(|error| error.message)?;
        let uploaded: HashSet<u64> = uploaded_chunk_indices(&state_for_io, &id_for_io)
            .into_iter()
            .collect();
        if uploaded.len() as u64 != meta.total_chunks {
            return Err(format!(
                "upload incomplete: {}/{} chunks",
                uploaded.len(),
                meta.total_chunks
            ));
        }
        let part = upload_part_path(&state_for_io, &id_for_io);
        let meta_info = std::fs::metadata(&part).map_err(|e| e.to_string())?;
        if meta_info.len() != meta.size {
            return Err(format!(
                "uploaded file size mismatch: expected {}, got {}",
                meta.size,
                meta_info.len()
            ));
        }
        let csv = csv_path(&state_for_io, &meta.name);
        if let Some(parent) = csv.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if csv.exists() {
            std::fs::remove_file(&csv).map_err(|e| e.to_string())?;
        }
        if std::fs::rename(&part, &csv).is_err() {
            std::fs::copy(&part, &csv).map_err(|e| e.to_string())?;
            std::fs::remove_file(&part).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::remove_dir_all(upload_session_dir(&state_for_io, &id_for_io));
        let wfm = wfm_path(&state_for_io, &meta.name);
        Ok((meta, csv, wfm))
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(ApiError::bad_request)?;
    drop(permit);
    catalog_maintenance(
        &state,
        catalog::Command::Sync {
            names: vec![meta.name.clone()],
        },
    );
    start_conversion(state.clone(), meta.name.clone(), csv, wfm, meta.size).await?;
    Ok(Json(UploadCompleteResponse {
        name: meta.name,
        size: meta.size,
        status: "converting".to_owned(),
    }))
}

async fn upload_cancel(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<serde_json::Value> {
    let upload_id = sanitize_upload_id(&raw_id)?;
    let state_for_io = state.clone();
    let id_for_io = upload_id.clone();
    tokio::task::spawn_blocking(move || {
        let dir = upload_session_dir(&state_for_io, &id_for_io);
        if dir.exists() {
            let _ = std::fs::remove_dir_all(dir);
        }
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Serialize)]
struct ProgressResponse {
    status: String,
    progress: f64,
    error: Option<String>,
}

async fn file_progress(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
) -> ApiResult<ProgressResponse> {
    let name = sanitize_id(&raw_name)?;
    let task = state
        .tasks
        .lock()
        .map_err(|_| ApiError::internal("task lock poisoned"))?
        .get(&name)
        .cloned();
    if let Some(info) = task {
        if info.status == "converting" {
            let progress = convert_progress(wfm_path(&state, &name).to_string_lossy().into_owned());
            return Ok(Json(ProgressResponse {
                status: info.status,
                progress: progress.clamp(0.0, 1.0),
                error: info.error,
            }));
        }
        return Ok(Json(ProgressResponse {
            status: info.status,
            progress: info.progress,
            error: info.error,
        }));
    }
    if wfm_path(&state, &name).is_file() {
        Ok(Json(ProgressResponse {
            status: "ready".to_owned(),
            progress: 1.0,
            error: None,
        }))
    } else {
        Ok(Json(ProgressResponse {
            status: "missing".to_owned(),
            progress: 0.0,
            error: None,
        }))
    }
}

#[derive(Deserialize)]
struct RenameRequest {
    name: String,
}

async fn rename_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<RenameRequest>,
) -> ApiResult<serde_json::Value> {
    let old_name = sanitize_id(&raw_name)?;
    let new_name = sanitize_csv_name(&request.name)?;
    if old_name == new_name {
        return Ok(Json(json!({ "ok": true, "name": new_name })));
    }
    if csv_path(&state, &new_name).exists() || wfm_path(&state, &new_name).exists() {
        return Err(ApiError::bad_request("target file already exists"));
    }
    let old_csv = csv_path(&state, &old_name);
    let new_csv = csv_path(&state, &new_name);
    let old_wfm = wfm_path(&state, &old_name);
    let new_wfm = wfm_path(&state, &new_name);
    if old_csv.exists() {
        tokio::fs::rename(&old_csv, &new_csv)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
    }
    if old_wfm.exists() {
        tokio::fs::rename(&old_wfm, &new_wfm)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
    }
    if let Ok(mut tasks) = state.tasks.lock() {
        if let Some(info) = tasks.remove(&old_name) {
            tasks.insert(new_name.clone(), info);
        }
    }
    catalog_maintenance(
        &state,
        catalog::Command::RenameFile {
            name: old_name,
            next: new_name.clone(),
        },
    );
    Ok(Json(json!({ "ok": true, "name": new_name })))
}

/// Stage the ZIP on disk so the browser gets an error before download if any
/// source is missing. The anonymous file is released on completion or disconnect.
async fn export_files(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(names): Json<Vec<String>>,
) -> Result<Response, ApiError> {
    if headers.get("sec-fetch-site").is_some_and(|site| site != "same-origin") {
        return Err(ApiError::bad_request("same-origin download required"));
    }
    if names.is_empty() || names.iter().any(|name| {
        sanitize_id(name).as_ref().ok() != Some(name)
    }) {
        return Err(ApiError::bad_request("invalid file selection"));
    }
    let permit = state.query_slots.clone().acquire_owned().await
        .map_err(|_| ApiError::internal("query queue closed"))?;
    let file = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut file = tempfile::tempfile().map_err(|e| ApiError::internal(e.to_string()))?;
        waveform_viewer_native::archive::write(&mut file, &state.data_dir, &names, false)
            .map_err(ApiError::bad_request)?;
        file.rewind().map_err(|e| ApiError::internal(e.to_string()))?;
        Ok::<_, ApiError>(file)
    }).await.map_err(|e| ApiError::internal(e.to_string()))??;
    let size = file.metadata().map_err(|e| ApiError::internal(e.to_string()))?.len();
    let stream = tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file));
    Response::builder()
        .header("Content-Type", "application/zip")
        .header("Content-Disposition", "attachment; filename=waveforms.zip")
        .header("Content-Length", size)
        .header("Cache-Control", "no-store")
        .body(Body::from_stream(stream))
        .map_err(|e| ApiError::internal(e.to_string()))
}

async fn delete_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
) -> ApiResult<serde_json::Value> {
    let name = sanitize_id(&raw_name)?;
    let csv = csv_path(&state, &name);
    let wfm = wfm_path(&state, &name);
    if csv.exists() {
        tokio::fs::remove_file(&csv)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
    }
    if wfm.exists() {
        tokio::fs::remove_file(&wfm)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?;
    }
    if let Ok(mut tasks) = state.tasks.lock() {
        tasks.remove(&name);
    }
    catalog_maintenance(&state, catalog::Command::Forget { name });
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct TraceRequest {
    channel: f64,
    opts: Vec<f64>,
    #[serde(flatten)]
    config: EngineConfig,
}

#[derive(Serialize)]
struct TraceResponse {
    trace: String,
}

async fn trace_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<TraceRequest>,
) -> ApiResult<TraceResponse> {
    let name = sanitize_id(&raw_name)?;
    let TraceRequest {
        channel,
        opts,
        config,
    } = request;
    let trace = blocked(state, name, config, move |wave, _, _| wave.trace(channel, opts)).await?;
    Ok(Json(TraceResponse { trace }))
}

#[derive(Deserialize)]
struct StatsRequest {
    #[serde(default)]
    options: Vec<f64>,
    channels: Vec<f64>,
    x0: f64,
    x1: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

#[derive(Serialize)]
struct NumbersResponse {
    values: Vec<f64>,
}

async fn stats_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<StatsRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let StatsRequest {
        options,
        channels,
        x0,
        x1,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.configured_stats_sync(&channels, x0, x1, &options)
    })
    .await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct SpectrumRequest {
    channel: f64,
    x0: f64,
    x1: f64,
    window: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn spectrum_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<SpectrumRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let SpectrumRequest {
        channel,
        x0,
        x1,
        window,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.spectrum_sync(channel, x0, x1, window)
    })
    .await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct TriggerRequest {
    page: Option<usize>,
    conditions: Vec<f64>,
    logic: f64,
    x0: f64,
    x1: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn trigger_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<TriggerRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let TriggerRequest {
        page,
        conditions,
        logic,
        x0,
        x1,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        match page {
            Some(index) => wave.trigger_page_sync(&conditions, logic, x0, x1, index),
            None => wave.trigger_search_sync(&conditions, logic, x0, x1),
        }
    })
    .await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct HistogramRequest {
    channel: f64,
    x0: f64,
    x1: f64,
    bins: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn histogram_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<HistogramRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let HistogramRequest {
        channel,
        x0,
        x1,
        bins,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.histogram_sync(channel, x0, x1, bins)
    })
    .await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct ValuesAtRequest {
    time: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn values_at_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<ValuesAtRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let ValuesAtRequest { time, config } = request;
    let values = blocked(state, name, config, move |wave, _, _| Ok(wave.values_at(time))).await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct SnapRequest {
    time: f64,
    left: f64,
    right: f64,
    targets: Vec<f64>,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn snap_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<SnapRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let SnapRequest { time, left, right, targets, config } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.snap_sync(time, left, right, &targets)
    }).await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct SampleRequest {
    channel: f64,
    time: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

#[derive(Serialize)]
struct NumberResponse {
    value: f64,
}

async fn sample_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<SampleRequest>,
) -> ApiResult<NumberResponse> {
    let name = sanitize_id(&raw_name)?;
    let SampleRequest {
        channel,
        time,
        config,
    } = request;
    let value = blocked(state, name, config, move |wave, _, _| Ok(wave.sample(channel, time))).await?;
    Ok(Json(NumberResponse { value }))
}

#[derive(Deserialize)]
struct ExtentRequest {
    channel: f64,
    i0: f64,
    i1: f64,
    #[serde(flatten)]
    config: EngineConfig,
}

async fn extent_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<ExtentRequest>,
) -> ApiResult<NumbersResponse> {
    let name = sanitize_id(&raw_name)?;
    let ExtentRequest {
        channel,
        i0,
        i1,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| Ok(wave.extent(channel, i0, i1))).await?;
    Ok(Json(NumbersResponse { values }))
}

#[derive(Deserialize)]
struct OpenRequest {
    #[serde(default)]
    config: EngineConfig,
}

#[derive(Serialize)]
struct OpenResponse {
    values: Vec<f64>,
}

async fn open_file(
    State(state): State<AppState>,
    AxumPath(raw_name): AxumPath<String>,
    Json(request): Json<OpenRequest>,
) -> ApiResult<OpenResponse> {
    let name = sanitize_id(&raw_name)?;
    let config = request.config;
    let values = tokio::task::spawn_blocking(move || -> Result<Vec<f64>, String> {
        let wfm = wfm_path(&state, &name);
        let csv = csv_path(&state, &name);
        let wfm_string = wfm.to_string_lossy().into_owned();
        let mut wave = match WaveFile::open_sync(wfm_string.clone()) {
            Ok(wave) => wave,
            Err(first_error) if csv.is_file() => {
                // Older cache files may use a previous .wfm format; rebuild from CSV.
                WaveFile::convert_wave_sync(&csv.to_string_lossy(), &wfm_string)?;
                WaveFile::open_sync(wfm_string).map_err(|_| first_error)?
            }
            Err(error) => return Err(error),
        };
        configure_wave(&mut wave, &state, &config);
        Ok(wave.meta_sync())
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(ApiError::internal)?;
    Ok(Json(OpenResponse { values }))
}

/// Build the full API router (plus the static fallback service) from the
/// environment / config file. Used by the server binary and by serverless
/// deployments that drive the router directly.
pub fn build_app() -> Router {
    let app_config: AppConfig = match config::load_config() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("configuration error: {error}");
            std::process::exit(1);
        }
    };
    let data_dir = app_config.data_dir;
    let upload_dir = app_config.upload_dir;
    let web_dir = app_config.web_dist_dir;

    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        eprintln!("failed to create data dir {}: {error}", data_dir.display());
        std::process::exit(1);
    }
    if let Err(error) = std::fs::create_dir_all(data_dir.join(".waveforms")) {
        eprintln!("failed to create cache dir: {error}");
        std::process::exit(1);
    }
    if let Err(error) = std::fs::create_dir_all(&upload_dir) {
        eprintln!(
            "failed to create upload dir {}: {error}",
            upload_dir.display()
        );
        std::process::exit(1);
    }

    let state = AppState {
        data_dir: Arc::new(data_dir),
        upload_dir: Arc::new(upload_dir),
        chunk_size: app_config.chunk_size,
        max_upload_bytes: app_config.max_upload_bytes,
        desktop_download_url: app_config.desktop_download_url.map(Arc::new),
        upload_slots: Arc::new(Semaphore::new(app_config.max_concurrent_uploads)),
        conversion_slots: Arc::new(Semaphore::new(app_config.max_concurrent_conversions)),
        query_slots: Arc::new(Semaphore::new(app_config.max_concurrent_queries)),
        conversion_locks: Arc::new(Mutex::new(HashMap::new())),
        tasks: Arc::new(Mutex::new(HashMap::new())),
    };

    let api = Router::new()
        .route("/health", get(health))
        .route("/config", get(public_config))
        .route("/files", get(list_files))
        .route("/library", post(library_command))
        .route("/exports/zip", post(export_files))
        .route("/files/upload", post(upload_file))
        .route("/files/{name}/progress", get(file_progress))
        .route("/files/{name}/open", post(open_file))
        .route("/files/{name}/trace", post(trace_file))
        .route("/files/{name}/stats", post(stats_file))
        .route("/files/{name}/spectrum", post(spectrum_file))
        .route("/files/{name}/trigger", post(trigger_file))
        .route("/files/{name}/histogram", post(histogram_file))
        .route("/files/{name}/values-at", post(values_at_file))
        .route("/files/{name}/snap", post(snap_file))
        .route("/files/{name}/sample", post(sample_file))
        .route("/files/{name}/extent", post(extent_file))
        .route("/files/{name}", put(rename_file).delete(delete_file))
        .route("/uploads/init", post(upload_init))
        .route("/uploads/{upload_id}", get(upload_status).delete(upload_cancel))
        .route("/uploads/{upload_id}/chunks/{index}", put(upload_chunk))
        .route("/uploads/{upload_id}/complete", post(upload_complete))
        .layer(DefaultBodyLimit::disable())
        .with_state(state.clone());

    let static_service = ServeDir::new(&web_dir)
        .fallback(ServeFile::new(web_dir.join("index.html")));

    let app = Router::new()
        .nest("/api", api)
        .fallback_service(static_service)
        .layer(CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any));

    app
}

#[tokio::main]
async fn main() {
    let app = build_app();
    let bind = match config::load_config() {
        Ok(config) => config.bind,
        Err(_) => "0.0.0.0:8080".to_string(),
    };
    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("failed to bind {bind}: {error}");
            std::process::exit(1);
        }
    };
    eprintln!("waveform-viewer-web listening on http://{bind}");
    if let Err(error) = axum::serve(listener, app).await {
        eprintln!("server error: {error}");
    }
}

