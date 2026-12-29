//! Streaming CSV ingestion into the .wfm chunked format with an inline M4 pyramid.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Cursor, Read, Seek, SeekFrom, Write};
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

/// Shared streaming writer used by every importer (CSV and oscilloscope binary
/// formats). It builds the chunked `.wfm` file and its M4 pyramid while keeping
/// memory bounded to one chunk.
pub(crate) struct WaveWriter {
    out: BufWriter<File>,
    current_offset: u64,
    chunks: Vec<ChunkInfo>,
    scratch: Option<ChunkScratch>,
    pyramid: Option<PyramidBuilder>,
    progress_key: String,
    channel_count: usize,
    ranges: Vec<(f64, f64)>,
    invalid: u64,
    rows: u64,
    t0: Option<f64>,
    span: f64,
    first_times: [f64; 2],
    source_size: u64,
    source_mtime: u64,
}

impl WaveWriter {
    pub(crate) fn new(
        tmp_path: &Path,
        tmp_base: &Path,
        channel_count: usize,
        source_size: u64,
        source_mtime: u64,
        progress_key: &str,
    ) -> Result<Self, String> {
        if channel_count == 0 || channel_count > MAX_CHANNELS {
            return Err(format!(
                "波形通道数 {channel_count} 超出支持范围 1..{MAX_CHANNELS}"
            ));
        }
        let mut out_file =
            File::create(tmp_path).map_err(|e| format!("创建临时波形文件失败：{e}"))?;
        out_file
            .write_all(&vec![0u8; HEADER_SIZE])
            .map_err(|e| format!("写入波形文件头占位失败：{e}"))?;
        Ok(Self {
            out: BufWriter::with_capacity(1 << 20, out_file),
            current_offset: HEADER_SIZE as u64,
            chunks: Vec::new(),
            scratch: Some(ChunkScratch::new(channel_count)),
            pyramid: Some(PyramidBuilder::new(tmp_base, channel_count)),
            progress_key: progress_key.to_owned(),
            channel_count,
            ranges: vec![(f64::INFINITY, f64::NEG_INFINITY); channel_count],
            invalid: 0,
            rows: 0,
            t0: None,
            span: 0.0,
            first_times: [f64::NAN; 2],
            source_size,
            source_mtime,
        })
    }

    pub(crate) fn rows(&self) -> u64 {
        self.rows
    }

    pub(crate) fn add_invalid(&mut self, count: u64) {
        self.invalid = self.invalid.saturating_add(count);
    }

    pub(crate) fn set_progress(&self, progress: f64) {
        if progress.is_finite() {
            super::set_convert_progress(&self.progress_key, progress.clamp(0.0, 1.0));
        }
    }

    /// Pushes one sample row. `time_us` is an absolute time in microseconds;
    /// the first finite timestamp becomes t=0, matching the viewer's contract.
    pub(crate) fn push_row(&mut self, time_us: f64, values: &[f32]) -> Result<(), String> {
        if values.len() != self.channel_count {
            return Err(format!(
                "内部通道数不匹配：期望 {}，收到 {}",
                self.channel_count,
                values.len()
            ));
        }
        let rel = if self.rows == 0 {
            if time_us.is_finite() {
                self.t0 = Some(time_us);
                0.0
            } else {
                f64::NAN
            }
        } else {
            match self.t0 {
                Some(base) if time_us.is_finite() => time_us - base,
                _ => f64::NAN,
            }
        };
        if self.rows < 2 {
            self.first_times[self.rows as usize] = rel;
        }
        if rel.is_finite() {
            self.span = rel;
        }
        for (channel, &value) in values.iter().enumerate() {
            if value.is_finite() {
                let wide = f64::from(value);
                if wide < self.ranges[channel].0 {
                    self.ranges[channel].0 = wide;
                }
                if wide > self.ranges[channel].1 {
                    self.ranges[channel].1 = wide;
                }
            }
        }
        self.pyramid
            .as_mut()
            .expect("wave writer pyramid initialized")
            .push_sample(rel, values)?;
        let scratch = self.scratch.as_mut().expect("wave writer scratch initialized");
        scratch.times.push(rel);
        for (channel, &value) in values.iter().enumerate() {
            scratch.cols[channel].push(value);
        }
        self.rows += 1;
        if scratch.times.len() == CHUNK_ROWS {
            flush_chunk(
                &mut self.out,
                &mut self.current_offset,
                scratch,
                &mut self.chunks,
            )?;
        }
        Ok(())
    }

    pub(crate) fn finish(mut self) -> Result<Header, String> {
        if self.rows == 0 {
            return Err("文件中没有有效数据行".into());
        }
        let mut scratch = self.scratch.take().expect("wave writer scratch initialized");
        flush_chunk(
            &mut self.out,
            &mut self.current_offset,
            &mut scratch,
            &mut self.chunks,
        )?;
        let mut pyramid = self.pyramid.take().expect("wave writer pyramid initialized");
        let level_count = pyramid.finish()?;
        self.set_progress(0.9);
        self.out
            .flush()
            .map_err(|e| format!("刷新波形文件失败：{e}"))?;
        let raw_file = self
            .out
            .into_inner()
            .map_err(|e| format!("关闭波形写入器失败：{}", e.error()))?;
        let mut tail = BufWriter::with_capacity(1 << 20, raw_file);
        let mut current_size = self.current_offset;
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
            super::set_convert_progress(&self.progress_key, 0.9 + done * 0.08);
        }

        let chunk_index_offset = current_size;
        let mut index_buf = vec![0u8; self.chunks.len() * CHUNK_INDEX_ENTRY];
        for (i, chunk) in self.chunks.iter().enumerate() {
            let at = i * CHUNK_INDEX_ENTRY;
            put_u64(&mut index_buf, at, chunk.offset);
            put_u32(&mut index_buf, at + 8, chunk.rows);
            put_u32(&mut index_buf, at + 12, u32::from(chunk.clean_times));
            put_f64(&mut index_buf, at + 16, chunk.first_time);
            put_f64(&mut index_buf, at + 24, chunk.last_time);
        }
        tail.write_all(&index_buf)
            .map_err(|e| format!("写入波形索引失败：{e}"))?;
        current_size += (self.chunks.len() * CHUNK_INDEX_ENTRY) as u64;
        let _ = current_size;
        tail.flush()
            .map_err(|e| format!("刷新波形文件失败：{e}"))?;
        let mut final_file = tail
            .into_inner()
            .map_err(|e| format!("关闭波形写入器失败：{}", e.error()))?;

        let step = if self.rows > 1
            && self.first_times[0].is_finite()
            && self.first_times[1].is_finite()
        {
            self.first_times[1] - self.first_times[0]
        } else {
            0.0
        };
        let mut header_ranges = [(f64::INFINITY, f64::NEG_INFINITY); MAX_CHANNELS];
        for (c, range) in self.ranges.iter().enumerate().take(self.channel_count) {
            header_ranges[c] = *range;
        }
        let header = Header {
            channels: self.channel_count,
            rows: self.rows,
            invalid: self.invalid,
            chunk_rows: CHUNK_ROWS as u64,
            chunk_count: self.chunks.len() as u64,
            chunk_index_offset,
            pyramid_levels: level_count as u64,
            span: self.span,
            step,
            ranges: header_ranges,
            level_offsets,
            level_counts,
            source_size: self.source_size,
            source_mtime: self.source_mtime,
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
    // Semicolon-delimited European scope exports (notably Rohde & Schwarz)
    // use a decimal comma. Accept one comma as the decimal separator when no
    // dot is present; comma-delimited fields are already split before parsing.
    let has_dot = bytes[i..j].contains(&b'.');
    let comma_count = bytes[i..j].iter().filter(|&&b| b == b',').count();
    let decimal_sep = if !has_dot && comma_count == 1 { b',' } else { b'.' };
    let mut mantissa = 0.0f64;
    let mut digits = 0usize;
    while i < j && bytes[i].is_ascii_digit() {
        mantissa = mantissa * 10.0 + f64::from(bytes[i] - b'0');
        digits += 1;
        i += 1;
    }
    if i < j && bytes[i] == decimal_sep {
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

const HEADER_SCAN_LINES: usize = 500;
const MAX_UTF16_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Debug)]
enum UnitKind {
    Time(f64),
    Volt(f64),
}

#[derive(Clone, Copy, Debug)]
enum ColumnRole {
    Ignore,
    Time,
    Channel(usize),
}

struct Fields<'a> {
    line: &'a [u8],
    delim: Option<u8>,
    pos: usize,
    done: bool,
}

impl<'a> Fields<'a> {
    fn new(line: &'a [u8], delim: Option<u8>) -> Self {
        Self {
            line,
            delim,
            pos: 0,
            done: false,
        }
    }
}

fn trim_field(mut field: &[u8]) -> &[u8] {
    while let Some((&first, rest)) = field.split_first() {
        if matches!(first, b' ' | b'\t' | b'\r' | b'\n') {
            field = rest;
        } else {
            break;
        }
    }
    while let Some((&last, rest)) = field.split_last() {
        if matches!(last, b' ' | b'\t' | b'\r' | b'\n') {
            field = rest;
        } else {
            break;
        }
    }
    if field.len() >= 2 && field[0] == b'"' && field[field.len() - 1] == b'"' {
        field = &field[1..field.len() - 1];
    }
    field
}

impl<'a> Iterator for Fields<'a> {
    type Item = &'a [u8];

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        let line = self.line;
        if let Some(delim) = self.delim {
            if self.pos > line.len() {
                self.done = true;
                return None;
            }
            let start = self.pos;
            let mut end = start;
            while end < line.len() && line[end] != delim {
                end += 1;
            }
            if end < line.len() {
                self.pos = end + 1;
            } else {
                self.pos = line.len() + 1;
                self.done = true;
            }
            Some(trim_field(&line[start..end]))
        } else {
            while self.pos < line.len() && matches!(line[self.pos], b' ' | b'\t' | b'\r') {
                self.pos += 1;
            }
            if self.pos >= line.len() {
                self.done = true;
                return None;
            }
            let start = self.pos;
            while self.pos < line.len() && !matches!(line[self.pos], b' ' | b'\t' | b'\r') {
                self.pos += 1;
            }
            Some(trim_field(&line[start..self.pos]))
        }
    }
}

fn unit_token_scale(lower: &str, tokens: &[(&str, f64)]) -> Option<f64> {
    for &(token, scale) in tokens {
        if lower.ends_with(token) {
            let start = lower.len() - token.len();
            let boundary = start == 0
                || lower[..start]
                    .chars()
                    .last()
                    .is_some_and(|prev| !prev.is_alphanumeric());
            if boundary {
                return Some(scale);
            }
        }
    }
    None
}

fn parse_unit(cell: &[u8]) -> Option<UnitKind> {
    const TIME: &[(&str, f64)] = &[
        ("ms", 1e-3),
        ("µs", 1e-6),
        ("us", 1e-6),
        ("ns", 1e-9),
        ("ps", 1e-12),
        ("s", 1.0),
    ];
    const VOLT: &[(&str, f64)] = &[
        ("mv", 1e-3),
        ("µv", 1e-6),
        ("uv", 1e-6),
        ("kv", 1e3),
        ("v", 1.0),
    ];
    let raw = String::from_utf8_lossy(cell).replace('μ', "µ");
    let mut text = raw.trim();
    while let Some(last) = text.chars().last() {
        if matches!(last, ')' | ']' | '）' | '】' | ',' | ';') {
            text = &text[..text.len() - last.len_utf8()];
        } else {
            break;
        }
    }
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    if let Some(scale) = unit_token_scale(&lower, TIME) {
        return Some(UnitKind::Time(scale));
    }
    if let Some(scale) = unit_token_scale(&lower, VOLT) {
        return Some(UnitKind::Volt(scale));
    }
    None
}

fn detect_delimiter(raw_lines: &[Vec<u8>]) -> Option<u8> {
    // Count how many lines contain each delimiter first. This prevents decimal
    // commas in semicolon-delimited European exports (e.g. Rohde & Schwarz)
    // from outnumbering the actual semicolons.
    let mut scores = [(b',', 0usize, 0usize), (b';', 0usize, 0usize), (b'\t', 0usize, 0usize)];
    let sample = &raw_lines[..raw_lines.len().min(64)];
    for line in sample {
        for (byte, lines, count) in scores.iter_mut() {
            let hits = line.iter().filter(|&&b| b == *byte).count();
            if hits > 0 {
                *lines += 1;
                *count += hits;
            }
        }
    }
    // Without a header, decimal commas can appear on every line as well as
    // outnumber the separators. Only break line-count ties by parsing fields.
    let numeric_rows = |byte| {
        sample
            .iter()
            .filter(|line| {
                let mut columns = 0;
                for field in Fields::new(line, Some(byte)).filter(|field| !field.is_empty()) {
                    if !parse_number(field).is_finite() {
                        return false;
                    }
                    columns += 1;
                }
                columns >= 2
            })
            .count()
    };
    let mut best: Option<(u8, usize, usize)> = None;
    for (byte, lines, count) in scores {
        if count > 0
            && best.is_none_or(|(best_byte, best_lines, best_count)| {
                lines > best_lines
                    || (lines == best_lines
                        && (numeric_rows(byte), count) > (numeric_rows(best_byte), best_count))
            })
        {
            best = Some((byte, lines, count));
        }
    }
    best.map(|(byte, _, _)| byte)
}

struct Layout {
    delim: Option<u8>,
    first: usize,
    time_col: Option<usize>,
    value_cols: Vec<usize>,
    width: usize,
    time_scale_us: f64,
    value_scales: Vec<f64>,
    counter: Option<(f64, f64)>,
    sample_interval_us: Option<f64>,
}

fn detect_layout(raw_lines: &[Vec<u8>]) -> Result<Layout, String> {
    if raw_lines.is_empty() {
        return Err("CSV 为空".into());
    }
    let delim = detect_delimiter(raw_lines);
    let fields: Vec<Vec<&[u8]>> = raw_lines
        .iter()
        .map(|line| {
            if line.is_empty() {
                Vec::new()
            } else {
                Fields::new(line, delim).collect()
            }
        })
        .collect();
    let numeric_cols = |index: usize| -> Vec<usize> {
        fields[index]
            .iter()
            .enumerate()
            .filter(|(_, field)| parse_number(field).is_finite())
            .map(|(column, _)| column)
            .collect()
    };
    let cell_str = |field: &[u8]| -> String { String::from_utf8_lossy(field).trim().to_string() };
    let cell_eq = |field: &[u8], text: &str| -> bool {
        String::from_utf8_lossy(field)
            .trim()
            .eq_ignore_ascii_case(text)
    };

    // Reject FFT/spectrum exports instead of treating them as time-domain data.
    for row in &fields {
        for (column, cell) in row.iter().take(3).enumerate() {
            let text = cell_str(cell).to_ascii_lowercase();
            if (column == 0 && (text == "fft" || text == "spectrum"))
                || (text.contains("fft") && text.len() < 18)
            {
                return Err("检测到 FFT / 频谱数据；请导入原始时域电压记录。".into());
            }
        }
    }

    // Rigol-style "Record Length" side metadata: the data live in columns 4/5.
    let side_detected = fields
        .iter()
        .any(|row| row.first().is_some_and(|cell| cell_eq(cell, "record length")))
        && fields.iter().filter(|row| row.len() >= 5).count() >= 4
        && fields
            .iter()
            .filter(|row| {
                row.len() >= 5
                    && parse_number(row[3]).is_finite()
                    && parse_number(row[4]).is_finite()
            })
            .count()
            >= 4;
    if side_detected {
        let first = fields
            .iter()
            .position(|row| {
                row.len() >= 5
                    && parse_number(row[3]).is_finite()
                    && parse_number(row[4]).is_finite()
            })
            .unwrap_or(0);
        let width = fields.iter().map(|row| row.len()).max().unwrap_or(5).max(5);
        let mut horizontal: Option<UnitKind> = None;
        let mut vertical: Option<UnitKind> = None;
        for row in &fields {
            let Some(head) = row.first() else { continue };
            let text = cell_str(head).to_ascii_lowercase();
            if text == "horizontal units" && row.len() > 1 {
                horizontal = parse_unit(row[1]);
            } else if text == "vertical units" && row.len() > 1 {
                vertical = parse_unit(row[1]);
            }
        }
        let time_scale_us = match horizontal {
            Some(UnitKind::Time(scale)) => scale * 1e6,
            _ => 1e6,
        };
        let value_scale = match vertical {
            Some(UnitKind::Volt(scale)) => scale,
            _ => 1.0,
        };
        return Ok(Layout {
            delim,
            first,
            time_col: Some(3),
            value_cols: vec![4],
            width,
            time_scale_us,
            value_scales: vec![value_scale],
            counter: None,
            sample_interval_us: None,
        });
    }

    // First run of 4 consecutive rows sharing the same numeric columns; prefer
    // the widest run, then the earliest one (scope preambles often contain
    // numeric metadata lines such as "Record Length, 1000").
    let mut data_first: Option<(usize, Vec<usize>)> = None;
    if fields.len() >= 4 {
        for i in 0..fields.len() - 3 {
            let cols = numeric_cols(i);
            if cols.is_empty() {
                continue;
            }
            if (1..=3).all(|offset| numeric_cols(i + offset) == cols)
                && data_first
                    .as_ref()
                    .is_none_or(|(_, best)| cols.len() > best.len())
            {
                data_first = Some((i, cols));
            }
        }
    }
    if data_first.is_none() {
        const META: &[&str] = &[
            "model",
            "record length",
            "sample interval",
            "horizontal units",
            "vertical units",
            "start",
            "increment",
            "second",
            "volt",
        ];
        for i in 0..fields.len() {
            if fields[i].is_empty() {
                continue;
            }
            let cols = numeric_cols(i);
            if cols.is_empty() {
                continue;
            }
            let head = cell_str(fields[i][0]).to_ascii_lowercase();
            if META.contains(&head.as_str()) {
                continue;
            }
            data_first = Some((i, cols));
            break;
        }
    }
    let Some((first, nums)) = data_first else {
        return Err("前 500 行中未找到数值数据行，请检查文件格式与分隔符。".into());
    };

    let width = nums.iter().copied().max().unwrap_or(0) + 1;
    let mut units: Vec<Option<UnitKind>> = vec![None; width];
    let mut headers: Vec<String> = vec![String::new(); width];
    let mut sample_interval_s: Option<f64> = None;
    let mut horizontal_unit: Option<UnitKind> = None;
    let mut vertical_unit: Option<UnitKind> = None;
    for row in &fields[..first] {
        if row.is_empty() {
            continue;
        }
        let head = cell_str(row[0]).to_ascii_lowercase();
        if head == "sample interval" && row.len() > 1 {
            let value = parse_number(row[1]);
            if value.is_finite() && value > 0.0 {
                sample_interval_s = Some(value);
            }
            continue;
        }
        if head == "horizontal units" && row.len() > 1 {
            horizontal_unit = parse_unit(row[1]);
            continue;
        }
        if head == "vertical units" && row.len() > 1 {
            vertical_unit = parse_unit(row[1]);
            continue;
        }
        if matches!(
            head.as_str(),
            "model" | "record length" | "scale" | "offset" | "atten" | "trigger"
        ) {
            continue;
        }
        for (column, cell) in row.iter().enumerate().take(width) {
            let text = cell_str(cell);
            if text.is_empty() {
                continue;
            }
            if let Some(unit) = parse_unit(cell) {
                units[column] = Some(unit);
            } else if parse_number(cell).is_nan() {
                headers[column] = text;
            }
        }
    }

    // Rigol DS1000-style Start/Increment counter columns.
    let mut counter: Option<(f64, f64)> = None;
    let mut counter_value_cols: Option<Vec<usize>> = None;
    if first >= 2 {
        let info = &fields[first - 1];
        let prev = &fields[first - 2];
        if info.len() >= 4
            && cell_eq(info[0], "second")
            && prev.last().is_some_and(|cell| cell_eq(cell, "increment"))
        {
            let start = parse_number(info[info.len() - 2]);
            let increment = parse_number(info[info.len() - 1]);
            if start.is_finite() && increment.is_finite() && increment > 0.0 {
                counter = Some((start, increment));
                units[0] = Some(UnitKind::Time(1.0));
                let values: Vec<usize> =
                    nums.iter().copied().filter(|&column| column != 0).collect();
                for &column in &values {
                    if column < info.len() {
                        if cell_eq(info[column], "volt") {
                            units[column] = Some(UnitKind::Volt(1.0));
                        } else if let Some(unit) = parse_unit(info[column]) {
                            units[column] = Some(unit);
                        }
                    }
                }
                counter_value_cols = Some(values);
            }
        }
    }

    let (time_col, value_cols);
    if let Some(values) = counter_value_cols {
        time_col = Some(0);
        value_cols = values;
    } else if nums.len() == 1 {
        time_col = None;
        value_cols = vec![nums[0]];
    } else {
        let tc = nums
            .iter()
            .copied()
            .find(|&column| matches!(units[column], Some(UnitKind::Time(_))))
            .or_else(|| {
                nums.iter().copied().find(|&column| {
                    let name = headers[column].to_ascii_lowercase();
                    name.contains("time")
                        || name.contains("时间")
                        || name == "x"
                        || name.contains("horizontal")
                })
            })
            .unwrap_or(nums[0]);
        let name = headers[tc].to_ascii_lowercase();
        if name.contains("freq") || name.contains("频率") || name.ends_with("hz") || name.ends_with("_hz") {
            return Err("检测到频率轴；请导出时域电压数据，不能对频谱重复执行 FFT。".into());
        }
        time_col = Some(tc);
        value_cols = nums
            .iter()
            .copied()
            .filter(|&column| column != tc && !matches!(units[column], Some(UnitKind::Time(_))))
            .collect();
    }
    if let Some(tc) = time_col {
        if units[tc].is_none() {
            if let Some(unit) = horizontal_unit {
                units[tc] = Some(unit);
            }
        }
    }
    if let Some(unit) = vertical_unit {
        if let Some(&column) = value_cols.first() {
            if units[column].is_none() {
                units[column] = Some(unit);
            }
        }
    }
    if let Some(&column) = value_cols.first() {
        let name = headers[column].to_ascii_lowercase();
        if name.contains("freq") || name.contains("频率") || name.ends_with("hz") || name.ends_with("_hz") {
            return Err("检测到频谱数据；请导入原始时域电压记录。".into());
        }
    }
    if value_cols.is_empty() {
        return Err("CSV 没有电压通道列".into());
    }
    if value_cols.len() > MAX_CHANNELS {
        return Err(format!(
            "CSV 通道数 {} 超过上限 {MAX_CHANNELS}",
            value_cols.len()
        ));
    }
    let sample_interval_us = sample_interval_s.map(|seconds| seconds * 1e6);
    if time_col.is_none() && sample_interval_us.is_none() {
        return Err("缺少时间列且未找到 Sample Interval 元数据，无法重建时间轴。".into());
    }
    let time_scale_us = match time_col.and_then(|tc| units[tc]) {
        Some(UnitKind::Time(scale)) => scale * 1e6,
        _ => 1e6,
    };
    let value_scales: Vec<f64> = value_cols
        .iter()
        .map(|&column| match units[column] {
            Some(UnitKind::Volt(scale)) => scale,
            _ => 1.0,
        })
        .collect();
    let width = width
        .max(time_col.unwrap_or(0) + 1)
        .max(value_cols.iter().copied().max().unwrap_or(0) + 1);
    Ok(Layout {
        delim,
        first,
        time_col,
        value_cols,
        width,
        time_scale_us,
        value_scales,
        counter,
        sample_interval_us,
    })
}

fn open_text_reader(mut src: File, source_size: u64) -> Result<Box<dyn BufRead>, String> {
    let mut probe = [0u8; 2];
    let read = src.read(&mut probe).map_err(|e| format!("读取 CSV 失败：{e}"))?;
    src.seek(SeekFrom::Start(0))
        .map_err(|e| format!("读取 CSV 失败：{e}"))?;
    let is_utf16 = read == 2
        && ((probe[0] == 0xFF && probe[1] == 0xFE) || (probe[0] == 0xFE && probe[1] == 0xFF));
    if is_utf16 {
        if source_size > MAX_UTF16_BYTES {
            return Err("UTF-16 文本文件过大，请转换为 UTF-8 编码的 CSV。".into());
        }
        let mut bytes = Vec::with_capacity(source_size as usize);
        src.read_to_end(&mut bytes)
            .map_err(|e| format!("读取 CSV 失败：{e}"))?;
        let little = probe[0] == 0xFF;
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|pair| {
                if little {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            })
            .collect();
        let mut text = String::with_capacity(units.len());
        for item in char::decode_utf16(units) {
            text.push(item.unwrap_or('\u{FFFD}'));
        }
        let mut out = text.into_bytes();
        if out.starts_with(&[0xEF, 0xBB, 0xBF]) {
            out.drain(0..3);
        }
        return Ok(Box::new(BufReader::with_capacity(1 << 20, Cursor::new(out))));
    }
    Ok(Box::new(BufReader::with_capacity(1 << 20, src)))
}

pub(super) fn ingest_csv(
    src: File,
    tmp_path: &Path,
    tmp_base: &Path,
    source_size: u64,
    source_mtime: u64,
    progress_key: &str,
) -> Result<Header, String> {
    let mut reader = open_text_reader(src, source_size)?;

    let mut raw_lines: Vec<Vec<u8>> = Vec::new();
    let mut prefix_buf: Vec<u8> = Vec::new();
    loop {
        if raw_lines.len() >= HEADER_SCAN_LINES {
            break;
        }
        let mut raw = Vec::new();
        let read = reader
            .read_until(b'\n', &mut raw)
            .map_err(|e| format!("读取 CSV 失败：{e}"))?;
        if read == 0 {
            break;
        }
        if raw_lines.is_empty() && raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
            raw.drain(0..3);
        }
        prefix_buf.extend_from_slice(&raw);
        raw_lines.push(raw);
    }
    let layout = detect_layout(&raw_lines)?;
    let prefix_offset: usize = raw_lines.iter().take(layout.first).map(|line| line.len()).sum();
    let remainder = prefix_buf[prefix_offset..].to_vec();
    drop(raw_lines);
    let chained = Cursor::new(remainder).chain(reader);
    let mut reader = BufReader::with_capacity(1 << 20, chained);

    let channel_count = layout.value_cols.len();
    let mut mapping = vec![ColumnRole::Ignore; layout.width];
    if let Some(time_col) = layout.time_col {
        if time_col < layout.width {
            mapping[time_col] = ColumnRole::Time;
        }
    }
    for (channel, &column) in layout.value_cols.iter().enumerate() {
        if column < layout.width {
            mapping[column] = ColumnRole::Channel(channel);
        }
    }
    let mut writer = WaveWriter::new(
        tmp_path,
        tmp_base,
        channel_count,
        source_size,
        source_mtime,
        progress_key,
    )?;
    let mut values = vec![f32::NAN; channel_count];
    let mut line = Vec::new();
    let total_bytes = source_size.max(1);
    let mut read_bytes = prefix_offset as u64;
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
            writer.set_progress(progress);
        }
        while matches!(line.last(), Some(b'\n' | b'\r')) {
            line.pop();
        }
        if line.is_empty() {
            continue;
        }
        values.fill(f32::NAN);
        let mut time_us = f64::NAN;
        let mut column = 0usize;
        for field in Fields::new(&line, layout.delim) {
            if column < layout.width {
                match mapping[column] {
                    ColumnRole::Time => {
                        let raw = parse_number(field);
                        if raw.is_finite() {
                            time_us = if let Some((start_s, increment_s)) = layout.counter {
                                (start_s + raw * increment_s) * 1e6
                            } else {
                                raw * layout.time_scale_us
                            };
                        }
                    }
                    ColumnRole::Channel(channel) => {
                        let parsed = parse_number(field);
                        if parsed.is_finite() {
                            let scaled = parsed * layout.value_scales[channel];
                            let narrow = scaled as f32;
                            if narrow.is_finite() {
                                values[channel] = narrow;
                            } else {
                                writer.add_invalid(1);
                            }
                        } else {
                            writer.add_invalid(1);
                        }
                    }
                    ColumnRole::Ignore => {}
                }
            }
            column += 1;
        }
        if layout.time_col.is_none() {
            if let Some(step_us) = layout.sample_interval_us {
                time_us = writer.rows() as f64 * step_us;
            }
        }
        writer.push_row(time_us, &values)?;
    }
    writer.finish()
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

/// Opens, validates, and converts one source into a temporary `.wfm`, then
/// atomically renames it into place. The closure receives the already-open
/// source file plus temporary destination paths and cache stamps.
pub(crate) fn convert_source<F>(
    source_path: &str,
    dest_path: &str,
    convert: F,
) -> Result<Vec<f64>, String>
where
    F: FnOnce(&str, File, &Path, &Path, u64, u64, &str) -> Result<Header, String>,
{
    let src_meta = fs::metadata(source_path).map_err(|e| format!("无法读取源文件：{e}"))?;
    let (source_size, source_mtime) = source_stamp(&src_meta);
    if let Ok(existing) = super::format::open_wave(dest_path) {
        if existing.header.source_size == source_size
            && existing.header.source_mtime == source_mtime
            && source_mtime != 0
        {
            return Ok(existing.header.meta_vec());
        }
    }
    let src = File::open(source_path).map_err(|e| format!("无法读取源文件：{e}"))?;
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
    let header = convert(
        source_path,
        src,
        &tmp_path,
        &tmp_path,
        source_size,
        source_mtime,
        dest_path,
    )?;
    fs::rename(&tmp_path, dest_path).map_err(|e| format!("保存波形文件失败：{e}"))?;
    Ok(header.meta_vec())
}

#[cfg(test)]
pub fn convert_csv_file(source_path: &str, dest_path: &str) -> Result<Vec<f64>, String> {
    convert_source(source_path, dest_path, |_source, src, tmp_path, tmp_base, size, mtime, key| {
        ingest_csv(src, tmp_path, tmp_base, size, mtime, key)
    })
}
