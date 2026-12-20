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
            reference: None,
            reference_data: None,
            time_cache: LruCache::new(TIME_CHUNK_CACHE),
            value_cache: ValueChunkCache::new(VALUE_CACHE_BUDGET_BYTES),
            tile_cache: LruCache::new(BUCKET_TILE_CACHE),
        }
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
