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
    #[serde(default)]
    desktop: DesktopSection,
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

#[derive(Debug, Default, Deserialize)]
struct DesktopSection {
    download_url: Option<String>,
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
    pub desktop_download_url: Option<String>,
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

/// Reserved IPv4 ranges that must never be exposed as a download target:
/// this-network, private, CGNAT, loopback, link-local, benchmarking,
/// multicast, documentation and reserved/broadcast space.
fn is_reserved_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || octets[0] == 0
        || (octets[0] == 100 && (octets[1] & 0xC0) == 64)
        || (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19))
        || octets[0] >= 240
}

/// Reserved IPv6 ranges: loopback, unspecified, unique-local, link-local,
/// multicast and IPv4-mapped reserved addresses.
fn is_reserved_ipv6(ip: std::net::Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_reserved_ipv4(v4);
    }
    let segments = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || (segments[0] & 0xfe00) == 0xfc00
        || (segments[0] & 0xffc0) == 0xfe80
        || (segments[0] & 0xff00) == 0xff00
}

/// Accepts only plain http/https URLs pointing at a public host. The value is
/// handed to browsers as a link, never fetched by this server; the host check
/// still keeps a misconfigured (localhost/private/reserved) value from being
/// surfaced to clients.
fn is_public_http_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let Some(rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
    else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return false;
    }
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(literal) = host_port.strip_prefix('[') {
        match literal.split_once(']') {
            Some((inner, _)) => inner.to_owned(),
            None => return false,
        }
    } else {
        host_port.split(':').next().unwrap_or("").to_owned()
    };
    let host = host.trim_end_matches('.').to_lowercase();
    if host.is_empty() {
        return false;
    }
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal") {
        return false;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => !is_reserved_ipv4(ip),
        Ok(std::net::IpAddr::V6(ip)) => !is_reserved_ipv6(ip),
        Err(_) => true,
    }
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
    let desktop_raw = std::env::var("WAVEFORM_DESKTOP_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or(file.desktop.download_url);
    let desktop_download_url = match desktop_raw.as_deref().map(str::trim) {
        Some(url) if is_public_http_url(url) => Some(url.to_owned()),
        Some(url) => {
            eprintln!(
                "ignoring desktop download url {url:?}: only public http/https URLs are allowed"
            );
            None
        }
        None => None,
    };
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
        desktop_download_url,
    })
}
