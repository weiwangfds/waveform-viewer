use std::path::PathBuf;

use serde::Deserialize;

const DEFAULT_CONFIG_PATH: &str = "config/web.toml";
const DEFAULT_CHUNK_SIZE: u64 = 8 * 1024 * 1024;

#[derive(Debug, Default, Deserialize)]
struct FileConfig {
    #[serde(default)]
    server: ServerSection,
    #[serde(default)]
    storage: StorageSection,
}

#[derive(Debug, Default, Deserialize)]
struct ServerSection {
    bind: Option<String>,
    web_dist_dir: Option<String>,
    max_concurrent_uploads: Option<usize>,
    max_concurrent_conversions: Option<usize>,
    max_concurrent_queries: Option<usize>,
}

#[derive(Debug, Default, Deserialize)]
struct StorageSection {
    data_dir: Option<String>,
    upload_dir: Option<String>,
    chunk_size: Option<u64>,
    max_upload_bytes: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub bind: String,
    pub web_dist_dir: PathBuf,
    pub data_dir: PathBuf,
    pub upload_dir: PathBuf,
    pub chunk_size: u64,
    pub max_upload_bytes: u64,
    pub max_concurrent_uploads: usize,
    pub max_concurrent_conversions: usize,
    pub max_concurrent_queries: usize,
}

fn env_or(value: Option<&String>, env_key: &str, default: &str) -> String {
    std::env::var(env_key)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| value.cloned())
        .unwrap_or_else(|| default.to_owned())
}

fn env_u64_or(value: Option<u64>, env_key: &str, default: u64) -> u64 {
    std::env::var(env_key)
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .or(value)
        .unwrap_or(default)
}

fn env_usize_or(value: Option<usize>, env_key: &str, default: usize) -> usize {
    std::env::var(env_key)
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .or(value)
        .unwrap_or(default)
}

pub fn load_config() -> Result<AppConfig, String> {
    let config_path = std::env::var("WAVEFORM_CONFIG")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_CONFIG_PATH.to_owned());
    let file = match std::fs::read_to_string(&config_path) {
        Ok(text) => {
            toml::from_str::<FileConfig>(&text)
                .map_err(|error| format!("invalid config {config_path}: {error}"))?
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => FileConfig::default(),
        Err(error) => return Err(format!("cannot read config {config_path}: {error}")),
    };
    let data_dir = PathBuf::from(env_or(file.storage.data_dir.as_ref(), "WAVEFORM_DATA_DIR", "./data"));
    let upload_dir = std::env::var("WAVEFORM_UPLOAD_DIR")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| file.storage.upload_dir.as_ref().map(PathBuf::from))
        .unwrap_or_else(|| data_dir.join("uploads"));
    let chunk_size = env_u64_or(file.storage.chunk_size, "WAVEFORM_CHUNK_SIZE", DEFAULT_CHUNK_SIZE)
        .clamp(64 * 1024, 128 * 1024 * 1024);
    Ok(AppConfig {
        bind: env_or(file.server.bind.as_ref(), "WAVEFORM_BIND", "0.0.0.0:8080"),
        web_dist_dir: PathBuf::from(env_or(
            file.server.web_dist_dir.as_ref(),
            "WEB_DIST_DIR",
            "./web-dist",
        )),
        data_dir,
        upload_dir,
        chunk_size,
        max_upload_bytes: env_u64_or(file.storage.max_upload_bytes, "WAVEFORM_MAX_UPLOAD_BYTES", 0),
        max_concurrent_uploads: env_usize_or(
            file.server.max_concurrent_uploads,
            "WAVEFORM_MAX_CONCURRENT_UPLOADS",
            4,
        )
        .clamp(1, 64),
        max_concurrent_conversions: env_usize_or(
            file.server.max_concurrent_conversions,
            "WAVEFORM_MAX_CONCURRENT_CONVERSIONS",
            2,
        )
        .clamp(1, 16),
        max_concurrent_queries: env_usize_or(
            file.server.max_concurrent_queries,
            "WAVEFORM_MAX_CONCURRENT_QUERIES",
            8,
        )
        .clamp(1, 128),
    })
}
