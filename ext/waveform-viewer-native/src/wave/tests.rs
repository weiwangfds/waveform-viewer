use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::format::open_wave;
use super::ingest::{convert_csv_file, parse_number};
use super::*;

static TEST_TMP: AtomicU64 = AtomicU64::new(1);
const CHANNELS: usize = 7;
    fn temp_file(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "nsh-wave-test-{}-{}-{}",
            name,
            std::process::id(),
            TEST_TMP.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn write_csv(path: &Path, rows: usize, malformed: bool) {
        let mut s = String::new();
        for i in 0..rows {
            let t = 1.3762445039174 + i as f64 * 1.25e-10;
            s.push_str(&format!("{:.13E}, ", t));
            for c in 0..CHANNELS {
                let v = ((i as f64 * 0.013 + c as f64 * 0.11).sin()) * (0.5 + c as f64 * 0.05);
                s.push_str(&format!("{:.6E}", v));
                if c + 1 < CHANNELS {
                    s.push_str(", ");
                }
            }
            s.push('\n');
        }
        if malformed {
            s.push_str("nope, bad, 1,2,3,4,5,6\n");
        }
        fs::write(path, s).unwrap();
    }

    #[test]
    fn csv_roundtrip_and_exact_queries() {
        let csv = temp_file("roundtrip.csv");
        let wfm = temp_file("roundtrip.wfm");
        write_csv(&csv, 20_003, true);
        let meta = convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref())
            .unwrap();
        assert_eq!(meta[0] as usize, 20_004);
        assert!((meta[2] - 20_003.0 * 1.25e-4).abs() < 1e-3);
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20_004);
        assert_eq!(opened.header.pyramid_levels > 0, true);
        let mut wave = WaveFile {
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
        };
        // Raw values and bounds.
        let y = wave.y(0.0, 17.0);
        assert!(y.is_finite());
        assert_eq!(wave.lower_bound(-1.0), 0.0);
        assert_eq!(wave.upper_bound(wave.header.span + 1.0), 20_004.0);
        let sample = wave.sample(0.0, 0.0025);
        assert!(sample.is_finite() || sample.is_nan());
        // Exact range matches a raw scan over the same f32 values.
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for i in 300usize..19_000 {
            let v = wave.value_at(1, i).unwrap();
            if v.is_finite() {
                lo = lo.min(v);
                hi = hi.max(v);
            }
        }
        let ext = wave.extent(1.0, 300.0, 19_000.0);
        assert!((ext[0] - lo).abs() < 1e-5 && (ext[1] - hi).abs() < 1e-5);
        // Pyramid trace stays bounded in points and raw zoom trace is nonempty.
        let full = wave
            .trace(0.0, vec![0.0, wave.header.span, -1.0, 1.0, 0.0, 0.0, 1000.0, 200.0, 1.0])
            .unwrap();
        assert!(full.starts_with('M'));
        assert!(full.len() > 1000, "full trace should span the waveform");
        // Zoom into a tiny window (< 2 columns) uses exact raw samples.
        let raw = wave
            .trace(0.0, vec![0.0, 0.0005, -1.0, 1.0, 0.0, 0.0, 1000.0, 200.0, 1.0])
            .unwrap();
        assert!(raw.starts_with('M'));
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn csv_channel_count_follows_columns() {
        for channel_count in [1usize, 3, 10] {
            let csv = temp_file(&format!("columns-{channel_count}.csv"));
            let wfm = temp_file(&format!("columns-{channel_count}.wfm"));
            let rows = 64usize;
            let mut text = String::new();
            for i in 0..rows {
                text.push_str(&format!("{:.12E}", i as f64 * 1e-6));
                for c in 0..channel_count {
                    let value = (c as f64 + 1.0) + i as f64 * 0.001 * (c as f64 + 1.0);
                    text.push_str(&format!(", {value:.7E}"));
                }
                text.push('\n');
            }
            fs::write(&csv, text).unwrap();
            let meta = convert_csv_file(
                csv.to_string_lossy().as_ref(),
                wfm.to_string_lossy().as_ref(),
            )
            .unwrap();
            assert_eq!(meta[1] as usize, channel_count);
            assert_eq!(meta.len(), 5 + channel_count * 2);
            let mut wave = open_test_wave(&wfm);
            assert_eq!(wave.header.channels, channel_count);
            assert!((wave.y(0.0, 0.0) - 1.0).abs() < 1e-5);
            assert!((wave.y((channel_count - 1) as f64, 0.0) - channel_count as f64).abs() < 1e-5);
            assert!(wave.y(channel_count as f64, 0.0).is_nan());
            if channel_count > 1 {
                wave.set_math(1.0, 0.0, 0.0, 1.0);
                assert!((wave.y(channel_count as f64, 0.0) - 3.0).abs() < 1e-5);
            }
            let trace = wave
                .trace(
                    (channel_count - 1) as f64,
                    vec![0.0, wave.header.span, 0.0, channel_count as f64 + 1.0, 0.0, 0.0, 100.0, 80.0, 1.0],
                )
                .unwrap();
            assert!(trace.starts_with('M') && trace.len() > 4);
            let _ = fs::remove_file(csv);
            let _ = fs::remove_file(wfm);
        }
    }

    #[test]
    fn parse_number_handles_act_csv_forms() {
        assert_eq!(parse_number(b" 1.3762445039174E+00\r"), 1.3762445039174);
        assert!((parse_number(b"5.7SS5054E-01")).is_nan());
        assert!(parse_number(b"").is_nan());
    }

    #[test]
    fn multi_chunk_bounds_and_pyramid_ranges() {
        let csv = temp_file("multichunk.csv");
        let wfm = temp_file("multichunk.wfm");
        let rows = 70_003usize;
        let mut s = String::with_capacity(rows * 96);
        for i in 0..rows {
            let t = i as f64 * 1e-6;
            s.push_str(&format!("{t:.9E}"));
            for c in 0..CHANNELS {
                let v = ((i as f64 * 0.001 + c as f64).sin()) * 2.0;
                s.push_str(&format!(", {v:.6E}"));
            }
            s.push('\n');
        }
        fs::write(&csv, s).unwrap();
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, rows as u64);
        assert_eq!(opened.chunks.len(), 2);
        assert!(opened.header.pyramid_levels >= 4);
        let mut wave = WaveFile {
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
        };
        let t_before = wave.time_at(65_535).unwrap();
        let t_boundary = wave.time_at(65_536).unwrap();
        assert_eq!(wave.lower_bound(t_before), 65_535.0);
        assert_eq!(wave.lower_bound(t_boundary), 65_536.0);
        assert_eq!(wave.upper_bound(t_boundary), 65_537.0);
        assert_eq!(wave.upper_bound(1e9), rows as f64);
        let mid = wave.sample(2.0, t_boundary);
        assert!((mid - wave.y(2.0, 65_536.0)).abs() < 1e-3);
        let range = wave.extent(2.0, 65_530.0, 65_545.0);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for i in 65_530usize..65_545 {
            let v = wave.value_at(2, i).unwrap();
            lo = lo.min(v);
            hi = hi.max(v);
        }
        assert!((range[0] - lo).abs() < 1e-6);
        assert!((range[1] - hi).abs() < 1e-6);
        let path = wave
            .trace(2.0, vec![0.0, rows as f64 - 1.0, -2.5, 2.5, 0.0, 0.0, 300.0, 100.0, 1.0])
            .unwrap();
        assert!(path.starts_with('M'));
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }



    fn write_function_csv(
        path: &Path,
        rows: usize,
        dt_seconds: f64,
        sample: impl Fn(usize) -> [f64; CHANNELS],
    ) {
        let mut text = String::with_capacity(rows * 96);
        for i in 0..rows {
            let t = i as f64 * dt_seconds;
            text.push_str(&format!("{t:.12E}"));
            for value in sample(i) {
                text.push_str(&format!(", {value:.7E}"));
            }
            text.push('\n');
        }
        fs::write(path, text).unwrap();
    }

    fn open_test_wave(wfm: &Path) -> WaveFile {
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

    #[test]
    fn analysis_includes_endpoints_without_falling_back_to_the_full_trace() {
        let csv = temp_file("measure-gap.csv");
        let wfm = temp_file("measure-gap.wfm");
        write_function_csv(&csv, 200, 1e-6, |i| [i as f64; CHANNELS]);
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let first = wave.time_at(10).unwrap();
        let last = wave.time_at(20).unwrap();
        assert_eq!(wave.analysis_range(first, last).unwrap(), (10, 21));
        let stats = wave.stats_sync(&[0.0], first, last).unwrap();
        assert_eq!(&stats[..3], &[10.0, 20.0, 10.0]);
        for (left, right) in [(10.2, 10.8), (210.0, 212.0), (-2.0, -1.0), (last, first)] {
            let values = wave.stats_sync(&[0.0], left, right).unwrap();
            assert_eq!(values.len(), measure::MEASURE_FIELDS);
            assert!(values.iter().all(|v| v.is_nan()));
        }
        let _ = std::fs::remove_file(csv);
        let _ = std::fs::remove_file(wfm);
    }

    #[test]
    fn measurements_do_not_borrow_thresholds_or_pulses_from_other_cycles() {
        let csv = temp_file("measure-incomplete.csv");
        let wfm = temp_file("measure-incomplete.wfm");
        write_function_csv(&csv, 300, 1e-6, |i| {
            let value = match i {
                30..=49 => 0.8, // crosses the midpoint but never reaches 90%
                100..=119 | 200..=269 => 1.0,
                _ => 0.0,
            };
            [value; CHANNELS]
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let all = wave.stats_sync(&[0.0], 0.0, 299.0).unwrap();
        assert!((all[12] - 0.8).abs() < 1e-5, "rise {}", all[12]);
        let gated = wave.stats_sync(&[0.0], 75.0, 299.0).unwrap();
        assert!((gated[6] - 20.0).abs() < 1e-5, "duty {}", gated[6]);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn extended_measurements_square_sine_and_flat() {
        let csv = temp_file("measure-square.csv");
        let wfm = temp_file("measure-square.wfm");
        write_function_csv(&csv, 2000, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = if i % 100 < 50 { 1.0 } else { 0.0 };
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let partial = wave.stats_sync(&[0.0], 20.0, 75.0).unwrap();
        assert!(partial[5].is_nan() && partial[6].is_nan());
        assert_eq!(partial[19], 1.0);
        let falling_cycle = wave.stats_sync(&[0.0], 20.0, 175.0).unwrap();
        assert!((falling_cycle[5] - 10_000.0).abs() < 1.0);
        assert!((falling_cycle[6] - 50.0).abs() < 1e-3);
        let values = wave.stats_sync(&[0.0], 0.0, 1e9).unwrap();
        assert_eq!(values.len(), 20);
        assert!((values[0] - 0.0).abs() < 1e-5, "vmin {}", values[0]);
        assert!((values[1] - 1.0).abs() < 1e-5, "vmax {}", values[1]);
        assert!((values[2] - 1.0).abs() < 1e-5, "vpp {}", values[2]);
        assert!((values[3] - 0.5).abs() < 1e-5, "mean {}", values[3]);
        assert!((values[4] - 0.5f64.sqrt()).abs() < 1e-4, "rms {}", values[4]);
        assert!((values[5] - 10_000.0).abs() < 1.0, "freq {}", values[5]);
        assert!((values[6] - 50.0).abs() < 1e-3, "duty {}", values[6]);
        assert!((values[7] - 0.5).abs() < 1e-4, "ac rms {}", values[7]);
        assert!((values[8] - 1.0).abs() < 1e-5, "vtop {}", values[8]);
        assert!((values[9] - 0.0).abs() < 1e-5, "vbase {}", values[9]);
        assert!((values[10] - 1.0).abs() < 1e-5, "vamp {}", values[10]);
        assert!((values[11] - 100.0).abs() < 1e-2, "period {}", values[11]);
        assert!((values[12] - 0.8).abs() < 1e-3, "rise {}", values[12]);
        assert!((values[13] - 0.8).abs() < 1e-3, "fall {}", values[13]);
        assert!((values[14] - 50.0).abs() < 1e-2, "pos width {}", values[14]);
        assert!((values[15] - 50.0).abs() < 1e-2, "neg width {}", values[15]);
        assert!(values[16].abs() < 1e-3, "overshoot {}", values[16]);
        assert!(values[17].abs() < 1e-3, "preshoot {}", values[17]);
        assert_eq!(values[19] as u64, 20, "falling edges");
        assert!(
            (values[18] as u64 as i64 - 19).abs() <= 1,
            "rising edges {}",
            values[18]
        );
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let csv = temp_file("measure-sine.csv");
        let wfm = temp_file("measure-sine.wfm");
        write_function_csv(&csv, 2000, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = (std::f64::consts::TAU * i as f64 / 100.0).sin();
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let values = wave.stats_sync(&[0.0], 0.0, 1e9).unwrap();
        assert!((values[2] - 2.0).abs() < 1e-4, "sine vpp {}", values[2]);
        assert!(values[3].abs() < 1e-3, "sine mean {}", values[3]);
        assert!(
            (values[4] - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-3,
            "sine rms {}",
            values[4]
        );
        assert!(values[7] > 0.7 && values[7] < 0.71, "sine ac rms {}", values[7]);
        assert!((values[5] - 10_000.0).abs() < 1.0, "sine freq {}", values[5]);
        assert!(
            values[12].is_finite() && values[12] > 20.0 && values[12] < 40.0,
            "sine rise {}",
            values[12]
        );
        assert!(
            values[13].is_finite() && values[13] > 20.0 && values[13] < 40.0,
            "sine fall {}",
            values[13]
        );
        assert!(values[18] >= 19.0 && values[19] >= 19.0, "sine edges {} {}", values[18], values[19]);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let csv = temp_file("measure-flat.csv");
        let wfm = temp_file("measure-flat.wfm");
        write_function_csv(&csv, 500, 1e-6, |_| {
            let mut values = [0.0; CHANNELS];
            values[0] = 0.5;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let values = wave.stats_sync(&[0.0], 0.0, 1e9).unwrap();
        assert!(values[2].abs() < 1e-6, "flat vpp {}", values[2]);
        assert!(values[5].is_nan(), "flat freq {}", values[5]);
        assert!(values[6].is_nan(), "flat duty {}", values[6]);
        assert!(values[12].is_nan(), "flat rise {}", values[12]);
        assert!(values[7].abs() < 1e-5, "flat ac rms {}", values[7]);
        assert_eq!(values[18], 0.0);
        assert_eq!(values[19], 0.0);
        let mut invalid = wave.stats_sync(&[99.0], 0.0, 1e9).unwrap();
        assert_eq!(invalid.len(), 20);
        assert!(invalid.iter().all(|value| value.is_nan()));
        invalid.clear();
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn measurements_span_multiple_chunks() {
        let csv = temp_file("measure-chunks.csv");
        let wfm = temp_file("measure-chunks.wfm");
        let rows = 70_000usize;
        write_function_csv(&csv, rows, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = if i % 100 < 50 { 1.0 } else { 0.0 };
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        assert_eq!(wave.chunks.len(), 2);
        let values = wave.stats_sync(&[0.0], 0.0, 1e9).unwrap();
        assert!((values[2] - 1.0).abs() < 1e-5);
        assert!((values[5] - 10_000.0).abs() < 1.0, "freq {}", values[5]);
        assert_eq!(values[19] as u64, rows as u64 / 100);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn offline_fft_finds_sine_peak_with_windows() {
        let csv = temp_file("fft-sine.csv");
        let wfm = temp_file("fft-sine.wfm");
        let rows = 4096usize;
        let bin_hz = 1_000_000.0 / rows as f64;
        let tone = 40.0 * bin_hz;
        write_function_csv(&csv, rows, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = (std::f64::consts::TAU * tone * i as f64 / 1_000_000.0).sin();
            values[1] = values[0] + 3.0;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let (start, end) = (0usize, rows);
        for window in 0..=4u8 {
            let result = super::spectrum::compute(&mut wave, 0, start, end, window).unwrap();
            let peak_count = result[4] as usize;
            let bins_start = 7 + peak_count * 2;
            assert_eq!(
                result.len(),
                bins_start + rows / 2 + 1,
                "window {window}"
            );
            assert!((result[0] - bin_hz).abs() < 1e-6, "bin_hz {}", result[0]);
            assert!(
                (result[2] - tone).abs() < bin_hz * 0.5,
                "window {window} fundamental {} vs {}",
                result[2],
                tone
            );
            assert!(
                (result[3] - 1.0).abs() < 0.15,
                "window {window} fundamental Vpk {}",
                result[3]
            );
            assert!(
                result[1].is_finite() && result[1] < 2.0,
                "window {window} THD {}",
                result[1]
            );
            assert!(peak_count >= 1 && peak_count <= 5);
            let (first_hz, first_vpk) = (result[5], result[6]);
            assert!((first_hz - tone).abs() < bin_hz * 0.5);
            assert!((first_vpk - 1.0).abs() < 0.15);
            assert_eq!(result[5 + peak_count * 2] as u8 & (1 | 2 | 4 | 8), 0);
            let psd_factor = result[6 + peak_count * 2];
            let peak_bin = (tone / bin_hz).round() as usize;
            let psd = result[bins_start + peak_bin].powi(2) * psd_factor;
            let enbw_scale = [0.5, 1.0 / 3.0, 0.36685, 0.24946, 0.13262][window as usize];
            let expected_psd = enbw_scale / bin_hz;
            assert!(
                (psd - expected_psd).abs() / expected_psd < 0.2,
                "window {window} PSD {} vs {}",
                psd,
                expected_psd
            );
        }
        // DC is removed before windowing: offset channel has a tiny DC bin.
        let offset = super::spectrum::compute(&mut wave, 1, start, end, 1).unwrap();
        let peak_count = offset[4] as usize;
        let bins_start = 7 + peak_count * 2;
        assert!(offset[bins_start] < 0.002, "DC bin Vpk {}", offset[bins_start]);
        assert!((offset[3] - 1.0).abs() < 0.15, "offset fundamental Vpk {}", offset[3]);
        assert!(super::spectrum::compute(&mut wave, 0, 0, 1, 1).unwrap().is_empty());
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn offline_trigger_search_and_histogram() {
        let csv = temp_file("search-square.csv");
        let wfm = temp_file("search-square.wfm");
        write_function_csv(&csv, 2000, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = if i % 100 < 50 { 1.0 } else { 0.0 };
            let phase = i % 100;
            values[1] = if (25..75).contains(&phase) { 1.0 } else { 0.0 };
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);

        let level_high =
            super::search::trigger_search(&mut wave, &[0.0, 0.0, 0.0, 0.5, 0.0, 0.0], 0, 0, 2000)
                .unwrap();
        assert_eq!(level_high[0], 0.0, "not truncated");
        assert_eq!(level_high.len() - 1, 20, "level > triggers");
        assert!((level_high[1] - 0.0).abs() < 1e-3, "initial trigger {}", level_high[1]);
        assert!((level_high[2] - 99.5).abs() < 1e-3, "next trigger {}", level_high[2]);
        assert!((level_high[3] - level_high[2] - 100.0).abs() < 1e-3);

        let level_low =
            super::search::trigger_search(&mut wave, &[0.0, 0.0, 1.0, 0.5, 0.0, 0.0], 0, 0, 2000)
                .unwrap();
        assert_eq!(level_low.len() - 1, 20, "level < triggers");
        assert!((level_low[1] - 49.5).abs() < 1e-3, "first falling {}", level_low[1]);

        let rising = super::search::trigger_search(
            &mut wave,
            &[0.0, 1.0, 1.0, 0.5, 0.0, 0.5],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(rising.len() - 1, 19, "rising transitions");
        assert!((rising[1] - 99.5).abs() < 1e-3, "first rising {}", rising[1]);
        assert!((rising[2] - rising[1] - 100.0).abs() < 1e-3);

        let falling = super::search::trigger_search(
            &mut wave,
            &[0.0, 1.0, 0.0, 0.5, 1.0, 0.5],
            0,
            0,
            2000,
        )
        .unwrap();
        assert!((falling[1] - 49.5).abs() < 1e-3, "first falling transition {}", falling[1]);

        let equal = super::search::trigger_search(
            &mut wave,
            &[0.0, 0.0, 2.0, 1.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(equal.len() - 1, 20, "equality triggers");
        assert!((equal[1] - 0.0).abs() < 1e-3);

        let all = super::search::trigger_search(
            &mut wave,
            &[
                0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.0, 0.0,
            ],
            0,
            0,
            2000,
        )
        .unwrap();
        assert!(all.len() > 5, "AND triggers");
        assert!((all[1] - 25.0).abs() < 1e-3, "first AND {}", all[1]);
        assert!((all[2] - all[1] - 100.0).abs() < 1e-3, "AND period");

        let any = super::search::trigger_search(
            &mut wave,
            &[
                0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.0, 0.0,
            ],
            1,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(any.len() - 1, 20, "OR triggers");
        assert!((any[2] - any[1] - 100.0).abs() < 1e-3, "OR period");

        let invalid = super::search::trigger_search(
            &mut wave,
            &[9.0, 0.0, 0.0, 0.5, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(invalid.len(), 1, "invalid channel yields no triggers");
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let csv = temp_file("search-fast.csv");
        let wfm = temp_file("search-fast.wfm");
        write_function_csv(&csv, 1200, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = if i % 2 == 0 { 1.0 } else { 0.0 };
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let capped = super::search::trigger_search(
            &mut wave,
            &[0.0, 0.0, 0.0, 0.5, 0.0, 0.0],
            0,
            0,
            1200,
        )
        .unwrap();
        assert_eq!(capped[0], 1.0, "truncated flag");
        assert_eq!(capped.len() - 1, 500, "capped trigger count");
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let csv = temp_file("histogram-sine.csv");
        let wfm = temp_file("histogram-sine.wfm");
        write_function_csv(&csv, 2000, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = (std::f64::consts::TAU * i as f64 / 100.0).sin();
            values[1] = 0.5;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let hist = super::measure::histogram_channel(&mut wave, 0, 0, 2000, 32).unwrap();
        assert_eq!(hist.len(), 34);
        assert!((hist[0] + 1.0).abs() < 1e-3, "hist vmin {}", hist[0]);
        assert!((hist[1] - 1.0).abs() < 1e-3, "hist vmax {}", hist[1]);
        let sum: f64 = hist[2..].iter().sum();
        assert!((sum - 1.0).abs() < 1e-9, "hist sum {sum}");
        // Arcsine distribution: bins near the extrema are denser than the center.
        assert!(hist[3] > hist[2 + 16], "arcsine shape {} vs {}", hist[3], hist[2 + 16]);
        let flat = super::measure::histogram_channel(&mut wave, 1, 0, 2000, 16).unwrap();
        assert_eq!(flat.len(), 18);
        assert!((flat[0] - 0.5).abs() < 1e-6 && (flat[1] - 0.5).abs() < 1e-6);
        assert!((flat[2] - 1.0).abs() < 1e-9, "flat first bin {}", flat[2]);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn advanced_trigger_search_conditions() {
        let csv = temp_file("search-advanced.csv");
        let wfm = temp_file("search-advanced.wfm");
        write_function_csv(&csv, 2000, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = if i % 100 < 50 { 1.0 } else { 0.0 };
            let phase = i % 100;
            values[1] = if (25..75).contains(&phase) { 1.0 } else { 0.0 };
            values[2] = if (10..=11).contains(&i) { 1.0 } else { 0.0 };
            values[3] = if (20..=29).contains(&i) {
                0.5
            } else if (120..=129).contains(&i) {
                1.0
            } else {
                0.0
            };
            values[4] = if (100..=199).contains(&i) { 1.0 } else { 0.0 };
            values[5] = (i % 100) as f64 / 100.0;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);

        // Pulse width: CH0 high pulses are 50 µs wide.
        let high_pulses = super::search::trigger_search(
            &mut wave,
            &[0.0, 2.0, 0.0, 0.5, 0.0, 40.0, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(high_pulses.len() - 1, 19, "high pulse count");
        assert!((high_pulses[1] - 149.5).abs() < 1e-3, "first high pulse {}", high_pulses[1]);
        let low_pulses = super::search::trigger_search(
            &mut wave,
            &[0.0, 2.0, 0.0, 0.5, 1.0, 40.0, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(low_pulses.len() - 1, 19, "low pulse count");
        assert!((low_pulses[1] - 99.5).abs() < 1e-3, "first low pulse {}", low_pulses[1]);
        let short_only = super::search::trigger_search(
            &mut wave,
            &[0.0, 2.0, 1.0, 0.5, 0.0, 40.0, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(short_only.len(), 1, "no 50 µs pulse is < 40 µs");

        // Glitch: CH2 has a narrow 2 µs high pulse.
        let glitch = super::search::trigger_search(
            &mut wave,
            &[2.0, 3.0, 0.0, 0.5, 0.0, 5.0, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(glitch.len() - 1, 1, "glitch count");
        assert!((glitch[1] - 11.5).abs() < 1e-3, "glitch time {}", glitch[1]);

        // Runt: CH3 has one pulse below the high threshold, one reaching it.
        let runt = super::search::trigger_search(
            &mut wave,
            &[3.0, 4.0, 0.0, 0.2, 0.0, 0.8, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(runt.len() - 1, 1, "runt count");
        assert!((runt[1] - 29.6).abs() < 1e-2, "runt time {}", runt[1]);

        // Dropout: CH4 has a 100 µs pulse and then stays flat; timeout 50 µs.
        let dropout = super::search::trigger_search(
            &mut wave,
            &[4.0, 5.0, 0.0, 0.5, 0.0, 50.0, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(dropout.len() - 1, 3, "dropout count {:?}", dropout);
        assert!((dropout[1] - 50.0).abs() < 1e-3, "first dropout {}", dropout[1]);
        assert!((dropout[2] - 149.5).abs() < 1e-3, "second dropout {}", dropout[2]);
        assert!((dropout[3] - 249.5).abs() < 1e-3, "tail dropout {}", dropout[3]);

        // Window inside [0.2, 0.4] on the sawtooth CH5: one entry per cycle.
        let window = super::search::trigger_search(
            &mut wave,
            &[5.0, 6.0, 0.0, 0.2, 0.0, 0.4, 0.0, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(window.len() - 1, 20, "window count");
        assert!((window[1] - 20.0).abs() < 1e-2, "first window {}", window[1]);
        assert!((window[2] - 120.0).abs() < 1e-2, "second window {}", window[2]);

        // Slew rate: CH0 crosses 0.2→0.8 in 0.6 µs, i.e. ~1 V/µs rising.
        let slew = super::search::trigger_search(
            &mut wave,
            &[0.0, 7.0, 0.0, 0.2, 0.0, 0.8, 0.5, 0.0, 0.0, 0.0],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(slew.len() - 1, 19, "slew count");
        assert!((slew[1] - 99.8).abs() < 1e-2, "first slew {}", slew[1]);

        // AND: pulse width on CH0 plus a simple level condition on CH1.
        let combined = super::search::trigger_search(
            &mut wave,
            &[
                0.0, 2.0, 0.0, 0.5, 0.0, 40.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.0, 0.0,
                0.0, 0.0, 0.0, 0.0,
            ],
            0,
            0,
            2000,
        )
        .unwrap();
        assert_eq!(combined.len() - 1, 19, "AND advanced count");

        // OR: pulse width combined with a level condition on CH1 adds entries.
        let union = super::search::trigger_search(
            &mut wave,
            &[
                0.0, 2.0, 0.0, 0.5, 0.0, 40.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.0, 0.0,
                0.0, 0.0, 0.0, 0.0,
            ],
            1,
            0,
            2000,
        )
        .unwrap();
        assert!(union.len() - 1 > 19, "OR advanced count {}", union.len() - 1);

        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn frequency_ignores_idle_bursts() {
        let csv = temp_file("measure-idle.csv");
        let wfm = temp_file("measure-idle.wfm");
        write_function_csv(&csv, 3000, 1e-6, |i| {
            let t = i as f64;
            let burst_a = t >= 100.0 && t < 600.0 && ((t - 100.0) % 20.0) < 10.0;
            let burst_b = t >= 2000.0 && t < 2500.0 && ((t - 2000.0) % 20.0) < 10.0;
            let mut values = [0.0; CHANNELS];
            values[0] = f64::from(burst_a || burst_b);
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let stats = wave.stats_sync(&[0.0], 0.0, 1e9).unwrap();
        assert!(
            (stats[5] - 50_000.0).abs() < 1_000.0,
            "idle-free frequency {}",
            stats[5]
        );
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn virtual_math_channel_operations_and_queries() {
        let csv = temp_file("math.csv");
        let wfm = temp_file("math.wfm");
        write_function_csv(&csv, 200, 1e-6, |_| {
            let mut values = [0.0; CHANNELS];
            values[0] = 2.0;
            values[1] = 0.5;
            values[2] = 0.0;
            values[3] = -3.5;
            values[4] = 1.0;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);

        wave.set_math(1.0, 0.0, 0.0, 1.0);
        assert!((wave.y(7.0, 5.0) - 2.5).abs() < 1e-6);
        let values = wave.values_at(10.0);
        assert_eq!(values.len(), 8);
        assert!((values[7] - 2.5).abs() < 1e-6);
        let stats = wave.stats_sync(&[7.0], 0.0, 1e9).unwrap();
        assert!((stats[0] - 2.5).abs() < 1e-5, "math vmin {}", stats[0]);
        assert!((stats[1] - 2.5).abs() < 1e-5, "math vmax {}", stats[1]);
        let ext = wave.extent(7.0, 0.0, 200.0);
        assert!((ext[0] - 2.5).abs() < 1e-5 && (ext[1] - 2.5).abs() < 1e-5);
        let trace = wave
            .trace(7.0, vec![0.0, wave.header.span, 0.0, 3.0, 0.0, 0.0, 12.0, 100.0, 1.0])
            .unwrap();
        assert!(trace.starts_with('M') && trace.len() > 4, "math trace {trace}");

        wave.set_math(1.0, 1.0, 0.0, 1.0);
        assert!((wave.y(7.0, 0.0) - 1.5).abs() < 1e-6);
        wave.set_math(1.0, 2.0, 0.0, 1.0);
        assert!((wave.y(7.0, 0.0) - 1.0).abs() < 1e-6);
        wave.set_math(1.0, 3.0, 0.0, 1.0);
        assert!((wave.y(7.0, 0.0) - 4.0).abs() < 1e-6);
        wave.set_math(1.0, 3.0, 0.0, 2.0);
        assert!(wave.y(7.0, 0.0).is_nan(), "division by zero is a gap");
        wave.set_math(1.0, 4.0, 0.0, 1.0);
        assert!((wave.y(7.0, 0.0) + 2.0).abs() < 1e-6);
        wave.set_math(1.0, 5.0, 3.0, 0.0);
        assert!((wave.y(7.0, 0.0) - 3.5).abs() < 1e-6);
        wave.set_math(1.0, 6.0, 0.0, 0.0);
        assert!((wave.y(7.0, 0.0) - 4.0).abs() < 1e-6);

        wave.set_math(0.0, 0.0, 0.0, 1.0);
        assert!(wave.y(7.0, 0.0).is_nan());
        assert_eq!(wave.values_at(10.0).len(), 7);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn virtual_math_channels_and_reference_waveform() {
        let csv = temp_file("math-multi.csv");
        let wfm = temp_file("math-multi.wfm");
        let ref_csv = temp_file("math-ref.csv");
        let ref_wfm = temp_file("math-ref.wfm");
        write_function_csv(&csv, 200, 1e-6, |_| {
            let mut values = [0.0; CHANNELS];
            values[0] = 2.0;
            values[1] = 0.5;
            values
        });
        write_function_csv(&ref_csv, 200, 1e-6, |_| {
            let mut values = [0.0; CHANNELS];
            values[0] = 1.0;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        convert_csv_file(
            ref_csv.to_string_lossy().as_ref(),
            ref_wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        let mut wave = open_test_wave(&wfm);

        // Second math channel M2 (index 8) = CH0 + CH1 = 2.5.
        wave.set_math_channel(1.0, 1.0, 0.0, 0.0, 1.0);
        assert!((wave.y(8.0, 5.0) - 2.5).abs() < 1e-6);
        let values = wave.values_at(10.0);
        assert_eq!(values.len(), 9);
        assert!(values[7].is_nan());
        assert!((values[8] - 2.5).abs() < 1e-6);

        // Reference waveform at channel 9 and M1 = CH0 - REF = 1.0.
        wave.set_reference(1.0, ref_wfm.to_string_lossy().into_owned(), 0.0);
        assert!(wave.y(9.0, 0.0).is_finite());
        assert!((wave.y(9.0, 0.0) - 1.0).abs() < 1e-6);
        wave.set_math(1.0, 7.0, 0.0, 0.0);
        assert!((wave.y(7.0, 0.0) - 1.0).abs() < 1e-6);
        let values = wave.values_at(10.0);
        assert_eq!(values.len(), 10);
        assert!((values[7] - 1.0).abs() < 1e-6);
        assert!((values[8] - 2.5).abs() < 1e-6);
        assert!((values[9] - 1.0).abs() < 1e-6);
        let stats = wave.stats_sync(&[8.0, 9.0], 0.0, 1e9).unwrap();
        assert!((stats[0] - 2.5).abs() < 1e-5);
        assert!((stats[20] - 1.0).abs() < 1e-5);
        let ref_trace = wave
            .trace(9.0, vec![0.0, wave.header.span, 0.0, 2.0, 0.0, 0.0, 12.0, 100.0, 1.0])
            .unwrap();
        assert!(ref_trace.starts_with('M') && ref_trace.len() > 4, "ref trace {ref_trace}");

        // Reference with a different sample grid aligns by time.
        let ref2_csv = temp_file("math-ref2.csv");
        let ref2_wfm = temp_file("math-ref2.wfm");
        write_function_csv(&ref2_csv, 400, 5e-7, |_| {
            let mut values = [0.0; CHANNELS];
            values[0] = 3.0;
            values
        });
        convert_csv_file(
            ref2_csv.to_string_lossy().as_ref(),
            ref2_wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        wave.set_reference(1.0, ref2_wfm.to_string_lossy().into_owned(), 0.0);
        assert!((wave.y(9.0, 10.0) - 3.0).abs() < 1e-6);

        wave.set_reference(0.0, String::new(), 0.0);
        assert!(wave.y(9.0, 0.0).is_nan());
        wave.set_math_channel(1.0, 0.0, 0.0, 0.0, 1.0);
        wave.set_math(0.0, 0.0, 0.0, 1.0);
        assert_eq!(wave.values_at(10.0).len(), 7);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
        let _ = fs::remove_file(ref_csv);
        let _ = fs::remove_file(ref_wfm);
        let _ = fs::remove_file(ref2_csv);
        let _ = fs::remove_file(ref2_wfm);
    }

    #[test]
    fn math_channels_resample_skewed_operands() {
        let csv = temp_file("math-skew.csv");
        let wfm = temp_file("math-skew.wfm");
        // Row i sits at i µs: CH0 = i, CH1 = 10·i.
        write_function_csv(&csv, 20, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = i as f64;
            values[1] = 10.0 * i as f64;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        // M = CH0 - CH1 at channel index 7.
        wave.set_math_channel(0.0, 1.0, 1.0, 0.0, 1.0);
        assert!((wave.y(7.0, 5.0) - (-45.0)).abs() < 1e-4);
        assert!((wave.y(1.0, 5.0) - 50.0).abs() < 1e-4);

        // CH1 skewed +1 µs: M(t) = CH0(t) - CH1(t - 1) = t - 10(t - 1) = 10 - 9t.
        let mut skews = vec![0.0; 9];
        skews[1] = 1.0;
        wave.set_skews(skews);
        assert!((wave.y(7.0, 5.0) - (-35.0)).abs() < 1e-4);
        // Physical values stay unskewed in Rust; the viewer shifts their view.
        assert!((wave.y(1.0, 5.0) - 50.0).abs() < 1e-4);
        // Row 0 clamps CH1 at its first sample: 0 - 0 = 0.
        let rows = wave.channel_values(0, 7, 0, 5).unwrap();
        for (i, expected) in [0.0, 1.0, -8.0, -17.0, -26.0].iter().enumerate() {
            assert!((f64::from(rows[i]) - expected).abs() < 1e-3, "row {i}: {}", rows[i]);
        }
        // Fractional skew interpolates between samples: CH1(1.5 µs) = 15.
        let mut half = vec![0.0; 9];
        half[1] = 0.5;
        wave.set_skews(half);
        assert!((wave.y(7.0, 2.0) - (-13.0)).abs() < 1e-4);
        let rows = wave.channel_values(0, 7, 2, 3).unwrap();
        assert!((f64::from(rows[0]) - (-13.0)).abs() < 1e-3);

        // Clearing the skews restores the raw alignment.
        wave.set_skews(Vec::new());
        assert!((wave.y(7.0, 5.0) - (-45.0)).abs() < 1e-4);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn math_reference_difference_uses_the_reference_skew() {
        let csv = temp_file("math-ref-skew.csv");
        let wfm = temp_file("math-ref-skew.wfm");
        let ref_csv = temp_file("math-ref-skew-ref.csv");
        let ref_wfm = temp_file("math-ref-skew-ref.wfm");
        write_function_csv(&csv, 20, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = i as f64;
            values
        });
        write_function_csv(&ref_csv, 20, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            values[0] = i as f64;
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        convert_csv_file(
            ref_csv.to_string_lossy().as_ref(),
            ref_wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        let mut wave = open_test_wave(&wfm);
        wave.set_reference(1.0, ref_wfm.to_string_lossy().into_owned(), 0.0);
        // M = CH0 − REF at channel index 7.
        wave.set_math(1.0, 7.0, 0.0, 0.0);
        assert!(wave.y(7.0, 5.0).abs() < 1e-4);

        // Reference channel 9 skewed +1 µs: M(t) = CH0(t) - REF(t - 1) = 1.
        let mut skews = vec![0.0; 10];
        skews[9] = 1.0;
        wave.set_skews(skews);
        assert!((wave.y(7.0, 5.0) - 1.0).abs() < 1e-4);
        let rows = wave.channel_values(0, 7, 0, 4).unwrap();
        for (i, expected) in [0.0, 1.0, 1.0, 1.0].iter().enumerate() {
            assert!((f64::from(rows[i]) - expected).abs() < 1e-3, "row {i}: {}", rows[i]);
        }

        // Skewing CH0 equally keeps the difference at zero.
        let mut skews = vec![0.0; 10];
        skews[0] = 1.0;
        skews[9] = 1.0;
        wave.set_skews(skews);
        assert!(wave.y(7.0, 5.0).abs() < 1e-4);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
        let _ = fs::remove_file(ref_csv);
        let _ = fs::remove_file(ref_wfm);
    }

    fn convert_text(name: &str, bytes: &[u8]) -> Result<(PathBuf, PathBuf), String> {
        let csv = temp_file(&format!("{name}.csv"));
        let wfm = temp_file(&format!("{name}.wfm"));
        fs::write(&csv, bytes).unwrap();
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref())?;
        Ok((csv, wfm))
    }

    #[test]
    fn csv_import_preamble_units_and_double_header() {
        let mut text = String::from("Model,test\nTIME,CH1,CH2\n(s),(mV),(V)\n");
        for i in -10..30 {
            text.push_str(&format!("{i},1000,2\n"));
        }
        let (csv, wfm) = convert_text("preamble", text.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 40);
        assert_eq!(opened.header.channels, 2);
        assert!((opened.header.step - 1e6).abs() < 1e-6, "step {}", opened.header.step);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 1.0).abs() < 1e-6, "mV scaled");
        assert!((wave.y(1.0, 0.0) - 2.0).abs() < 1e-6, "V channel");
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn csv_import_delimiters_and_utf16() {
        let mut semicolon = String::from("time_ms;ch1_mV\n");
        for i in 0..20 {
            semicolon.push_str(&format!("{i};300\n"));
        }
        let (csv, wfm) = convert_text("semicolon", semicolon.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20);
        assert!((opened.header.step - 1000.0).abs() < 1e-6);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 0.3).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let mut tab = String::from("time_us\tch1_V\n");
        for i in 0..20 {
            tab.push_str(&format!("{i}\t2\n"));
        }
        let (csv, wfm) = convert_text("tab", tab.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20);
        assert!((opened.header.step - 1.0).abs() < 1e-6);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 2.0).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let mut spaces = String::new();
        for i in 0..20 {
            spaces.push_str(&format!("{}  {}\n", i as f64 * 0.001, 0.25));
        }
        let (csv, wfm) = convert_text("spaces", spaces.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20);
        assert!((opened.header.step - 1000.0).abs() < 1e-6);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 0.25).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let mut text = String::from("time_s,ch1_mV\n");
        for i in 0..20 {
            text.push_str(&format!("{},{}\n", i as f64 * 0.001, 500));
        }
        let mut bytes = vec![0xFF, 0xFE];
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let (csv, wfm) = convert_text("utf16", &bytes).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20);
        assert_eq!(opened.header.channels, 1);
        assert!((opened.header.step - 1000.0).abs() < 1e-6);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 0.5).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn csv_import_start_increment_and_side_columns() {
        let mut increment = String::from("X,CH1,Start,Increment\nSecond,Volt,-1E-3,1E-5\n");
        for i in 0..30 {
            increment.push_str(&format!("{i},1,,\n"));
        }
        let (csv, wfm) = convert_text("increment", increment.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 30);
        assert_eq!(opened.header.channels, 1);
        assert!((opened.header.step - 10.0).abs() < 1e-6, "step {}", opened.header.step);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 1.0) - 1.0).abs() < 1e-6);
        assert!((wave.y(0.0, 0.0) - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        let info = [
            "Record Length,30",
            "Sample Interval,0.0001",
            "Vertical Units,V",
            "Horizontal Units,s",
            "Scale,1",
            "Offset,0",
            "Atten,1",
            "Trigger,0",
        ];
        let mut side = String::new();
        for i in 0..30 {
            let meta = if i < info.len() { info[i] } else { "," };
            side.push_str(&format!("{meta},,{},3\n", i as f64 / 1e4));
        }
        let (csv, wfm) = convert_text("side", side.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 30);
        assert_eq!(opened.header.channels, 1);
        assert!((opened.header.step - 100.0).abs() < 1e-6, "step {}", opened.header.step);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 25.0) - 3.0).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn csv_import_single_column_sample_interval_and_rejects_fft() {
        let mut text = String::from("Sample Interval,0.0001\n");
        for _ in 0..20 {
            text.push_str("1\n");
        }
        let (csv, wfm) = convert_text("single", text.as_bytes()).unwrap();
        let opened = open_wave(wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(opened.header.rows, 20);
        assert_eq!(opened.header.channels, 1);
        assert!((opened.header.step - 100.0).abs() < 1e-6, "step {}", opened.header.step);
        let mut wave = open_test_wave(&wfm);
        assert!((wave.y(0.0, 0.0) - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        for (name, header) in [("freq", "frequency_Hz,ch1_V"), ("fft", "fft,ch1_V")] {
            let mut bad = String::from(header);
            bad.push('\n');
            for i in 0..20 {
                bad.push_str(&format!("{i},0\n"));
            }
            let csv = temp_file(&format!("reject-{name}.csv"));
            let wfm = temp_file(&format!("reject-{name}.wfm"));
            fs::write(&csv, bad).unwrap();
            let result = convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref());
            assert!(result.is_err(), "{name} should be rejected");
            let _ = fs::remove_file(csv);
            let _ = fs::remove_file(wfm);
        }
    }

    #[test]
    fn csv_cache_version_mismatch_rebuilds() {
        let (csv, wfm) = convert_text("versioned", make_simple_csv().as_bytes()).unwrap();
        let mut bytes = fs::read(&wfm).unwrap();
        bytes[8..12].copy_from_slice(&2u32.to_le_bytes());
        fs::write(&wfm, &bytes).unwrap();
        assert!(open_wave(wfm.to_string_lossy().as_ref()).is_err());
        let meta = convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        assert_eq!(meta[0] as usize, 20);
        assert!(open_wave(wfm.to_string_lossy().as_ref()).is_ok());
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    fn make_simple_csv() -> String {
        let mut text = String::new();
        for i in 0..20 {
            text.push_str(&format!("{}, {}\n", i as f64 * 1e-3, (i as f64).sin()));
        }
        text
    }

    #[test]
    fn spectrum_warnings_flag_dc_nyquist_and_clipping() {
        let csv = temp_file("warnings.csv");
        let wfm = temp_file("warnings.wfm");
        let rows = 4096usize;
        let bin_hz = 1_000_000.0 / rows as f64;
        write_function_csv(&csv, rows, 1e-6, |i| {
            let mut values = [0.0; CHANNELS];
            let t = i as f64 * 1e-6;
            values[0] = (std::f64::consts::TAU * bin_hz * t).sin();
            values[1] = (std::f64::consts::TAU * bin_hz * 2000.0 * t).sin();
            values[2] = if i % 2 == 0 { 1.0 } else { 0.0 };
            values
        });
        convert_csv_file(csv.to_string_lossy().as_ref(), wfm.to_string_lossy().as_ref()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let low = super::spectrum::compute(&mut wave, 0, 0, rows, 0).unwrap();
        let low_peaks = low[4] as usize;
        let low_warn = low[5 + low_peaks * 2] as u8;
        assert_ne!(low_warn & super::spectrum::WARN_NEAR_DC, 0, "near DC mask {low_warn}");
        let high = super::spectrum::compute(&mut wave, 1, 0, rows, 0).unwrap();
        let high_peaks = high[4] as usize;
        let high_warn = high[5 + high_peaks * 2] as u8;
        assert_ne!(
            high_warn & super::spectrum::WARN_NEAR_NYQUIST,
            0,
            "near Nyquist mask {high_warn}"
        );
        let clipped = super::spectrum::compute(&mut wave, 2, 0, rows, 0).unwrap();
        let clip_peaks = clipped[4] as usize;
        let clip_warn = clipped[5 + clip_peaks * 2] as u8;
        assert_ne!(
            clip_warn & super::spectrum::WARN_CLIPPED,
            0,
            "clipped mask {clip_warn}"
        );
        assert!(clip_peaks >= 1, "square wave candidates {clip_peaks}");
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

    #[test]
    fn demo_fixture_matches_documented_values() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../example/demo.csv");
        let wfm = temp_file("demo.wfm");
        let meta = convert_csv_file(
            source.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        assert_eq!(meta[0] as usize, 2000);
        assert_eq!(meta[1] as usize, 2);
        assert!((meta[3] - 10.0).abs() < 1e-6, "step {}", meta[3]);
        let mut wave = open_test_wave(&wfm);
        let stats = wave.stats_sync(&[0.0, 1.0], 0.0, 1e9).unwrap();
        let a = &stats[0..20];
        let b = &stats[20..40];
        assert!((a[2] - 1.688868).abs() < 1e-4, "ch0 vpp {}", a[2]);
        assert!((a[3] - 0.5).abs() < 1e-4, "ch0 mean {}", a[3]);
        assert!((a[4] - 0.811819).abs() < 1e-4, "ch0 rms {}", a[4]);
        assert!((a[7] - 0.639570).abs() < 1e-4, "ch0 ac rms {}", a[7]);
        assert!((a[5] - 1000.0).abs() < 1.0, "ch0 freq {}", a[5]);
        assert!((a[6] - 50.008).abs() < 0.05, "ch0 duty {}", a[6]);
        assert!((b[2] - 0.854982).abs() < 1e-4, "ch1 vpp {}", b[2]);
        assert!((b[5] - 1000.0).abs() < 1.0, "ch1 freq {}", b[5]);
        let spectrum = super::spectrum::compute(&mut wave, 0, 0, 2000, 1).unwrap();
        assert!((spectrum[0] - 97.65625).abs() < 1e-6, "demo bin {}", spectrum[0]);
        assert!((spectrum[2] - 1000.0).abs() < 100.0, "demo peak {}", spectrum[2]);
        assert!((spectrum[3] - 0.867).abs() < 0.02, "demo peak vpk {}", spectrum[3]);
        assert!((spectrum[1] - 9.86).abs() < 0.2, "demo thd {}", spectrum[1]);
        let _ = fs::remove_file(wfm);
    }

    // -----------------------------------------------------------------------
    // Oscilloscope format coverage
    // -----------------------------------------------------------------------

    fn source_file(name: &str, ext: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "nsh-wave-src-{name}-{}-{}.{ext}",
            std::process::id(),
            TEST_TMP.fetch_add(1, Ordering::Relaxed)
        ))
    }

    fn convert_and_open(source: &Path, stem: &str) -> (Vec<f64>, WaveFile) {
        let wfm = temp_file(&format!("{stem}.wfm"));
        let meta = convert_file(
            source.to_string_lossy().as_ref(),
            wfm.to_string_lossy().as_ref(),
        )
        .unwrap();
        let wave = open_test_wave(&wfm);
        (meta, wave)
    }

    fn put_bytes(buf: &mut [u8], offset: usize, bytes: &[u8]) {
        buf[offset..offset + bytes.len()].copy_from_slice(bytes);
    }

    fn put_u16_le(buf: &mut [u8], offset: usize, value: u16) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_u32_le(buf: &mut [u8], offset: usize, value: u32) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_i32_le(buf: &mut [u8], offset: usize, value: i32) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_i64_le(buf: &mut [u8], offset: usize, value: i64) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_u64_le(buf: &mut [u8], offset: usize, value: u64) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_f32_le(buf: &mut [u8], offset: usize, value: f32) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }
    fn put_f64_le(buf: &mut [u8], offset: usize, value: f64) {
        put_bytes(buf, offset, &value.to_le_bytes());
    }

    #[test]
    fn tektronix_isf_matches_reference_header_and_scaling() {
        let samples: [i16; 4] = [-10, 0, 10, 20];
        let mut payload = Vec::new();
        payload.extend_from_slice(b":WFMP:BYT_N 2;BIT_N 16;BN_F RI;BYT_O MSB;");
        payload.extend_from_slice(
            b"WFI \"Ch1, DC coupling, 1.0V/div\";NR_P 4;PT_F Y;XIN 2.5E-9;",
        );
        payload.extend_from_slice(b"XZE -5E-9;PT_O 2;YMU 0.02;YOF 5;YZE 0.25;:CURV ");
        let curve_len = (samples.len() * 2).to_string();
        payload.push(b'#');
        payload.push((curve_len.len() as u8 + b'0') as char as u8);
        payload.extend_from_slice(curve_len.as_bytes());
        for sample in samples {
            payload.extend_from_slice(&sample.to_be_bytes());
        }
        let source = source_file("synthetic", "isf");
        fs::write(&source, payload).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "isf");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 1);
        let expected = [-0.05, 0.15, 0.35, 0.55];
        for (i, want) in expected.iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-6, "i={i}");
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 2.5e-3).abs() < 1e-9, "dt_us={dt_us}");
        let _ = fs::remove_file(source);
    }

    #[test]
    fn tektronix_wfm_003_parses_dimension_and_curve_offsets() {
        let mut buf = vec![0u8; 1024];
        buf[0] = 0x0F;
        buf[1] = 0x0F;
        buf[2] = b':';
        put_bytes(&mut buf, 3, b"WFM#003");
        buf[15] = 2;
        put_i32_le(&mut buf, 16, 1024); // curve buffer offset
        put_bytes(&mut buf, 40, b"DPO7104");
        put_i32_le(&mut buf, 122, 2); // vector YT
        put_f64_le(&mut buf, 168, 0.01); // exp_dim1.dim_scale
        put_f64_le(&mut buf, 176, -1.0); // exp_dim1.dim_offset
        put_i32_le(&mut buf, 168 + 72, 0); // int16
        put_f64_le(&mut buf, 488, 1e-6); // imp_dim1.dim_scale
        put_f64_le(&mut buf, 496, 0.0); // imp_dim1.dim_offset
        put_u32_le(&mut buf, 504, 4); // dim_size
        put_u32_le(&mut buf, 808 + 14, 0); // data_start_offset
        put_u32_le(&mut buf, 808 + 18, 8); // postcharge_start_offset
        put_u32_le(&mut buf, 808 + 26, 8); // end_of_curve_buffer_offset
        let mut file_bytes = buf;
        for sample in [100i16, 200, 300, 400] {
            file_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let source = source_file("synthetic", "wfm");
        fs::write(&source, file_bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "tek-wfm003");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [0.0, 1.0, 2.0, 3.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-6, "i={i}");
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6, "dt_us={dt_us}");
        let _ = fs::remove_file(source);
    }

    #[test]
    fn lecroy_trc_handles_scpi_prefix_and_endianness() {
        for little_endian in [true, false] {
            let mut block = vec![0u8; 346];
            put_bytes(&mut block, 0, b"WAVEDESC");
            put_bytes(&mut block, 16, b"LECROY_2_3");
            let endian_u16 = |v: u16| if little_endian { v.to_le_bytes() } else { v.to_be_bytes() };
            put_bytes(&mut block, 32, &endian_u16(1)); // word
            put_bytes(&mut block, 34, &endian_u16(if little_endian { 1 } else { 0 }));
            let i32v = |v: i32| if little_endian { v.to_le_bytes() } else { v.to_be_bytes() };
            let f32v = |v: f32| if little_endian { v.to_le_bytes() } else { v.to_be_bytes() };
            put_bytes(&mut block, 36, &i32v(346));
            put_bytes(&mut block, 60, &i32v(8)); // wave_array_1_len
            put_bytes(&mut block, 76, b"WAVERUNNER");
            put_bytes(&mut block, 116, &i32v(4)); // wave_array_count
            put_bytes(&mut block, 144, &i32v(1));
            put_bytes(&mut block, 156, &f32v(0.5)); // vertical_gain
            put_bytes(&mut block, 160, &f32v(-1.0)); // vertical_offset
            put_bytes(&mut block, 176, &f32v(1e-9)); // horiz_interval
            let offset = -2e-9f64;
            let off_bytes = if little_endian { offset.to_le_bytes() } else { offset.to_be_bytes() };
            put_bytes(&mut block, 180, &off_bytes);
            put_bytes(&mut block, 344, &endian_u16(0));
            let mut file_bytes = b"#41024".to_vec(); // SCPI transport prefix
            file_bytes.extend_from_slice(&block);
            for sample in [0i16, 2, 4, 6] {
                file_bytes.extend_from_slice(&if little_endian {
                    sample.to_le_bytes()
                } else {
                    sample.to_be_bytes()
                });
            }
            let source = source_file("synthetic", "trc");
            fs::write(&source, &file_bytes).unwrap();
            let (meta, mut wave) = convert_and_open(&source, "trc");
            assert_eq!(meta[0] as usize, 4);
            for (i, want) in [1.0, 2.0, 3.0, 4.0].iter().enumerate() {
                assert!(
                    (wave.y(0.0, i as f64) - want).abs() < 1e-6,
                    "little={little_endian} i={i}"
                );
            }
            let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
            assert!((dt_us - 1e-3).abs() < 1e-9, "dt_us={dt_us}");
            let _ = fs::remove_file(source);
        }
    }

    fn push_agilent_waveform(
        body: &mut Vec<u8>,
        label: &str,
        points: u32,
        x_origin: f64,
        x_increment: f64,
        payload: &[f32],
    ) {
        let mut h = [0u8; 140];
        put_u32_le(&mut h, 0, 140);
        put_u32_le(&mut h, 4, 1);
        put_u32_le(&mut h, 8, 1);
        put_u32_le(&mut h, 12, points);
        put_f32_le(&mut h, 20, (points as f32) * (x_increment as f32));
        put_f64_le(&mut h, 24, x_origin);
        put_f64_le(&mut h, 32, x_increment);
        put_f64_le(&mut h, 40, x_origin);
        put_u32_le(&mut h, 48, 2);
        put_u32_le(&mut h, 52, 1);
        put_bytes(&mut h, 88, b"DSO-X 1102G:CNTEST");
        put_bytes(&mut h, 112, label.as_bytes());
        body.extend_from_slice(&h);
        let mut dh = [0u8; 12];
        put_u32_le(&mut dh, 0, 12);
        put_u16_le(&mut dh, 4, 1);
        put_u16_le(&mut dh, 6, 4);
        put_u32_le(&mut dh, 8, (payload.len() * 4) as u32);
        body.extend_from_slice(&dh);
        for v in payload {
            body.extend_from_slice(&v.to_le_bytes());
        }
    }

    #[test]
    fn keysight_ag10_bin_reads_multi_channel_float32() {
        let mut body = Vec::new();
        push_agilent_waveform(&mut body, "1", 4, -2e-6, 1e-6, &[1.0, 2.0, 3.0, 4.0]);
        push_agilent_waveform(&mut body, "2", 4, -2e-6, 1e-6, &[10.0, 20.0, 30.0, 40.0]);
        let mut file_bytes = b"AG10".to_vec();
        file_bytes.extend_from_slice(&((12 + body.len()) as u32).to_le_bytes());
        file_bytes.extend_from_slice(&2u32.to_le_bytes());
        file_bytes.extend_from_slice(&body);
        let source = source_file("synthetic", "bin");
        fs::write(&source, file_bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "agilent");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - (i + 1) as f64).abs() < 1e-6);
            assert!((wave.y(1.0, i as f64) - 10.0 * (i + 1) as f64).abs() < 1e-6);
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rigol_mso_and_dho_bin_container_layouts() {
        // RG01 MSO5000 container (12-byte file header, 140-byte waveform header).
        let mut body = Vec::new();
        push_agilent_waveform(&mut body, "CH1", 4, 2e-6, 1e-6, &[1.0, 2.0, 3.0, 4.0]);
        let mut mso = b"RG01".to_vec();
        mso.extend_from_slice(&((12 + body.len()) as u32).to_le_bytes());
        mso.extend_from_slice(&1u32.to_le_bytes());
        mso.extend_from_slice(&body);
        let source = source_file("synthetic-mso", "bin");
        fs::write(&source, mso).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "rigol-mso");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [1.0, 2.0, 3.0, 4.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-6);
        }
        let _ = fs::remove_file(source);

        // RG03 DHO container (16-byte file header, 16-byte data header).
        let mut body = Vec::new();
        for (label, values) in [
            ("CH1", [1.0f32, 2.0, 3.0, 4.0]),
            ("CH2", [10.0f32, 20.0, 30.0, 40.0]),
        ] {
            let mut h = [0u8; 140];
            put_u32_le(&mut h, 0, 140);
            put_u32_le(&mut h, 4, 1);
            put_u32_le(&mut h, 8, 1);
            put_u32_le(&mut h, 12, 4);
            put_f64_le(&mut h, 32, 1e-6);
            put_f64_le(&mut h, 40, 4e-6);
            put_u32_le(&mut h, 48, 2);
            put_u32_le(&mut h, 52, 1);
            put_bytes(&mut h, 88, b"DHO824");
            put_bytes(&mut h, 112, label.as_bytes());
            body.extend_from_slice(&h);
            let mut dh = [0u8; 16];
            put_u32_le(&mut dh, 0, 16);
            put_u16_le(&mut dh, 4, 1);
            put_u16_le(&mut dh, 6, 4);
            put_u64_le(&mut dh, 8, 16);
            body.extend_from_slice(&dh);
            for v in values {
                body.extend_from_slice(&v.to_le_bytes());
            }
        }
        let mut dho = b"RG03".to_vec();
        dho.extend_from_slice(&((16 + body.len()) as u64).to_le_bytes());
        dho.extend_from_slice(&2u32.to_le_bytes());
        dho.extend_from_slice(&body);
        let source = source_file("synthetic-dho", "bin");
        fs::write(&source, dho).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "rigol-dho");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - (i + 1) as f64).abs() < 1e-6);
            assert!((wave.y(1.0, i as f64) - 10.0 * (i + 1) as f64).abs() < 1e-6);
        }
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rigol_ds1000z_wfm_deinterleaves_channels_and_scales() {
        let mut file_bytes = vec![0u8; 280 + 8];
        put_bytes(&mut file_bytes, 0, &[0x01, 0xFF, 0xFF, 0xFF]);
        put_bytes(&mut file_bytes, 8, b"DS1054Z");
        put_bytes(&mut file_bytes, 28, b"00.04.04.SP4");
        put_i64_le(&mut file_bytes, 72, 0);
        file_bytes[88] = 0b0011; // CH1 + CH2
        put_u32_le(&mut file_bytes, 116, 8);
        put_f32_le(&mut file_bytes, 120, 0.25); // 250 MHz -> 4 ns/point
        let ch1 = 124usize;
        put_f32_le(&mut file_bytes, ch1 + 8, 2.0);
        put_f32_le(&mut file_bytes, ch1 + 12, 0.0);
        let ch2 = ch1 + 28;
        put_f32_le(&mut file_bytes, ch2 + 8, 1.0);
        put_f32_le(&mut file_bytes, ch2 + 12, 0.0);
        put_u32_le(&mut file_bytes, 256, 0);
        put_u32_le(&mut file_bytes, 260, 280);
        // stride 2: first enabled CH1 lives in byte 1, second enabled CH2 in byte 0.
        let rows: [[u8; 2]; 4] = [[127, 127], [117, 137], [127, 127], [117, 137]];
        for (i, [b0, b1]) in rows.iter().enumerate() {
            file_bytes[280 + i * 2] = *b0;
            file_bytes[280 + i * 2 + 1] = *b1;
        }
        let source = source_file("synthetic-ds1000z", "wfm");
        fs::write(&source, file_bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "ds1000z");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        // CH1: (raw-127)*2/20 - 0 + 2; CH2: (raw-127)*1/20 - 0 + 1.
        let ch1_vals = [2.0, 3.0, 2.0, 3.0];
        let ch2_vals = [1.0, 0.5, 1.0, 0.5];
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - ch1_vals[i]).abs() < 1e-5);
            assert!((wave.y(1.0, i as f64) - ch2_vals[i]).abs() < 1e-5);
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 0.004).abs() < 1e-6);
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rigol_ds1000e_wfm_scales_both_channels() {
        let mut file_bytes = vec![0u8; 276 + 8];
        put_bytes(&mut file_bytes, 0, &[0xA5, 0xA5, 0x00, 0x00]);
        put_u32_le(&mut file_bytes, 28, 4);
        file_bytes[49] = 1;
        file_bytes[73] = 1;
        put_f32_le(&mut file_bytes, 34 + 10, 1.0);
        put_f32_le(&mut file_bytes, 58 + 10, 1.0);
        put_i32_le(&mut file_bytes, 34 + 18, 250_000);
        put_i32_le(&mut file_bytes, 58 + 18, 500_000);
        put_f32_le(&mut file_bytes, 100, 1_000_000.0);
        put_u32_le(&mut file_bytes, 232, 4);
        put_bytes(&mut file_bytes, 276, &[125, 115, 135, 125]);
        put_bytes(&mut file_bytes, 280, &[125, 130, 120, 125]);
        let source = source_file("synthetic-ds1000e", "wfm");
        fs::write(&source, file_bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "ds1000e");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - [0.0, 0.1, -0.1, 0.0][i]).abs() < 1e-5);
            assert!((wave.y(1.0, i as f64) - [0.0, -0.1, 0.1, 0.0][i]).abs() < 1e-5);
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(source);
    }

    // Siglent format builders ported from the documented binary layouts.
    fn sig_scaled16(value: f64, magnitude: u32, unit: u32) -> [u8; 16] {
        let mut out = [0u8; 16];
        put_f64_le(&mut out, 0, value);
        put_u32_le(&mut out, 8, magnitude);
        put_u32_le(&mut out, 12, unit);
        out
    }
    fn sig_scaled40(value: f64, magnitude: u32, basic_unit: u32) -> [u8; 40] {
        let mut out = [0u8; 40];
        put_f64_le(&mut out, 0, value);
        put_u32_le(&mut out, 8, magnitude);
        for i in 0..7 {
            let v = match i {
                0 => basic_unit,
                1 => 1,
                2 => 1,
                4 => 1,
                6 => 1,
                _ => 0,
            };
            put_u32_le(&mut out, 12 + i * 4, v);
        }
        out
    }
    fn sig_scaled16x4(value: f64, mag: u32, unit: u32) -> Vec<u8> {
        (0..4).flat_map(|_| sig_scaled16(value, mag, unit)).collect()
    }
    fn sig_scaled40x4(value: f64, mag: u32, unit: u32) -> Vec<u8> {
        (0..4).flat_map(|_| sig_scaled40(value, mag, unit)).collect()
    }
    fn sig_ascii(text: &str, size: usize) -> Vec<u8> {
        let mut out = vec![0u8; size];
        let bytes = text.as_bytes();
        put_bytes(&mut out, 0, &bytes[..bytes.len().min(size)]);
        out
    }
    fn sig_build(revision: &str) -> Vec<u8> {
        let analog = [128u8, 153, 103, 128];
        let analog_v4 = [128u8, 158, 98, 128];
        let analog16: [u8; 8] = [0x00, 0x80, 0x1E, 0x80, 0xE2, 0x7F, 0x00, 0x80];
        match revision {
            "v0_1" => {
                let mut b = vec![0u8; 0x8A60 + 4];
                put_i32_le(&mut b, 0x44, 1);
                put_bytes(&mut b, 0x90, &sig_scaled16(1.0, 8, 0));
                put_bytes(&mut b, 0xA0, &sig_scaled16(0.0, 8, 0));
                put_bytes(&mut b, 0xA84, &sig_scaled16(1.0, 6, 14));
                put_bytes(&mut b, 0xA94, &sig_scaled16(0.0, 8, 14));
                put_u32_le(&mut b, 0xAA4, 4);
                put_bytes(&mut b, 0xAA8, &sig_scaled16(1.0, 10, 15));
                put_bytes(&mut b, 0x8A60, &analog);
                b
            }
            "v0_2" => {
                let mut b = vec![0u8; 0x932C + 4];
                put_i32_le(&mut b, 0x44, 1);
                put_bytes(&mut b, 0xB4, &sig_scaled16(1.0, 8, 0));
                put_bytes(&mut b, 0xC4, &sig_scaled16(0.0, 8, 0));
                put_bytes(&mut b, 0xDB8, &sig_scaled16(1.0, 6, 14));
                put_bytes(&mut b, 0xDC8, &sig_scaled16(0.0, 8, 14));
                put_u32_le(&mut b, 0xDD8, 4);
                put_bytes(&mut b, 0xDDC, &sig_scaled16(1.0, 10, 15));
                put_bytes(&mut b, 0x932C, &analog);
                b
            }
            "v1" => {
                let mut b = vec![0u8; 0x800 + 4];
                put_i32_le(&mut b, 0x00, 1);
                put_bytes(&mut b, 0x10, &sig_scaled16x4(1.0, 8, 0));
                put_bytes(&mut b, 0x50, &sig_scaled16x4(0.0, 8, 0));
                put_bytes(&mut b, 0xD4, &sig_scaled16(1.0, 6, 14));
                put_bytes(&mut b, 0xE4, &sig_scaled16(0.0, 8, 14));
                put_u32_le(&mut b, 0xF4, 4);
                put_bytes(&mut b, 0xF8, &sig_scaled16(1.0, 10, 15));
                put_bytes(&mut b, 0x800, &analog);
                b
            }
            "v2" => {
                let mut b = vec![0u8; 0x800 + 4];
                put_u32_le(&mut b, 0, 2);
                put_i32_le(&mut b, 0x04, 1);
                put_bytes(&mut b, 0x14, &sig_scaled40x4(1.0, 8, 0));
                put_bytes(&mut b, 0xB4, &sig_scaled40x4(0.0, 8, 0));
                put_bytes(&mut b, 0x198, &sig_scaled40(1.0, 6, 0));
                put_bytes(&mut b, 0x1C0, &sig_scaled40(0.0, 8, 0));
                put_u32_le(&mut b, 0x1E8, 4);
                put_bytes(&mut b, 0x1EC, &sig_scaled40(1.0, 10, 7));
                put_bytes(&mut b, 0x240, &[0u8; 32]);
                b[0x260] = 0;
                put_bytes(&mut b, 0x800, &analog);
                b
            }
            "v3" => {
                let mut b = vec![0u8; 0x800 + 8];
                put_u32_le(&mut b, 0, 3);
                put_i32_le(&mut b, 0x04, 1);
                put_bytes(&mut b, 0x14, &sig_scaled40x4(1.0, 8, 0));
                put_bytes(&mut b, 0xB4, &sig_scaled40x4(0.0, 8, 0));
                put_bytes(&mut b, 0x198, &sig_scaled40(1.0, 6, 0));
                put_bytes(&mut b, 0x1C0, &sig_scaled40(2.0, 6, 0));
                put_u32_le(&mut b, 0x1E8, 4);
                put_bytes(&mut b, 0x1EC, &sig_scaled40(1.0, 10, 7));
                put_bytes(&mut b, 0x240, &[0u8; 32]);
                b[0x260] = 1;
                b[0x261] = 0;
                put_i32_le(&mut b, 0x268, 10);
                put_i32_le(&mut b, 0x26C, 30);
                put_i32_le(&mut b, 0x270, 30);
                put_i32_le(&mut b, 0x274, 30);
                put_i32_le(&mut b, 0x278, 30);
                put_bytes(&mut b, 0x800, &analog16);
                b
            }
            "v4" => {
                let mut b = vec![0u8; 0x1000 + 4];
                put_u32_le(&mut b, 0, 4);
                put_u32_le(&mut b, 4, 0x1000);
                put_i32_le(&mut b, 0x08, 1);
                put_bytes(&mut b, 0x18, &sig_scaled40x4(1.0, 8, 0));
                put_bytes(&mut b, 0xB8, &sig_scaled40x4(0.0, 8, 0));
                put_bytes(&mut b, 0x19C, &sig_scaled40(1.0, 6, 0));
                put_bytes(&mut b, 0x1C4, &sig_scaled40(2.0, 6, 0));
                put_u32_le(&mut b, 0x1EC, 4);
                put_bytes(&mut b, 0x1F0, &sig_scaled40(1.0, 10, 7));
                for i in 0..4 {
                    put_f64_le(&mut b, 0x244 + i * 8, 1.0);
                }
                b[0x264] = 0;
                b[0x265] = 0;
                put_i32_le(&mut b, 0x26C, 10);
                for i in 0..4 {
                    put_i32_le(&mut b, 0x270 + i * 4, 30);
                }
                put_bytes(&mut b, 0x1000, &analog_v4);
                b
            }
            "v5" => {
                let mut b = vec![0u8; 0x1BA2];
                put_u32_le(&mut b, 0, 5);
                put_i32_le(&mut b, 0x76, 1);
                put_bytes(&mut b, 0xAB, &sig_scaled16(1.0, 8, 0));
                put_bytes(&mut b, 0xBC, &sig_scaled16(0.0, 8, 0));
                put_bytes(&mut b, 0x1B68, &sig_scaled16(1.0, 6, 14));
                put_bytes(&mut b, 0x1B78, &sig_scaled16(0.0, 8, 14));
                put_u32_le(&mut b, 0x1B88, 4);
                put_bytes(&mut b, 0x1B92, &sig_scaled16(1.0, 10, 15));
                put_bytes(&mut b, 0x800, &analog);
                b
            }
            "v6" => {
                let mut b = Vec::new();
                b.extend_from_slice(&put_pack_v6_file_header());
                b.extend_from_slice(&put_pack_v6_waveform_header());
                b.extend_from_slice(&analog);
                b
            }
            _ => unreachable!(),
        }
    }
    fn put_pack_v6_file_header() -> [u8; 108] {
        let mut b = [0u8; 108];
        put_u32_le(&mut b, 0, 6);
        put_u16_le(&mut b, 4, 108);
        put_u16_le(&mut b, 6, 0);
        put_bytes(&mut b, 8, &sig_ascii("SDS1002X-E", 32));
        put_bytes(&mut b, 40, &sig_ascii("SN000001", 32));
        put_bytes(&mut b, 72, &sig_ascii("V1.3.27", 32));
        put_u32_le(&mut b, 104, 1);
        b
    }
    fn put_pack_v6_waveform_header() -> [u8; 264] {
        let mut b = [0u8; 264];
        put_u32_le(&mut b, 0, 0);
        put_u32_le(&mut b, 4, 264);
        put_u32_le(&mut b, 8, 0);
        put_u16_le(&mut b, 12, 0);
        put_u16_le(&mut b, 14, 1);
        put_bytes(&mut b, 16, &sig_ascii("CH1", 16));
        put_f64_le(&mut b, 80, 1e-6);
        put_f64_le(&mut b, 104, 1e-6);
        put_f64_le(&mut b, 160, 1.0);
        put_f64_le(&mut b, 176, 128.0);
        put_f64_le(&mut b, 184, 0.04);
        put_u32_le(&mut b, 240, 0);
        put_u32_le(&mut b, 244, 0);
        put_u64_le(&mut b, 248, 4);
        put_u64_le(&mut b, 256, 4);
        b
    }

    #[test]
    fn siglent_all_documented_bin_revisions_import() {
        for revision in ["v0_1", "v0_2", "v1", "v2", "v3", "v4", "v5", "v6"] {
            let ext = if revision == "v4" { "dat" } else { "bin" };
            let source = source_file(&format!("siglent-{revision}"), ext);
            fs::write(&source, sig_build(revision)).unwrap();
            let (meta, mut wave) = convert_and_open(&source, &format!("siglent-{revision}"));
            assert_eq!(meta[0] as usize, 4, "{revision} rows");
            assert_eq!(meta[1] as usize, 1, "{revision} channels");
            for (i, want) in [0.0, 1.0, -1.0, 0.0].iter().enumerate() {
                let got = wave.y(0.0, i as f64);
                assert!(
                    (got - want).abs() < 1e-4,
                    "{revision} sample {i}: got {got}, want {want}"
                );
            }
            let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
            assert!((dt_us - 1.0).abs() < 1e-6, "{revision} dt_us={dt_us}");
            let _ = fs::remove_file(source);
        }
    }

    #[test]
    fn rohde_schwarz_rtp_xml_and_payload_import() {
        let metadata = source_file("rs-meta", "bin");
        let payload_path = format!("{}.Wfm.bin", &metadata.to_string_lossy()[..metadata.to_string_lossy().len() - 4]);
        let xml = r#"<?xml version="1.0" standalone="no"?>
<Database FWVersion="4.80.1.0" SaveItemType="Data">
  <Group>
    <Prop Name="SignalFormat" Value="eRS_SIGNAL_FORMAT_FLOAT"/>
    <Prop Name="TraceType" Value="eRS_TRACE_TYPE_NORMAL"/>
    <Prop Name="NumberOfAcquisitions" Value="1"/>
    <Prop Name="RecordLength" Value="4"/>
    <Prop Name="SignalHardwareRecordLength" Value="6"/>
    <Prop Name="LeadingSettlingSamples" Value="1"/>
    <Prop Name="XStart" Value="-2e-6"/>
    <Prop Name="XStop" Value="2e-6"/>
    <Prop Name="Source" Value="eRS_SIGNAL_SOURCE_CH1_TR1"/>
    <Prop Name="MultiChannelExport" Value="eRS_ONOFF_OFF"/>
  </Group>
</Database>"#;
        fs::write(&metadata, xml).unwrap();
        let mut payload = Vec::new();
        payload.extend_from_slice(&4u32.to_le_bytes());
        payload.extend_from_slice(&6u32.to_le_bytes());
        for v in [99.0f32, 1.0, 2.0, 3.0, 4.0, 88.0] {
            payload.extend_from_slice(&v.to_le_bytes());
        }
        fs::write(&payload_path, payload).unwrap();
        let (meta, mut wave) = convert_and_open(&metadata, "rs");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [1.0, 2.0, 3.0, 4.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-5);
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(metadata);
        let _ = fs::remove_file(payload_path);
    }

    #[test]
    fn yokogawa_wfm_and_hdr_wvf_import() {
        // Single-file ASCII-header .wfm.
        let mut yoko = b"YOKOGAWA WFM\nHDR NR_PT:4,PT_O:2,XIN:5e-9,YMU:0.5,YOF:-0.25,BIT:32,BYT:4,\n".to_vec();
        for v in [0.0f32, 1.0, -2.0, 4.0] {
            yoko.extend_from_slice(&v.to_le_bytes());
        }
        let source = source_file("synthetic-yoko", "wfm");
        fs::write(&source, yoko).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "yokogawa-wfm");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [-0.25, 0.25, -1.25, 1.75].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-5);
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 0.005).abs() < 1e-9);
        let _ = fs::remove_file(source);

        // Two-file .hdr + .wvf.
        let hdr = source_file("synthetic-yoko", "hdr");
        let wvf = hdr.with_extension("wvf");
        let hdr_text = "$PublicInfo\nFormatVersion 1.11\nModel DL1640\nEndian Big\nDataFormat TRACE\nGroupNumber 1\nTraceTotalNumber 2\nDataOffset 0\n$Group1\nTraceNumber 2\nBlockNumber 1\nTraceName CH1 CH2\nBlockSize 4 4\nVResolution 0.1 0.5\nVOffset 0.0 -1.0\nVDataType IS2 IS2\nHResolution 1e-6 1e-6\nHOffset 0.0 0.0\n";
        fs::write(&hdr, hdr_text).unwrap();
        let mut wvf_bytes = Vec::new();
        for v in [100i16, 200, 300, 400, 10, 20, 30, 40] {
            wvf_bytes.extend_from_slice(&v.to_be_bytes());
        }
        fs::write(&wvf, wvf_bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&hdr, "yokogawa-hdr");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - 10.0 * (i + 1) as f64).abs() < 1e-4);
            assert!((wave.y(1.0, i as f64) - (4.0 + 5.0 * i as f64)).abs() < 1e-4);
        }
        let _ = fs::remove_file(hdr);
        let _ = fs::remove_file(wvf);
    }

    fn assert_headerless_capture(ext: &str, text: &str) {
        let source = source_file("headerless", ext);
        fs::write(&source, text).unwrap();
        let (_, mut wave) = convert_and_open(&source, "headerless");
        assert_eq!(wave.header.rows, 4);
        assert_eq!(wave.header.channels, 2);
        assert!((wave.header.step - 1000.0).abs() < 1e-6);
        assert!((wave.header.span - 3000.0).abs() < 1e-6);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - (i as f64 + 1.5)).abs() < 1e-6);
            assert!((wave.y(1.0, i as f64) - (i as f64 - 2.25)).abs() < 1e-6);
        }
        let wfm = wave.path.clone();
        drop(wave);
        let _ = fs::remove_file(source);
        let _ = fs::remove_file(wfm);
    }

    const DECIMAL_COMMA: &str = "0,000;1,500;-2,250\n\
                                 0,001;2,500;-1,250\n\
                                 0,002;3,500;-0,250\n\
                                 0,003;4,500;0,750\n";

    #[test]
    fn headerless_semicolon_with_decimal_commas() {
        assert_headerless_capture("csv", DECIMAL_COMMA);
    }

    #[test]
    fn headerless_tab_with_decimal_commas() {
        assert_headerless_capture("tsv", &DECIMAL_COMMA.replace(';', "\t"));
    }

    #[test]
    fn headerless_comma_with_tab_padding() {
        assert_headerless_capture("csv", &DECIMAL_COMMA.replace(',', ".").replace(';', ",\t"));
    }

    #[test]
    fn semicolon_csv_with_decimal_comma_imports() {
        let source = source_file("euro", "csv");
        let text = "Model;RTB2004\nTime (s);CH1 (V);CH2 (V)\n0,000;1,500;-2,250\n0,001;2,500;-1,250\n0,002;3,500;-0,250\n0,003;4,500;0,750\n";
        fs::write(&source, text).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "euro-csv");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for (i, want) in [1.5, 2.5, 3.5, 4.5].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-6);
        }
        for (i, want) in [-2.25, -1.25, -0.25, 0.75].iter().enumerate() {
            assert!((wave.y(1.0, i as f64) - want).abs() < 1e-6);
        }
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rigol_ds2000_and_ds4000_wfm_parse() {
        // DS2000 (412-byte header, a5 a5 38 00).
        let mut ds2k = vec![0u8; 504];
        put_bytes(&mut ds2k, 0, &[0xA5, 0xA5, 0x38, 0x00]);
        put_bytes(&mut ds2k, 4, b"DS2072A");
        put_f32_le(&mut ds2k, 96, 1_000_000.0);
        put_u32_le(&mut ds2k, 68, 500);
        put_u32_le(&mut ds2k, 244, 4);
        put_u32_le(&mut ds2k, 248, 0);
        put_u32_le(&mut ds2k, 252, 4);
        ds2k[124] = 1; // enabled_temp
        put_f32_le(&mut ds2k, 124 + 8, 2.0);
        put_bytes(&mut ds2k, 500, &[127, 117, 137, 127]);
        let source = source_file("synthetic-ds2000", "wfm");
        fs::write(&source, ds2k).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "ds2000");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [0.0, -0.8, 0.8, 0.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-5, "ds2k i={i}");
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(source);

        // DS4000 (603-byte metadata, a5 a5 38 00, model DS4xxx).
        let mut ds4k = vec![0u8; 644];
        put_bytes(&mut ds4k, 0, &[0xA5, 0xA5, 0x38, 0x00]);
        put_bytes(&mut ds4k, 4, b"DS4024");
        ds4k[64] = 0x01; // CH1 enabled mask
        put_u32_le(&mut ds4k, 68, 640);
        put_f32_le(&mut ds4k, 100, 1_000_000.0);
        put_u32_le(&mut ds4k, 268, 4);
        put_i64_le(&mut ds4k, 568, 0);
        ds4k[124] = 1;
        put_f32_le(&mut ds4k, 124 + 8, 3.2); // /32 => 0.1 V/count
        put_bytes(&mut ds4k, 640, &[127, 117, 137, 127]);
        let source = source_file("synthetic-ds4000", "wfm");
        fs::write(&source, ds4k).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "ds4000");
        assert_eq!(meta[0] as usize, 4);
        for (i, want) in [0.0, -1.0, 1.0, 0.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-5, "ds4k i={i}");
        }
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rigol_dho_wfm_decompresses_metadata_and_calibrates_samples() {
        use flate2::write::ZlibEncoder;
        use flate2::Compression;
        use std::io::Write as _;

        let mut content = vec![0u8; 46];
        put_i64_le(&mut content, 1, 7_500_000_000); // 0.01 V/count (DHO1000 scale / 7.5e11)
        put_i64_le(&mut content, 38, 0); // v_center = 0
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&content).unwrap();
        let compressed = encoder.finish().unwrap();
        let raw_len = 64usize;
        assert!(compressed.len() <= raw_len);

        let mut file_bytes = vec![0u8; 24]; // opaque file header
        let mut bh = [0u8; 12];
        put_u16_le(&mut bh, 0, 1); // block_id / CH1
        put_u16_le(&mut bh, 2, 9); // DHO1000 channel params
        put_u16_le(&mut bh, 4, 46); // decompressed size
        put_u16_le(&mut bh, 6, compressed.len() as u16);
        put_u16_le(&mut bh, 8, raw_len as u16);
        file_bytes.extend_from_slice(&bh);
        let mut raw_block = vec![0u8; raw_len];
        put_bytes(&mut raw_block, 0, &compressed);
        file_bytes.extend_from_slice(&raw_block);
        file_bytes.extend_from_slice(&[0u8; 12]); // terminator block
        file_bytes.extend_from_slice(&[0u8; 80]); // zero padding before data section
        let mut dh = [0u8; 40];
        put_u64_le(&mut dh, 0, 4);
        put_u32_le(&mut dh, 16, 100); // 100 ticks * 10 ns = 1 us
        put_u32_le(&mut dh, 24, 4);
        file_bytes.extend_from_slice(&dh);
        for sample in [32768u16, 32778, 32758, 32768] {
            file_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let bytes = file_bytes;
        // Sanity: DHO proprietary .wfm magic is 02 00 00 00.
        // The leading 24-byte header is opaque; set the signature used for detection.
        let mut bytes = bytes;
        bytes[0] = 0x02;
        let source = source_file("synthetic-dho-wfm", "bin");
        fs::write(&source, bytes).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "dho-wfm");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 1);
        for (i, want) in [0.0, 0.1, -0.1, 0.0].iter().enumerate() {
            assert!((wave.y(0.0, i as f64) - want).abs() < 1e-4, "i={i}");
        }
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 1.0).abs() < 1e-6);
        let _ = fs::remove_file(source);
    }

    #[test]
    fn rohde_schwarz_multichannel_int16_scaling() {
        let metadata = source_file("rs-multi", "bin");
        let payload_path = format!(
            "{}.Wfm.bin",
            &metadata.to_string_lossy()[..metadata.to_string_lossy().len() - 4]
        );
        let xml = r#"<?xml version="1.0"?>
<Database FWVersion="4.80.1.0" SaveItemType="Data">
  <Group>
    <Prop Name="SignalFormat" Value="eRS_SIGNAL_FORMAT_INT16BIT"/>
    <Prop Name="TraceType" Value="eRS_TRACE_TYPE_NORMAL"/>
    <Prop Name="NumberOfAcquisitions" Value="1"/>
    <Prop Name="RecordLength" Value="4"/>
    <Prop Name="SignalHardwareRecordLength" Value="4"/>
    <Prop Name="LeadingSettlingSamples" Value="0"/>
    <Prop Name="XStart" Value="-2e-6"/>
    <Prop Name="XStop" Value="2e-6"/>
    <Prop Name="MultiChannelExport" Value="eRS_ONOFF_ON"/>
    <Prop Name="MultiChannelExportState" I_0="eRS_ONOFF_ON" I_1="eRS_ONOFF_ON" I_2="eRS_ONOFF_OFF" I_3="eRS_ONOFF_OFF"/>
    <Prop Name="MultiChannelSource" I_0="eRS_SIGNAL_SOURCE_CH1_TR1" I_1="eRS_SIGNAL_SOURCE_CH2_TR1" I_2="eRS_SIGNAL_SOURCE_NONE" I_3="eRS_SIGNAL_SOURCE_NONE"/>
    <Prop Name="MultiChannelVerticalScale" StepFactor="10" I_0="1" I_1="2" I_2="0" I_3="0"/>
    <Prop Name="MultiChannelVerticalPosition" I_0="0" I_1="0" I_2="0" I_3="0"/>
    <Prop Name="MultiChannelVerticalOffset" I_0="0" I_1="0" I_2="0" I_3="0"/>
    <Prop Name="NofQuantisationLevels" Value="100"/>
  </Group>
</Database>"#;
        fs::write(&metadata, xml).unwrap();
        let mut payload = Vec::new();
        payload.extend_from_slice(&1u32.to_le_bytes()); // int16 format code
        payload.extend_from_slice(&4u32.to_le_bytes()); // hardware record length
        for value in [0i16, 0, 10, 10, 20, 20, 30, 30] {
            payload.extend_from_slice(&value.to_le_bytes());
        }
        fs::write(&payload_path, payload).unwrap();
        let (meta, mut wave) = convert_and_open(&metadata, "rs-multi");
        assert_eq!(meta[0] as usize, 4);
        assert_eq!(meta[1] as usize, 2);
        for i in 0..4 {
            assert!((wave.y(0.0, i as f64) - i as f64).abs() < 1e-5, "ch1 i={i}");
            assert!((wave.y(1.0, i as f64) - 2.0 * i as f64).abs() < 1e-5, "ch2 i={i}");
        }
        let _ = fs::remove_file(metadata);
        let _ = fs::remove_file(payload_path);
    }

    #[test]
    fn tektronix_isf_envelope_mode_averages_min_max_pairs() {
        let samples: [i16; 4] = [-10, 10, 20, 40];
        let mut payload = Vec::new();
        payload.extend_from_slice(
            b":WFMP:BYT_N 2;BIT_N 16;BN_F RI;BYT_O MSB;NR_P 2;PT_F ENV;XIN 1E-6;XZE 0;PT_O 0;YMU 0.1;YOF 0;YZE 0;:CURV ",
        );
        let curve_len = (samples.len() * 2).to_string();
        payload.push(b'#');
        payload.push(b'0' + curve_len.len() as u8);
        payload.extend_from_slice(curve_len.as_bytes());
        for sample in samples {
            payload.extend_from_slice(&sample.to_be_bytes());
        }
        let source = source_file("synthetic-env", "dat");
        fs::write(&source, payload).unwrap();
        let (meta, mut wave) = convert_and_open(&source, "isf-env");
        assert_eq!(meta[0] as usize, 2);
        assert!((wave.y(0.0, 0.0) - 0.0).abs() < 1e-5);
        assert!((wave.y(0.0, 1.0) - 3.0).abs() < 1e-5);
        let dt_us = wave.time_at(1).unwrap() - wave.time_at(0).unwrap();
        assert!((dt_us - 2.0).abs() < 1e-6);
        let _ = fs::remove_file(source);
    }

    #[test]
    fn trace_smoothing_preserves_waveform_shape_and_points() {
        let mut text = String::from("time_us,ch1_V\n0,0\n1,10\n2,0\n");
        let (csv, wfm) = convert_text("smooth-raw", text.as_bytes()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let span = wave.header.span;
        let raw = wave
            .trace(0.0, vec![0.0, span, -1.0, 1.0, 0.0, 0.0, 100.0, 200.0, 1.0, 0.0])
            .unwrap();
        let smooth = wave
            .trace(0.0, vec![0.0, span, -1.0, 1.0, 0.0, 0.0, 100.0, 200.0, 1.0, 1.0])
            .unwrap();
        assert!(raw.contains("L50 -900"), "raw={raw}");
        assert!(smooth.contains("C") && smooth.contains(" 50 -900"), "smooth={smooth}");
        assert!(!smooth.contains(" -400"), "smooth moved the peak: {smooth}");
        assert_ne!(raw, smooth);
        // Smoothing is display-only: sample data and measurements stay exact.
        assert!((wave.y(0.0, 1.0) - 10.0).abs() < 1e-6);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);

        text.clear();
        text.push_str("time_us,ch1_V\n");
        for i in 0..1000 {
            let value = if i % 2 == 0 { 0.0 } else { 1.0 };
            text.push_str(&format!("{}, {value}\n", i * 10));
        }
        let (csv, wfm) = convert_text("smooth-columns", text.as_bytes()).unwrap();
        let mut wave = open_test_wave(&wfm);
        let span = wave.header.span;
        let raw = wave
            .trace(0.0, vec![0.0, span, -1.0, 2.0, 0.0, 0.0, 200.0, 100.0, 1.0, 0.0])
            .unwrap();
        let smooth = wave
            .trace(0.0, vec![0.0, span, -1.0, 2.0, 0.0, 0.0, 200.0, 100.0, 1.0, 1.0])
            .unwrap();
        // Dense M4 envelope views must keep their exact min/max geometry.
        assert_eq!(raw, smooth);
        let _ = fs::remove_file(csv);
        let _ = fs::remove_file(wfm);
    }

#[test]
fn guide_snaps_use_real_timestamps_and_nearest_visible_intersection() {
    let csv = temp_file("guides.csv");
    let wfm = temp_file("guides.wfm");
    let mut rows = String::from("0,0,4\n0.000001,4,0\n0.000004,0,4\n");
    for i in 5..1000 {
        rows.push_str(&format!("{},0,4\n", i as f64 * 1e-6));
    }
    rows.push_str("0.001,4,0\n");
    fs::write(&csv, rows).unwrap();
    WaveFile::convert_wave_sync(csv.to_str().unwrap(), wfm.to_str().unwrap()).unwrap();
    let mut wave = WaveFile::open_sync(wfm.to_str().unwrap().into()).unwrap();
    let mut check = |time, left, right, levels: &[f64], expected: f64, target| {
        let snap = wave.snap_sync(time, left, right, levels).unwrap();
        assert!((snap[0] - expected).abs() < 1e-7, "{snap:?} expected {expected}");
        assert_eq!(snap[1], target);
    };
    check(2.8, 0., 1000., &[], 4., -1.);
    check(2.8, 0., 1000., &[0., 2., 1., 2.5], 2.875, 1.);
    check(2.8, 2.7, 5., &[0., 2.], 4., -1.);
    check(3.1, 0., 1000., &[0., 9.], 4., -1.);
    check(10., 0., 1000., &[0., 2.], 2.5, 0.);
    check(510., 0., 1000., &[0., 2.], 999.5, 0.);
    check(10.4, 0., 1000., &[0., 0.], 10.4, 0.);
    fs::remove_file(csv).unwrap();
    fs::remove_file(wfm).unwrap();
}

#[test]
fn long_trace_includes_isolated_spikes_and_cross_block_edges() {
    let file = temp_file("full.wfm");
    let n = 2_000_003;
    let mut writer = ingest::WaveWriter::new(&file, &file, 2, 0, 0, "scan-test").unwrap();
    for i in 0..n {
        let spike = if i == 32_769 { 5.0 } else { 0.0 };
        let pulse = if (CHUNK_ROWS - 3..CHUNK_ROWS + 4).contains(&i) { 1.0 } else { 0.0 };
        writer.push_row(i as f64, &[spike, pulse]).unwrap();
    }
    writer.finish().unwrap();
    let mut wave = open_test_wave(&file);
    let settings = [1., 0., 10., 50., 90., 0.];
    let scan = wave.configured_stats_sync(&[0., 1.], 0., n as f64, &settings).unwrap();
    assert_eq!(&scan[..2], &[n as f64, n as f64]);
    assert_eq!(scan[2 + 1], 5.);
    assert_eq!(scan[2 + 18], 1.);
    assert_eq!(scan[2 + measure::DETAIL_FIELDS + 14], 7.);
    let preview = wave.configured_stats_sync(&[0.], 0., n as f64, &[0., 0., 10., 50., 90., 0.]).unwrap();
    assert_eq!(preview[1], STATS_SAMPLE_LIMIT as f64);
    assert_eq!(preview[3], 0.);
    let hits = wave.trigger_page_sync(&[0., 3., 1., 2.5, 0., 2., 0., 0., 0., 0.], 0., 0., n as f64, 0).unwrap();
    assert_eq!(hits, vec![1., 32_769.5]);
    let pulses = wave.trigger_page_sync(&[1., 2., 2., 0.5, 0., 7., 0., 0., 0., 0.], 0., 0., n as f64, 0).unwrap();
    assert_eq!(pulses, vec![1., CHUNK_ROWS as f64 + 3.5]);
    let _ = fs::remove_file(file);
}

#[test]
fn detailed_settings_hysteresis_and_cycle_statistics() {
    let file = temp_file("levels.wfm");
    let mut writer = ingest::WaveWriter::new(&file, &file, 3, 0, 0, "levels-test").unwrap();
    for i in 0..600_001 {
        let ramp = ((i as f32 - 20.) / 10.).clamp(0., 1.);
        let noisy = match i { 0..=10 => 0., 11 | 13 => 0.51, 12 | 14 => 0.49, _ => 1. };
        let pulse = if i % 100 < (if i == 20_000 || (20_001..20_050).contains(&i) { 5 } else { 50 }) { 1. } else { 0. };
        writer.push_row(i as f64, &[ramp, noisy, pulse]).unwrap();
    }
    writer.finish().unwrap();
    let mut wave = open_test_wave(&file);
    let row = |wave: &mut WaveFile, channel, end, options: &[f64]| {
        wave.configured_stats_sync(&[channel], 0., end, options).unwrap()[2..].to_vec()
    };
    let settings = [1., 0., 20., 50., 80., 0.];
    assert!((row(&mut wave, 0., 50., &settings)[12] - 6.).abs() < 1e-5);
    assert!((row(&mut wave, 0., 50., &[1., 1., 0.1, 0.5, 0.9, 0.])[12] - 8.).abs() < 1e-5);
    assert_eq!(row(&mut wave, 1., 50., &settings)[18], 3.);
    assert_eq!(row(&mut wave, 1., 50., &[1., 1., 0.1, 0.5, 0.9, 0.05])[18], 1.);
    let cycles = row(&mut wave, 2., 600_000., &settings);
    assert_eq!(cycles[22], 5999.);
    assert_eq!(cycles[43 + 1], 5.);
    assert_eq!(cycles[43 + 5], 19_999.5);
    let hits = wave.trigger_page_sync(&[2., 0., 0., 0.5, 0., 0.], 0., 0., 600_000., 1).unwrap();
    assert_eq!(hits[0], 6001.);
    assert_eq!(hits[1], 49_999.5);
    assert_eq!(hits.len(), 501);
    let _ = fs::remove_file(file);
}
