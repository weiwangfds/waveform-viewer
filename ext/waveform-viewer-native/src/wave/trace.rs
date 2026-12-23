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
    fn cubic(&mut self, cx1: f64, cy1: f64, cx2: f64, cy2: f64, x: f64, y: f64) {
        self.d.push(b'C');
        push_num(&mut self.d, cx1);
        self.d.push(b' ');
        push_num(&mut self.d, cy1);
        self.d.push(b' ');
        push_num(&mut self.d, cx2);
        self.d.push(b' ');
        push_num(&mut self.d, cy2);
        self.d.push(b' ');
        push_num(&mut self.d, x);
        self.d.push(b' ');
        push_num(&mut self.d, y);
        self.open = true;
    }

    #[inline]
    fn gap(&mut self) {
        self.open = false;
    }

    fn finish(self) -> String {
        // Only ASCII commands/digits and UTF-8 `write!` output are appended;
        // validate safely and fall back losslessly rather than panicking.
        match String::from_utf8(self.d) {
            Ok(text) => text,
            Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
        }
    }
}

#[derive(Clone, Copy)]
struct TraceColumn {
    px: f64,
    first: f64,
    min: f64,
    max: f64,
    last: f64,
}

/// Shape-preserving monotone cubic Hermite interpolation (Fritsch-Carlson).
/// Every original point stays on the curve and local extrema never overshoot.
fn write_smooth_point_run(writer: &mut PathWriter, points: &[(f64, f64)]) -> bool {
    let n = points.len();
    if n < 3 {
        return false;
    }
    let mut dx = Vec::with_capacity(n - 1);
    let mut slopes = Vec::with_capacity(n - 1);
    for i in 0..n - 1 {
        let h = points[i + 1].0 - points[i].0;
        if !(h > 0.0) {
            return false;
        }
        dx.push(h);
        slopes.push((points[i + 1].1 - points[i].1) / h);
    }
    let mut tangents = vec![0.0; n];
    tangents[0] = slopes[0];
    tangents[n - 1] = slopes[n - 2];
    for i in 1..n - 1 {
        let d0 = slopes[i - 1];
        let d1 = slopes[i];
        if d0 * d1 <= 0.0 {
            tangents[i] = 0.0;
        } else {
            let h0 = dx[i - 1];
            let h1 = dx[i];
            let w1 = 2.0 * h1 + h0;
            let w2 = h1 + 2.0 * h0;
            tangents[i] = (w1 + w2) / (w1 / d0 + w2 / d1);
        }
    }
    for i in 0..n - 1 {
        let d = slopes[i];
        if d == 0.0 {
            tangents[i] = 0.0;
            tangents[i + 1] = 0.0;
            continue;
        }
        let mut alpha = tangents[i] / d;
        let mut beta = tangents[i + 1] / d;
        if alpha < 0.0 {
            tangents[i] = 0.0;
            alpha = 0.0;
        }
        if beta < 0.0 {
            tangents[i + 1] = 0.0;
            beta = 0.0;
        }
        let magnitude = alpha * alpha + beta * beta;
        if magnitude > 9.0 {
            let scale = 3.0 / magnitude.sqrt();
            tangents[i] *= scale;
            tangents[i + 1] *= scale;
        }
    }
    writer.point(points[0].0, points[0].1);
    for i in 0..n - 1 {
        let (x0, y0) = points[i];
        let (x1, y1) = points[i + 1];
        let h = dx[i];
        let c1x = x0 + h / 3.0;
        let c1y = y0 + tangents[i] * h / 3.0;
        let c2x = x1 - h / 3.0;
        let c2y = y1 - tangents[i + 1] * h / 3.0;
        writer.cubic(c1x, c1y, c2x, c2y, x1, y1);
    }
    true
}

fn write_column_runs(
    writer: &mut PathWriter,
    runs: &[Vec<TraceColumn>],
    py_of: &impl Fn(f64) -> f64,
) {
    for run in runs {
        if run.is_empty() {
            continue;
        }
        writer.gap();
        for column in run {
            let yf = py_of(column.first);
            let yl = py_of(column.min);
            let yh = py_of(column.max);
            let ye = py_of(column.last);
            writer.point(column.px, yf);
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
    }
}

fn write_point_runs(writer: &mut PathWriter, runs: &[Vec<(f64, f64)>]) {
    for run in runs {
        if run.is_empty() {
            continue;
        }
        writer.gap();
        for &(px, py) in run {
            writer.point(px, py);
        }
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
        smooth: bool,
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
        let mut runs: Vec<Vec<(f64, f64)>> = Vec::new();
        let mut run: Vec<(f64, f64)> = Vec::new();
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
                        if !run.is_empty() {
                            runs.push(std::mem::take(&mut run));
                        }
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    run.push((px, py_of(value)));
                }
            } else {
                let times = self.time_values(ci, local_start, local_start + count)?;
                let values = self.channel_values(ci, channel, local_start, local_start + count)?;
                for i in 0..count {
                    let time = times.get(i).copied().unwrap_or(f64::NAN);
                    let value = values.get(i).copied().map(f64::from).unwrap_or(f64::NAN);
                    if !time.is_finite() || !value.is_finite() {
                        if !run.is_empty() {
                            runs.push(std::mem::take(&mut run));
                        }
                        continue;
                    }
                    let px = r1(left + (time - x0) * kx);
                    run.push((px, py_of(value)));
                }
            }
            pos = stop;
        }
        if !run.is_empty() {
            runs.push(run);
        }
        let mut writer = PathWriter::new((end - start).min(65_536) * 24);
        if smooth {
            for run in &runs {
                if run.is_empty() {
                    continue;
                }
                writer.gap();
                if !write_smooth_point_run(&mut writer, run) {
                    for &(px, py) in run {
                        writer.point(px, py);
                    }
                }
            }
        } else {
            write_point_runs(&mut writer, &runs);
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
        let mut runs: Vec<Vec<TraceColumn>> = Vec::new();
        let mut run: Vec<TraceColumn> = Vec::new();
        let chunk_rows = self.header.chunk_rows as usize;
        let inv_cols = cols as f64 / (x1 - x0);
        let px_of = |col: usize| left + ((col as f64 + 0.5) / cols as f64) * width;
        let mut current_col: Option<usize> = None;
        let mut first = 0.0f64;
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        let mut last = 0.0f64;
        macro_rules! finish_run {
            () => {
                if !run.is_empty() {
                    runs.push(std::mem::take(&mut run));
                }
            };
        }
        macro_rules! feed_sample {
            ($time:expr, $value:expr) => {{
                let time = $time;
                let value = $value;
                if !time.is_finite() || !value.is_finite() {
                    if let Some(active) = current_col.take() {
                        run.push(TraceColumn {
                            px: px_of(active),
                            first,
                            min,
                            max,
                            last,
                        });
                    }
                    finish_run!();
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
                            run.push(TraceColumn {
                                px: px_of(active),
                                first,
                                min,
                                max,
                                last,
                            });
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
        if let Some(active) = current_col {
            run.push(TraceColumn {
                px: px_of(active),
                first,
                min,
                max,
                last,
            });
        }
        finish_run!();
        let mut writer = PathWriter::new(cols.min(65_536) * 24);
        write_column_runs(&mut writer, &runs, &py_of);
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
        let mut runs: Vec<Vec<TraceColumn>> = Vec::new();
        let mut run: Vec<TraceColumn> = Vec::new();
        let inv_cols = cols as f64 / (x1 - x0);
        let px_of = |col: usize| left + ((col as f64 + 0.5) / cols as f64) * width;
        let mut current_col: Option<usize> = None;
        let mut col_first = 0.0f64;
        let mut col_min = f64::INFINITY;
        let mut col_max = f64::NEG_INFINITY;
        let mut col_last = 0.0f64;
        macro_rules! finish_run {
            () => {
                if !run.is_empty() {
                    runs.push(std::mem::take(&mut run));
                }
            };
        }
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
                        run.push(TraceColumn {
                            px: px_of(active),
                            first: col_first,
                            min: col_min,
                            max: col_max,
                            last: col_last,
                        });
                    }
                    finish_run!();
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
                        run.push(TraceColumn {
                            px: px_of(active),
                            first: col_first,
                            min: col_min,
                            max: col_max,
                            last: col_last,
                        });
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
            run.push(TraceColumn {
                px: px_of(active),
                first: col_first,
                min: col_min,
                max: col_max,
                last: col_last,
            });
        }
        finish_run!();
        let mut writer = PathWriter::new(cols.min(65_536) * 24);
        write_column_runs(&mut writer, &runs, &py_of);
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
        let mut runs: Vec<Vec<TraceColumn>> = Vec::new();
        let mut run: Vec<TraceColumn> = Vec::new();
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
                    if !run.is_empty() {
                        runs.push(std::mem::take(&mut run));
                    }
                    continue;
                }
                let px = r1(left + (time - x0) * kx);
                run.push(TraceColumn {
                    px,
                    first: f64::from(if first.is_nan() { min } else { first }),
                    min: f64::from(min),
                    max: f64::from(max),
                    last: f64::from(if last.is_nan() { max } else { last }),
                });
            }
            bucket = tile_last;
        }
        if !run.is_empty() {
            runs.push(run);
        }
        let mut writer = PathWriter::new(count.min(65_536) * 24);
        write_column_runs(&mut writer, &runs, &py_of);
        Ok(writer.finish())
    }
}
