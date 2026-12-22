//! Active-frequency helpers over chunked waveform ranges.

const IDLE_WINDOW: usize = 4;
const IDLE_FACTOR: f64 = 4.0;

fn median(values: &mut [f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    Some(values[values.len() / 2])
}

/// Marks gaps that are much longer than their local active neighbourhood.
///
/// Idle stretches between bursts show up as isolated large gaps. A genuine
/// low-frequency burst has similarly large gaps on both sides, so it is kept.
pub(super) fn idle_gap_flags(gaps: &[f64], factor: f64) -> Vec<bool> {
    let mut flags = vec![false; gaps.len()];
    for index in 0..gaps.len() {
        let gap = gaps[index];
        if !gap.is_finite() || !(gap > 0.0) {
            continue;
        }
        let mut before: Vec<f64> = gaps[index.saturating_sub(IDLE_WINDOW)..index]
            .iter()
            .copied()
            .filter(|value| value.is_finite() && *value > 0.0)
            .collect();
        let mut after: Vec<f64> = gaps[index + 1..(index + 1 + IDLE_WINDOW).min(gaps.len())]
            .iter()
            .copied()
            .filter(|value| value.is_finite() && *value > 0.0)
            .collect();
        let before_median = median(&mut before);
        let after_median = median(&mut after);
        let reference = match (before_median, after_median) {
            (Some(a), Some(b)) => a.max(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => continue,
        };
        if reference > 0.0 && gap > reference * factor {
            flags[index] = true;
        }
    }
    flags
}

/// Index and duration of each complete cycle, excluding idle gaps.
pub(super) fn active_periods(times: &[f64]) -> impl Iterator<Item = (usize, f64)> + use<> {
    let periods: Vec<f64> = times.windows(2).map(|pair| pair[1] - pair[0]).collect();
    let flags = idle_gap_flags(&periods, IDLE_FACTOR);
    periods
        .into_iter()
        .zip(flags)
        .enumerate()
        .filter(|(_, (period, idle))| period.is_finite() && *period > 0.0 && !*idle)
        .map(|(index, (period, _))| (index, period))
}
