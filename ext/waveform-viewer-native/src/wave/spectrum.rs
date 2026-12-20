//! Offline one-sided FFT spectrum over chunked `.wfm` ranges.
//!
//! Window functions, amplitude normalization and harmonic/THD extraction follow
//! `hantek-oscilloscope`'s `h6022-dsp/src/spectrum.rs` (Apache-2.0), adapted to
//! read arbitrary ranges from disk and average up to 16 segments for long spans.

use std::f64::consts::PI;

use rustfft::FftPlanner;
use rustfft::num_complex::Complex;

use super::WaveFile;

const MAX_FFT_POINTS: usize = 65_536;
const MAX_SEGMENTS: usize = 16;
const HARMONICS: usize = 5;

/// Window cosine-series coefficients `a0..` where
/// `w(i) = a0 - a1 cos(θ) + a2 cos(2θ) - ...`.
const RECTANGULAR: &[f64] = &[1.0];
const HANN: &[f64] = &[0.5, 0.5];
const HAMMING: &[f64] = &[0.54, 0.46];
const BLACKMAN_HARRIS: &[f64] = &[0.35875, 0.48829, 0.14128, 0.01168];
const FLAT_TOP: &[f64] = &[
    0.21557895, 0.41663158, 0.277263158, 0.083578947, 0.006947368,
];

fn window_coefficients(window: u8, n: usize) -> Vec<f64> {
    let coeffs = match window {
        0 => RECTANGULAR,
        1 => HANN,
        2 => HAMMING,
        3 => BLACKMAN_HARRIS,
        _ => FLAT_TOP,
    };
    (0..n)
        .map(|i| {
            let theta = 2.0 * PI * i as f64 / n as f64;
            coeffs
                .iter()
                .enumerate()
                .map(|(k, &ak)| {
                    let sign = if k % 2 == 0 { 1.0 } else { -1.0 };
                    sign * ak * (k as f64 * theta).cos()
                })
                .sum()
        })
        .collect()
}

pub(super) fn read_samples(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    len: usize,
) -> Result<Vec<f32>, String> {
    let chunk_rows = wave.header.chunk_rows as usize;
    let rows = wave.header.rows as usize;
    if chunk_rows == 0 {
        return Err("波形文件头损坏".to_owned());
    }
    let end = start.saturating_add(len).min(rows);
    let mut out = Vec::with_capacity(len);
    let mut pos = start;
    while pos < end && out.len() < len {
        let ci = pos / chunk_rows;
        let chunk_start = ci * chunk_rows;
        let Some(chunk) = wave.chunks.get(ci).copied() else {
            break;
        };
        let local = pos - chunk_start;
        if local >= chunk.rows as usize {
            break;
        }
        let take = (end - pos)
            .min(chunk.rows as usize - local)
            .min(len - out.len());
        if take == 0 {
            break;
        }
        let vals = wave.channel_values(ci, channel, local, local + take)?;
        let got = vals.len().min(take);
        out.extend_from_slice(&vals[..got]);
        pos += got;
        if got == 0 {
            break;
        }
    }
    out.resize(len, f32::NAN);
    Ok(out)
}

pub(crate) const WARN_NEAR_DC: u8 = 1;
pub(crate) const WARN_NEAR_NYQUIST: u8 = 2;
pub(crate) const WARN_CLIPPED: u8 = 4;
pub(crate) const WARN_SHORT: u8 = 8;

pub(crate) const MAX_PEAKS: usize = 5;

/// Returns `[bin_hz, thd_percent, peak_hz, peak_vpk, peak_count,
/// (peak_hz, peak_vpk) * peak_count, warning_mask, psd_factor, ...vpk_bins]`.
///
/// `vpk_bins` are single-sided peak amplitudes (`Vpk`). For an interior bin,
/// `PSD = amp^2 * psd_factor`; DC and Nyquist (when present) use `2 * psd_factor`.
pub(super) fn compute(
    wave: &mut WaveFile,
    channel: usize,
    start: usize,
    end: usize,
    window: u8,
) -> Result<Vec<f64>, String> {
    let total = end.saturating_sub(start);
    if total < 2 {
        return Ok(Vec::new());
    }
    let step = wave.header.step;
    if !(step > 0.0) || !step.is_finite() {
        return Ok(Vec::new());
    }
    let sample_rate = 1_000_000.0 / step;
    let n_limit = total.min(MAX_FFT_POINTS);
    let n = 1usize << (usize::BITS - 1 - n_limit.leading_zeros());
    if n < 2 {
        return Ok(Vec::new());
    }
    let coefficients = window_coefficients(window, n);
    let coherent_gain = coefficients.iter().sum::<f64>();
    let noise_gain = coefficients.iter().map(|value| value * value).sum::<f64>();
    let gain = if coherent_gain.abs() > 1e-12 {
        coherent_gain
    } else {
        1.0
    };
    let segment_count = if total <= n {
        1
    } else {
        (total / n).min(MAX_SEGMENTS)
    };
    let half = n / 2;
    let mut power = vec![0.0f64; half + 1];
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n);
    let mut processed = 0usize;
    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;
    let mut vmin_count = 0u64;
    let mut vmax_count = 0u64;
    let mut sample_count = 0u64;
    for segment in 0..segment_count {
        let offset = if segment_count > 1 {
            (((total - n) as u64 * segment as u64) / (segment_count - 1) as u64) as usize
        } else {
            (total - n) / 2
        };
        let samples = read_samples(wave, channel, start + offset, n)?;
        let mut sum = 0.0f64;
        let mut count = 0usize;
        for &value in &samples {
            if value.is_finite() {
                let wide = f64::from(value);
                sum += wide;
                count += 1;
                sample_count += 1;
                if wide < vmin {
                    vmin = wide;
                    vmin_count = 1;
                } else if wide == vmin {
                    vmin_count += 1;
                }
                if wide > vmax {
                    vmax = wide;
                    vmax_count = 1;
                } else if wide == vmax {
                    vmax_count += 1;
                }
            }
        }
        if count == 0 {
            continue;
        }
        let mean = sum / count as f64;
        let mut buffer: Vec<Complex<f32>> = samples
            .iter()
            .enumerate()
            .map(|(i, &value)| {
                let centered = if value.is_finite() {
                    (f64::from(value) - mean) * coefficients[i]
                } else {
                    0.0
                };
                Complex::new(centered as f32, 0.0)
            })
            .collect();
        fft.process(&mut buffer);
        for k in 0..=half {
            let magnitude = buffer[k].norm() as f64;
            let amplitude = if k == 0 || k == half {
                magnitude / gain
            } else {
                2.0 * magnitude / gain
            };
            power[k] += amplitude * amplitude;
        }
        processed += 1;
    }
    if processed == 0 {
        return Ok(Vec::new());
    }
    let amp: Vec<f64> = power
        .iter()
        .map(|value| (value / processed as f64).max(0.0).sqrt())
        .collect();
    let bin_hz = sample_rate / n as f64;

    let mut warnings = 0u8;
    if total < 16 {
        warnings |= WARN_SHORT;
    }
    if sample_count > 0 && vmax > vmin {
        let repeated = (vmax_count as f64 / sample_count as f64)
            .max(vmin_count as f64 / sample_count as f64);
        if repeated > 0.05 {
            warnings |= WARN_CLIPPED;
        }
    }

    let mut peak_bin = 0usize;
    let mut peak_value = 0.0f64;
    for (k, &value) in amp.iter().enumerate().skip(1) {
        if value > peak_value {
            peak_value = value;
            peak_bin = k;
        }
    }
    let mut fundamental_hz = f64::NAN;
    let mut fundamental_vpk = f64::NAN;
    let mut thd_pct = f64::NAN;
    let mut peaks: Vec<(f64, f64)> = Vec::new();
    if peak_bin >= 1 && peak_value > 0.0 {
        let mut offset = 0.0f64;
        if peak_bin + 1 < amp.len() {
            let y0 = amp[peak_bin - 1];
            let y1 = amp[peak_bin];
            let y2 = amp[peak_bin + 1];
            let denominator = y0 - 2.0 * y1 + y2;
            if denominator.abs() > f64::EPSILON {
                offset = (0.5 * (y0 - y2) / denominator).clamp(-0.5, 0.5);
            }
        }
        fundamental_hz = (peak_bin as f64 + offset) * bin_hz;
        fundamental_vpk = amp[peak_bin];
        let mut harmonic_power = 0.0f64;
        let mut found_harmonic = false;
        for harmonic in 2..=HARMONICS {
            let target = (peak_bin as f64 * harmonic as f64).round() as usize;
            if target > half {
                break;
            }
            let from = target.saturating_sub(2).max(1);
            let to = (target + 2).min(half);
            let mut best = 0.0f64;
            for &value in &amp[from..=to] {
                if value > best {
                    best = value;
                }
            }
            if best > 0.0 {
                harmonic_power += best * best;
                found_harmonic = true;
            }
        }
        thd_pct = if found_harmonic {
            harmonic_power.sqrt() / peak_value * 100.0
        } else {
            0.0
        };
        if peak_bin < 3 {
            warnings |= WARN_NEAR_DC;
        }
        if peak_bin as f64 > n as f64 * 0.4 {
            warnings |= WARN_NEAR_NYQUIST;
        }
        if vmax > vmin {
            let max_amp = amp[1..].iter().copied().fold(0.0f64, f64::max);
            let floor = (max_amp * 0.01).max(1e-12);
            let mut candidates: Vec<usize> = Vec::new();
            for k in 1..amp.len() {
                let value = amp[k];
                if value <= floor {
                    continue;
                }
                let left_ok = k > 0 && value > amp[k - 1];
                let right_ok = k + 1 >= amp.len() || value >= amp[k + 1];
                if left_ok && right_ok {
                    candidates.push(k);
                }
            }
            if amp.len() >= 2 {
                let last = amp.len() - 1;
                if amp[last] > amp[last - 1] && amp[last] > floor && !candidates.contains(&last) {
                    candidates.push(last);
                }
            }
            candidates.sort_by(|a, b| amp[*b].total_cmp(&amp[*a]));
            for k in candidates.into_iter().take(MAX_PEAKS) {
                peaks.push((k as f64 * bin_hz, amp[k]));
            }
        }
    }

    let psd_factor = if sample_rate > 0.0 && noise_gain > 0.0 {
        (coherent_gain * coherent_gain) / (2.0 * sample_rate * noise_gain)
    } else {
        f64::NAN
    };
    let mut out = Vec::with_capacity(7 + peaks.len() * 2 + amp.len());
    out.push(bin_hz);
    out.push(thd_pct);
    out.push(fundamental_hz);
    out.push(fundamental_vpk);
    out.push(peaks.len() as f64);
    for (hz, vpk) in &peaks {
        out.push(*hz);
        out.push(*vpk);
    }
    out.push(f64::from(warnings));
    out.push(psd_factor);
    out.extend_from_slice(&amp);
    Ok(out)
}
