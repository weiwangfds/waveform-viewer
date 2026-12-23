//! Keysight/LeCroy HDF5 (`.h5`) waveform exports, read through the pure-Rust
//! `hdf5-pure` crate (chunked, gzip/shuffle-compressed datasets included).
//!
//! Real scope exports come in several shapes: Keysight InfiniiVision stores
//! `Channel N/data` with `horizontal_interval` / `vertical_gain` /
//! `vertical_offset` attributes, Keysight Infiniium stores
//! `Waveforms/Channel N/Channel NData` with `XInc` / `XOrg` / `YInc` / `YOrg`,
//! and hand-rolled files expose bare `time` + channel datasets. One walker
//! covers all of them: every rank-1 numeric dataset becomes a candidate,
//! calibration attributes are matched case-insensitively from the dataset and
//! its parent groups, and a bare `time` dataset supplies the axis when no
//! attributes exist.

use std::collections::HashMap;
use std::path::Path;

use hdf5_pure::{AttrValue, Dataset, Group};

use super::super::format::Header;
use super::super::ingest::WaveWriter;
use super::super::MAX_CHANNELS;

const FORMAT: &str = "HDF5";
/// Row slice size while streaming samples into the `.wfm` writer.
const READ_ROWS: u64 = 32_768;
/// Upper bound on visited objects so pathological files fail fast instead of
/// traversing forever.
const MAX_OBJECTS: usize = 4096;

/// Attribute synonyms per role, matched case-insensitively across the dataset
/// and its parent groups. Keysight InfiniiVision, Keysight Infiniium and
/// hand-rolled exporters each use different names for the same quantity.
const STEP_KEYS: [&str; 5] = [
    "xinc",
    "x_increment",
    "horizontal_interval",
    "sample_interval",
    "timescale",
];
const RATE_KEYS: [&str; 2] = ["samplerate", "sample_rate"];
const START_KEYS: [&str; 5] = ["xorg", "x_origin", "x_start", "horizontal_offset", "t0"];
/// volts = raw * scale + bias.
const SCALE_KEYS: [&str; 4] = ["yinc", "y_increment", "vertical_gain", "y_gain"];
const BIAS_KEYS: [&str; 5] = ["yorg", "y_origin", "y_offset", "vertical_offset", "yoff"];

#[derive(Debug)]
struct Calibration {
    step: f64,
    start: f64,
    scale: f64,
    bias: f64,
}

struct Candidate {
    name: String,
    /// Name of the containing group (used to skip logic channels).
    group: String,
    /// Full dataset path under the root group.
    path: String,
    rows: u64,
    attrs: HashMap<String, AttrValue>,
    dataset: Dataset,
}

impl Candidate {
    /// Derives the sample clock and value calibration from attributes, or
    /// `None` when the dataset carries no timing attribute at all.
    fn calibrate(&self) -> Option<Calibration> {
        let step = attr_f64(&self.attrs, &STEP_KEYS).filter(|v| *v > 0.0 && v.is_finite());
        let step = match step {
            Some(step) => step,
            None => {
                // Sample-rate attributes express the same quantity inverted.
                let rate = attr_f64(&self.attrs, &RATE_KEYS).filter(|v| *v > 0.0 && v.is_finite())?;
                1.0 / rate
            }
        };
        let start = attr_f64(&self.attrs, &START_KEYS).unwrap_or(0.0);
        let scale = attr_f64(&self.attrs, &SCALE_KEYS).unwrap_or(1.0);
        // Keysight's H5 convention scales raw counts as raw*gain - offset
        // (vertical_gain/vertical_offset); plain y-offset style attributes
        // bias directly (volts = raw + yoff). Both reduce to raw*scale+bias.
        let bias = if self
            .attrs
            .keys()
            .any(|k| k.eq_ignore_ascii_case("vertical_offset"))
        {
            -attr_f64(&self.attrs, &BIAS_KEYS).unwrap_or(0.0)
        } else {
            attr_f64(&self.attrs, &BIAS_KEYS).unwrap_or(0.0)
        };
        Some(Calibration {
            step,
            start,
            scale,
            bias,
        })
    }

    /// Histograms and logic digests are not time-domain voltage channels.
    fn is_non_waveform(&self) -> bool {
        if let Some(value) = attr_str(&self.attrs, "waveformtype") {
            if value.to_ascii_lowercase().contains("histogram") {
                return true;
            }
        }
        if let Some(units) = attr_str(&self.attrs, "yunits") {
            if units.eq_ignore_ascii_case("hits") {
                return true;
            }
        }
        let group = self.group.to_ascii_lowercase();
        group.starts_with("digital")
    }
}

fn attr_str(attrs: &HashMap<String, AttrValue>, key: &str) -> Option<String> {
    attrs
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .and_then(|(_, value)| value.as_str().map(str::to_owned))
}

fn attr_f64(attrs: &HashMap<String, AttrValue>, keys: &[&str]) -> Option<f64> {
    for key in keys {
        for (name, value) in attrs {
            if name.eq_ignore_ascii_case(key) {
                if let Some(v) = value.as_f64() {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// Merges `parent` attributes under `child` ones (child wins), keeping each
/// attribute's own spelling so later case-insensitive lookups still work.
fn merge_attrs(
    parent: &HashMap<String, AttrValue>,
    child: &HashMap<String, AttrValue>,
) -> HashMap<String, AttrValue> {
    let mut merged = parent.clone();
    for (name, value) in child {
        merged.insert(name.clone(), value.clone());
    }
    merged
}

/// Recursively collects rank-1 datasets as waveform candidates with the
/// attributes inherited from their parent groups.
fn walk(
    group: &Group,
    path: &str,
    inherited: &HashMap<String, AttrValue>,
    out: &mut Vec<Candidate>,
    visited: &mut usize,
) -> Result<(), String> {
    let group_attrs = group
        .attrs()
        .map_err(|e| format!("{FORMAT} 组属性读取失败（{path}）：{e}"))?;
    let merged = merge_attrs(inherited, &group_attrs);
    let group_name = path.rsplit('/').next().unwrap_or("").to_owned();

    for (name, dataset) in group
        .iter_datasets()
        .map_err(|e| format!("{FORMAT} 数据集枚举失败（{path}）：{e}"))?
    {
        *visited += 1;
        if *visited > MAX_OBJECTS {
            return Err(format!("{FORMAT} 文件对象过多（>{MAX_OBJECTS}），拒绝解析"));
        }
        let shape = match dataset.shape() {
            Ok(shape) => shape,
            // Unreadable metadata: skip rather than fail the whole file.
            Err(_) => continue,
        };
        if shape.len() != 1 || shape[0] == 0 {
            continue;
        }
        let attrs = match dataset.attrs() {
            Ok(attrs) => attrs,
            Err(_) => continue,
        };
        out.push(Candidate {
            name: name.clone(),
            group: group_name.clone(),
            path: format!("{path}/{name}"),
            rows: shape[0],
            attrs: merge_attrs(&merged, &attrs),
            dataset,
        });
    }

    for (name, child) in group
        .iter_groups()
        .map_err(|e| format!("{FORMAT} 子组枚举失败（{path}）：{e}"))?
    {
        *visited += 1;
        if *visited > MAX_OBJECTS {
            return Err(format!("{FORMAT} 文件对象过多（>{MAX_OBJECTS}），拒绝解析"));
        }
        let child_path = if path.is_empty() {
            format!("/{name}")
        } else {
            format!("{path}/{name}")
        };
        walk(&child, &child_path, &merged, out, visited)?;
    }
    Ok(())
}

/// Natural sort key so `Channel10` lands after `Channel2`: digit runs compare
/// numerically, text runs lowercased.
fn natural_key(value: &str) -> Vec<(String, u64)> {
    let mut key = Vec::new();
    let mut text = String::new();
    let mut digits = String::new();
    for ch in value.chars() {
        if ch.is_ascii_digit() {
            if !text.is_empty() {
                key.push((std::mem::take(&mut text), 0));
            }
            digits.push(ch);
        } else {
            if !digits.is_empty() {
                let parsed: u64 = digits.parse().unwrap_or(u64::MAX);
                digits.clear();
                key.push((String::new(), parsed));
            }
            text.push(ch.to_ascii_lowercase());
        }
    }
    if !text.is_empty() {
        key.push((text, 0));
    }
    if !digits.is_empty() {
        let parsed: u64 = digits.parse().unwrap_or(u64::MAX);
        key.push((String::new(), parsed));
    }
    key
}

fn read_rows_f64(dataset: &Dataset, label: &str, start: u64, count: u64) -> Result<Vec<f64>, String> {
    if count == 0 {
        return Ok(Vec::new());
    }
    dataset
        .read_f64_rows(start, count)
        .map_err(|e| format!("{FORMAT} 数据集读取失败（{label}）：{e}"))
}

struct Chosen {
    dataset: Dataset,
    label: String,
    scale: f64,
    bias: f64,
}

pub(super) fn parse_h5(
    source: &str,
    tmp_path: &Path,
    tmp_base: &Path,
    source_size: u64,
    source_mtime: u64,
    progress_key: &str,
) -> Result<Header, String> {
    let h5 = hdf5_pure::File::open_streaming(source)
        .map_err(|e| format!("无法打开 {FORMAT} 文件：{e}"))?;
    let root = h5.root();
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut visited = 0usize;
    walk(&root, "", &HashMap::new(), &mut candidates, &mut visited)?;
    // Drop datasets that do not decode to numbers (strings, compounds,
    // references such as Keysight's `TheFrame`) and non-waveform digests.
    candidates.retain(|candidate| {
        !candidate.is_non_waveform()
            && read_rows_f64(&candidate.dataset, &candidate.path, 0, 1).is_ok()
    });

    let mut calibrated: Vec<(Candidate, Calibration)> = Vec::new();
    let mut bare: Vec<Candidate> = Vec::new();
    for candidate in candidates {
        match candidate.calibrate() {
            Some(calibration) => calibrated.push((candidate, calibration)),
            None => bare.push(candidate),
        }
    }

    let mut chosen: Vec<Chosen> = Vec::new();
    let step;
    let start;

    if !calibrated.is_empty() {
        // Calibrated candidates: one waveform per group (a group may hold
        // metadata datasets alongside its `...Data` waveform).
        let mut groups: HashMap<String, Vec<(Candidate, Calibration)>> = HashMap::new();
        for pair in calibrated {
            groups.entry(pair.0.group.clone()).or_default().push(pair);
        }
        let mut picked: Vec<(Candidate, Calibration)> = Vec::new();
        let mut names = groups.keys().cloned().collect::<Vec<_>>();
        names.sort_by(|a, b| natural_key(a).cmp(&natural_key(b)));
        for group_name in names {
            let mut peers = groups.remove(&group_name).expect("key from map");
            let index = pick_pair_index(&peers);
            if let Some(index) = index {
                picked.push(peers.swap_remove(index));
            }
        }
        if picked.is_empty() {
            return Err(format!("{FORMAT} 文件未包含可用的波形通道"));
        }
        picked.sort_by(|a, b| natural_key(&a.0.path).cmp(&natural_key(&b.0.path)));
        // All channels of one acquisition share the sample clock; mixed rates
        // cannot align on the uniform .wfm grid.
        step = picked[0].1.step;
        let reference = step;
        for (candidate, calibration) in &picked {
            if (calibration.step - reference).abs() > reference * 1e-6 {
                return Err(format!(
                    "{FORMAT} 各通道采样间隔不一致（{}：{:e}，{}：{:e}），无法对齐",
                    candidate.path, calibration.step, picked[0].0.path, reference
                ));
            }
        }
        // Channels may carry slightly different origins; the grid starts at
        // the earliest sample.
        let earliest = picked
            .iter()
            .map(|(_, calibration)| calibration.start)
            .fold(f64::INFINITY, f64::min);
        start = if earliest.is_finite() { earliest } else { 0.0 };
        for (candidate, calibration) in picked {
            chosen.push(Chosen {
                dataset: candidate.dataset,
                label: candidate.path,
                scale: calibration.scale,
                bias: calibration.bias,
            });
        }
    } else {
        // No calibration attributes: a bare time dataset supplies the axis.
        bare.sort_by(|a, b| natural_key(&a.path).cmp(&natural_key(&b.path)));
        let time_index = match bare
            .iter()
            .position(|c| c.name.to_ascii_lowercase().contains("time"))
        {
            Some(index) => index,
            None => {
                return Err(format!(
                    "{FORMAT} 文件未包含可识别的波形通道（需要采样间隔属性 XInc/horizontal_interval 或 time 数据集）"
                ))
            }
        };
        let time = &bare[time_index];
        if time.rows < 2 {
            return Err(format!("{FORMAT} time 数据集过短，无法推导采样间隔"));
        }
        let times = read_rows_f64(&time.dataset, &time.path, 0, time.rows)?;
        let first = times[0];
        let last = times[times.len() - 1];
        let derived = (last - first) / (time.rows.saturating_sub(1)) as f64;
        if !derived.is_finite() || derived <= 0.0 {
            return Err(format!("{FORMAT} time 数据集间隔无效：{derived:e}"));
        }
        step = derived;
        start = first;
        for (index, candidate) in bare.into_iter().enumerate() {
            if index == time_index {
                continue;
            }
            let scale = attr_f64(&candidate.attrs, &SCALE_KEYS).unwrap_or(1.0);
            let bias = attr_f64(&candidate.attrs, &BIAS_KEYS).unwrap_or(0.0);
            chosen.push(Chosen {
                dataset: candidate.dataset,
                label: candidate.path,
                scale,
                bias,
            });
        }
    }

    if chosen.is_empty() {
        return Err(format!("{FORMAT} 文件未包含可用的波形通道"));
    }
    if chosen.len() > MAX_CHANNELS {
        return Err(format!(
            "{FORMAT} 波形通道数 {} 超过上限 {MAX_CHANNELS}",
            chosen.len()
        ));
    }

    // Shared row count: the shortest channel defines the grid.
    let mut rows = u64::MAX;
    for channel in &chosen {
        let shape = channel
            .dataset
            .shape()
            .map_err(|e| format!("{FORMAT} 形状读取失败（{}）：{e}", channel.label))?;
        if shape.len() != 1 {
            return Err(format!("{FORMAT} 通道数据不是一维数组（{}）", channel.label));
        }
        rows = rows.min(shape[0]);
    }
    if rows == 0 || rows == u64::MAX {
        return Err(format!("{FORMAT} 文件没有采样点"));
    }

    let channel_count = chosen.len();
    let mut writer = WaveWriter::new(
        tmp_path,
        tmp_base,
        channel_count,
        source_size,
        source_mtime,
        progress_key,
    )?;
    writer.set_progress(0.04);

    let mut slices: Vec<Vec<f64>> = (0..channel_count).map(|_| Vec::new()).collect();
    let mut row_values = vec![f32::NAN; channel_count];
    let mut row_start = 0u64;
    while row_start < rows {
        let count = (rows - row_start).min(READ_ROWS);
        for (c, channel) in chosen.iter().enumerate() {
            slices[c] = read_rows_f64(&channel.dataset, &channel.label, row_start, count)?;
            if slices[c].len() != count as usize {
                return Err(format!(
                    "{FORMAT} 第 {} 通道数据不完整（{}：期望 {count} 点，得到 {}）",
                    c + 1,
                    channel.label,
                    slices[c].len()
                ));
            }
        }
        for i in 0..count as usize {
            for (c, channel) in chosen.iter().enumerate() {
                let value = slices[c][i] * channel.scale + channel.bias;
                let value = if value.is_finite() { value as f32 } else { f32::NAN };
                if !value.is_finite() {
                    writer.add_invalid(1);
                }
                row_values[c] = value;
            }
            let time_s = start + (row_start + i as u64) as f64 * step;
            writer.push_row(time_s * 1e6, &row_values)?;
        }
        row_start += count;
        writer.set_progress(0.05 + (row_start as f64 / rows as f64) * 0.84);
    }
    writer.finish()
}

/// Index of the group's waveform dataset: the `...Data`-named one if present,
/// otherwise the single or strictly longest candidate (ties yield `None`).
fn pick_pair_index(group: &[(Candidate, Calibration)]) -> Option<usize> {
    if group.is_empty() {
        return None;
    }
    if let Some(index) = group
        .iter()
        .position(|(c, _)| c.name.to_ascii_lowercase().ends_with("data"))
    {
        return Some(index);
    }
    if group.len() == 1 {
        return Some(0);
    }
    let max_rows = group.iter().map(|(c, _)| c.rows).max()?;
    let winners = group.iter().filter(|(c, _)| c.rows == max_rows).count();
    if winners > 1 {
        return None;
    }
    group.iter().position(|(c, _)| c.rows == max_rows)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::super::convert_file;
    use crate::wave::format::open_wave;
    use crate::wave::{
        BUCKET_TILE_CACHE, LruCache, MATH_CHANNELS, TIME_CHUNK_CACHE, VALUE_CACHE_BUDGET_BYTES,
        ValueChunkCache, WaveFile,
    };

    static TEST_TMP: AtomicU64 = AtomicU64::new(1);

    fn temp_wfm() -> PathBuf {
        std::env::temp_dir().join(format!(
            "nsh-wave-h5-test-{}-{}.wfm",
            std::process::id(),
            TEST_TMP.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/wave/formats/fixtures")
            .join(name)
    }

    fn open_wave_file(wfm: &Path) -> WaveFile {
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        WaveFile {
            path: wfm.to_string_lossy().into_owned(),
            file: Some(opened.file),
            header: opened.header,
            chunks: opened.chunks,
            math: [None; MATH_CHANNELS],
            skews: Vec::new(),
            reference: None,
            reference_data: None,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        }
    }

    fn convert_fixture(name: &str) -> (PathBuf, WaveFile) {
        let source = fixture(name);
        let wfm = temp_wfm();
        convert_file(
            source.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        let wave = open_wave_file(&wfm);
        (wfm, wave)
    }

    fn assert_close(actual: f64, expected: f64, what: &str) {
        assert!(
            (actual - expected).abs() <= 1e-3 * expected.abs().max(1.0),
            "{what}: got {actual}, expected {expected}"
        );
    }

    #[test]
    fn keysight_infinii_vision_h5_imports_channels_with_calibration() {
        let (wfm, mut wave) = convert_fixture("keysight_infinii_vision.h5");
        assert_eq!(wave.header.channels, 2);
        assert_eq!(wave.header.rows, 4);
        // horizontal_interval = 1e-8 s -> 0.01 us; 4 rows span 3 steps.
        assert_close(wave.header.step, 0.01, "step");
        assert_close(wave.header.span, 0.03, "span");

        // Channel1: raw * 0.001 - 0.0, gzip+shuffle compressed chunks.
        for (i, expected) in [0.0, 0.1, -0.1, 0.2].iter().enumerate() {
            let v = wave.value_at(0, i).unwrap();
            assert_close(v, *expected, &format!("ch0[{i}]"));
        }
        // Channel2: raw * 0.002 - 0.5 (the vertical_offset is negated).
        for (i, expected) in [-0.5, -0.3, -0.7, -0.1].iter().enumerate() {
            let v = wave.value_at(1, i).unwrap();
            assert_close(v, *expected, &format!("ch1[{i}]"));
        }
        let _ = std::fs::remove_file(wfm);
    }

    #[test]
    fn keysight_infiniium_h5_imports_waveform_groups_and_skips_digital() {
        let (wfm, mut wave) = convert_fixture("keysight_infiniium.h5");
        assert_eq!(wave.header.channels, 2);
        assert_eq!(wave.header.rows, 5);
        // XInc = 2e-9 s -> 0.002 us; 5 rows span 4 steps.
        assert_close(wave.header.step, 0.002, "step");
        assert_close(wave.header.span, 0.008, "span");

        // Channel 1: YInc 0.01, YOrg 0.0, gzip+shuffle compressed.
        for (i, expected) in [0.0, 0.01, 0.02, 0.03, 0.04].iter().enumerate() {
            let v = wave.value_at(0, i).unwrap();
            assert_close(v, *expected, &format!("ch0[{i}]"));
        }
        // Channel 2: YInc 0.02, YOrg 1.0.
        for (i, expected) in [1.0, 1.02, 1.04, 1.06, 1.08].iter().enumerate() {
            let v = wave.value_at(1, i).unwrap();
            assert_close(v, *expected, &format!("ch1[{i}]"));
        }
        let _ = std::fs::remove_file(wfm);
    }

    #[test]
    fn bare_h5_uses_time_dataset_for_the_axis() {
        let (wfm, mut wave) = convert_fixture("bare.h5");
        assert_eq!(wave.header.channels, 2);
        assert_eq!(wave.header.rows, 4);
        // time spans 1e-3..1.003e-3 s -> 1 us step.
        assert_close(wave.header.step, 1.0, "step");
        assert_close(wave.header.span, 3.0, "span");
        for (i, expected) in [0.5, -0.5, 1.0, -1.0].iter().enumerate() {
            let v = wave.value_at(0, i).unwrap();
            assert_close(v, *expected, &format!("ch0[{i}]"));
        }
        for (i, expected) in [1.0, 2.0, 3.0, 4.0].iter().enumerate() {
            let v = wave.value_at(1, i).unwrap();
            assert_close(v, *expected, &format!("ch1[{i}]"));
        }
        let _ = std::fs::remove_file(wfm);
    }

    #[test]
    fn h5_is_detected_by_magic_without_the_extension() {
        let source = fixture("keysight_infinii_vision.h5");
        let renamed = temp_wfm().with_extension("dat");
        std::fs::copy(&source, &renamed).unwrap();
        let wfm = temp_wfm();
        convert_file(
            renamed.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        let wave = open_wave_file(&wfm);
        assert_eq!(wave.header.channels, 2);
        let _ = std::fs::remove_file(&renamed);
        let _ = std::fs::remove_file(&wfm);
    }

    #[test]
    fn h5_rejects_mixed_sample_intervals() {
        let source = fixture("mixed_step.h5");
        let wfm = temp_wfm();
        let error = convert_file(
            source.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap_err();
        assert!(
            error.contains("采样间隔不一致"),
            "unexpected error: {error}"
        );
        let _ = std::fs::remove_file(&wfm);
    }

    #[test]
    fn h5_without_waveform_channels_reports_clearly() {
        let source = fixture("no_waveform.h5");
        let wfm = temp_wfm();
        let error = convert_file(
            source.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap_err();
        assert!(error.contains("HDF5"), "unexpected error: {error}");
        assert!(
            error.contains("未包含可识别的波形通道"),
            "unexpected error: {error}"
        );
        let _ = std::fs::remove_file(&wfm);
    }
}
