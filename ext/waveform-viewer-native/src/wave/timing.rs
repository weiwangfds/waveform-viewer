//! Streaming timing statistics. Physical storage blocks share the same
//! detector; missing data and gaps between preview windows reset it.
use super::{freq, measure::crossing_time};

#[derive(Clone, Copy, Default)]
pub(super) struct Summary {
    count: u64,
    mean: f64,
    m2: f64,
    min: f64,
    min_at: f64,
    max: f64,
    max_at: f64,
}

impl Summary {
    fn add(&mut self, at: f64, value: f64) {
        if !value.is_finite() || value <= 0.0 {
            return;
        }
        if self.count == 0 || value < self.min {
            self.min = value;
            self.min_at = at;
        }
        if self.count == 0 || value > self.max {
            self.max = value;
            self.max_at = at;
        }
        self.count += 1;
        let delta = value - self.mean;
        self.mean += delta / self.count as f64;
        self.m2 += delta * (value - self.mean);
    }

    pub fn average(&self) -> f64 {
        if self.count > 0 { self.mean } else { f64::NAN }
    }

    pub fn fields(&self) -> [f64; 7] {
        if self.count == 0 {
            return [f64::NAN; 7];
        }
        [
            self.count as f64,
            self.min,
            self.mean,
            self.max,
            (self.m2.max(0.0) / self.count as f64).sqrt(),
            self.min_at,
            self.max_at,
        ]
    }
}

#[derive(Default)]
struct Cycles {
    starts: Vec<f64>,
    widths: Vec<f64>,
    skip: usize,
    // An interval with a single rising edge can still contain a full
    // falling-to-falling cycle.
    fallback: Option<(f64, f64, f64)>,
    rises: usize,
}

#[derive(Default)]
pub(super) struct Timing {
    pub stats: [Summary; 5], // period, rise, fall, positive width, negative width
    pub edges: [u64; 2],
    pub first: [Option<f64>; 2],
    high: f64,
    total: f64,
    cycles: Cycles,
    previous: Option<(f64, f32)>,
    last: [Option<f64>; 2],
    start: [Option<f64>; 2],
    pending: [Option<f64>; 2],
    armed: [bool; 2],
}

impl Timing {
    fn cycle(&mut self, at: f64, period: f64, high: f64) {
        self.stats[0].add(at, period);
        if high > 0.0 && high < period {
            self.high += high;
            self.total += period;
        }
    }

    // Keep four neighbours on either side for the idle-gap filter.
    fn flush(&mut self, finish: bool) {
        let n = self.cycles.starts.len();
        let end = n.saturating_sub(if finish { 1 } else { 5 });
        for (i, period) in freq::active_periods(&self.cycles.starts) {
            if i >= self.cycles.skip && i < end {
                self.cycle(self.cycles.starts[i], period, self.cycles.widths[i]);
            }
        }
        if finish {
            if self.cycles.rises == 1 {
                if let Some((at, period, high)) = self.cycles.fallback {
                    self.cycle(at, period, high);
                }
            }
            self.cycles.starts.clear();
            self.cycles.widths.clear();
            self.cycles.skip = 0;
            self.cycles.rises = 0;
            self.cycles.fallback = None;
        } else {
            self.cycles.starts.drain(..end - 4);
            self.cycles.widths.drain(..end - 4);
            self.cycles.skip = 4;
        }
    }

    pub fn gap(&mut self) {
        if self.cycles.rises > 0 {
            self.flush(true);
        }
        self.previous = None;
        self.last = [None; 2];
        self.start = [None; 2];
        self.pending = [None; 2];
        self.armed = [false; 2];
    }

    pub fn duty(&self) -> f64 {
        if self.total > 0.0 {
            self.high / self.total * 100.0
        } else {
            f64::NAN
        }
    }

    fn edge(&mut self, direction: usize, time: f64) {
        let other = 1 - direction;
        self.first[direction].get_or_insert(time);
        self.edges[direction] += 1;
        self.pending[other] = None;
        self.start[other] = None;
        self.pending[direction] = self.start[direction].take();
        if let Some(prior) = self.last[other] {
            if self.last[direction].is_none_or(|before| prior > before) {
                self.stats[3 + other].add(prior, time - prior);
                if direction == 1 {
                    if let Some(width) = self.cycles.widths.last_mut() {
                        *width = time - prior;
                    }
                    if let Some(fall) = self.last[1] {
                        self.cycles.fallback = Some((fall, time - fall, time - prior));
                    }
                }
            }
        }
        self.last[direction] = Some(time);
        if direction == 0 {
            self.cycles.rises += 1;
            self.cycles.starts.push(time);
            self.cycles.widths.push(f64::NAN);
            if self.cycles.starts.len() >= 4096 {
                self.flush(false);
            }
        }
    }

    pub fn push(&mut self, time: f64, value: f32, [lo, mid, hi, hyst]: [f32; 4]) {
        if !time.is_finite() || !value.is_finite() {
            self.gap();
            return;
        }
        if let Some((t, v)) = self.previous {
            let crossing = |voltage| crossing_time(t, v, time, value, voltage);
            let up = value > v;
            let dir = usize::from(!up);
            let (begin, end) = if up { (lo, hi) } else { (hi, lo) };
            let crosses = |level| {
                if up {
                    v <= level && value > level
                } else {
                    v >= level && value < level
                }
            };
            if crosses(begin) {
                self.start[dir] = Some(crossing(begin));
            }
            if self.armed[dir] && crosses(mid) {
                self.edge(dir, crossing(mid));
                self.armed = [false; 2];
            }
            if crosses(end) {
                if let Some(start) = self.pending[dir].take() {
                    self.stats[1 + dir].add(start, crossing(end) - start);
                }
            }
        }
        if value <= mid - hyst {
            self.armed[0] = true;
        }
        if value >= mid + hyst {
            self.armed[1] = true;
        }
        self.previous = Some((time, value));
    }
}
