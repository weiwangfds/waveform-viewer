//! Offline oscilloscope-style trigger search over chunked `.wfm` ranges.

use super::WaveFile;
use super::measure;

const MAX_TRIGGERS: usize = 500;

const CONDITION_FIELDS: usize = 10;
const LEGACY_CONDITION_FIELDS: usize = 6;

#[derive(Clone, Copy, Debug)]
struct SimpleCondition {
    channel: usize,
    mode: u8,
    op1: u8,
    value1: f32,
    tolerance1: f32,
    op2: u8,
    value2: f32,
    tolerance2: f32,
}

#[derive(Clone, Copy, Debug)]
enum AdvancedKind {
    PulseWidth {
        threshold: f32,
        width: f64,
        comparator: u8,
        low_polarity: bool,
    },
    Glitch {
        threshold: f32,
        width: f64,
        low_polarity: bool,
    },
    Runt {
        low: f32,
        high: f32,
        negative: bool,
    },
    Dropout {
        threshold: f32,
        timeout: f64,
    },
    Window {
        low: f32,
        high: f32,
        outside: bool,
    },
    SlewRate {
        low: f32,
        high: f32,
        limit: f64,
        comparator: u8,
        falling: bool,
    },
}

#[derive(Clone, Copy, Debug)]
struct AdvancedCondition {
    channel: usize,
    kind: AdvancedKind,
}

#[derive(Clone, Copy, Debug)]
enum ParsedCondition {
    Simple(SimpleCondition),
    Advanced(AdvancedCondition),
}

fn tolerance(value: f32) -> f32 {
    1e-3 * value.abs().max(1.0)
}

fn duration_tolerance(value: f64) -> f64 {
    1e-3 * value.abs().max(1e-6)
}

fn clause_matches(op: u8, value: f32, tol: f32, sample: f32) -> bool {
    if !sample.is_finite() {
        return false;
    }
    match op {
        0 => sample > value,
        1 => sample < value,
        2 => (sample - value).abs() <= tol,
        _ => false,
    }
}

fn compare_value(op: u8, value: f64, reference: f64, tol: f64) -> bool {
    if !value.is_finite() || !reference.is_finite() {
        return false;
    }
    match op {
        0 => value > reference,
        1 => value < reference,
        2 => (value - reference).abs() <= tol,
        _ => false,
    }
}

fn condition_matches(condition: &SimpleCondition, previous: Option<f32>, current: f32) -> bool {
    if !current.is_finite() {
        return false;
    }
    match condition.mode {
        0 => clause_matches(
            condition.op1,
            condition.value1,
            condition.tolerance1,
            current,
        ),
        1 => previous.is_some_and(|prior| {
            clause_matches(condition.op1, condition.value1, condition.tolerance1, prior)
                && clause_matches(
                    condition.op2,
                    condition.value2,
                    condition.tolerance2,
                    current,
                )
        }),
        _ => false,
    }
}

fn single_trigger_time(
    condition: &SimpleCondition,
    previous: Option<(f64, f32)>,
    current: f32,
    time: f64,
) -> f64 {
    let (op, value) = if condition.mode == 1 {
        (condition.op2, condition.value2)
    } else {
        (condition.op1, condition.value1)
    };
    if op == 2 {
        return time;
    }
    if let Some((previous_time, prior)) = previous {
        if prior.is_finite()
            && current.is_finite()
            && ((prior <= value && current > value) || (prior >= value && current < value))
        {
            return measure::crossing_time(previous_time, prior, time, current, value);
        }
    }
    time
}

fn parse_condition(record: &[f64]) -> Option<ParsedCondition> {
    if !record.iter().all(|value| value.is_finite()) {
        return None;
    }
    let channel = record[0] as usize;
    let mode = if record[1].is_finite() {
        record[1].round().clamp(0.0, 7.0) as u8
    } else {
        0
    };
    let op1 = record[2].round().clamp(0.0, 2.0) as u8;
    let value1 = record[3] as f32;
    let op2 = record[4].round().clamp(0.0, 2.0) as u8;
    let value2 = record[5] as f32;
    let aux1 = record.get(6).copied().unwrap_or(0.0);
    match mode {
        0 | 1 => Some(ParsedCondition::Simple(SimpleCondition {
            channel,
            mode,
            op1,
            value1,
            tolerance1: tolerance(value1),
            op2,
            value2,
            tolerance2: tolerance(value2),
        })),
        2 => Some(ParsedCondition::Advanced(AdvancedCondition {
            channel,
            kind: AdvancedKind::PulseWidth {
                threshold: value1,
                width: value2.abs() as f64,
                comparator: op1,
                low_polarity: op2 == 1,
            },
        })),
        3 => Some(ParsedCondition::Advanced(AdvancedCondition {
            channel,
            kind: AdvancedKind::Glitch {
                threshold: value1,
                width: value2.abs() as f64,
                low_polarity: op2 == 1,
            },
        })),
        4 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            if !(high > low) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Runt {
                    low,
                    high,
                    negative: op2 == 1,
                },
            }))
        }
        5 => {
            let timeout = value2.abs() as f64;
            if !(timeout > 0.0) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Dropout {
                    threshold: value1,
                    timeout,
                },
            }))
        }
        6 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::Window {
                    low,
                    high,
                    outside: op2 == 1,
                },
            }))
        }
        7 => {
            let low = value1.min(value2);
            let high = value1.max(value2);
            if !(high > low) {
                return None;
            }
            Some(ParsedCondition::Advanced(AdvancedCondition {
                channel,
                kind: AdvancedKind::SlewRate {
                    low,
                    high,
                    limit: aux1.abs(),
                    comparator: op1,
                    falling: op2 == 1,
                },
            }))
        }
        _ => None,
    }
}

/// Search `[start, end)` for samples matching a trigger expression.
///
/// `conditions` is a flat list of records. The extended form has 10 values:
/// `[channel, mode, op1, value1, op2, value2, aux1, aux2, aux3, aux4]`.
/// The legacy 6-value form `[channel, mode, op1, value1, op2, value2]` is
/// also accepted and only uses level/transition modes.
///
/// Modes:
/// 0 level (current sample satisfies op1/value1),
/// 1 transition (previous satisfies op1/value1, current satisfies op2/value2),
/// 2 pulse width (threshold value1, width µs value2, polarity op2: 0 high / 1 low),
/// 3 glitch (narrower than value2 µs, threshold value1, polarity op2),
/// 4 runt (low value1, high value2, polarity op2: 0 positive / 1 negative),
/// 5 dropout (threshold value1, timeout µs value2),
/// 6 window (low value1, high value2, op2: 0 inside / 1 outside),
/// 7 slew rate (low value1, high value2, limit V/µs aux1, direction op2:
/// 0 rising / 1 falling).
/// `op` is 0 for `>`, 1 for `<`, 2 for `=`.
///
/// `logic` is 0 (all conditions / AND) or 1 (any condition / OR).
/// Returns `[truncated, time_us, time_us, ...]`.
pub(super) fn trigger_search(
    wave: &mut WaveFile,
    conditions_raw: &[f64],
    logic: u8,
    start: usize,
    end: usize,
) -> Result<Vec<f64>, String> {
    let mut out = trigger_page(wave, conditions_raw, logic, start, end, 0)?;
    out[0] = if out[0] > MAX_TRIGGERS as f64 {
        1.0
    } else {
        0.0
    };
    Ok(out)
}

/// Return the full event count followed by just one page of times. Scan
/// every original point, carrying detector state across disk blocks.
pub(super) fn trigger_page(
    wave: &mut WaveFile,
    conditions_raw: &[f64],
    logic: u8,
    start: usize,
    end: usize,
    page: usize,
) -> Result<Vec<f64>, String> {
    let mut out = vec![0.0];
    if conditions_raw.is_empty() {
        return Ok(out);
    }
    let width = if conditions_raw.len() % CONDITION_FIELDS == 0 {
        CONDITION_FIELDS
    } else if conditions_raw.len() % LEGACY_CONDITION_FIELDS == 0 {
        LEGACY_CONDITION_FIELDS
    } else {
        return Ok(out);
    };
    if end <= start {
        return Ok(out);
    }
    let mut parsed = Vec::with_capacity(conditions_raw.len() / width);
    for record in conditions_raw.chunks_exact(width) {
        let Some(condition) = parse_condition(record) else {
            return Ok(out);
        };
        let channel = match condition {
            ParsedCondition::Simple(simple) => simple.channel,
            ParsedCondition::Advanced(advanced) => advanced.channel,
        };
        if !wave.valid_channel(channel) {
            return Ok(out);
        }
        parsed.push(condition);
    }
    if parsed.is_empty() {
        return Ok(out);
    }

    let offset = page.saturating_mul(MAX_TRIGGERS);
    let mut total = 0usize;
    let mut detectors = vec![Detector::default(); parsed.len()];
    let has_advanced = parsed
        .iter()
        .any(|c| matches!(c, ParsedCondition::Advanced(_)));
    let tolerance = (wave.header.step * 2.0).max(1e-6);
    let mut last_event: Option<f64> = None;
    let mut previous_combined = false;
    let chunk_rows = wave.header.chunk_rows as usize;
    if chunk_rows == 0 {
        return Err("Invalid waveform block".into());
    }
    let mut pos = start;
    while pos < end {
        let ci = pos / chunk_rows;
        let first = pos % chunk_rows;
        let n = (chunk_rows - first).min(end - pos);
        let times = wave.time_values(ci, first, first + n)?;
        let mut channels = Vec::with_capacity(parsed.len());
        for condition in &parsed {
            let channel = match condition {
                ParsedCondition::Simple(c) => c.channel,
                ParsedCondition::Advanced(c) => c.channel,
            };
            let values = wave.channel_values(ci, channel, first, first + n)?;
            if values.len() != n || times.len() != n {
                return Err("Incomplete trigger data".into());
            }
            channels.push(values);
        }
        for (index, time) in times.into_iter().enumerate() {
            let mut all = true;
            let mut any = false;
            let mut first_hit = f64::INFINITY;
            let mut latest_advanced = f64::NEG_INFINITY;
            let mut earliest_advanced = f64::INFINITY;
            let mut advanced_hit = false;
            for ((condition, detector), values) in parsed.iter().zip(&mut detectors).zip(&channels)
            {
                let value = values[index];
                if !value.is_finite() || !time.is_finite() {
                    *detector = Detector::default();
                    all = false;
                    continue;
                }
                let hit = match condition {
                    ParsedCondition::Simple(c) => {
                        let matched = condition_matches(c, detector.prev.map(|p| p.1), value);
                        all &= matched;
                        any |= matched;
                        let event = matched && !detector.active;
                        detector.active = matched;
                        event.then(|| single_trigger_time(c, detector.prev, value, time))
                    }
                    ParsedCondition::Advanced(c) => {
                        let event = detector.advance(c.kind, time, value);
                        if let Some(at) = event {
                            detector.last = Some(at);
                            advanced_hit = true;
                        }
                        if let Some(at) = detector.last {
                            latest_advanced = latest_advanced.max(at);
                            earliest_advanced = earliest_advanced.min(at);
                        } else {
                            all = false;
                        }
                        event
                    }
                };
                if let Some(at) = hit {
                    first_hit = first_hit.min(at);
                }
                detector.prev = Some((time, value));
            }

            let hit = if !has_advanced {
                let combined = if logic == 0 { all } else { any };
                let event = combined && !previous_combined;
                previous_combined = combined;
                event.then_some(if parsed.len() == 1 { first_hit } else { time })
            } else if logic == 0 {
                (advanced_hit && all && latest_advanced - earliest_advanced <= tolerance)
                    .then_some(latest_advanced)
            } else {
                first_hit.is_finite().then_some(first_hit)
            };
            if let Some(at) = hit {
                if has_advanced
                    && logic != 0
                    && parsed.len() > 1
                    && last_event.is_some_and(|t| (at - t).abs() <= tolerance)
                {
                    continue;
                }
                if total >= offset && total - offset < MAX_TRIGGERS {
                    out.push(at);
                }
                total += 1;
                last_event = Some(at);
            }
        }
        pos += n;
    }
    out[0] = total as f64;
    Ok(out)
}

#[derive(Default, Clone)]
struct Detector {
    prev: Option<(f64, f32)>,
    active: bool,
    begin: Option<f64>,
    last: Option<f64>,
}

impl Detector {
    fn advance(&mut self, kind: AdvancedKind, time: f64, value: f32) -> Option<f64> {
        let (prev_time, prior) = self.prev.unwrap_or((time, value));
        let rise = |v| prior <= v && value > v;
        let fall = |v| prior >= v && value < v;
        let at = |v| measure::crossing_time(prev_time, prior, time, value, v);
        match kind {
            AdvancedKind::Glitch {
                threshold,
                width,
                low_polarity,
            } => self.advance(
                AdvancedKind::PulseWidth {
                    threshold,
                    width,
                    comparator: 1,
                    low_polarity,
                },
                time,
                value,
            ),
            AdvancedKind::PulseWidth {
                threshold,
                width,
                comparator,
                low_polarity,
            } => {
                if rise(threshold) || fall(threshold) {
                    let crossing = at(threshold);
                    if rise(threshold) != low_polarity {
                        self.begin = Some(crossing);
                    } else if let Some(begin) = self.begin.take() {
                        if compare_value(
                            comparator,
                            crossing - begin,
                            width,
                            duration_tolerance(width),
                        ) {
                            return Some(crossing);
                        }
                    }
                }
                None
            }
            AdvancedKind::Window { low, high, outside } => {
                let matched = (value >= low && value <= high) != outside;
                let event = matched && !self.active;
                self.active = matched;
                event.then(|| {
                    if self.prev.is_none() {
                        time
                    } else if value < low || prior < low {
                        at(low)
                    } else {
                        at(high)
                    }
                })
            }
            AdvancedKind::Runt {
                low,
                high,
                negative,
            } => {
                let returned = if negative {
                    value >= high
                } else {
                    value <= low
                };
                let event = self.active && returned;
                self.active = value > low
                    && value < high
                    && (self.active
                        || if negative {
                            prior >= high
                        } else {
                            prior <= low
                        });
                event.then(|| at(if negative { high } else { low }))
            }
            AdvancedKind::Dropout { threshold, timeout } => {
                let last = *self.begin.get_or_insert(time);
                let crossed = rise(threshold) || fall(threshold);
                let end = if crossed { at(threshold) } else { time };
                let event = !self.active && end - last > timeout;
                if crossed {
                    self.begin = Some(end);
                    self.active = false;
                } else if event {
                    self.active = true;
                }
                event.then_some(last + timeout)
            }
            AdvancedKind::SlewRate {
                low,
                high,
                limit,
                comparator,
                falling,
            } => {
                let (start, stop) = if falling { (high, low) } else { (low, high) };
                let crosses = |v| if falling { fall(v) } else { rise(v) };
                if crosses(start) {
                    self.begin = Some(at(start));
                }
                if if falling { rise(start) } else { fall(start) } {
                    self.begin = None;
                }
                if crosses(stop) {
                    let dt = at(stop) - self.begin.take()?;
                    let rate = f64::from(high - low) / dt;
                    if dt > 0.0 && compare_value(comparator, rate, limit, duration_tolerance(limit))
                    {
                        return Some(at(stop));
                    }
                }
                None
            }
        }
    }
}
