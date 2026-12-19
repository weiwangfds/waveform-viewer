//! Standalone HTTP backend for the web build of the waveform viewer.
//!
//! Reuses the same disk-backed `.wfm` wave engine as the native NSH app.
//! The frontend is a static NSH web bundle served from `WEB_DIST_DIR`.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use axum::extract::{DefaultBodyLimit, Multipart, Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use waveform_viewer_native::wave::{WaveFile, convert_progress};

#[derive(Clone)]
struct AppState {
    data_dir: Arc<PathBuf>,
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
        || name.contains('\0')
        || !name.to_lowercase().ends_with(".csv")
    {
        return Err(ApiError::bad_request("only .csv waveform files are allowed"));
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

fn resolve_reference_path(state: &AppState, reference: &str) -> Option<PathBuf> {
    let trimmed = reference.trim();
    if trimmed.is_empty() {
        return None;
    }
    let file_name = trimmed.rsplit(['/', '\\']).next()?;
    if file_name.is_empty() || file_name == "." || file_name == ".." {
        return None;
    }
    if file_name.to_lowercase().ends_with(".wfm") {
        let path = state.data_dir.join(".waveforms").join(file_name);
        if path.is_file() {
            return Some(path);
        }
        return None;
    }
    if !file_name.to_lowercase().ends_with(".csv") {
        return None;
    }
    let path = wfm_path(state, file_name);
    if path.is_file() { Some(path) } else { None }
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
}

fn configure_wave(wave: &mut WaveFile, state: &AppState, config: &EngineConfig) {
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
        let result = tokio::task::spawn_blocking(move || -> Result<T, ApiError> {
            let mut wave = open_configured(&state, &name, &config)?;
            work(&mut wave, &state, &config).map_err(ApiError::internal)
        })
        .await
        .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?;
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
        let is_csv = path
            .extension()
            .and_then(|value| value.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("csv"))
            .unwrap_or(false);
        if !is_csv {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()).map(|value| value.to_owned()) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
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
        let tmp = state
            .data_dir
            .join(format!(".upload-{}-{}.tmp", std::process::id(), name));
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
    {
        let mut tasks = state.tasks.lock().map_err(|_| ApiError::internal("task lock poisoned"))?;
        tasks.insert(
            name.clone(),
            TaskInfo {
                status: "converting".to_owned(),
                progress: 0.0,
                error: None,
            },
        );
    }
    let task_state = state.clone();
    let task_name = name.clone();
    let csv_string = csv.to_string_lossy().into_owned();
    let wfm_string = wfm.to_string_lossy().into_owned();
    tokio::task::spawn_blocking(move || {
        let result = WaveFile::convert_csv_sync(&csv_string, &wfm_string);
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
    Ok(Json(UploadResponse {
        name,
        size,
        status: "converting".to_owned(),
    }))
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
    Ok(Json(json!({ "ok": true, "name": new_name })))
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
        channels,
        x0,
        x1,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.stats_channels_sync(&channels, x0, x1)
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
        conditions,
        logic,
        x0,
        x1,
        config,
    } = request;
    let values = blocked(state, name, config, move |wave, _, _| {
        wave.trigger_search_sync(&conditions, logic, x0, x1)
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
        let path = wfm_path(&state, &name);
        let wave = WaveFile::open_sync(path.to_string_lossy().into_owned())?;
        let mut wave = wave;
        configure_wave(&mut wave, &state, &config);
        Ok(wave.meta_sync())
    })
    .await
    .map_err(|error| ApiError::internal(format!("worker failed: {error}")))?
    .map_err(ApiError::internal)?;
    Ok(Json(OpenResponse { values }))
}

#[tokio::main]
async fn main() {
    let data_dir = std::env::var("WAVEFORM_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./data"));
    let web_dir = std::env::var("WEB_DIST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./web-dist"));
    let bind = std::env::var("WAVEFORM_BIND").unwrap_or_else(|_| "0.0.0.0:8080".to_owned());

    if let Err(error) = std::fs::create_dir_all(&data_dir) {
        eprintln!("failed to create data dir {}: {error}", data_dir.display());
        std::process::exit(1);
    }
    if let Err(error) = std::fs::create_dir_all(data_dir.join(".waveforms")) {
        eprintln!("failed to create cache dir: {error}");
        std::process::exit(1);
    }

    let state = AppState {
        data_dir: Arc::new(data_dir),
        tasks: Arc::new(Mutex::new(HashMap::new())),
    };

    let api = Router::new()
        .route("/health", get(health))
        .route("/files", get(list_files))
        .route("/files/upload", post(upload_file))
        .route("/files/{name}/progress", get(file_progress))
        .route("/files/{name}/open", post(open_file))
        .route("/files/{name}/trace", post(trace_file))
        .route("/files/{name}/stats", post(stats_file))
        .route("/files/{name}/spectrum", post(spectrum_file))
        .route("/files/{name}/trigger", post(trigger_file))
        .route("/files/{name}/histogram", post(histogram_file))
        .route("/files/{name}/values-at", post(values_at_file))
        .route("/files/{name}/sample", post(sample_file))
        .route("/files/{name}/extent", post(extent_file))
        .route("/files/{name}", put(rename_file).delete(delete_file))
        .layer(DefaultBodyLimit::disable())
        .with_state(state.clone());

    let static_service = ServeDir::new(&web_dir)
        .fallback(ServeFile::new(web_dir.join("index.html")));

    let app = Router::new()
        .nest("/api", api)
        .fallback_service(static_service)
        .layer(CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any));

    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("failed to bind {bind}: {error}");
            std::process::exit(1);
        }
    };
    eprintln!(
        "waveform-viewer-web listening on http://{bind} (data: {}, web: {})",
        state.data_dir.display(),
        web_dir.display()
    );
    if let Err(error) = axum::serve(listener, app).await {
        eprintln!("server error: {error}");
    }
}

