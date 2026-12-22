//! Offline automatic waveform measurements.
//!
//! Metric set and edge/level approach adapted from `hantek-oscilloscope`'s
//! `h6022-dsp/src/measure.rs` (Apache-2.0), reworked to read chunked `.wfm`
//! ranges instead of an in-memory sample buffer.

use super::{STATS_SAMPLE_LIMIT, STATS_WINDOW_SAMPLES, STATS_WINDOWS, WaveFile};

/// Number of `f64` values returned per channel by [`WaveFile::stats`].
pub(crate) const MEASURE_FIELDS: usize = 20;

/// Field indices in the flat `stats` result, per channel.
pub(crate) const VMIN: usize = 0;
pub(crate) const VMAX: usize = 1;
pub(crate) const VPP: usize = 2;
pub(crate) const VMEAN: usize = 3;
pub(crate) const VRMS: usize = 4;
pub(crate) const FREQUENCY_HZ: usize = 5;
pub(crate) const DUTY_PCT: usize = 6;
pub(crate) const AC_RMS: usize = 7;
pub(crate) const VTOP: usize = 8;
pub(crate) const VBASE: usize = 9;
pub(crate) const VAMP: usize = 10;
pub(crate) const PERIOD_US: usize = 11;
pub(crate) const RISE_TIME_US: usize = 12;
pub(crate) const FALL_TIME_US: usize = 13;
pub(crate) const PULSE_WIDTH_POS_US: usize = 14;
pub(crate) const PULSE_WIDTH_NEG_US: usize = 15;
pub(crate) const OVERSHOOT_PCT: usize = 16;
pub(crate) const PRESHOOT_PCT: usize = 17;
pub(crate) const RISING_EDGES: usize = 18;
pub(crate) const FALLING_EDGES: usize = 19;

const BINS: usize = 256;
const MIN_SIGNAL_STEPS: f32 = 4.0;

struct Segment {
    times: Vec<f64>,
    values: Vec<f32>,
}

fn collect_segment(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<Segment, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let capacity = end.saturating_sub(start);
    let mut times = Vec::with_capacity(capacity);
    let mut values = Vec::with_capacity(capacity);
    let mut pos = start;
    while pos < end {
        let ci = pos / chunk_rows;
        let chunk_start = ci * chunk_rows;
        let Some(chunk) = wave.chunks.get(ci).copied() else {
            break;
        };
        let stop = end.min(chunk_start + chunk.rows as usize);
        if stop <= pos {
            break;
        }
        let local_start = pos - chunk_start;
        let local_end = stop - chunk_start;
        let vals = wave.channel_values(ci, channel, local_start, local_end)?;
        let tms = wave.time_values(ci, local_start, local_end)?;
        let count = vals.len().min(tms.len());
        values.extend_from_slice(&vals[..count]);
        times.extend_from_slice(&tms[..count]);
        if count == 0 {
            break;
        }
        pos = chunk_start + local_start + count;
    }
    Ok(Segment { times, values })
}

fn collect_segments(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
) -> Result<Vec<Segment>, String> {
    let total = end.saturating_sub(start);
    if total == 0 {
        return Ok(Vec::new());
    }
    if total <= STATS_SAMPLE_LIMIT {
        return Ok(vec![collect_segment(wave, channel, start, end)?]);
    }
    let window_len = STATS_WINDOW_SAMPLES.min(total);
    let slots = STATS_WINDOWS.max(1);
    let denom = (slots - 1).max(1) as u64;
    let mut segments = Vec::with_capacity(slots);
    for w in 0..slots {
        let offset = (((total - window_len) as u64 * w as u64) / denom) as usize;
        let win_start = start + offset;
        let win_end = (win_start + window_len).min(end);
        if win_end > win_start {
            segments.push(collect_segment(wave, channel, win_start, win_end)?);
        }
    }
    Ok(segments)
}

/// Minimum positive difference between distinct sample values. Ideal
/// two-level signals return zero, while quantized noise has a visible step.
fn quantum(mut values: Vec<f32>) -> f32 {
    if values.len() < 3 {
        return 0.0;
    }
    values.sort_unstable_by(f32::total_cmp);
    values.dedup_by(|a, b| *a == *b);
    if values.len() < 3 {
        return 0.0;
    }
    values
        .windows(2)
        .map(|pair| pair[1] - pair[0])
        .filter(|delta| *delta > 0.0)
        .fold(f32::INFINITY, f32::min)
        .min(f32::MAX)
}

#[inline]
pub(super) fn crossing_time(t0: f64, v0: f32, t1: f64, v1: f32, threshold: f32) -> f64 {
    if !(t1 > t0) {
        return t0;
    }
    let delta = f64::from(v1) - f64::from(v0);
    let fraction = if delta.abs() > 1e-12 {
        ((f64::from(threshold) - f64::from(v0)) / delta).clamp(0.0, 1.0)
    } else {
        0.0
    };
    t0 + (t1 - t0) * fraction
}

pub(super) const DETAIL_FIELDS: usize = MEASURE_FIELDS + 2 + 5 * 7 + 2;

#[derive(Clone, Copy)]
pub(super) struct Settings {
    pub exact: bool,
    absolute: bool,
    levels: [f32; 4],
}

impl Settings {
    pub fn parse(options: &[f64]) -> Result<Self, String> {
        let [exact, absolute, low, mid, high, hyst] = *options else {
            return Err("Invalid measurement settings".into());
        };
        if !options.iter().all(|x| (*x as f32).is_finite())
            || !(low < mid && mid < high)
            || hyst < 0.0
            || hyst > (mid - low).min(high - mid)
            || (absolute == 0.0 && (low < 0.0 || high > 100.0))
        {
            return Err("Invalid measurement thresholds".into());
        }
        Ok(Self {
            exact: exact != 0.0,
            absolute: absolute != 0.0,
            levels: [low as f32, mid as f32, high as f32, hyst as f32],
        })
    }

    fn thresholds(self, base: f32, amp: f32) -> [f32; 4] {
        if self.absolute {
            return self.levels;
        }
        let [lo, mid, hi, h] = self.levels.map(|p| amp * (p / 100.0));
        [base + lo, base + mid, base + hi, h]
    }
}

pub(super) fn measure_channel(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    options: Settings,
) -> Result<[f64; DETAIL_FIELDS], String> {
    let mut out = [f64::NAN; DETAIL_FIELDS];
    if end <= start {
        return Ok(out);
    }
    // Small ranges and previews are read once. Full-resolution scans use
    // three bounded passes: extrema, level histogram, and timed crossings.
    let stream = options.exact && end - start > STATS_SAMPLE_LIMIT;
    let cached = if stream {
        Vec::new()
    } else {
        collect_segments(wave, channel, start, end)?
    };
    let mut visit = |consume: &mut dyn FnMut(&Segment, bool)| -> Result<(), String> {
        if stream {
            for pos in (start..end).step_by(super::CHUNK_ROWS) {
                let stop = (pos + super::CHUNK_ROWS).min(end);
                let block = collect_segment(wave, channel, pos, stop)?;
                if block.values.len() != stop - pos {
                    return Err("Incomplete measurement block".into());
                }
                consume(&block, false);
            }
        } else {
            for segment in &cached {
                consume(segment, true);
            }
        }
        Ok(())
    };
    let mut min = f32::INFINITY;
    let mut max = f32::NEG_INFINITY;
    let mut count = 0u64;
    let mut mean = 0.0;
    let mut m2 = 0.0;
    let mut quantum_sample = Vec::new();
    visit(&mut |segment, _| {
        for &v in &segment.values {
            if !v.is_finite() {
                continue;
            }
            min = min.min(v);
            max = max.max(v);
            count += 1;
            let diff = f64::from(v) - mean;
            mean += diff / count as f64;
            m2 += diff * (f64::from(v) - mean);
            // Bounded estimate used only for automatic quantization rejection.
            if quantum_sample.len() < STATS_SAMPLE_LIMIT {
                quantum_sample.push(v);
            }
        }
    })?;
    if count == 0 {
        return Ok(out);
    }
    let span = max - min;
    let mut counts = [0u64; BINS];
    let mut sums = [0.0; BINS];
    if span > 0.0 {
        visit(&mut |segment, _| {
            for &v in &segment.values {
                if !v.is_finite() {
                    continue;
                }
                let index = ((((v - min) / span) * (BINS - 1) as f32) as usize).min(BINS - 1);
                counts[index] += 1;
                sums[index] += f64::from(v);
            }
        })?;
    }
    let level = |range: std::ops::Range<usize>, fallback| {
        let bin = range.max_by_key(|&i| counts[i]).unwrap();
        if counts[bin] > 0 {
            (sums[bin] / counts[bin] as f64) as f32
        } else {
            fallback
        }
    };
    let top = level(BINS / 2..BINS, max);
    let base = level(0..BINS / 2 + 1, min);
    let amp = top - base;
    out[VMIN] = f64::from(min);
    out[VMAX] = f64::from(max);
    out[VPP] = f64::from(span);
    out[VMEAN] = mean;
    out[AC_RMS] = (m2 / count as f64).max(0.0).sqrt();
    out[VRMS] = out[AC_RMS].hypot(mean);
    out[VTOP] = f64::from(top);
    out[VBASE] = f64::from(base);
    out[VAMP] = f64::from(amp);
    out[RISING_EDGES] = 0.0;
    out[FALLING_EDGES] = 0.0;
    if !options.absolute && (amp <= 0.0 || amp < MIN_SIGNAL_STEPS * quantum(quantum_sample)) {
        return Ok(out);
    }
    if amp > 0.0 {
        out[OVERSHOOT_PCT] = f64::from((max - top) / amp * 100.0);
        out[PRESHOOT_PCT] = f64::from((base - min) / amp * 100.0);
    }
    let levels = options.thresholds(base, amp);
    let mut timing = super::timing::Timing::default();
    visit(&mut |segment, discontinuous| {
        if discontinuous {
            timing.gap();
        }
        for (&time, &v) in segment.times.iter().zip(&segment.values) {
            timing.push(time, v, levels);
        }
    })?;
    timing.gap();
    out[RISING_EDGES] = timing.edges[0] as f64;
    out[FALLING_EDGES] = timing.edges[1] as f64;
    for (i, metric) in [
        PERIOD_US,
        RISE_TIME_US,
        FALL_TIME_US,
        PULSE_WIDTH_POS_US,
        PULSE_WIDTH_NEG_US,
    ]
    .into_iter()
    .enumerate()
    {
        out[metric] = timing.stats[i].average();
        let at = MEASURE_FIELDS + 2 + i * 7;
        out[at..at + 7].copy_from_slice(&timing.stats[i].fields());
    }
    out[FREQUENCY_HZ] = 1_000_000.0 / out[PERIOD_US];
    out[DUTY_PCT] = timing.duty();
    out[DETAIL_FIELDS - 2] = timing.first[0].unwrap_or(f64::NAN);
    out[DETAIL_FIELDS - 1] = timing.first[1].unwrap_or(f64::NAN);
    Ok(out)
}

/// Normalized amplitude histogram over `[start, end)`:
/// `[vmin, vmax, ...fractions]` with `bins` fractions summing to 1.
pub(super) fn histogram_channel(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    bins: usize,
) -> Result<Vec<f64>, String> {
    let bins = bins.clamp(8, 256);
    let segments = collect_segments(wave, channel, start, end)?;
    let mut vmin = f32::INFINITY;
    let mut vmax = f32::NEG_INFINITY;
    let mut total = 0u64;
    for segment in &segments {
        for &value in &segment.values {
            if !value.is_finite() {
                continue;
            }
            if value < vmin {
                vmin = value;
            }
            if value > vmax {
                vmax = value;
            }
            total += 1;
        }
    }
    if total == 0 || !vmin.is_finite() || !vmax.is_finite() {
        let mut out = vec![f64::NAN, f64::NAN];
        out.extend(std::iter::repeat_n(0.0, bins));
        return Ok(out);
    }
    let mut counts = vec![0u64; bins];
    if vmax > vmin {
        let span = vmax - vmin;
        for segment in &segments {
            for &value in &segment.values {
                if !value.is_finite() {
                    continue;
                }
                let bin = (((value - vmin) / span) * (bins - 1) as f32).floor();
                let index = bin.clamp(0.0, (bins - 1) as f32) as usize;
                counts[index] += 1;
            }
        }
    } else {
        counts[0] = total;
    }
    let mut out = Vec::with_capacity(2 + bins);
    out.push(f64::from(vmin));
    out.push(f64::from(vmax));
    for count in counts {
        out.push(count as f64 / total as f64);
    }
    Ok(out)
}
