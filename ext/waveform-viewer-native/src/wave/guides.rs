//! Find guide intersections on raw samples, independent of display decimation.
use super::WaveFile;

struct Search {
    channel: usize,
    level: f64,
    time: f64,
    left: f64,
    right: f64,
    best: Option<f64>,
}

impl Search {
    // Inclusive sample bounds. The shared endpoint keeps crossings on block
    // boundaries. Visit the nearer half first and discard the other when possible.
    fn visit(
        &mut self,
        wave: &mut WaveFile,
        lo: usize,
        hi: usize,
        reverse: bool,
    ) -> Result<(), String> {
        if lo >= hi {
            return Ok(());
        }
        if hi - lo > 64 {
            if self.channel < wave.header.channels {
                let (min, max) = wave.minmax_index_range(self.channel, lo, hi + 1)?;
                if self.level < min || self.level > max {
                    return Ok(());
                }
            }
            let mid = lo + (hi - lo) / 2;
            let (first, second) = if reverse {
                ((mid, hi), (lo, mid))
            } else {
                ((lo, mid), (mid, hi))
            };
            self.visit(wave, first.0, first.1, reverse)?;
            if let Some(best) = self.best {
                let boundary = wave.time_at(mid)?;
                if boundary.is_finite() && (boundary - self.time).abs() >= (best - self.time).abs()
                {
                    return Ok(());
                }
            }
            return self.visit(wave, second.0, second.1, reverse);
        }

        let mut a = wave.value_at(self.channel, lo)?;
        for i in lo + 1..=hi {
            let b = wave.value_at(self.channel, i)?;
            let prev = a;
            a = b;
            if !prev.is_finite()
                || !b.is_finite()
                || self.level < prev.min(b)
                || self.level > prev.max(b)
            {
                continue;
            }
            let x = wave.time_at(i - 1)?;
            let y = wave.time_at(i)?;
            if !x.is_finite() || !y.is_finite() || y < x {
                continue;
            }
            let hit = if prev == b {
                self.time.clamp(x, y)
            } else {
                x + (y - x) * ((self.level - prev) / (b - prev))
            };
            if hit >= self.left
                && hit <= self.right
                && self
                    .best
                    .is_none_or(|best| (hit - self.time).abs() < (best - self.time).abs())
            {
                self.best = Some(hit);
            }
        }
        Ok(())
    }
}

impl WaveFile {
    /// Targets are [channel, voltage] pairs. Return [time, target index],
    /// using -1 for a sample snap. Time stamps need not be uniformly spaced.
    pub fn snap_sync(
        &mut self,
        time: f64,
        left: f64,
        right: f64,
        targets: &[f64],
    ) -> Result<Vec<f64>, String> {
        let Some(index) = self.nearest_index(time) else {
            return Ok(Vec::new());
        };
        let sample = self.time_at(index)?;
        let mut result = vec![sample, -1.0];
        if targets.is_empty() || !(left <= time && time <= right) {
            return Ok(result);
        }
        let last = self.header.rows as usize - 1;
        let start = self.bound_index(left, false)?.saturating_sub(1);
        let end = self.bound_index(right, true)?.min(last);
        let pivot = self.bound_index(time, false)?.min(last);
        let mut distance = f64::INFINITY;
        for (i, pair) in targets.chunks_exact(2).enumerate() {
            let channel = pair[0] as usize;
            if pair[0] != channel as f64 || !self.valid_channel(channel) || !pair[1].is_finite() {
                continue;
            }
            let mut search = Search {
                channel,
                level: pair[1],
                time,
                left,
                right,
                best: None,
            };
            // Check the straddling segment separately so each subtree lies
            // entirely on one side of the requested time.
            let before = pivot.saturating_sub(1);
            search.visit(self, before, pivot, false)?;
            search.visit(self, start, before, true)?;
            search.visit(self, pivot, end, false)?;
            if let Some(hit) = search.best {
                let d = (hit - time).abs();
                if d < distance {
                    distance = d;
                    result = vec![hit, i as f64];
                }
                if d == 0.0 {
                    break;
                }
            }
        }
        Ok(result)
    }
}
