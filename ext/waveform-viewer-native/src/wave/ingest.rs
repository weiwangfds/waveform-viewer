//! Streaming CSV ingestion into the .wfm chunked format with an inline M4 pyramid.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::format::{put_f32, put_f64, put_u32, put_u64, ChunkInfo, Header};
use super::{
    CHUNK_INDEX_ENTRY, CHUNK_ROWS, HEADER_SIZE, MAX_CHANNELS, MAX_LEVELS, PYRAMID_BASE,
};

static NEXT_TMP: AtomicU64 = AtomicU64::new(1);
#[derive(Clone, Copy, Debug)]
struct Bucket {
    time_first: f64,
    first: [f32; MAX_CHANNELS],
    min: [f32; MAX_CHANNELS],
    max: [f32; MAX_CHANNELS],
    last: [f32; MAX_CHANNELS],
}

#[derive(Clone, Copy, Debug)]
struct BucketAcc {
    channels: usize,
    count: u32,
    time_first: f64,
    first: [f32; MAX_CHANNELS],
    min: [f32; MAX_CHANNELS],
    max: [f32; MAX_CHANNELS],
    last: [f32; MAX_CHANNELS],
}

impl BucketAcc {
    fn new(channels: usize) -> Self {
        Self {
            channels,
            count: 0,
            time_first: f64::NAN,
            first: [f32::NAN; MAX_CHANNELS],
            min: [f32::INFINITY; MAX_CHANNELS],
            max: [f32::NEG_INFINITY; MAX_CHANNELS],
            last: [f32::NAN; MAX_CHANNELS],
        }
    }

    fn push_sample(&mut self, time: f64, values: &[f32]) {
        let channels = self.channels.min(values.len());
        if self.count == 0 {
            self.time_first = if time.is_finite() { time } else { f64::NAN };
            for c in 0..channels {
                let v = values[c];
                self.first[c] = v;
                self.last[c] = v;
                self.min[c] = if v.is_finite() { v } else { f32::INFINITY };
                self.max[c] = if v.is_finite() { v } else { f32::NEG_INFINITY };
            }
        } else {
            if !self.time_first.is_finite() && time.is_finite() {
                self.time_first = time;
            }
            for c in 0..channels {
                let v = values[c];
                self.last[c] = v;
                if v.is_finite() {
                    if v < self.min[c] {
                        self.min[c] = v;
                    }
                    if v > self.max[c] {
                        self.max[c] = v;
                    }
                }
            }
        }
        self.count += 1;
    }

    fn push_bucket(&mut self, bucket: &Bucket) {
        if self.count == 0 {
            self.time_first = bucket.time_first;
            for c in 0..self.channels {
                self.first[c] = bucket.first[c];
                self.min[c] = bucket.min[c];
                self.max[c] = bucket.max[c];
                self.last[c] = bucket.last[c];
            }
        } else {
            if !self.time_first.is_finite() && bucket.time_first.is_finite() {
                self.time_first = bucket.time_first;
            }
            for c in 0..self.channels {
                self.last[c] = bucket.last[c];
                if bucket.min[c] < self.min[c] {
                    self.min[c] = bucket.min[c];
                }
                if bucket.max[c] > self.max[c] {
                    self.max[c] = bucket.max[c];
                }
            }
        }
        self.count += 1;
    }

    fn take(&mut self) -> Bucket {
        let bucket = Bucket {
            time_first: self.time_first,
            first: self.first,
            min: self.min,
            max: self.max,
            last: self.last,
        };
        let channels = self.channels;
        *self = BucketAcc::new(channels);
        bucket
    }
}

struct PyramidBuilder {
    channels: usize,
    paths: Vec<PathBuf>,
    writers: Vec<Option<BufWriter<File>>>,
    accs: Vec<BucketAcc>,
    written: Vec<u64>,
    bucket_buf: Vec<u8>,
}

impl PyramidBuilder {
    fn new(tmp_base: &Path, channels: usize) -> Self {
        let paths = (0..MAX_LEVELS)
            .map(|level| {
                let mut name = tmp_base.as_os_str().to_os_string();
                name.push(format!(".lvl{level}"));
                PathBuf::from(name)
            })
            .collect();
        Self {
            channels,
            paths,
            writers: (0..MAX_LEVELS).map(|_| None).collect(),
            accs: (0..MAX_LEVELS)
                .map(|_| BucketAcc::new(channels))
                .collect(),
            written: vec![0; MAX_LEVELS],
            bucket_buf: vec![0u8; 8 + channels * 16],
        }
    }

    fn write_bucket(&mut self, level: usize, bucket: &Bucket) -> Result<(), String> {
        if self.writers[level].is_none() {
            let file = File::create(&self.paths[level])
                .map_err(|e| format!("创建金字塔临时文件失败：{e}"))?;
            self.writers[level] = Some(BufWriter::with_capacity(1 << 18, file));
        }
        let writer = self.writers[level].as_mut().unwrap();
        self.bucket_buf.fill(0);
        put_f64(&mut self.bucket_buf, 0, bucket.time_first);
        for c in 0..self.channels {
            let at = 8 + c * 16;
            put_f32(&mut self.bucket_buf, at, bucket.first[c]);
            put_f32(&mut self.bucket_buf, at + 4, bucket.min[c]);
            put_f32(&mut self.bucket_buf, at + 8, bucket.max[c]);
            put_f32(&mut self.bucket_buf, at + 12, bucket.last[c]);
        }
        writer
            .write_all(&self.bucket_buf)
            .map_err(|e| format!("写入金字塔失败：{e}"))?;
        self.written[level] += 1;
        Ok(())
    }

    fn emit(&mut self, level: usize, bucket: Bucket) -> Result<(), String> {
        self.write_bucket(level, &bucket)?;
        if level + 1 < MAX_LEVELS {
            self.accs[level + 1].push_bucket(&bucket);
            if self.accs[level + 1].count == PYRAMID_BASE as u32 {
                let next = self.accs[level + 1].take();
                self.emit(level + 1, next)?;
            }
        }
        Ok(())
    }

    fn push_sample(&mut self, time: f64, values: &[f32]) -> Result<(), String> {
        self.accs[0].push_sample(time, values);
        if self.accs[0].count == PYRAMID_BASE as u32 {
            let bucket = self.accs[0].take();
            self.emit(0, bucket)?;
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<usize, String> {
        if self.accs[0].count > 0 {
            let bucket = self.accs[0].take();
            self.emit(0, bucket)?;
        }
        let mut level = 1;
        while level < MAX_LEVELS {
            if self.written[level - 1] <= 1 {
                break;
            }
            if self.accs[level].count > 0 {
                let bucket = self.accs[level].take();
                self.emit(level, bucket)?;
            }
            if self.written[level] == 0 || self.written[level] <= 1 {
                break;
            }
            level += 1;
        }
        for writer in self.writers.iter_mut() {
            if let Some(mut w) = writer.take() {
                w.flush().map_err(|e| format!("刷新金字塔失败：{e}"))?;
            }
        }
        Ok(self
            .written
            .iter()
            .rposition(|&n| n > 0)
            .map(|i| i + 1)
            .unwrap_or(0))
    }
}

struct Cleanup(Vec<PathBuf>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

/// Parses a numeric CSV field like the old parser: plain decimal/exponent only;
/// trailing junk returns NaN.
pub(super) fn parse_number(bytes: &[u8]) -> f64 {
    let mut i = 0;
    let mut j = bytes.len();
    while i < j && matches!(bytes[i], b' ' | b'\t' | b'\r') {
        i += 1;
    }
    while j > i && matches!(bytes[j - 1], b' ' | b'\t' | b'\r') {
        j -= 1;
    }
    if i >= j {
        return f64::NAN;
    }
    let mut negative = false;
    if matches!(bytes[i], b'+' | b'-') {
        negative = bytes[i] == b'-';
        i += 1;
    }
    let mut mantissa = 0.0f64;
    let mut digits = 0usize;
    while i < j && bytes[i].is_ascii_digit() {
        mantissa = mantissa * 10.0 + f64::from(bytes[i] - b'0');
        digits += 1;
        i += 1;
    }
    if i < j && bytes[i] == b'.' {
        i += 1;
        let mut scale = 0.1f64;
        while i < j && bytes[i].is_ascii_digit() {
            mantissa += f64::from(bytes[i] - b'0') * scale;
            scale *= 0.1;
            digits += 1;
            i += 1;
        }
    }
    if digits == 0 {
        return f64::NAN;
    }
    let mut exponent = 0i32;
    if i < j && matches!(bytes[i], b'e' | b'E') {
        i += 1;
        let mut exp_negative = false;
        if i < j && matches!(bytes[i], b'+' | b'-') {
            exp_negative = bytes[i] == b'-';
            i += 1;
        }
        let mut exp_digits = 0usize;
        let mut exp_value = 0i32;
        while i < j && bytes[i].is_ascii_digit() {
            exp_value = exp_value.saturating_mul(10).saturating_add(i32::from(bytes[i] - b'0'));
            exp_digits += 1;
            i += 1;
        }
        if exp_digits == 0 {
            return f64::NAN;
        }
        exponent = if exp_negative { -exp_value } else { exp_value };
    }
    if i != j {
        return f64::NAN;
    }
    let scale = if exponent.abs() <= 22 {
        let mut s = 1.0f64;
        let mut i = 0;
        while i < exponent.abs() {
            s *= 10.0;
            i += 1;
        }
        if exponent < 0 { 1.0 / s } else { s }
    } else {
        10f64.powi(exponent)
    };
    let value = mantissa * scale;
    if !value.is_finite() {
        return f64::NAN;
    }
    if negative { -value } else { value }
}

struct ChunkScratch {
    times: Vec<f64>,
    cols: Vec<Vec<f32>>,
    time_bytes: Vec<u8>,
    value_bytes: Vec<u8>,
}

impl ChunkScratch {
    fn new(channels: usize) -> Self {
        Self {
            times: Vec::with_capacity(CHUNK_ROWS),
            cols: (0..channels).map(|_| Vec::with_capacity(CHUNK_ROWS)).collect(),
            time_bytes: Vec::with_capacity(CHUNK_ROWS * 8),
            value_bytes: Vec::with_capacity(CHUNK_ROWS * 4),
        }
    }
}

fn flush_chunk(
    out: &mut BufWriter<File>,
    current_offset: &mut u64,
    scratch: &mut ChunkScratch,
    chunks: &mut Vec<ChunkInfo>,
) -> Result<(), String> {
    let rows = scratch.times.len();
    if rows == 0 {
        return Ok(());
    }
    let offset = *current_offset;
    scratch.time_bytes.clear();
    let mut clean_times = true;
    for &value in &scratch.times {
        if !value.is_finite() {
            clean_times = false;
        }
        scratch.time_bytes.extend_from_slice(&value.to_le_bytes());
    }
    out.write_all(&scratch.time_bytes)
        .map_err(|e| format!("写入时间块失败：{e}"))?;
    *current_offset += (rows * 8) as u64;
    for col in &scratch.cols {
        scratch.value_bytes.clear();
        for &value in col {
            scratch
                .value_bytes
                .extend_from_slice(&value.to_le_bytes());
        }
        out.write_all(&scratch.value_bytes)
            .map_err(|e| format!("写入通道数据失败：{e}"))?;
        *current_offset += (rows * 4) as u64;
    }
    let first_time = scratch
        .times
        .iter()
        .copied()
        .find(|value| value.is_finite())
        .unwrap_or(f64::NAN);
    let last_time = scratch
        .times
        .iter()
        .rev()
        .copied()
        .find(|value| value.is_finite())
        .unwrap_or(f64::NAN);
    chunks.push(ChunkInfo {
        offset,
        rows: rows as u32,
        first_time,
        last_time,
        clean_times,
    });
    scratch.times.clear();
    for col in &mut scratch.cols {
        col.clear();
    }
    Ok(())
}

/// Number of comma-separated fields in a CSV line (time + channel columns).
fn count_csv_fields(line: &[u8]) -> usize {
    let end = line
        .iter()
        .rposition(|&byte| byte != b',')
        .map(|index| index + 1)
        .unwrap_or(0);
    let mut fields = 1usize;
    for &byte in &line[..end] {
        if byte == b',' {
            fields += 1;
        }
    }
    fields
}

fn ingest_csv(
    src: File,
    tmp_path: &Path,
    tmp_base: &Path,
    source_size: u64,
    source_mtime: u64,
    progress_key: &str,
) -> Result<Header, String> {
    let mut out_file = File::create(tmp_path).map_err(|e| format!("创建临时波形文件失败：{e}"))?;
    out_file
        .write_all(&vec![0u8; HEADER_SIZE])
        .map_err(|e| format!("写入波形文件头占位失败：{e}"))?;
    let mut out = BufWriter::with_capacity(1 << 20, out_file);
    let mut current_offset = HEADER_SIZE as u64;

    let mut reader = BufReader::with_capacity(1 << 20, src);
    let mut line = Vec::new();
    let mut channels: Option<usize> = None;
    let mut scratch: Option<ChunkScratch> = None;
    let mut pyramid: Option<PyramidBuilder> = None;
    let mut ranges: Vec<(f64, f64)> = Vec::new();
    let mut values: Vec<f32> = Vec::new();
    let mut chunks: Vec<ChunkInfo> = Vec::new();

    let mut rows: u64 = 0;
    let mut invalid: u64 = 0;
    let mut t0: Option<f64> = None;
    let mut span = 0.0f64;
    let mut first_times = [f64::NAN; 2];
    let total_bytes = source_size.max(1);
    let mut read_bytes = 0u64;
    let mut reported_bytes = 0u64;

    loop {
        line.clear();
        let read = reader
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("读取 CSV 失败：{e}"))?;
        if read == 0 {
            break;
        }
        read_bytes += read as u64;
        if read_bytes.saturating_sub(reported_bytes) >= 131_072 {
            reported_bytes = read_bytes;
            let progress = ((read_bytes as f64 / total_bytes as f64) * 0.9).min(0.9);
            super::set_convert_progress(progress_key, progress);
        }
        while matches!(line.last(), Some(b'\n' | b'\r')) {
            line.pop();
        }
        if line.is_empty() {
            continue;
        }
        if channels.is_none() {
            let fields = count_csv_fields(&line);
            if fields < 2 {
                return Err("CSV 至少需要时间列和一个通道列".into());
            }
            let channel_count = fields - 1;
            if channel_count > MAX_CHANNELS {
                return Err(format!(
                    "CSV 通道数 {channel_count} 超过上限 {MAX_CHANNELS}"
                ));
            }
            channels = Some(channel_count);
            ranges = vec![(f64::INFINITY, f64::NEG_INFINITY); channel_count];
            values = vec![f32::NAN; channel_count];
            scratch = Some(ChunkScratch::new(channel_count));
            pyramid = Some(PyramidBuilder::new(tmp_base, channel_count));
        }
        let channel_count = channels.unwrap();
        values.fill(f32::NAN);
        let mut time_value = f64::NAN;
        let mut column = 0usize;
        let mut field_start = 0usize;
        for p in 0..=line.len() {
            if p == line.len() || line[p] == b',' {
                let field = &line[field_start..p];
                if column == 0 {
                    time_value = parse_number(field);
                } else if column <= channel_count {
                    let parsed = parse_number(field);
                    if parsed.is_finite() {
                        let narrow = parsed as f32;
                        if narrow.is_finite() {
                            values[column - 1] = narrow;
                        } else {
                            invalid += 1;
                        }
                    } else {
                        invalid += 1;
                    }
                }
                column += 1;
                field_start = p + 1;
            }
        }
        let rel = if rows == 0 {
            if time_value.is_finite() {
                t0 = Some(time_value);
                0.0
            } else {
                f64::NAN
            }
        } else {
            match t0 {
                Some(base) if time_value.is_finite() => (time_value - base) * 1e6,
                _ => f64::NAN,
            }
        };
        if rows < 2 {
            first_times[rows as usize] = rel;
        }
        if rel.is_finite() {
            span = rel;
        }
        for c in 0..channel_count {
            let v = values[c];
            if v.is_finite() {
                let wide = f64::from(v);
                if wide < ranges[c].0 {
                    ranges[c].0 = wide;
                }
                if wide > ranges[c].1 {
                    ranges[c].1 = wide;
                }
            }
        }
        let pyramid = pyramid.as_mut().unwrap();
        pyramid.push_sample(rel, &values)?;
        let scratch = scratch.as_mut().unwrap();
        scratch.times.push(rel);
        for c in 0..channel_count {
            scratch.cols[c].push(values[c]);
        }
        rows += 1;
        if scratch.times.len() == CHUNK_ROWS {
            flush_chunk(&mut out, &mut current_offset, scratch, &mut chunks)?;
        }
    }

    let Some(channel_count) = channels else {
        return Err("CSV 为空".into());
    };
    let mut scratch = scratch.unwrap();
    flush_chunk(&mut out, &mut current_offset, &mut scratch, &mut chunks)?;
    let mut pyramid = pyramid.unwrap();
    let level_count = pyramid.finish()?;
    super::set_convert_progress(progress_key, 0.9);
    out.flush().map_err(|e| format!("刷新波形文件失败：{e}"))?;
    let raw_file = out
        .into_inner()
        .map_err(|e| format!("关闭波形写入器失败：{}", e.error()))?;
    let mut tail = BufWriter::with_capacity(1 << 20, raw_file);
    let mut current_size = current_offset;
    let mut level_offsets = [0u64; MAX_LEVELS];
    let mut level_counts = [0u64; MAX_LEVELS];

    for level in 0..level_count {
        level_offsets[level] = current_size;
        level_counts[level] = pyramid.written[level];
        let level_file = File::open(&pyramid.paths[level])
            .map_err(|e| format!("打开金字塔临时文件失败：{e}"))?;
        let mut level_reader = BufReader::with_capacity(1 << 20, level_file);
        let copied = io::copy(&mut level_reader, &mut tail)
            .map_err(|e| format!("合并金字塔文件失败：{e}"))?;
        current_size += copied;
        let done = (level + 1) as f64 / level_count.max(1) as f64;
        super::set_convert_progress(progress_key, 0.9 + done * 0.08);
    }

    let chunk_index_offset = current_size;
    let mut index_buf = vec![0u8; chunks.len() * CHUNK_INDEX_ENTRY];
    for (i, chunk) in chunks.iter().enumerate() {
        let at = i * CHUNK_INDEX_ENTRY;
        put_u64(&mut index_buf, at, chunk.offset);
        put_u32(&mut index_buf, at + 8, chunk.rows);
        put_u32(&mut index_buf, at + 12, u32::from(chunk.clean_times));
        put_f64(&mut index_buf, at + 16, chunk.first_time);
        put_f64(&mut index_buf, at + 24, chunk.last_time);
    }
    tail.write_all(&index_buf)
        .map_err(|e| format!("写入波形索引失败：{e}"))?;
    current_size += (chunks.len() * CHUNK_INDEX_ENTRY) as u64;
    let _ = current_size;
    tail.flush().map_err(|e| format!("刷新波形文件失败：{e}"))?;
    let mut final_file = tail
        .into_inner()
        .map_err(|e| format!("关闭波形写入器失败：{}", e.error()))?;

    let step = if rows > 1 && first_times[0].is_finite() && first_times[1].is_finite() {
        first_times[1] - first_times[0]
    } else {
        0.0
    };
    let mut header_ranges = [(f64::INFINITY, f64::NEG_INFINITY); MAX_CHANNELS];
    for (c, range) in ranges.iter().enumerate().take(channel_count) {
        header_ranges[c] = *range;
    }
    let header = Header {
        channels: channel_count,
        rows,
        invalid,
        chunk_rows: CHUNK_ROWS as u64,
        chunk_count: chunks.len() as u64,
        chunk_index_offset,
        pyramid_levels: level_count as u64,
        span,
        step,
        ranges: header_ranges,
        level_offsets,
        level_counts,
        source_size,
        source_mtime,
    };
    final_file
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("定位波形文件头失败：{e}"))?;
    final_file
        .write_all(&header.encode())
        .map_err(|e| format!("写入波形文件头失败：{e}"))?;
    final_file
        .flush()
        .map_err(|e| format!("刷新波形文件失败：{e}"))?;
    Ok(header)
}

fn source_stamp(source: &fs::Metadata) -> (u64, u64) {
    let mtime = source
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    (source.len(), mtime)
}

pub fn convert_csv_file(source_path: &str, dest_path: &str) -> Result<Vec<f64>, String> {
    let src_meta = fs::metadata(source_path).map_err(|e| format!("无法读取源 CSV：{e}"))?;
    let (source_size, source_mtime) = source_stamp(&src_meta);
    if let Ok(existing) = super::format::open_wave(dest_path) {
        if existing.header.source_size == source_size
            && existing.header.source_mtime == source_mtime
            && source_mtime != 0
        {
            return Ok(existing.header.meta_vec());
        }
    }
    let src = File::open(source_path).map_err(|e| format!("无法读取源 CSV：{e}"))?;
    let dest = Path::new(dest_path);
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
    }
    let id = NEXT_TMP.fetch_add(1, Ordering::Relaxed);
    let tmp_path = PathBuf::from(format!(
        "{}.{}-{}.tmp",
        dest_path,
        std::process::id(),
        id
    ));
    let mut cleanup = Cleanup(vec![tmp_path.clone()]);
    for level in 0..MAX_LEVELS {
        let mut name = tmp_path.as_os_str().to_os_string();
        name.push(format!(".lvl{level}"));
        cleanup.0.push(PathBuf::from(name));
    }
    let header = ingest_csv(src, &tmp_path, &tmp_path, source_size, source_mtime, dest_path)?;
    fs::rename(&tmp_path, dest_path).map_err(|e| format!("保存波形文件失败：{e}"))?;
    Ok(header.meta_vec())
}
