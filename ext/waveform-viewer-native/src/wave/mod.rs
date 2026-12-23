//! Disk-backed waveform storage: streaming CSV -> `.wfm` chunks + min/max/M4
//! pyramid, and windowed queries for the viewer.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::{LazyLock, Mutex};

use nsh_core::prelude::*;
#[cfg(target_arch = "wasm32")]
use crate::blocking;

mod format;
mod formats;
mod freq;
mod guides;
mod ingest;
mod measure;
mod timing;
mod search;
mod spectrum;
mod trace;
#[cfg(test)]
mod tests;

use format::{get_f32, ChunkInfo, Header};
pub(crate) use format::open_wave;
pub(crate) use formats::convert_file;

pub const MAX_CHANNELS: usize = 64;
pub(crate) const MATH_CHANNELS: usize = 2;
pub const CHUNK_ROWS: usize = 65_536;
pub const PYRAMID_BASE: usize = 16;
pub const MAX_LEVELS: usize = 12;
pub(crate) const HEADER_SIZE: usize = 2048;
pub(crate) const MAGIC: &[u8; 8] = b"NSHWAVE2";
pub(crate) const VERSION: u32 = 3;
pub(crate) const CHUNK_INDEX_ENTRY: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct MathChannel {
    pub(crate) op: u8,
    pub(crate) a: usize,
    pub(crate) b: usize,
}

fn math_needs_b(op: u8) -> bool {
    op <= 3
}

fn math_uses_ref(op: u8) -> bool {
    op == 7
}

pub(crate) fn compute_math(op: u8, a: f32, b: f32) -> f32 {
    match op {
        0 => a + b,
        1 => a - b,
        2 => a * b,
        3 => {
            if b.abs() < 1e-9 {
                f32::NAN
            } else {
                a / b
            }
        }
        4 => -a,
        5 => a.abs(),
        6 => a * a,
        _ => f32::NAN,
    }
}

fn compute_math_with_ref(op: u8, a: f32, b: f32, reference: f32) -> f32 {
    if op == 7 {
        if reference.is_finite() {
            a - reference
        } else {
            f32::NAN
        }
    } else {
        compute_math(op, a, b)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ReferenceConfig {
    pub(crate) path: String,
    pub(crate) channel: usize,
}

struct ReferenceOpen {
    header: Header,
    chunks: Vec<ChunkInfo>,
    file: File,
    time_cache: LruCache<usize, Vec<f64>>,
    value_cache: ValueChunkCache,
}

impl ReferenceOpen {
    fn opened(config: &ReferenceConfig) -> Result<Self, String> {
        if config.path.is_empty() {
            return Err("参考波形来源无效".to_owned());
        }
        let opened = open_wave(&config.path)?;
        if config.channel >= opened.header.channels {
            return Err("参考波形通道超出范围".to_owned());
        }
        Ok(Self {
            header: opened.header,
            chunks: opened.chunks,
            file: opened.file,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
        })
    }

    fn ensure_time_chunk(&mut self, ci: usize) -> Result<(), String> {
        if self.time_cache.find(&ci).is_some() {
            return Ok(());
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "参考波形时间块索引越界".to_owned())?;
        let mut buf = vec![0u8; chunk.rows as usize * 8];
        self.file
            .seek(SeekFrom::Start(chunk.offset))
            .map_err(|e| e.to_string())?;
        self.file
            .read_exact(&mut buf)
            .map_err(|e| e.to_string())?;
        let values: Vec<f64> = buf
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.time_cache.put(ci, values);
        Ok(())
    }

    fn ensure_value_chunk(&mut self, ci: usize) -> Result<(), String> {
        if self.value_cache.find(&ci).is_some() {
            return Ok(());
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "参考波形数据块索引越界".to_owned())?;
        let count = chunk.rows as usize * self.header.channels;
        let mut buf = vec![0u8; count * 4];
        let offset = chunk.offset + chunk.rows as u64 * 8;
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        self.file
            .read_exact(&mut buf)
            .map_err(|e| e.to_string())?;
        let values: Vec<f32> = buf
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.value_cache.put(ci, values);
        Ok(())
    }

    fn time_at(&mut self, index: usize) -> Result<f64, String> {
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let ci = index / chunk_rows;
        let local = index % chunk_rows;
        self.ensure_time_chunk(ci)?;
        let values = self.time_cache.find(&ci).unwrap();
        Ok(values.get(local).copied().unwrap_or(f64::NAN))
    }

    fn value_at(&mut self, channel: usize, index: usize) -> Result<f64, String> {
        let n = self.header.rows as usize;
        if index >= n || channel >= self.header.channels {
            return Ok(f64::NAN);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 {
            return Ok(f64::NAN);
        }
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        self.ensure_value_chunk(ci)?;
        let Some(chunk) = self.chunks.get(ci) else {
            return Ok(f64::NAN);
        };
        let rows = chunk.rows as usize;
        let values = self.value_cache.find(&ci).unwrap();
        let value = values
            .get(channel * rows + local)
            .copied()
            .unwrap_or(f32::NAN);
        Ok(if value.is_finite() {
            f64::from(value)
        } else {
            f64::NAN
        })
    }

    fn bound_index(&mut self, x: f64, upper: bool) -> Result<usize, String> {
        let n = self.header.rows as usize;
        if n == 0 || x.is_nan() {
            return Ok(0);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        let mut lo = 0usize;
        let mut hi = self.chunks.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            let last = self.chunks[mid].last_time;
            let before = if upper {
                last.is_finite() && last <= x
            } else {
                last.is_finite() && last < x
            };
            if before {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo >= self.chunks.len() {
            return Ok(n);
        }
        let start = lo * chunk_rows;
        let clean = self.chunks[lo].clean_times;
        self.ensure_time_chunk(lo)?;
        let values = self.time_cache.find(&lo).unwrap();
        let local = if !clean {
            let mut i = 0usize;
            while i < values.len() {
                let v = values[i];
                if v.is_finite() {
                    if (upper && v > x) || (!upper && v >= x) {
                        break;
                    }
                }
                i += 1;
            }
            i
        } else if upper {
            values.partition_point(|&v| v <= x)
        } else {
            values.partition_point(|&v| v < x)
        };
        Ok((start + local).min(n))
    }

    fn value_at_time(&mut self, channel: usize, time: f64) -> Result<f64, String> {
        let n = self.header.rows as usize;
        if n == 0 || !time.is_finite() {
            return Ok(f64::NAN);
        }
        let upper = self.bound_index(time, true)?;
        if upper <= 0 {
            return self.value_at(channel, 0);
        }
        if upper >= n {
            return self.value_at(channel, n - 1);
        }
        let t0 = self.time_at(upper - 1)?;
        let t1 = self.time_at(upper)?;
        let v0 = self.value_at(channel, upper - 1)?;
        let v1 = self.value_at(channel, upper)?;
        if v0.is_finite() && v1.is_finite() && t1 > t0 {
            Ok(v0 + (v1 - v0) * ((time - t0) / (t1 - t0)))
        } else if v0.is_finite() {
            Ok(v0)
        } else {
            Ok(v1)
        }
    }

    fn same_layout(&self, header: &Header) -> bool {
        self.header.rows == header.rows
            && self.header.chunk_rows == header.chunk_rows
            && (self.header.step - header.step).abs() <= header.step.abs().max(1e-12) * 1e-6
    }

    fn values_for_times(
        &mut self,
        channel: usize,
        times: &[f64],
    ) -> Result<Vec<f32>, String> {
        let mut out = Vec::with_capacity(times.len());
        let n = self.header.rows as usize;
        let chunk_rows = self.header.chunk_rows as usize;
        if n == 0 || chunk_rows == 0 || self.chunks.is_empty() {
            out.resize(times.len(), f32::NAN);
            return Ok(out);
        }
        let mut chunk_index = {
            let first = times.iter().copied().find(|value| value.is_finite());
            if let Some(first) = first {
                let mut lo = 0usize;
                let mut hi = self.chunks.len();
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    if self.chunks[mid].last_time.is_finite() && self.chunks[mid].last_time < first {
                        lo = mid + 1;
                    } else {
                        hi = mid;
                    }
                }
                lo.min(self.chunks.len() - 1)
            } else {
                0
            }
        };
        let last_chunk_time = self.chunks.last().map(|chunk| chunk.last_time).unwrap_or(f64::NAN);
        for &time in times {
            if !time.is_finite() {
                out.push(f32::NAN);
                continue;
            }
            while chunk_index + 1 < self.chunks.len()
                && self.chunks[chunk_index].last_time.is_finite()
                && self.chunks[chunk_index].last_time < time
            {
                chunk_index += 1;
            }
            let upper = if last_chunk_time.is_finite() && time > last_chunk_time {
                n
            } else {
                let ci = chunk_index;
                let clean = self.chunks[ci].clean_times;
                self.ensure_time_chunk(ci)?;
                let values = self.time_cache.find(&ci).unwrap();
                let local = if clean {
                    values.partition_point(|&value| value.is_finite() && value <= time)
                } else {
                    let mut i = 0usize;
                    while i < values.len() {
                        let v = values[i];
                        if v.is_finite() && v > time {
                            break;
                        }
                        i += 1;
                    }
                    i
                };
                (ci * chunk_rows + local).min(n)
            };
            let value = if upper == 0 {
                self.value_at(channel, 0)?
            } else if upper >= n {
                self.value_at(channel, n - 1)?
            } else {
                let t0 = self.time_at(upper - 1)?;
                let t1 = self.time_at(upper)?;
                let v0 = self.value_at(channel, upper - 1)?;
                let v1 = self.value_at(channel, upper)?;
                if v0.is_finite() && v1.is_finite() && t1 > t0 {
                    v0 + (v1 - v0) * ((time - t0) / (t1 - t0))
                } else if v0.is_finite() {
                    v0
                } else {
                    v1
                }
            };
            out.push(if value.is_finite() {
                value as f32
            } else {
                f32::NAN
            });
        }
        Ok(out)
    }
}

static CONVERT_PROGRESS: LazyLock<Mutex<HashMap<String, f64>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn progress_map() -> &'static Mutex<HashMap<String, f64>> {
    &CONVERT_PROGRESS
}

pub(crate) fn set_convert_progress(dest_path: &str, value: f64) {
    if let Ok(mut map) = progress_map().lock() {
        map.insert(dest_path.to_owned(), value.clamp(0.0, 1.0));
    }
}

/// Current conversion progress for a destination `.wfm` path, from 0 to 1.
pub fn convert_progress(dest_path: String) -> f64 {
    progress_map()
        .lock()
        .ok()
        .and_then(|map| map.get(&dest_path).copied())
        .unwrap_or(0.0)
}
// Capped below 3 GiB total app memory: ~1.5 GiB values + ~128 MiB times + ~120 MiB tiles.
const TIME_CHUNK_CACHE: usize = 256;
const VALUE_CACHE_BUDGET_BYTES: usize = 1536 * 1024 * 1024;
const BUCKET_TILE: usize = 256;
const BUCKET_TILE_CACHE: usize = 4096;
const RAW_COLUMN_LIMIT: usize = CHUNK_ROWS * 3;
const STATS_SAMPLE_LIMIT: usize = 262_144;
const STATS_WINDOW_SAMPLES: usize = 8_192;
const STATS_WINDOWS: usize = STATS_SAMPLE_LIMIT / STATS_WINDOW_SAMPLES;

struct LruCache<K, V> {
    entries: Vec<(K, V)>,
    cap: usize,
}

impl<K: PartialEq, V> LruCache<K, V> {
    fn new(cap: usize) -> Self {
        Self {
            entries: Vec::with_capacity(cap),
            cap,
        }
    }

    fn find(&self, key: &K) -> Option<&V> {
        self.entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    fn put(&mut self, key: K, value: V) {
        if let Some(index) = self.entries.iter().position(|(k, _)| k == &key) {
            self.entries.remove(index);
        } else if self.entries.len() >= self.cap && self.cap > 0 {
            self.entries.remove(0);
        }
        self.entries.push((key, value));
    }
}

struct ValueChunkCache {
    entries: Vec<(usize, Vec<f32>)>,
    bytes: usize,
    budget: usize,
}

impl ValueChunkCache {
    fn new(budget: usize) -> Self {
        Self {
            entries: Vec::new(),
            bytes: 0,
            budget,
        }
    }

    fn find(&self, key: &usize) -> Option<&Vec<f32>> {
        self.entries
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
    }

    fn put(&mut self, key: usize, value: Vec<f32>) {
        let size = value.len() * std::mem::size_of::<f32>();
        if size > self.budget {
            return;
        }
        if let Some(index) = self.entries.iter().position(|(ci, _)| *ci == key) {
            let (_, old) = self.entries.remove(index);
            self.bytes = self.bytes.saturating_sub(old.len() * std::mem::size_of::<f32>());
        }
        while self.bytes + size > self.budget && !self.entries.is_empty() {
            let (_, old) = self.entries.remove(0);
            self.bytes = self.bytes.saturating_sub(old.len() * std::mem::size_of::<f32>());
        }
        self.bytes += size;
        self.entries.push((key, value));
    }
}

#[derive(Default)]
struct PrefetchData {
    times: Vec<(usize, Vec<f64>)>,
    values: Vec<(usize, Vec<f32>)>,
    tiles: Vec<((usize, usize), Vec<u8>)>,
}

/// Disk-backed waveform reader. Processing and queries stay in Rust.
#[class]
pub struct WaveFile {
    path: String,
    file: Option<File>,
    header: Header,
    chunks: Vec<ChunkInfo>,
    math: [Option<MathChannel>; MATH_CHANNELS],
    /// Per-channel time skews in microseconds (physical, math, then reference).
    skews: Vec<f64>,
    reference: Option<ReferenceConfig>,
    reference_data: Option<ReferenceOpen>,
    time_cache: LruCache<usize, Vec<f64>>,
    value_cache: ValueChunkCache,
    tile_cache: LruCache<(usize, usize), Vec<u8>>,
}

impl WaveFile {
    fn ready(&self) -> bool {
        self.file.is_some()
    }

    fn opened_file(&mut self) -> Result<&mut File, String> {
        self.file
            .as_mut()
            .ok_or_else(|| "波形文件尚未打开".to_owned())
    }

    fn ensure_time_chunk(&mut self, ci: usize) -> Result<(), String> {
        if self.time_cache.find(&ci).is_some() {
            return Ok(());
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "时间块索引越界".to_owned())?;
        let mut buf = vec![0u8; chunk.rows as usize * 8];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(chunk.offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let values: Vec<f64> = buf
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.time_cache.put(ci, values);
        Ok(())
    }

    fn ensure_value_chunk(&mut self, ci: usize) -> Result<(), String> {
        if self.value_cache.find(&ci).is_some() {
            return Ok(());
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let count = chunk.rows as usize * self.header.channels;
        let mut buf = vec![0u8; count * 4];
        let offset = chunk.offset + chunk.rows as u64 * 8;
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let values: Vec<f32> = buf
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        self.value_cache.put(ci, values);
        Ok(())
    }

    fn ensure_tile(&mut self, level: usize, tile: usize) -> Result<(), String> {
        if self.tile_cache.find(&(level, tile)).is_some() {
            return Ok(());
        }
        let total = self.header.level_counts.get(level).copied().unwrap_or(0) as usize;
        let first = tile * BUCKET_TILE;
        if first >= total {
            return Ok(());
        }
        let count = (total - first).min(BUCKET_TILE);
        let bucket_bytes = self.header.bucket_bytes();
        let offset = self.header.level_offsets[level] + (first as u64) * bucket_bytes as u64;
        let mut buf = vec![0u8; count * bucket_bytes];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        self.tile_cache.put((level, tile), buf);
        Ok(())
    }

    fn time_at(&mut self, index: usize) -> Result<f64, String> {
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let ci = index / chunk_rows;
        let local = index % chunk_rows;
        self.ensure_time_chunk(ci)?;
        let values = self.time_cache.find(&ci).unwrap();
        Ok(values.get(local).copied().unwrap_or(f64::NAN))
    }

    fn valid_math(&self, slot: usize) -> bool {
        let Some(math) = self.math.get(slot).copied().flatten() else {
            return false;
        };
        let channels = self.header.channels;
        math.a < channels && (!math_needs_b(math.op) || math.b < channels)
    }

    fn valid_channel(&self, channel: usize) -> bool {
        let channels = self.header.channels;
        if channel < channels {
            return true;
        }
        if channel >= channels && channel < channels + MATH_CHANNELS {
            return self.valid_math(channel - channels);
        }
        channel == channels + MATH_CHANNELS && self.reference.is_some()
    }

    /// The active time skew for `channel` in microseconds (0 when unset).
    fn skew_of(&self, channel: usize) -> f64 {
        self.skews
            .get(channel)
            .copied()
            .filter(|value| value.is_finite())
            .unwrap_or(0.0)
    }

    fn ensure_reference(&mut self) -> Result<(), String> {
        if self.reference_data.is_some() {
            return Ok(());
        }
        let Some(config) = self.reference.clone() else {
            return Ok(());
        };
        let opened = ReferenceOpen::opened(&config)?;
        self.reference_data = Some(opened);
        Ok(())
    }

    fn reference_value_at_index(&mut self, index: usize) -> Result<f64, String> {
        if self.reference.is_none() {
            return Ok(f64::NAN);
        }
        let time = self.time_at(index)?;
        let config = self.reference.clone().unwrap();
        if self.ensure_reference().is_err() {
            return Ok(f64::NAN);
        }
        let same_layout = self
            .reference_data
            .as_ref()
            .is_some_and(|data| data.same_layout(&self.header));
        let Some(data) = self.reference_data.as_mut() else {
            return Ok(f64::NAN);
        };
        let value = if same_layout {
            data.value_at(config.channel, index)
        } else {
            data.value_at_time(config.channel, time)
        };
        Ok(value.unwrap_or(f64::NAN))
    }

    fn reference_chunk_values(
        &mut self,
        ci: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f32>, String> {
        if self.reference.is_none() || end <= start {
            return Ok(Vec::new());
        }
        let times = self.time_values(ci, start, end)?;
        let config = self.reference.clone().unwrap();
        if self.ensure_reference().is_err() {
            return Ok(vec![f32::NAN; times.len()]);
        }
        let same_layout = self
            .reference_data
            .as_ref()
            .is_some_and(|data| data.same_layout(&self.header));
        let Some(data) = self.reference_data.as_mut() else {
            return Ok(vec![f32::NAN; times.len()]);
        };
        if same_layout {
            return data
                .ensure_value_chunk(ci)
                .map_err(|e| e.to_string())
                .and_then(|_| {
                    let rows = self
                        .chunks
                        .get(ci)
                        .map(|chunk| chunk.rows as usize)
                        .unwrap_or(0);
                    let values = data.value_cache.find(&ci).unwrap();
                    let offset = config.channel * rows;
                    Ok(values
                        .get(offset + start..offset + end)
                        .map(|slice| slice.to_vec())
                        .unwrap_or_else(|| vec![f32::NAN; end - start]))
                });
        }
        data.values_for_times(config.channel, &times)
    }

    /// Reference value at an arbitrary host time (used when the reference
    /// channel carries a skew).
    fn reference_value_at_time(&mut self, time: f64) -> Result<f64, String> {
        if self.reference.is_none() {
            return Ok(f64::NAN);
        }
        let config = self.reference.clone().unwrap();
        if self.ensure_reference().is_err() {
            return Ok(f64::NAN);
        }
        let Some(data) = self.reference_data.as_mut() else {
            return Ok(f64::NAN);
        };
        Ok(data.value_at_time(config.channel, time).unwrap_or(f64::NAN))
    }

    /// Raw physical value of a math operand at the row's time shifted by the
    /// operand channel's own skew (interpolated like `sample`).
    fn math_operand_value(&mut self, channel: usize, index: usize) -> Result<f64, String> {
        let skew = self.skew_of(channel);
        if skew == 0.0 {
            return self.value_at(channel, index);
        }
        let time = self.time_at(index)?;
        Ok(self.sample(channel as f64, time - skew))
    }

    /// Reference value for the A−REF math operation at the row's time shifted
    /// by the reference channel's own skew.
    fn math_reference_value(&mut self, index: usize) -> Result<f64, String> {
        let ref_channel = self.header.channels + MATH_CHANNELS;
        let skew = self.skew_of(ref_channel);
        if skew == 0.0 {
            return self.reference_value_at_index(index);
        }
        let time = self.time_at(index)?;
        self.reference_value_at_time(time - skew)
    }

    fn value_at(&mut self, channel: usize, index: usize) -> Result<f64, String> {
        if index >= self.header.rows as usize {
            return Ok(f64::NAN);
        }
        let channels = self.header.channels;
        if channel >= channels && channel < channels + MATH_CHANNELS {
            let slot = channel - channels;
            let Some(math) = self.math.get(slot).copied().flatten() else {
                return Ok(f64::NAN);
            };
            if math.a >= channels || (math_needs_b(math.op) && math.b >= channels) {
                return Ok(f64::NAN);
            }
            let va = self.math_operand_value(math.a, index)?;
            if math_uses_ref(math.op) {
                let reference = self.math_reference_value(index)?;
                return Ok(f64::from(compute_math_with_ref(
                    math.op,
                    va as f32,
                    0.0,
                    reference as f32,
                )));
            }
            let vb = if math_needs_b(math.op) {
                self.math_operand_value(math.b, index)?
            } else {
                0.0
            };
            return Ok(f64::from(compute_math(math.op, va as f32, vb as f32)));
        }
        if channel == channels + MATH_CHANNELS {
            return self.reference_value_at_index(index);
        }
        if channel >= channels {
            return Ok(f64::NAN);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        if let Some(values) = self.value_cache.find(&ci) {
            let rows = self.chunks[ci].rows as usize;
            let value = values
                .get(channel * rows + local)
                .copied()
                .unwrap_or(f32::NAN);
            return Ok(if value.is_finite() {
                f64::from(value)
            } else {
                f64::NAN
            });
        }
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        if local >= chunk.rows as usize {
            return Ok(f64::NAN);
        }
        let offset = chunk.offset
            + chunk.rows as u64 * 8
            + (channel as u64 * chunk.rows as u64 + local as u64) * 4;
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut buf = [0u8; 4];
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(f64::from(f32::from_le_bytes(buf)))
    }

    fn bound_index(&mut self, x: f64, upper: bool) -> Result<usize, String> {
        let n = self.header.rows as usize;
        if n == 0 || x.is_nan() {
            return Ok(0);
        }
        let chunk_rows = self.header.chunk_rows as usize;
        if let Some(first) = self
            .chunks
            .first()
            .and_then(|c| c.first_time.is_finite().then_some(c.first_time))
        {
            if x < first || (!upper && x == first) {
                return Ok(0);
            }
        }
        if let Some(last) = self
            .chunks
            .last()
            .and_then(|c| c.last_time.is_finite().then_some(c.last_time))
        {
            if x > last || (upper && x == last) {
                return Ok(n);
            }
        }
        let mut lo = 0usize;
        let mut hi = self.chunks.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            let last = self.chunks[mid].last_time;
            let before = if upper {
                last.is_finite() && last <= x
            } else {
                last.is_finite() && last < x
            };
            if before {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo >= self.chunks.len() {
            return Ok(n);
        }
        let start = lo * chunk_rows;
        let clean = self.chunks[lo].clean_times;
        self.ensure_time_chunk(lo)?;
        let values = self.time_cache.find(&lo).unwrap();
        let local = if !clean {
            let mut i = 0usize;
            while i < values.len() {
                let v = values[i];
                if v.is_finite() {
                    if (upper && v > x) || (!upper && v >= x) {
                        break;
                    }
                }
                i += 1;
            }
            i
        } else if upper {
            values.partition_point(|&v| v <= x)
        } else {
            values.partition_point(|&v| v < x)
        };
        Ok((start + local).min(n))
    }

    fn bucket_minmax(
        &mut self,
        level: usize,
        bucket: usize,
        channel: usize,
    ) -> Result<(f32, f32), String> {
        if level >= MAX_LEVELS || channel >= self.header.channels {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        }
        let tile = bucket / BUCKET_TILE;
        self.ensure_tile(level, tile)?;
        let Some(buf) = self.tile_cache.find(&(level, tile)) else {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        };
        let offset =
            (bucket - tile * BUCKET_TILE) * self.header.bucket_bytes() + 12 + channel * 16;
        if offset + 8 > buf.len() {
            return Ok((f32::INFINITY, f32::NEG_INFINITY));
        }
        Ok((get_f32(buf, offset), get_f32(buf, offset + 4)))
    }

    fn minmax_index_range(
        &mut self,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<(f64, f64), String> {
        let n = self.header.rows as usize;
        let mut pos = start.min(n);
        let end = end.min(n);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        if pos >= end || channel >= self.header.channels {
            return Ok((lo, hi));
        }
        let scan_raw = |this: &mut Self, p: usize, lo: &mut f64, hi: &mut f64| -> Result<(), String> {
            let value = this.value_at(channel, p)?;
            if value.is_finite() {
                if value < *lo {
                    *lo = value;
                }
                if value > *hi {
                    *hi = value;
                }
            }
            Ok(())
        };
        while pos < end && pos % PYRAMID_BASE != 0 {
            scan_raw(self, pos, &mut lo, &mut hi)?;
            pos += 1;
        }
        let levels = self.header.pyramid_levels as usize;
        while pos < end {
            let remaining = end - pos;
            let mut chosen: Option<(usize, usize, usize)> = None;
            for level in (0..levels).rev() {
                let Some(span) = PYRAMID_BASE.checked_pow((level + 1) as u32) else {
                    continue;
                };
                if span <= remaining && pos % span == 0 {
                    let bucket = pos / span;
                    if bucket < self.header.level_counts[level] as usize {
                        chosen = Some((level, bucket, span));
                        break;
                    }
                }
            }
            if let Some((level, bucket, span)) = chosen {
                let (a, b) = self.bucket_minmax(level, bucket, channel)?;
                if a.is_finite() && a < lo as f32 {
                    lo = f64::from(a);
                }
                if b.is_finite() && b > hi as f32 {
                    hi = f64::from(b);
                }
                pos += span;
            } else {
                scan_raw(self, pos, &mut lo, &mut hi)?;
                pos += 1;
            }
        }
        Ok((lo, hi))
    }

    /// Values of physical channel `channel` linearly resampled at arbitrary
    /// source times in microseconds (clamped at the capture ends, matching
    /// `sample`). The source window is read in bulk chunk slices.
    fn resampled_physical_values(
        &mut self,
        channel: usize,
        times: &[f64],
    ) -> Result<Vec<f32>, String> {
        let n = self.header.rows as usize;
        if times.is_empty() {
            return Ok(Vec::new());
        }
        if n == 0 || channel >= self.header.channels {
            return Ok(vec![f32::NAN; times.len()]);
        }
        let mut first = f64::INFINITY;
        let mut last = f64::NEG_INFINITY;
        for &time in times {
            if time.is_finite() {
                first = first.min(time);
                last = last.max(time);
            }
        }
        if !first.is_finite() {
            return Ok(vec![f32::NAN; times.len()]);
        }
        let from = self.bound_index(first, false)?.saturating_sub(1);
        let to = (self.bound_index(last, true)? + 1).min(n).max(from);
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 {
            return Ok(vec![f32::NAN; times.len()]);
        }
        let mut src_times: Vec<f64> = Vec::with_capacity(to.saturating_sub(from));
        let mut src_values: Vec<f32> = Vec::with_capacity(to.saturating_sub(from));
        let mut pos = from;
        while pos < to {
            let ci = pos / chunk_rows;
            let local = pos - ci * chunk_rows;
            let rows = self.chunks.get(ci).map(|chunk| chunk.rows as usize).unwrap_or(0);
            if local >= rows {
                break;
            }
            let stop = to.min((ci + 1) * chunk_rows).min(ci * chunk_rows + rows);
            if stop <= pos {
                break;
            }
            let count = stop - pos;
            src_times.extend(self.time_values(ci, local, local + count)?);
            src_values.extend(self.channel_values(ci, channel, local, local + count)?);
            pos = stop;
        }
        let len = src_times.len();
        let mut out = Vec::with_capacity(times.len());
        for &time in times {
            if !time.is_finite() || len == 0 {
                out.push(f32::NAN);
                continue;
            }
            let value = if time < src_times[0] {
                src_values[0] as f64
            } else if time > src_times[len - 1] {
                src_values[len - 1] as f64
            } else {
                let upper = src_times.partition_point(|&t| t <= time);
                if upper == 0 {
                    src_values[0] as f64
                } else if upper >= len {
                    src_values[len - 1] as f64
                } else {
                    let t0 = src_times[upper - 1];
                    let t1 = src_times[upper];
                    let v0 = src_values[upper - 1] as f64;
                    let v1 = src_values[upper] as f64;
                    if time == t1 {
                        v1
                    } else if v0.is_finite() && v1.is_finite() && t1 > t0 {
                        v0 + (v1 - v0) * ((time - t0) / (t1 - t0))
                    } else if v0.is_finite() {
                        v0
                    } else {
                        v1
                    }
                }
            };
            out.push(if value.is_finite() { value as f32 } else { f32::NAN });
        }
        Ok(out)
    }

    /// Bulk values of one math operand: the raw physical slice when unskewed,
    /// or the channel resampled at each row time shifted by the operand skew.
    fn math_operand_values(
        &mut self,
        ci: usize,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f32>, String> {
        let skew = self.skew_of(channel);
        if skew == 0.0 {
            return self.channel_values(ci, channel, start, end);
        }
        let times = self.time_values(ci, start, end)?;
        if times.is_empty() {
            return Ok(Vec::new());
        }
        let shifted: Vec<f64> = times.iter().map(|time| time - skew).collect();
        self.resampled_physical_values(channel, &shifted)
    }

    /// Bulk reference values for the A−REF math operation, shifted by the
    /// reference channel's own skew when it has one.
    fn math_reference_values(
        &mut self,
        ci: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f32>, String> {
        let ref_channel = self.header.channels + MATH_CHANNELS;
        let skew = self.skew_of(ref_channel);
        if skew == 0.0 {
            return self.reference_chunk_values(ci, start, end);
        }
        let count = end.saturating_sub(start);
        if self.reference.is_none() || count == 0 {
            return Ok(vec![f32::NAN; count]);
        }
        let times = self.time_values(ci, start, end)?;
        let shifted: Vec<f64> = times.iter().map(|time| time - skew).collect();
        let config = self.reference.clone().unwrap();
        if self.ensure_reference().is_err() {
            return Ok(vec![f32::NAN; shifted.len()]);
        }
        let Some(data) = self.reference_data.as_mut() else {
            return Ok(vec![f32::NAN; shifted.len()]);
        };
        data.values_for_times(config.channel, &shifted)
    }

    fn channel_values(
        &mut self,
        ci: usize,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f32>, String> {
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let rows = chunk.rows as usize;
        let start = start.min(rows);
        let end = end.min(rows);
        if end <= start {
            return Ok(Vec::new());
        }
        let channels = self.header.channels;
        if channel >= channels && channel < channels + MATH_CHANNELS {
            let slot = channel - channels;
            let Some(math) = self.math.get(slot).copied().flatten() else {
                return Ok(Vec::new());
            };
            if math.a >= channels || (math_needs_b(math.op) && math.b >= channels) {
                return Ok(Vec::new());
            }
            let av = self.math_operand_values(ci, math.a, start, end)?;
            if math_uses_ref(math.op) {
                let rv = self.math_reference_values(ci, start, end)?;
                return Ok(av
                    .iter()
                    .enumerate()
                    .map(|(i, &a)| {
                        compute_math_with_ref(
                            math.op,
                            a,
                            0.0,
                            rv.get(i).copied().unwrap_or(f32::NAN),
                        )
                    })
                    .collect());
            }
            let bv = if math_needs_b(math.op) {
                self.math_operand_values(ci, math.b, start, end)?
            } else {
                Vec::new()
            };
            return Ok(av
                .iter()
                .enumerate()
                .map(|(i, &a)| compute_math(math.op, a, bv.get(i).copied().unwrap_or(0.0)))
                .collect());
        }
        if channel == channels + MATH_CHANNELS {
            return self.reference_chunk_values(ci, start, end);
        }
        if channel >= channels {
            return Ok(Vec::new());
        }
        if let Some(values) = self.value_cache.find(&ci) {
            let offset = channel * rows;
            return Ok(values
                .get(offset + start..offset + end)
                .map(|slice| slice.to_vec())
                .unwrap_or_default());
        }
        let count = end - start;
        let offset = chunk.offset
            + chunk.rows as u64 * 8
            + (channel as u64 * chunk.rows as u64 + start as u64) * 4;
        let mut buf = vec![0u8; count * 4];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }

    fn time_values(
        &mut self,
        ci: usize,
        start: usize,
        end: usize,
    ) -> Result<Vec<f64>, String> {
        let chunk = *self
            .chunks
            .get(ci)
            .ok_or_else(|| "数据块索引越界".to_owned())?;
        let rows = chunk.rows as usize;
        let start = start.min(rows);
        let end = end.min(rows);
        if end <= start {
            return Ok(Vec::new());
        }
        if self.time_cache.find(&ci).is_some() {
            let times = self.time_cache.find(&ci).unwrap();
            return Ok(times
                .get(start..end)
                .map(|slice| slice.to_vec())
                .unwrap_or_default());
        }
        let count = end - start;
        let mut buf = vec![0u8; count * 8];
        let file = self.opened_file()?;
        file.seek(SeekFrom::Start(chunk.offset + (start as u64) * 8))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }

    fn analysis_range(&mut self, x0: f64, x1: f64) -> Result<(usize, usize), String> {
        let n = self.header.rows as usize;
        if n == 0 {
            return Ok((0, 0));
        }
        let start = if x0.is_finite() {
            self.bound_index(x0, false)?
        } else {
            0
        };
        let end = if x1.is_finite() {
            self.bound_index(x1, true)?
        } else {
            n
        };
        // Keep an empty interval empty, including gaps between samples.
        let start = start.min(n);
        Ok((start, end.clamp(start, n)))
    }

    fn stats_sync(
        &mut self,
        channels: &[f64],
        x0: f64,
        x1: f64,
    ) -> Result<Vec<f64>, String> {
        self.configured_stats_sync(channels, x0, x1, &[])
    }

    /// Empty options retain the original 20-field API. Detailed results begin
    /// with [range samples, scanned samples], followed by one record per source.
    pub fn configured_stats_sync(
        &mut self, channels: &[f64], x0: f64, x1: f64, options: &[f64],
    ) -> Result<Vec<f64>, String> {
        let (start, end) = self.analysis_range(x0, x1)?;
        let detailed = !options.is_empty();
        let settings = measure::Settings::parse(if detailed { options } else { &[0., 0., 10., 50., 90., 0.] })?;
        let fields = if detailed { measure::DETAIL_FIELDS } else { measure::MEASURE_FIELDS };
        let mut out = Vec::with_capacity(2 + channels.len() * fields);
        if detailed {
            let total = end - start;
            let used = if settings.exact { total } else { total.min(STATS_SAMPLE_LIMIT) };
            out.extend([total as f64, used as f64]);
        }
        for &source in channels {
            if !source.is_finite() || source < 0.0 || !self.valid_channel(source as usize) {
                out.extend(std::iter::repeat_n(f64::NAN, fields));
                continue;
            }
            let mut row = measure::measure_channel(self, source as usize, start, end, settings)?;
            if detailed {
                row[20] = self.sample(source, x0);
                row[21] = self.sample(source, x1);
            }
            out.extend_from_slice(&row[..fields]);
        }
        Ok(out)
    }

    fn scan_extent_sampled(
        &mut self,
        channel: usize,
        start: usize,
        end: usize,
    ) -> Result<(f64, f64), String> {
        let rows = self.header.rows as usize;
        let start = start.min(rows);
        let end = end.min(rows);
        if end <= start {
            return Ok((f64::INFINITY, f64::NEG_INFINITY));
        }
        let total = end - start;
        let stride = if total > 262_144 {
            total.div_ceil(262_144)
        } else {
            1
        };
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 {
            return Ok((f64::INFINITY, f64::NEG_INFINITY));
        }
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        let mut pos = start;
        while pos < end {
            let ci = pos / chunk_rows;
            let chunk_start = ci * chunk_rows;
            let Some(chunk) = self.chunks.get(ci).copied() else {
                break;
            };
            let stop = end.min(chunk_start + chunk.rows as usize);
            if stop <= pos {
                break;
            }
            let local_start = pos - chunk_start;
            let local_end = stop - chunk_start;
            let values = self.channel_values(ci, channel, local_start, local_end)?;
            let mut index = 0usize;
            while index < values.len() {
                let value = f64::from(values[index]);
                if value.is_finite() {
                    if value < lo {
                        lo = value;
                    }
                    if value > hi {
                        hi = value;
                    }
                }
                index += stride;
            }
            pos = stop;
        }
        Ok((lo, hi))
    }

    /// Opens a `.wfm` file synchronously for non-UI hosts such as the web server.
    pub fn open_sync(path: String) -> Result<Self, String> {
        let opened = open_wave(&path)?;
        Ok(Self {
            path,
            file: Some(opened.file),
            header: opened.header,
            chunks: opened.chunks,
            math: [None; MATH_CHANNELS],
            skews: Vec::new(),
            reference: None,
            reference_data: None,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        })
    }

    /// Header metadata values for the web server (`rows`, `channels`, `span`,
    /// `step`, `invalid`, and per-channel min/max pairs).
    pub fn meta_sync(&self) -> Vec<f64> {
        self.header.meta_vec()
    }

    /// Conversion helper for the web server; progress is tracked under `dest`.
    pub fn convert_wave_sync(source: &str, dest: &str) -> Result<Vec<f64>, String> {
        set_convert_progress(dest, 0.0);
        let result = convert_file(source, dest);
        if result.is_ok() {
            set_convert_progress(dest, 1.0);
        }
        result
    }

    /// Synchronous automatic measurements used by the web API.
    pub fn stats_channels_sync(
        &mut self,
        channels: &[f64],
        x0: f64,
        x1: f64,
    ) -> Result<Vec<f64>, String> {
        self.stats_sync(channels, x0, x1)
    }

    /// Synchronous FFT spectrum used by the web API.
    pub fn spectrum_sync(
        &mut self,
        channel: f64,
        x0: f64,
        x1: f64,
        window: f64,
    ) -> Result<Vec<f64>, String> {
        if !channel.is_finite() || channel < 0.0 || !self.valid_channel(channel as usize) {
            return Ok(Vec::new());
        }
        let (start, end) = self.analysis_range(x0, x1)?;
        let window = if window.is_finite() {
            window.round().clamp(0.0, 4.0) as u8
        } else {
            1
        };
        spectrum::compute(self, channel as usize, start, end, window)
    }

    /// Synchronous trigger search used by the web API.
    pub fn trigger_search_sync(
        &mut self,
        conditions: &[f64],
        logic: f64,
        x0: f64,
        x1: f64,
    ) -> Result<Vec<f64>, String> {
        let (start, end) = self.analysis_range(x0, x1)?;
        let logic = if logic.is_finite() && logic.round() >= 1.0 {
            1
        } else {
            0
        };
        search::trigger_search(self, conditions, logic, start, end)
    }

    /// Total matching events and the requested 500-event page.
    pub fn trigger_page_sync(
        &mut self, conditions: &[f64], logic: f64, x0: f64, x1: f64, page: usize,
    ) -> Result<Vec<f64>, String> {
        let (start, end) = self.analysis_range(x0, x1)?;
        search::trigger_page(self, conditions, u8::from(logic >= 0.5), start, end, page)
    }

    /// Synchronous histogram used by the web API.
    pub fn histogram_sync(
        &mut self,
        channel: f64,
        x0: f64,
        x1: f64,
        bins: f64,
    ) -> Result<Vec<f64>, String> {
        if !channel.is_finite() || channel < 0.0 || !self.valid_channel(channel as usize) {
            return Ok(Vec::new());
        }
        let (start, end) = self.analysis_range(x0, x1)?;
        let bins = if bins.is_finite() {
            bins.round().clamp(8.0, 256.0) as usize
        } else {
            64
        };
        measure::histogram_channel(self, channel as usize, start, end, bins)
    }
}

#[class]
impl WaveFile {
    /// Creates a reader for `path` (no I/O until `open`).
    pub fn new(path: String) -> Self {
        Self {
            path,
            file: None,
            header: Header::default(),
            chunks: Vec::new(),
            math: [None; MATH_CHANNELS],
            skews: Vec::new(),
            reference: None,
            reference_data: None,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        }
    }

    /// Opens the `.wfm` intermediate file and loads its index off the UI thread.
    pub async fn open(this: Instance<Self>) -> Result<Vec<f64>, String> {
        let path = this.with(|wave| wave.path.clone());
        let opened = blocking(move || open_wave(&path))
            .await
            .map_err(|error| error.to_string())??;
        let meta = opened.header.meta_vec();
        this.with_mut(|wave| {
            wave.file = Some(opened.file);
            wave.header = opened.header;
            wave.chunks = opened.chunks;
            wave.math = [None; MATH_CHANNELS];
            wave.skews = Vec::new();
            wave.reference = None;
            wave.reference_data = None;
            wave.time_cache = LruCache::new(TIME_CHUNK_CACHE);
            wave.value_cache = ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES);
            wave.tile_cache = LruCache::new(BUCKET_TILE_CACHE);
        });
        Ok(meta)
    }

    /// Number of rows in the waveform.
    pub fn length(&self) -> f64 {
        self.header.rows as f64
    }

    /// Lower bound sample index for time `x` (microseconds).
    pub fn lower_bound(&mut self, x: f64) -> f64 {
        if !self.ready() {
            return 0.0;
        }
        self.bound_index(x, false).map(|v| v as f64).unwrap_or(0.0)
    }

    /// Upper bound sample index for time `x` (microseconds).
    pub fn upper_bound(&mut self, x: f64) -> f64 {
        if !self.ready() {
            return 0.0;
        }
        self.bound_index(x, true)
            .map(|v| v as f64)
            .unwrap_or(self.header.rows as f64)
    }

    /// Nearest sample index for time `x`, or -1.
    pub fn nearest(&mut self, x: f64) -> f64 {
        let n = self.header.rows as usize;
        if !self.ready() || n == 0 || x.is_nan() {
            return if n == 0 { -1.0 } else { 0.0 };
        }
        self.nearest_index(x).map(|v| v as f64).unwrap_or(-1.0)
    }

    fn nearest_index(&mut self, x: f64) -> Option<usize> {
        let n = self.header.rows as usize;
        if !self.ready() || n == 0 || x.is_nan() {
            return None;
        }
        let i = self.bound_index(x, false).unwrap_or(0);
        if i <= 0 {
            return Some(0);
        }
        if i >= n {
            return Some(n - 1);
        }
        let left = self.time_at(i - 1).unwrap_or(f64::NAN);
        let right = self.time_at(i).unwrap_or(f64::NAN);
        if !left.is_finite() || !right.is_finite() {
            return Some(i - 1);
        }
        if x - left <= right - x {
            Some(i - 1)
        } else {
            Some(i)
        }
    }

    /// Snap to a raw time stamp or the closest visible voltage crossing.
    pub async fn snap_guide(
        this: Instance<Self>,
        time: f64,
        left: f64,
        right: f64,
        targets: Vec<f64>,
    ) -> Result<Vec<f64>, String> {
        if targets.is_empty() {
            return this.with_mut(|wave| wave.snap_sync(time, left, right, &[]));
        }
        let (path, math, skews, reference) =
            this.with(|wave| (wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()));
        blocking(move || {
            let mut wave = Self::open_sync(path)?;
            wave.math = math;
            wave.skews = skews;
            wave.reference = reference;
            wave.snap_sync(time, left, right, &targets)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Values of every channel at the sample nearest `time` (microseconds).
    pub fn values_at(&mut self, time: f64) -> Vec<f64> {
        let channels = self.header.channels;
        let mut count = channels;
        for (slot, math) in self.math.iter().enumerate() {
            if math.is_some() {
                count = count.max(channels + slot + 1);
            }
        }
        if self.reference.is_some() {
            count = channels + MATH_CHANNELS + 1;
        }
        let n = self.header.rows as usize;
        let Some(index) = self.nearest_index(time) else {
            return vec![f64::NAN; count];
        };
        if index >= n {
            return vec![f64::NAN; count];
        }
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 {
            return vec![f64::NAN; count];
        }
        let ci = index / chunk_rows;
        let local = index - ci * chunk_rows;
        if self.value_cache.find(&ci).is_some() {
            let Some(chunk) = self.chunks.get(ci) else {
                return vec![f64::NAN; count];
            };
            let rows = chunk.rows as usize;
            let values = self.value_cache.find(&ci).unwrap();
            let mut out: Vec<f64> = (0..channels)
                .map(|channel| {
                    let value = values
                        .get(channel * rows + local)
                        .copied()
                        .unwrap_or(f32::NAN);
                    if value.is_finite() {
                        f64::from(value)
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            for channel in channels..count {
                out.push(self.value_at(channel, index).unwrap_or(f64::NAN));
            }
            return out;
        }
        (0..count)
            .map(|channel| self.value_at(channel, index).unwrap_or(f64::NAN))
            .collect()
    }

    /// Automatic measurements per channel over `[x0, x1]`, flattened as 20
    /// values per channel: min, max, Vpp, mean, RMS, frequency (Hz), duty (%),
    /// AC RMS, Vtop, Vbase, Vamp, period (µs), rise time (µs), fall time (µs),
    /// positive pulse width (µs), negative pulse width (µs), overshoot (%),
    /// preshoot (%), rising edges, falling edges.
    pub async fn stats(
        this: Instance<Self>,
        channels: Vec<f64>,
        x0: f64,
        x1: f64,
        options: Vec<f64>,
    ) -> Result<Vec<f64>, String> {
        let info = this.with(|wave| {
            if wave.ready() {
                Some((wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()))
            } else {
                None
            }
        });
        let Some((path, math, skews, reference)) = info else {
            return Ok(Vec::new());
        };
        blocking(move || -> Result<Vec<f64>, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                math,
                skews,
                reference,
                reference_data: None,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            wave.configured_stats_sync(&channels, x0, x1, &options)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// One-sided FFT spectrum for `channel` over `[x0, x1]`.
    ///
    /// `window`: 0 rectangular, 1 Hann, 2 Hamming, 3 Blackman-Harris,
    /// 4 flat-top. Returns `[bin_hz, thd_percent, peak_hz, peak_vpk,
    /// peak_count, (peak_hz, peak_vpk)*peak_count, warning_mask, psd_factor,
    /// ...vpk_bins]`, or an empty array when the range or sample interval
    /// cannot produce a spectrum. `warning_mask` bits: 1 near DC, 2 near
    /// Nyquist, 4 repeated extremes (possible clipping), 8 fewer than 16 points.
    pub async fn spectrum(
        this: Instance<Self>,
        channel: f64,
        x0: f64,
        x1: f64,
        window: f64,
    ) -> Result<Vec<f64>, String> {
        let info = this.with(|wave| {
            if wave.ready() {
                Some((wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()))
            } else {
                None
            }
        });
        let Some((path, math, skews, reference)) = info else {
            return Ok(Vec::new());
        };
        blocking(move || -> Result<Vec<f64>, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                math,
                skews,
                reference,
                reference_data: None,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            if !channel.is_finite()
                || channel < 0.0
                || !wave.valid_channel(channel as usize)
            {
                return Ok(Vec::new());
            }
            let (start, end) = wave.analysis_range(x0, x1)?;
            let window = if window.is_finite() {
                window.round().clamp(0.0, 4.0) as u8
            } else {
                1
            };
            spectrum::compute(&mut wave, channel as usize, start, end, window)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Offline oscilloscope-style trigger search over `[x0, x1]`.
    ///
    /// `conditions` is a flat list of 6-value records per condition:
    /// `[channel, mode, op1, value1, op2, value2]`; `mode` 0 = level,
    /// 1 = transition; `op` 0 = `>`, 1 = `<`, 2 = `=`. `logic` 0 = AND,
    /// 1 = OR. Returns `[total, time_us, time_us, ...]` for a zero-based page.
    pub async fn trigger_search(
        this: Instance<Self>,
        conditions: Vec<f64>,
        logic: f64,
        x0: f64,
        x1: f64,
        page: f64,
    ) -> Result<Vec<f64>, String> {
        let info = this.with(|wave| {
            if wave.ready() {
                Some((wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()))
            } else {
                None
            }
        });
        let Some((path, math, skews, reference)) = info else {
            return Ok(Vec::new());
        };
        blocking(move || -> Result<Vec<f64>, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                math,
                skews,
                reference,
                reference_data: None,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            wave.trigger_page_sync(&conditions, logic, x0, x1, page as usize)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Offline amplitude histogram for `channel` over `[x0, x1]`.
    ///
    /// Returns `[vmin, vmax, ...normalized_bin_fractions]`.
    pub async fn histogram(
        this: Instance<Self>,
        channel: f64,
        x0: f64,
        x1: f64,
        bins: f64,
    ) -> Result<Vec<f64>, String> {
        let info = this.with(|wave| {
            if wave.ready() {
                Some((wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()))
            } else {
                None
            }
        });
        let Some((path, math, skews, reference)) = info else {
            return Ok(Vec::new());
        };
        blocking(move || -> Result<Vec<f64>, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                math,
                skews,
                reference,
                reference_data: None,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            if !channel.is_finite()
                || channel < 0.0
                || !wave.valid_channel(channel as usize)
            {
                return Ok(Vec::new());
            }
            let (start, end) = wave.analysis_range(x0, x1)?;
            let bins = if bins.is_finite() {
                bins.round().clamp(8.0, 256.0) as usize
            } else {
                64
            };
            measure::histogram_channel(&mut wave, channel as usize, start, end, bins)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Sets per-channel time skews in microseconds, indexed by channel
    /// (physical channels, then math slots, then the reference channel).
    /// Non-finite values count as no skew. Math channels evaluate every operand
    /// at its shifted time so skewed inputs stay aligned through the calculation.
    pub fn set_skews(&mut self, skews: Vec<f64>) {
        self.skews = skews
            .into_iter()
            .map(|value| if value.is_finite() { value } else { 0.0 })
            .collect();
    }

    /// Configures the first virtual math channel M, at channel index `channels`.
    ///
    /// `enabled` is 0 to disable or nonzero to enable. `op`: 0 add, 1 subtract,
    /// 2 multiply, 3 divide, 4 invert (-A), 5 abs (|A|), 6 square (A²),
    /// 7 A − reference. `a` and `b` are physical channel indices `0..channels`.
    pub fn set_math(&mut self, enabled: f64, op: f64, a: f64, b: f64) {
        self.set_math_channel(0.0, enabled, op, a, b);
    }

    /// Configures virtual math channel `slot` (`0 = M`, `1 = M2`).
    ///
    /// `enabled` is 0 to disable or nonzero to enable. `op`: 0 add, 1 subtract,
    /// 2 multiply, 3 divide, 4 invert (-A), 5 abs (|A|), 6 square (A²),
    /// 7 A − reference. `a` and `b` are physical channel indices `0..channels`.
    pub fn set_math_channel(&mut self, slot: f64, enabled: f64, op: f64, a: f64, b: f64) {
        if !self.ready() || !slot.is_finite() {
            return;
        }
        let slot_index = slot.round() as isize;
        if slot_index < 0 || slot_index as usize >= MATH_CHANNELS {
            return;
        }
        let slot_index = slot_index as usize;
        if !enabled.is_finite() || enabled == 0.0 {
            self.math[slot_index] = None;
            return;
        }
        let channels = self.header.channels as f64;
        if !a.is_finite()
            || !b.is_finite()
            || a < 0.0
            || a >= channels
            || b < 0.0
            || b >= channels
        {
            self.math[slot_index] = None;
            return;
        }
        let op = if op.is_finite() {
            op.round().clamp(0.0, 7.0) as u8
        } else {
            0
        };
        self.math[slot_index] = Some(MathChannel {
            op,
            a: a as usize,
            b: b as usize,
        });
    }

    /// Configures the reference waveform overlay at channel index `channels + 2`.
    ///
    /// `enabled` is 0 to disable or nonzero to enable. `path` is a `.wfm`
    /// cache path and `channel` is a physical channel from that file.
    pub fn set_reference(&mut self, enabled: f64, path: String, channel: f64) {
        if !self.ready() {
            return;
        }
        if !enabled.is_finite()
            || enabled == 0.0
            || path.is_empty()
            || !channel.is_finite()
            || channel < 0.0
            || channel >= MAX_CHANNELS as f64
        {
            self.reference = None;
            self.reference_data = None;
            return;
        }
        let config = ReferenceConfig {
            path,
            channel: channel.round() as usize,
        };
        match ReferenceOpen::opened(&config) {
            Ok(opened) => {
                self.reference = Some(config);
                self.reference_data = Some(opened);
            }
            Err(_) => {
                self.reference = None;
                self.reference_data = None;
            }
        }
    }

    /// Raw value at sample index `i` for channel `s`.
    pub fn y(&mut self, s: f64, i: f64) -> f64 {
        if !self.ready() || !s.is_finite() || !i.is_finite() || i < 0.0 {
            return f64::NAN;
        }
        self.value_at(s as usize, i as usize).unwrap_or(f64::NAN)
    }

    /// Exact min/max for `channel` over sample indices `[i0, i1)`.
    pub fn extent(&mut self, channel: f64, i0: f64, i1: f64) -> Vec<f64> {
        if !self.ready()
            || !channel.is_finite()
            || !i0.is_finite()
            || !i1.is_finite()
            || channel < 0.0
            || i0 < 0.0
            || i1 < 0.0
        {
            return vec![f64::INFINITY, f64::NEG_INFINITY];
        }
        let s = channel as usize;
        if s >= self.header.channels {
            if !self.valid_channel(s) {
                return vec![f64::INFINITY, f64::NEG_INFINITY];
            }
            return match self.scan_extent_sampled(s, i0 as usize, i1 as usize) {
                Ok((lo, hi)) => vec![lo, hi],
                Err(_) => vec![f64::INFINITY, f64::NEG_INFINITY],
            };
        }
        match self.minmax_index_range(s, i0 as usize, i1 as usize) {
            Ok((lo, hi)) => vec![lo, hi],
            Err(_) => vec![f64::INFINITY, f64::NEG_INFINITY],
        }
    }

    /// Interpolated channel value at `time` (microseconds), matching the old viewer.
    pub fn sample(&mut self, channel: f64, time: f64) -> f64 {
        let n = self.header.rows as usize;
        if !self.ready() || !channel.is_finite() || channel < 0.0 || n == 0 || time.is_nan() {
            return f64::NAN;
        }
        let s = channel as usize;
        if !self.valid_channel(s) {
            return f64::NAN;
        }
        let i = self.bound_index(time, false).unwrap_or(0);
        if i <= 0 {
            return self.value_at(s, 0).unwrap_or(f64::NAN);
        }
        if i >= n {
            return self.value_at(s, n - 1).unwrap_or(f64::NAN);
        }
        let xa = self.time_at(i - 1).unwrap_or(f64::NAN);
        let xb = self.time_at(i).unwrap_or(f64::NAN);
        let ya = self.value_at(s, i - 1).unwrap_or(f64::NAN);
        let yb = self.value_at(s, i).unwrap_or(f64::NAN);
        if time == xb { return yb; }
        if !ya.is_finite() || !yb.is_finite() || !(xb > xa) {
            return f64::NAN;
        }
        ya + (yb - ya) * ((time - xa) / (xb - xa))
    }

    /// SVG path for one channel in a view window.
    /// `opts = [x0, x1, y0, y1, left, top, width, height, density, smooth?]`
    pub fn trace(&mut self, channel: f64, opts: Vec<f64>) -> Result<String, String> {
        if !self.ready() {
            return Ok(String::new());
        }
        if opts.len() < 9 || !channel.is_finite() || channel < 0.0 {
            return Err("trace options are invalid".into());
        }
        let s = channel as usize;
        if !self.valid_channel(s) {
            return Err("channel out of range".into());
        }
        let (x0, x1, y0, y1, left, top, width, height) = (
            opts[0], opts[1], opts[2], opts[3], opts[4], opts[5], opts[6], opts[7],
        );
        if ![
            x0, x1, y0, y1, left, top, width, height,
        ]
        .iter()
        .all(|v| v.is_finite())
            || !(x1 > x0)
            || !(width > 0.0)
            || !(height > 0.0)
        {
            return Ok(String::new());
        }
        if self.header.rows == 0 {
            return Ok(String::new());
        }
        let density = if opts[8].is_finite() && opts[8] > 0.0 {
            opts[8]
        } else {
            1.0
        };
        let smooth = opts.get(9).is_some_and(|value| value.is_finite() && *value > 0.5);
        let cols = ((width * density).ceil() as usize).max(1);
        let i0 = self
            .bound_index(x0, false)
            .unwrap_or(0)
            .saturating_sub(1);
        let i1 = (self
            .bound_index(x1, true)
            .unwrap_or(self.header.rows as usize)
            + 1)
            .min(self.header.rows as usize);
        if i1 <= i0 {
            return Ok(String::new());
        }
        let samples = i1 - i0;
        if s >= self.header.channels {
            if samples <= cols.saturating_mul(2) {
                self.raw_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, smooth)
            } else {
                self.column_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
            }
        } else if samples <= cols.saturating_mul(2) {
            self.raw_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, smooth)
        } else {
            let window = self.pyramid_window(i0, i1, cols);
            let too_coarse = window
                .map(|(_, _, _, count)| count > 0 && (count as f64) * 1.25 < width)
                .unwrap_or(true);
            if too_coarse && samples <= RAW_COLUMN_LIMIT && samples as f64 <= 16.0 * width {
                self.column_trace(s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols)
            } else if too_coarse {
                let level = window
                    .map(|(level, _, _, _)| level.saturating_sub(1))
                    .unwrap_or(0);
                self.bucket_column_trace(
                    s, level, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                )
            } else if let Some((level, _, _, count)) = window {
                if (count as f64) > (cols as f64) * 1.25 {
                    self.bucket_column_trace(
                        s, level, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                    )
                } else {
                    self.pyramid_trace(
                        s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                    )
                }
            } else {
                self.pyramid_trace(
                    s, x0, x1, y0, y1, left, top, width, height, i0, i1, cols,
                )
            }
        }
    }

    /// Warms the caches for a view window off the UI thread.
    /// `opts = [x0, x1, width, density, center]`
    pub async fn prefetch(this: Instance<Self>, opts: Vec<f64>) -> Result<(), String> {
        if opts.len() < 5 || !opts.iter().all(|v| v.is_finite()) {
            return Ok(());
        }
        let (x0, x1, width, density, center) = (opts[0], opts[1], opts[2], opts[3], opts[4]);
        if !(x1 > x0) || !(width > 0.0) {
            return Ok(());
        }
        let Some((path, math, skews, reference)) = this.with(|wave| {
            if wave.ready() && wave.header.rows > 0 {
                Some((wave.path.clone(), wave.math, wave.skews.clone(), wave.reference.clone()))
            } else {
                None
            }
        }) else {
            return Ok(());
        };
        let data = blocking(move || -> Result<PrefetchData, String> {
            let opened = open_wave(&path)?;
            let mut wave = WaveFile {
                path,
                file: Some(opened.file),
                header: opened.header,
                chunks: opened.chunks,
                math,
                skews,
                reference,
                reference_data: None,
                time_cache: LruCache::new(TIME_CHUNK_CACHE),
                value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
                tile_cache: LruCache::new(BUCKET_TILE_CACHE),
            };
            wave.prefetch_sync(x0, x1, width, density, center)?;
            Ok(PrefetchData {
                times: wave.time_cache.entries,
                values: wave.value_cache.entries,
                tiles: wave.tile_cache.entries,
            })
        })
        .await
        .map_err(|error| error.to_string())??;
        this.with_mut(|wave| {
            if !wave.ready() {
                return;
            }
            for (ci, values) in data.times {
                if wave.time_cache.find(&ci).is_none() {
                    wave.time_cache.put(ci, values);
                }
            }
            for (ci, values) in data.values {
                if wave.value_cache.find(&ci).is_none() {
                    wave.value_cache.put(ci, values);
                }
            }
            for (key, buf) in data.tiles {
                if wave.tile_cache.find(&key).is_none() {
                    wave.tile_cache.put(key, buf);
                }
            }
        });
        Ok(())
    }

    fn prefetch_sync(
        &mut self,
        x0: f64,
        x1: f64,
        width: f64,
        density: f64,
        center: f64,
    ) -> Result<(), String> {
        if !self.ready() || self.header.rows == 0 || !(x1 > x0) || !(width > 0.0) {
            return Ok(());
        }
        let density = if density.is_finite() && density > 0.0 {
            density
        } else {
            1.0
        };
        let cols = ((width * density).ceil() as usize).max(1);
        let n = self.header.rows as usize;
        let i0 = self.bound_index(x0, false).unwrap_or(0).saturating_sub(1);
        let i1 = (self
            .bound_index(x1, true)
            .unwrap_or(n)
            .saturating_add(1))
        .min(n);
        let chunk_rows = self.header.chunk_rows as usize;
        if chunk_rows == 0 || self.chunks.is_empty() {
            return Ok(());
        }
        let chunks = self.chunks.len();
        let mut load_chunk = vec![center, x0, x1, (x0 + x1) / 2.0];
        let samples = i1.saturating_sub(i0);
        let raw = samples > 0 && samples <= cols.saturating_mul(2);
        let column_scan = samples > 0
            && !raw
            && samples <= RAW_COLUMN_LIMIT
            && samples as f64 <= 16.0 * width;
        if i1 > i0 {
            let first = i0 / chunk_rows;
            let last = (i1 - 1) / chunk_rows;
            for ci in first..=last.min(first + 1) {
                load_chunk.push(self.chunk_time(ci.min(chunks - 1)));
            }
            if raw || column_scan {
                let end = if raw { last.min(first + 2) } else { last };
                for ci in first..=end {
                    self.ensure_time_chunk(ci)?;
                    self.ensure_value_chunk(ci)?;
                }
            }
        }
        for time in load_chunk {
            if !time.is_finite() {
                continue;
            }
            if let Ok(Some(index)) = self.nearest_index_result(time) {
                let ci = (index / chunk_rows).min(chunks - 1);
                self.ensure_time_chunk(ci)?;
            }
        }
        if let Ok(Some(index)) = self.nearest_index_result(center) {
            let ci = (index / chunk_rows).min(chunks - 1);
            self.ensure_time_chunk(ci)?;
            self.ensure_value_chunk(ci)?;
        }
        if i1 > i0 {
            let coarse_cols = ((cols + 3) / 4).max(1);
            let targets: Vec<usize> = if raw {
                vec![coarse_cols]
            } else {
                vec![cols, coarse_cols]
            };
            let mut loaded: Vec<(usize, usize, usize)> = Vec::new();
            for target_cols in targets {
                let Some((level, b0, b1, _count)) = self.pyramid_window(i0, i1, target_cols) else {
                    continue;
                };
                if loaded
                    .iter()
                    .any(|&(l, a, b)| l == level && a == b0 && b == b1)
                {
                    continue;
                }
                loaded.push((level, b0, b1));
                let total = self.header.level_counts.get(level).copied().unwrap_or(0) as usize;
                if total == 0 || b1 <= b0 {
                    continue;
                }
                let first_tile = b0 / BUCKET_TILE;
                let last_bucket = b1.min(total) - 1;
                let last_tile = last_bucket / BUCKET_TILE;
                let from = first_tile.saturating_sub(1);
                let to = last_tile + 1;
                for tile in from..=to {
                    if tile * BUCKET_TILE < total {
                        self.ensure_tile(level, tile)?;
                    }
                }
            }
        }
        Ok(())
    }

    fn chunk_time(&self, index: usize) -> f64 {
        self.chunks
            .get(index)
            .map(|chunk| chunk.first_time)
            .unwrap_or(f64::NAN)
    }

    fn nearest_index_result(&mut self, time: f64) -> Result<Option<usize>, String> {
        if !time.is_finite() {
            return Ok(None);
        }
        Ok(self.nearest_index(time))
    }
}
