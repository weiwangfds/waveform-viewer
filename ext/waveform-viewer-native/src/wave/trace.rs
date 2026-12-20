//! M4 SVG path generation for raw windows and precomputed pyramid levels.

use std::io::Write;

use super::format::{get_f32, get_f64};
use super::{WaveFile, BUCKET_TILE, PYRAMID_BASE};
// ---------------------------------------------------------------------------
// SVG path helpers (M4-style min/max/first/last)
// ---------------------------------------------------------------------------

const DIGITS2: &[u8; 200] = b"\
0001020304050607080910111213141516171819202122232425262728293031323334353637383940414243444546474849\
5051525354555657585960616263646566676869707172737475767778798081828384858687888990919293949596979899";

#[inline]
fn js_round(v: f64) -> f64 {
    let f = v.floor();
    if v - f >= 0.5 { f + 1.0 } else { f }
}

#[inline]
fn r1(v: f64) -> f64 {
    js_round(v * 10.0) / 10.0
}

#[inline]
fn push_u64(d: &mut Vec<u8>, mut u: u64) {
    let (mut buf, mut i) = ([0u8; 20], 20);
    while u >= 100 {
        let p = (u % 100) as usize * 2;
        u /= 100;
        i -= 2;
        buf[i..i + 2].copy_from_slice(&DIGITS2[p..p + 2]);
    }
    if u >= 10 {
        i -= 2;
        buf[i..i + 2].copy_from_slice(&DIGITS2[u as usize * 2..u as usize * 2 + 2]);
    } else {
        i -= 1;
        buf[i] = b'0' + u as u8;
    }
    d.extend_from_slice(&buf[i..]);
}

#[inline]
fn push_num(d: &mut Vec<u8>, v: f64) {
    let av = v.abs();
    if v == v.trunc() && av < 1e15 {
        if v < 0.0 {
            d.push(b'-');
        }
        push_u64(d, av as u64);
        return;
    }
    let t10 = (av * 10.0).round();
    if t10 < 1e14 && t10 / 10.0 == av {
        if v < 0.0 {
            d.push(b'-');
        }
        let u = t10 as u64;
        push_u64(d, u / 10);
        d.extend_from_slice(&[b'.', b'0' + (u % 10) as u8]);
    } else {
        let _ = write!(d, "{v}");
    }
}

struct PathWriter {
    d: Vec<u8>,
    open: bool,
}

impl PathWriter {
    fn new(cap: usize) -> Self {
        Self {
            d: Vec::with_capacity(cap),
            open: false,
        }
    }

    #[inline]
    fn point(&mut self, px: f64, py: f64) {
        self.d.push(if self.open { b'L' } else { b'M' });
        push_num(&mut self.d, px);
        self.d.push(b' ');
        push_num(&mut self.d, py);
        self.open = true;
    }

    #[inline]
    fn vline(&mut self, py: f64) {
        self.d.push(b'V');
        push_num(&mut self.d, py);
    }

    #[inline]
    fn gap(&mut self) {
        self.open = false;
    }

    fn finish(self) -> String {
        // SAFETY: only ASCII commands/digits and UTF-8 `write!` output are appended.
        unsafe { String::from_utf8_unchecked(self.d) }
    }
}

impl WaveFile {
    pub(super) fn raw_trace(
        &mut self,
        channel: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
    ) -> Result<String, String> {
        let kx = width / (x1 - x0);
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new((end - start).min(65_536) * 24);
        let chunk_rows = self.header.chunk_rows as usize;
        let mut pos = start;
        while pos < end {
            let ci = pos / chunk_rows;
            let local_start = pos - ci * chunk_rows;
            let chunk = *self
                .chunks
                .get(ci)
                .ok_or_else(|| "数据块索引越界".to_owned())?;
            let chunk_end = (ci + 1) * chunk_rows;
            let stop = end.min(chunk_end);
            let count = stop - pos;
            let rows = chunk.rows as usize;
            if local_start + count > rows {
                pos = stop;
                continue;
            }
            if channel < self.header.channels
                && self.time_cache.find(&ci).is_some()
                && self.value_cache.find(&ci).is_some()
            {
                let times = self.time_cache.find(&ci).unwrap();
                let values = self.value_cache.find(&ci).unwrap();
                let base = channel * rows + local_start;
                for i in 0..count {
                    let time = times
                        .get(local_start + i)
                        .copied()
                        .unwrap_or(f64::NAN);
                    let value = values
                        .get(base + i)
                        .copied()
                        .map(f64::from)
                        .unwrap_or(f64::NAN);
                    if !time.is_finite() || !value.is_finite() {
                        writer.gap();
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    writer.point(px, py_of(value));
                }
            } else {
                let times = self.time_values(ci, local_start, local_start + count)?;
                let values = self.channel_values(ci, channel, local_start, local_start + count)?;
                for i in 0..count {
                    let time = times.get(i).copied().unwrap_or(f64::NAN);
                    let value = values.get(i).copied().map(f64::from).unwrap_or(f64::NAN);
                    if !time.is_finite() || !value.is_finite() {
                        writer.gap();
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    writer.point(px, py_of(value));
                }
            }
            pos = stop;
        }
        Ok(writer.finish())
    }

    pub(super) fn column_trace(
        &mut self,
        channel: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Result<String, String> {
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new(cols.min(65_536) * 24);
        let chunk_rows = self.header.chunk_rows as usize;
        let inv_cols = cols as f64 / (x1 - x0);
        let mut current_col: Option<usize> = None;
        let mut first = 0.0f64;
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut last = 0.0f64;
        let flush = |writer: &mut PathWriter,
                     col: usize,
                     first: f64,
                     min: f64,
                     max: f64,
                     last: f64| {
            let px = left + ((col as f64 + 0.5) / cols as f64) * width;
            let yf = py_of(first);
            let yl = py_of(min);
            let yh = py_of(max);
            let ye = py_of(last);
            writer.point(px, yf);
            if yl != yh {
                if yf != yl {
                    writer.vline(yl);
                }
                writer.vline(yh);
                if ye != yh {
                    writer.vline(ye);
                }
            } else if ye != yf {
                writer.vline(ye);
            }
        };
        macro_rules! feed_sample {
            ($time:expr, $value:expr) => {{
                let time = $time;
                let value = $value;
                if !time.is_finite() || !value.is_finite() {
                    if current_col.is_some() {
                        flush(&mut writer, current_col.unwrap(), first, min, max, last);
                        current_col = None;
                    }
                    writer.gap();
                } else {
                    let col = ((time - x0) * inv_cols)
                        .floor()
                        .clamp(0.0, (cols - 1) as f64) as usize;
                    match current_col {
                        Some(active) if active == col => {
                            if value < min {
                                min = value;
                            }
                            if value > max {
                                max = value;
                            }
                            last = value;
                        }
                        Some(active) => {
                            flush(&mut writer, active, first, min, max, last);
                            current_col = Some(col);
                            first = value;
                            min = value;
                            max = value;
                            last = value;
                        }
                        None => {
                            current_col = Some(col);
                            first = value;
                            min = value;
                            max = value;
                            last = value;
                        }
                    }
                }
            }};
        }
        let mut pos = start;
        while pos < end {
            let ci = pos / chunk_rows;
            let local_start = pos - ci * chunk_rows;
            let chunk = *self
                .chunks
                .get(ci)
                .ok_or_else(|| "数据块索引越界".to_owned())?;
            let stop = end.min((ci + 1) * chunk_rows);
            let count = stop - pos;
            let local_end = local_start + count;
            let rows = chunk.rows as usize;
            if local_end > rows {
                pos = stop;
                continue;
            }
            if channel >= self.header.channels {
                let times = self.time_values(ci, local_start, local_end)?;
                let values = self.channel_values(ci, channel, local_start, local_end)?;
                for offset in 0..count {
                    let time = times.get(offset).copied().unwrap_or(f64::NAN);
                    let value = values
                        .get(offset)
                        .copied()
                        .map(f64::from)
                        .unwrap_or(f64::NAN);
                    feed_sample!(time, value);
                }
            } else {
                self.ensure_time_chunk(ci)?;
                self.ensure_value_chunk(ci)?;
                let Some(times) = self.time_cache.find(&ci) else {
                    pos = stop;
                    continue;
                };
                let Some(values) = self.value_cache.find(&ci) else {
                    pos = stop;
                    continue;
                };
                let base = channel * rows;
                for offset in 0..count {
                    let time = times
                        .get(local_start + offset)
                        .copied()
                        .unwrap_or(f64::NAN);
                    let value = values
                        .get(base + local_start + offset)
                        .copied()
                        .map(f64::from)
                        .unwrap_or(f64::NAN);
                    feed_sample!(time, value);
                }
            }
            pos = stop;
        }
        if let Some(col) = current_col {
            flush(&mut writer, col, first, min, max, last);
        }
        Ok(writer.finish())
    }

    pub(super) fn bucket_column_trace(
        &mut self,
        channel: usize,
        level: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Result<String, String> {
        let levels = self.header.pyramid_levels as usize;
        if level >= levels || start >= end {
            return Ok(String::new());
        }
        let Some(span) = PYRAMID_BASE.checked_pow((level + 1) as u32) else {
            return Ok(String::new());
        };
        let b0 = start / span;
        let b1 = end.div_ceil(span).min(self.header.level_counts[level] as usize);
        if b1 <= b0 {
            return Ok(String::new());
        }
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new(cols.min(65_536) * 24);
        let inv_cols = cols as f64 / (x1 - x0);
        let flush = |writer: &mut PathWriter,
                     col: usize,
                     first: f64,
                     min: f64,
                     max: f64,
                     last: f64| {
            let px = left + ((col as f64 + 0.5) / cols as f64) * width;
            let yf = py_of(first);
            let yl = py_of(min);
            let yh = py_of(max);
            let ye = py_of(last);
            writer.point(px, yf);
            if yl != yh {
                if yf != yl {
                    writer.vline(yl);
                }
                writer.vline(yh);
                if ye != yh {
                    writer.vline(ye);
                }
            } else if ye != yf {
                writer.vline(ye);
            }
        };
        let mut current_col: Option<usize> = None;
        let mut col_first = 0.0f64;
        let mut col_min = f64::INFINITY;
        let mut col_max = f64::NEG_INFINITY;
        let mut col_last = 0.0f64;
        let bucket_bytes = self.header.bucket_bytes();
        let mut bucket = b0;
        while bucket < b1 {
            let tile = bucket / BUCKET_TILE;
            self.ensure_tile(level, tile)?;
            let tile_first = tile * BUCKET_TILE;
            let tile_last = (tile_first + BUCKET_TILE).min(b1);
            let from = (bucket - tile_first) * bucket_bytes;
            let to = (tile_last - tile_first) * bucket_bytes;
            let Some(buf) = self.tile_cache.find(&(level, tile)) else {
                bucket = tile_last;
                continue;
            };
            for record in buf[from..to].chunks_exact(bucket_bytes) {
                let time = get_f64(record, 0);
                let at = 8 + channel * 16;
                let first = get_f32(record, at);
                let min = get_f32(record, at + 4);
                let max = get_f32(record, at + 8);
                let last = get_f32(record, at + 12);
                if !time.is_finite() || !min.is_finite() || !max.is_finite() {
                    if let Some(active) = current_col.take() {
                        flush(&mut writer, active, col_first, col_min, col_max, col_last);
                    }
                    writer.gap();
                    continue;
                }
                let bucket_first = f64::from(if first.is_nan() { min } else { first });
                let bucket_last = f64::from(if last.is_nan() { max } else { last });
                let bucket_min = f64::from(min);
                let bucket_max = f64::from(max);
                let col = ((time - x0) * inv_cols)
                    .floor()
                    .clamp(0.0, (cols - 1) as f64) as usize;
                match current_col {
                    Some(active) if active == col => {
                        if bucket_min < col_min {
                            col_min = bucket_min;
                        }
                        if bucket_max > col_max {
                            col_max = bucket_max;
                        }
                        col_last = bucket_last;
                    }
                    Some(active) => {
                        flush(&mut writer, active, col_first, col_min, col_max, col_last);
                        current_col = Some(col);
                        col_first = bucket_first;
                        col_min = bucket_min;
                        col_max = bucket_max;
                        col_last = bucket_last;
                    }
                    None => {
                        current_col = Some(col);
                        col_first = bucket_first;
                        col_min = bucket_min;
                        col_max = bucket_max;
                        col_last = bucket_last;
                    }
                }
            }
            bucket = tile_last;
        }
        if let Some(active) = current_col {
            flush(&mut writer, active, col_first, col_min, col_max, col_last);
        }
        Ok(writer.finish())
    }

    pub(super) fn pyramid_window(
        &self,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Option<(usize, usize, usize, usize)> {
        let levels = self.header.pyramid_levels as usize;
        if levels == 0 || start >= end {
            return None;
        }
        let mut best: Option<(usize, usize, usize, usize)> = None;
        let mut best_score = f64::INFINITY;
        for level in 0..levels {
            let Some(span) = PYRAMID_BASE.checked_pow((level + 1) as u32) else {
                continue;
            };
            let b0 = start / span;
            let b1 = end.div_ceil(span).min(self.header.level_counts[level] as usize);
            if b1 <= b0 {
                continue;
            }
            let count = b1 - b0;
            let score = (count as f64 / cols as f64).ln().abs();
            if score < best_score {
                best_score = score;
                best = Some((level, b0, b1, count));
            }
        }
        best
    }

    pub(super) fn pyramid_trace(
        &mut self,
        channel: usize,
        x0: f64,
        x1: f64,
        y0: f64,
        y1: f64,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        start: usize,
        end: usize,
        cols: usize,
    ) -> Result<String, String> {
        let Some((level, b0, b1, count)) = self.pyramid_window(start, end, cols) else {
            return Ok(String::new());
        };
        let kx = width / (x1 - x0);
        let ky = if y1 == y0 { 0.0 } else { height / (y1 - y0) };
        let bottom = top + height;
        let mid_y = r1(top + height / 2.0);
        let py_of = |value: f64| {
            if ky == 0.0 {
                mid_y
            } else {
                r1(bottom - (value - y0) * ky)
            }
        };
        let mut writer = PathWriter::new(count.min(65_536) * 24);
        let bucket_bytes = self.header.bucket_bytes();
        let mut bucket = b0;
        while bucket < b1 {
            let tile = bucket / BUCKET_TILE;
            self.ensure_tile(level, tile)?;
            let tile_first = tile * BUCKET_TILE;
            let tile_last = (tile_first + BUCKET_TILE).min(b1);
            let from = (bucket - tile_first) * bucket_bytes;
            let to = (tile_last - tile_first) * bucket_bytes;
            let Some(buf) = self.tile_cache.find(&(level, tile)) else {
                bucket = tile_last;
                continue;
            };
            for record in buf[from..to].chunks_exact(bucket_bytes) {
                let time = get_f64(record, 0);
                let at = 8 + channel * 16;
                let first = get_f32(record, at);
                let min = get_f32(record, at + 4);
                let max = get_f32(record, at + 8);
                let last = get_f32(record, at + 12);
                if !time.is_finite() || !min.is_finite() || !max.is_finite() {
                    writer.gap();
                    continue;
                }
                let px = r1(left + (time - x0) * kx);
                let yf = py_of(f64::from(if first.is_nan() { min } else { first }));
                let yl = py_of(f64::from(min));
                let yh = py_of(f64::from(max));
                let ye = py_of(f64::from(if last.is_nan() { max } else { last }));
                writer.point(px, yf);
                if yl != yh {
                    if yf != yl {
                        writer.vline(yl);
                    }
                    writer.vline(yh);
                    if ye != yh {
                        writer.vline(ye);
                    }
                } else if ye != yf {
                    writer.vline(ye);
                }
            }
            bucket = tile_last;
        }
        Ok(writer.finish())
    }
}
