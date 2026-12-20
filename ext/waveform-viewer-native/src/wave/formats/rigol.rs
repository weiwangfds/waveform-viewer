//! Rigol oscilloscope binary formats: DS1000Z, DS1000E/D, DHO `.bin`/`.wfm`,
//! and MSO5000 / MSO7000 / MSO8000 `.bin`.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use flate2::read::ZlibDecoder;

use super::super::formats::util::{
    cstr, read_at, Endian, SampleEncoding, SampleSource, WaveSpec,
};
use super::util::ChannelSpec;
use super::PreparedWave;

const LE: Endian = Endian::Little;

fn approx_same(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0)
}

fn channel_slot_from_label(label: &str, fallback: usize) -> usize {
    let upper = label.trim().to_ascii_uppercase();
    if upper.starts_with("LA") {
        return usize::MAX;
    }
    let digits = upper
        .strip_prefix("CH")
        .or_else(|| upper.strip_prefix('C'))
        .unwrap_or(upper.as_str());
    digits
        .parse::<usize>()
        .ok()
        .filter(|n| *n >= 1 && *n <= 64)
        .map(|n| n - 1)
        .unwrap_or(fallback)
}

fn finalize_channels(
    mut channels: Vec<(usize, ChannelSpec)>,
    rows: u64,
    start_sec: f64,
    step_sec: f64,
    file: File,
    name: &'static str,
) -> Result<PreparedWave, String> {
    if channels.is_empty() {
        return Err(format!("{name} 文件中没有可用的模拟通道"));
    }
    if channels.len() > super::super::MAX_CHANNELS {
        return Err(format!("{name} 通道数超过上限"));
    }
    if !step_sec.is_finite() || step_sec <= 0.0 {
        return Err(format!("{name} 文件采样间隔无效：{step_sec}"));
    }
    channels.sort_by_key(|(slot, _)| *slot);
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: channels.into_iter().map(|(_, c)| c).collect(),
            rows,
            start_sec,
            step_sec,
        },
        name,
    })
}

/// Rigol MSO5000 / MSO7000 / MSO8000 / DHO800 / DHO1000 `.bin` containers.
pub(super) fn parse_rg_bin(
    mut file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    if prefix.len() < 12 || &prefix[..2] != b"RG" {
        return Err("不是有效的 Rigol .bin 文件".into());
    }
    let version = std::str::from_utf8(&prefix[2..4]).unwrap_or("").trim().to_owned();
    let is_dho = version == "03" || (version != "01" && prefix.len() >= 16 && {
        let file_size = file.metadata().map_err(|e| e.to_string())?.len();
        LE.read_u64(prefix, 4) == Some(file_size)
    });
    let is_mso_7_8 = version == "01" && prefix.len() >= 16 && LE.read_u32(prefix, 12) == Some(128);
    let (header_len, n_waveforms) = if is_dho {
        (16u64, LE.read_u32(prefix, 12).unwrap_or(0) as usize)
    } else {
        (12u64, LE.read_u32(prefix, 8).unwrap_or(0) as usize)
    };
    if n_waveforms == 0 || n_waveforms > 10_000 {
        return Err(format!("Rigol .bin 文件声明的波形数量无效：{n_waveforms}"));
    }
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut offset = header_len;
    let mut channels: Vec<(usize, ChannelSpec)> = Vec::new();
    let mut rows = 0u64;
    let mut start_sec = 0.0f64;
    let mut step_sec = 0.0f64;
    let mut has_time = false;
    for wf_index in 0..n_waveforms {
        let header_len_bytes = if is_dho {
            140usize
        } else {
            read_at(&mut file, offset, 4, "Rigol 波形头")?
                .get(0..4)
                .and_then(|b| LE.read_u32(b, 0))
                .unwrap_or(140) as usize
        };
        if header_len_bytes < 128 || header_len_bytes > 1_000_000 {
            return Err(format!("Rigol 波形 {wf_index} 头长度无效：{header_len_bytes}"));
        }
        let header = read_at(&mut file, offset, header_len_bytes, "Rigol 波形头")?;
        let wfm_type = LE.read_u32(&header, 4).unwrap_or(0);
        let n_pts = LE.read_u32(&header, 12).unwrap_or(0) as u64;
        let x_increment = LE.read_f64(&header, 32).unwrap_or(0.0);
        let x_origin = LE.read_f64(&header, 40).unwrap_or(0.0);
        let label = if is_dho {
            let name = cstr(&header, 112, 16);
            if name.is_empty() { format!("CH{}", wf_index + 1) } else { name }
        } else {
            let name = cstr(&header, 112, 16);
            if name.is_empty() { format!("CH{}", wf_index + 1) } else { name }
        };
        offset += header_len_bytes as u64;
        let (data_offset, buffer_type, bytes_per_point, buffer_size) = if is_dho {
            let dh = read_at(&mut file, offset, 16, "Rigol DHO 数据头")?;
            let dh_size = LE.read_u32(&dh, 0).unwrap_or(0).max(16) as u64;
            let buffer_type = LE.read_u16(&dh, 4).unwrap_or(0);
            let bpp = LE.read_u16(&dh, 6).unwrap_or(0);
            let size = LE.read_u64(&dh, 8).unwrap_or(0);
            (offset + dh_size, buffer_type, bpp, size)
        } else {
            let dh = read_at(&mut file, offset, 12, "Rigol 数据头")?;
            let dh_size = LE.read_u32(&dh, 0).unwrap_or(0).max(12) as u64;
            let buffer_type = LE.read_u16(&dh, 4).unwrap_or(0);
            let bpp = LE.read_u16(&dh, 6).unwrap_or(0);
            let size = u64::from(LE.read_u32(&dh, 8).unwrap_or(0));
            (offset + dh_size, buffer_type, bpp, size)
        };
        let next_offset = data_offset
            .checked_add(buffer_size)
            .ok_or_else(|| "Rigol 数据偏移溢出".to_owned())?;
        if next_offset > file_len {
            return Err(format!("Rigol 波形 {wf_index} 数据超出文件长度"));
        }
        offset = next_offset;
        let is_logic = wfm_type == 6
            || label.to_ascii_uppercase().starts_with("LA")
            || buffer_type == 6;
        if is_logic {
            continue;
        }
        if !matches!(buffer_type, 1 | 2 | 3) || bytes_per_point != 4 {
            continue;
        }
        if n_pts == 0 {
            continue;
        }
        if !x_increment.is_finite() || x_increment <= 0.0 {
            return Err(format!("Rigol 波形 {wf_index} 采样间隔无效：{x_increment}"));
        }
        // Both the MSO5000-family RG01 export and the DHO RG03 export use
        // x_origin as a positive pre-trigger distance in the scope's frame.
        let t0 = -x_origin;
        if !has_time {
            rows = n_pts;
            start_sec = t0;
            step_sec = x_increment;
            has_time = true;
        } else if rows != n_pts || !approx_same(start_sec, t0) || !approx_same(step_sec, x_increment) {
            return Err(
                "Rigol .bin 各通道的时间轴不一致，暂不支持分段/历史捕获".into(),
            );
        }
        let slot = channel_slot_from_label(&label, wf_index);
        if slot != usize::MAX {
            channels.push((
                slot,
                ChannelSpec::single(SampleSource::new(
                    data_offset,
                    SampleEncoding::F32Le,
                    1.0,
                    0.0,
                )),
            ));
        }
    }
    if !has_time {
        return Err("Rigol .bin 文件中没有可用的模拟 float32 波形".into());
    }
    finalize_channels(
        channels,
        rows,
        start_sec,
        step_sec,
        file,
        if is_dho { "Rigol DHO BIN" } else if is_mso_7_8 { "Rigol MSO7000/8000 BIN" } else { "Rigol MSO5000 BIN" },
    )
}

fn decompress_block(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut decoder = ZlibDecoder::new(bytes);
    if decoder.read_to_end(&mut out).is_ok() {
        out
    } else {
        bytes.to_vec()
    }
}

fn find_first_nonzero(file: &mut File, start: u64) -> Result<Option<u64>, String> {
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut pos = start;
    let mut buf = vec![0u8; 64 * 1024];
    file.seek(SeekFrom::Start(start))
        .map_err(|e| format!("定位 DHO 数据区失败：{e}"))?;
    while pos < len {
        let want = ((len - pos) as usize).min(buf.len());
        let read = file
            .read(&mut buf[..want])
            .map_err(|e| format!("扫描 DHO 数据区失败：{e}"))?;
        if read == 0 {
            break;
        }
        if let Some(index) = buf[..read].iter().position(|&b| b != 0) {
            return Ok(Some(pos + index as u64));
        }
        pos += read as u64;
    }
    Ok(None)
}

/// Checks the DHO file signature plus the first compressed metadata block so
/// arbitrary binary files starting with `02 00 00 00` are not misclassified.
pub(super) fn detect_dho_wfm(prefix: &[u8], file_size: u64) -> bool {
    if prefix.len() < 36 || !prefix.starts_with(&[0x02, 0x00, 0x00, 0x00]) {
        return false;
    }
    let block_id = LE.read_u16(prefix, 24).unwrap_or(0);
    let block_type = LE.read_u16(prefix, 26).unwrap_or(0);
    let comp_size = LE.read_u16(prefix, 30).unwrap_or(0) as u64;
    let raw_len = LE.read_u16(prefix, 32).unwrap_or(0) as u64;
    block_id <= 16
        && block_type <= 64
        && comp_size > 0
        && comp_size <= raw_len
        && 24 + 12 + raw_len <= file_size
}

/// Rigol DHO800 / DHO1000 proprietary `.wfm` container.
pub(super) fn parse_dho_wfm(
    mut file: File,
) -> Result<PreparedWave, String> {
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 36 {
        return Err("Rigol DHO .wfm 文件过短".into());
    }
    let mut blocks: Vec<(u16, u16, Vec<u8>)> = Vec::new();
    let mut offset = 24u64;
    for _ in 0..10_000 {
        if offset + 12 > file_len {
            return Err("Rigol DHO .wfm 元数据块截断".into());
        }
        let hdr = read_at(&mut file, offset, 12, "Rigol DHO 元数据块")?;
        let block_id = LE.read_u16(&hdr, 0).unwrap_or(0);
        let block_type = LE.read_u16(&hdr, 2).unwrap_or(0);
        let decomp_size = LE.read_u16(&hdr, 4).unwrap_or(0) as usize;
        let comp_size = LE.read_u16(&hdr, 6).unwrap_or(0) as usize;
        let raw_len = LE.read_u16(&hdr, 8).unwrap_or(0) as usize;
        if raw_len == 0 && comp_size == 0 {
            break;
        }
        if raw_len < comp_size || offset + 12 + raw_len as u64 > file_len {
            return Err("Rigol DHO .wfm 元数据块长度无效".into());
        }
        let raw = read_at(&mut file, offset + 12, raw_len, "Rigol DHO 元数据")?;
        let payload = if comp_size < decomp_size {
            decompress_block(&raw[..comp_size])
        } else {
            raw[..comp_size].to_vec()
        };
        blocks.push((block_id, block_type, payload));
        offset += 12 + raw_len as u64;
    }
    if blocks.is_empty() {
        return Err("Rigol DHO .wfm 文件中没有有效元数据块".into());
    }
    let is_dho800 = blocks
        .iter()
        .any(|(id, ty, _)| *ty == 5 && (1..=4).contains(id));
    let mut cal: Vec<Option<(f64, f64)>> = vec![None; 8];
    if is_dho800 {
        for (id, ty, payload) in &blocks {
            if *ty == 5 && (1..=4).contains(id) && payload.len() >= 42 {
                let numerator = LE.read_i64(payload, 1).unwrap_or(0);
                let center_raw = LE.read_i32(payload, 38).unwrap_or(0);
                let scale = numerator as f64 / 7_500_000_000_000.0;
                let v_center = -f64::from(center_raw) / 1.0e9;
                cal[(*id - 1) as usize] = Some((scale, v_center - scale * 32768.0));
            }
        }
    } else {
        for (id, ty, payload) in &blocks {
            if *ty == 9 && (1..=4).contains(id) && payload.len() >= 46 {
                let numerator = LE.read_i64(payload, 1).unwrap_or(0);
                let center_raw = LE.read_i64(payload, 38).unwrap_or(0);
                let scale = numerator as f64 / 750_000_000_000.0;
                let v_center = center_raw as f64 / 1.0e8;
                cal[(*id - 1) as usize] = Some((scale, -v_center - scale * 32768.0));
            }
        }
        if cal.iter().all(Option::is_none) {
            let mut scale1: Option<f64> = None;
            let mut v_center1: Option<f64> = None;
            for (id, ty, payload) in &blocks {
                if *id == 1 && *ty == 9 && payload.len() >= 46 {
                    let numerator = LE.read_i64(payload, 1).unwrap_or(0);
                    scale1 = Some(numerator as f64 / 750_000_000_000.0);
                } else if *ty == 6 && payload.len() >= 40 {
                    let raw = LE.read_i32(payload, 36).unwrap_or(0);
                    v_center1 = Some(f64::from(raw) / 1.0e8);
                }
            }
            if let (Some(scale), Some(v_center)) = (scale1, v_center1) {
                cal[0] = Some((scale, -v_center - scale * 32768.0));
            }
        }
    }
    let fallback = cal.iter().flatten().next().copied();
    if fallback.is_none() {
        return Err("无法从 Rigol DHO .wfm 提取通道电压校准参数".into());
    }

    let data_pos = find_first_nonzero(&mut file, offset)?
        .ok_or_else(|| "未找到 Rigol DHO .wfm 采样数据区".to_owned())?;
    if data_pos + 40 >= file_len {
        return Err("Rigol DHO .wfm 数据区头不完整".into());
    }
    let data_header = read_at(&mut file, data_pos, 40, "Rigol DHO 数据区头")?;
    let total_count = LE.read_u64(&data_header, 0).unwrap_or(0);
    let x_increment_raw = LE.read_u32(&data_header, 16).unwrap_or(0);
    let n_pts_hint = LE.read_u32(&data_header, 24).unwrap_or(0);
    if total_count == 0 || total_count > 2_000_000_000 {
        return Err("Rigol DHO .wfm 数据区采样总数无效".into());
    }
    let (rows, n_ch) = if n_pts_hint > 0 {
        let n_ch = ((total_count as f64 / f64::from(n_pts_hint)).round()) as usize;
        (u64::from(n_pts_hint), n_ch)
    } else {
        (total_count, 1usize)
    };
    if rows == 0 || n_ch == 0 || n_ch > 8 {
        return Err(format!("Rigol DHO .wfm 通道/采样数无效：{n_ch} 通道 × {rows} 点"));
    }
    let tick_s = if is_dho800 { 8.0e-10 } else { 1.0e-8 };
    let x_increment = if x_increment_raw == 0 || x_increment_raw > 1_000_000_000 {
        tick_s
    } else {
        f64::from(x_increment_raw) * tick_s
    };
    let x_origin = -(rows as f64 / 2.0) * x_increment;
    let data_start = data_pos + 40;
    let row_stride = (n_ch * 2) as u64;
    let mut channels = Vec::with_capacity(n_ch);
    for channel in 0..n_ch {
        let (scale, bias) = cal[channel].or(fallback).unwrap();
        channels.push((
            channel,
            ChannelSpec::single(SampleSource {
                offset: data_start + (channel * 2) as u64,
                stride: row_stride,
                encoding: SampleEncoding::U16Le,
                scale,
                bias,
            }),
        ));
    }
    finalize_channels(channels, rows, x_origin, x_increment, file, "Rigol DHO WFM")
}

/// Rigol DS1000Z (DS1054Z / MSO1054Z / DS1074Z / DS1104Z ...) `.wfm`.
pub(super) fn parse_1000z(
    mut file: File,
) -> Result<PreparedWave, String> {
    let header = read_at(&mut file, 0, 280, "Rigol DS1000Z 文件头")?;
    if header.len() < 280 || header[0..4] != [0x01, 0xFF, 0xFF, 0xFF] {
        return Err("不是有效的 Rigol DS1000Z .wfm 文件".into());
    }
    let firmware = cstr(&header, 28, 20);
    let time_scale_ps = LE.read_u64(&header, 64).unwrap_or(0);
    let time_offset_ps = LE.read_i64(&header, 72).unwrap_or(0);
    let flags = header[88];
    let enabled = [
        flags & 0x01 != 0,
        flags & 0x02 != 0,
        flags & 0x04 != 0,
        flags & 0x08 != 0,
    ];
    let memory_depth = LE.read_u32(&header, 116).unwrap_or(0) as u64;
    let sample_rate_ghz = LE.read_f32(&header, 120).unwrap_or(0.0);
    let horizontal_size = LE.read_u32(&header, 256).unwrap_or(0) as u64;
    let horizontal_offset = LE.read_u32(&header, 260).unwrap_or(0) as u64;
    let data_start = horizontal_offset + horizontal_size;
    let total_channels = enabled.iter().filter(|&&v| v).count().max(1);
    let stride = if total_channels == 3 { 4 } else { total_channels } as u64;
    let rows = memory_depth / stride;
    if rows == 0 {
        return Err("Rigol DS1000Z 文件没有采样点".into());
    }
    let sample_rate_hz = f64::from(sample_rate_ghz) * 1e9;
    if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Err(format!("Rigol DS1000Z 采样率无效：{sample_rate_ghz}"));
    }
    let step_sec = 1.0 / sample_rate_hz;
    let time_offset = time_offset_ps as f64 * 1e-12;
    let start_sec = time_offset - rows as f64 * step_sec / 2.0;
    let _ = time_scale_ps;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if data_start + rows * stride > file_len {
        return Err(format!(
            "Rigol DS1000Z 采样数据超出文件长度（需要 {} 字节，文件 {file_len} 字节）",
            data_start + rows * stride
        ));
    }
    let mut channels: Vec<(usize, ChannelSpec)> = Vec::new();
    let mut enabled_rank = 0usize;
    for ch in 0..4usize {
        if !enabled[ch] {
            continue;
        }
        let base = 124 + ch * 28;
        let scale = f64::from(LE.read_f32(&header, base + 8).unwrap_or(1.0));
        let shift = f64::from(LE.read_f32(&header, base + 12).unwrap_or(0.0));
        let inverted = header.get(base + 16).copied().unwrap_or(0) != 0;
        let volt_per_division = if inverted { -scale } else { scale };
        let vertical_bias = if firmware == "00.04.04.SP3" && total_channels == 2 {
            if shift < 0.0 { volt_per_division / 5.0 } else { 0.0 }
        } else {
            volt_per_division
        };
        let y_scale = -volt_per_division / 20.0;
        let y_offset = shift - vertical_bias;
        // volts = y_scale * (127 - raw) - y_offset
        let raw_scale = -y_scale;
        let bias = 127.0 * y_scale - y_offset;
        let channel_number = ch + 1;
        let row_byte = match stride {
            1 => 0,
            2 => {
                let offset = if enabled_rank == 0 { 1 } else { 0 };
                enabled_rank += 1;
                offset
            }
            4 => (4 - channel_number) as u64,
            _ => 0,
        };
        channels.push((
            ch,
            ChannelSpec::single(SampleSource {
                offset: data_start + row_byte,
                stride,
                encoding: SampleEncoding::U8,
                scale: raw_scale,
                bias,
            }),
        ));
    }
    finalize_channels(channels, rows, start_sec, step_sec, file, "Rigol DS1000Z WFM")
}

/// Rigol DS1000D / DS1000E `.wfm` (magic a5 a5 00 00).
pub(super) fn parse_1000e(
    mut file: File,
) -> Result<PreparedWave, String> {
    let header = read_at(&mut file, 0, 276, "Rigol DS1000E 文件头")?;
    if header.len() < 276 || header[0..4] != [0xA5, 0xA5, 0x00, 0x00] {
        return Err("不是有效的 Rigol DS1000E/D .wfm 文件".into());
    }
    let header0 = 34usize;
    let header1 = 58usize;
    let enabled0 = header.get(header0 + 15).copied().unwrap_or(0) != 0;
    let enabled1 = header.get(header1 + 15).copied().unwrap_or(0) != 0;
    let ch1_depth = LE.read_u32(&header, 28).unwrap_or(0) as u64;
    let ch2_depth_raw = LE.read_u32(&header, 232).unwrap_or(0) as u64;
    let ch2_depth = if enabled1 && ch2_depth_raw == 0 { ch1_depth } else { ch2_depth_raw };
    let roll_stop = LE.read_u32(&header, 20).unwrap_or(0) as u64;
    let skip = if roll_stop == 0 { 0 } else { roll_stop + 2 };
    let ch1_points = ch1_depth.saturating_sub(skip);
    let ch2_points = ch2_depth.saturating_sub(skip);
    if enabled0 && ch1_points == 0 {
        return Err("Rigol DS1000E/D 通道 1 没有采样点".into());
    }
    if enabled1 && ch2_points == 0 {
        return Err("Rigol DS1000E/D 通道 2 没有采样点".into());
    }
    let trigger_mode = header.get(142).copied().unwrap_or(0);
    let time_scale_1 = LE.read_i64(&header, 104).unwrap_or(0) as f64 * 1e-12;
    let time_offset_1 = LE.read_i64(&header, 112).unwrap_or(0) as f64 * 1e-12;
    let time_offset_2 = LE.read_i64(&header, 264).unwrap_or(0) as f64 * 1e-12;
    let sample_rate_hz = f64::from(LE.read_f32(&header, 100).unwrap_or(0.0));
    let sample_rate_hz_2 = f64::from(LE.read_f32(&header, 252).unwrap_or(sample_rate_hz as f32));
    if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Err(format!("Rigol DS1000E/D 采样率无效：{sample_rate_hz}"));
    }
    let step1 = 1.0 / sample_rate_hz;
    let step2 = if trigger_mode == 4 && sample_rate_hz_2.is_finite() && sample_rate_hz_2 > 0.0 {
        1.0 / sample_rate_hz_2
    } else {
        step1
    };
    let time_scale_1 = 1e-12 * time_scale_1;
    let time_offset_1 = time_offset_1;
    let start1 = time_offset_1 - ch1_depth as f64 * step1 / 2.0;
    let start2 = if trigger_mode == 4 {
        time_offset_2 - ch2_depth as f64 * step2 / 2.0
    } else {
        time_offset_1 - ch2_depth as f64 * step1 / 2.0
    };
    let _ = time_scale_1;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut channels: Vec<(usize, ChannelSpec)> = Vec::new();
    let mut pos = 276u64;
    let mut selected_start = start1;
    let mut selected_step = step1;
    if enabled0 {
        let base = header0;
        let probe = f64::from(LE.read_f32(&header, base + 10).unwrap_or(1.0));
        let inverted = header.get(base + 16).copied().unwrap_or(0) != 0;
        let scale_measured = f64::from(LE.read_i32(&header, base + 18).unwrap_or(0));
        let shift_measured = f64::from(LE.read_i16(&header, base + 22).unwrap_or(0));
        let sign = if inverted { -1.0 } else { 1.0 };
        let volt_scale = 1e-6 * scale_measured * probe / 25.0;
        let volt_offset = shift_measured * volt_scale;
        let _ = sign; // `volt_scale` already uses the measured signed scale.
        let raw_scale = -volt_scale;
        let bias = 125.0 * volt_scale - volt_offset;
        channels.push((
            0,
            ChannelSpec::single(SampleSource {
                offset: pos,
                stride: 1,
                encoding: SampleEncoding::U8,
                scale: raw_scale,
                bias,
            }),
        ));
        pos += ch1_points;
        pos += skip;
    }
    if enabled1 {
        if enabled0 && trigger_mode == 4
            && (!approx_same(start1, start2) || !approx_same(step1, step2))
        {
            return Err("Rigol DS1000 交替触发模式下两通道时间轴不同，暂不支持合并导入".into());
        }
        if !enabled0 {
            selected_start = start2;
            selected_step = step2;
        }
        let base = header1;
        let probe = f64::from(LE.read_f32(&header, base + 10).unwrap_or(1.0));
        let inverted = header.get(base + 16).copied().unwrap_or(0) != 0;
        let scale_measured = f64::from(LE.read_i32(&header, base + 18).unwrap_or(0));
        let shift_measured = f64::from(LE.read_i16(&header, base + 22).unwrap_or(0));
        let _ = inverted;
        let volt_scale = 1e-6 * scale_measured * probe / 25.0;
        let volt_offset = shift_measured * volt_scale;
        channels.push((
            1,
            ChannelSpec::single(SampleSource {
                offset: pos,
                stride: 1,
                encoding: SampleEncoding::U8,
                scale: -volt_scale,
                bias: 125.0 * volt_scale - volt_offset,
            }),
        ));
        pos += ch2_points + skip;
    }
    if pos > file_len {
        return Err("Rigol DS1000E/D 采样数据超出文件长度".into());
    }
    let rows = if enabled0 { ch1_points } else if enabled1 { ch2_points } else { 0 };
    finalize_channels(channels, rows, selected_start, selected_step, file, "Rigol DS1000E/D WFM")
}

/// Rigol DS2000/MSO2000 and DS4000/MSO4000 `.wfm` (magic a5 a5 38 00).
pub(super) fn parse_2000_4000(
    file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    if prefix.len() < 28 || !prefix.starts_with(&[0xA5, 0xA5, 0x38, 0x00]) {
        return Err("不是有效的 Rigol DS2000/4000 .wfm 文件".into());
    }
    let model = cstr(prefix, 4, 20);
    let upper = model.to_ascii_uppercase();
    if upper.starts_with("DS6") || upper.starts_with("MSO6") {
        return Err("检测到 Rigol DS6000/MSO6000 WFM，当前版本尚未适配；请先导出 CSV".into());
    }
    let is_4000 = upper.starts_with("DS4") || upper.starts_with("MSO4");
    if is_4000 {
        parse_4000(file)
    } else {
        parse_2000(file)
    }
}

fn parse_2000(mut file: File) -> Result<PreparedWave, String> {
    let header = read_at(&mut file, 0, 412, "Rigol DS2000 文件头")?;
    let model = cstr(&header, 4, 20);
    let firmware = cstr(&header, 24, 20);
    let interwoven = header.get(65).copied().unwrap_or(0) & 0x01 != 0;
    if interwoven {
        return Err("Rigol DS2000 交织（interwoven）捕获暂不支持；请导出 CSV".into());
    }
    let sample_rate_hz = f64::from(LE.read_f32(&header, 96).unwrap_or(0.0));
    if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Err(format!("Rigol DS2000 采样率无效：{sample_rate_hz}"));
    }
    let time_offset_ps = LE.read_i64(&header, 112).unwrap_or(0);
    let storage_depth = u64::from(LE.read_u32(&header, 244).unwrap_or(0));
    let z_pt_offset = u64::from(LE.read_u32(&header, 248).unwrap_or(0));
    let wfm_len = u64::from(LE.read_u32(&header, 252).unwrap_or(0));
    if wfm_len == 0 {
        return Err("Rigol DS2000 文件没有采样点".into());
    }
    let mut channel_offsets = [0u64; 4];
    for i in 0..4 {
        channel_offsets[i] = u64::from(LE.read_u32(&header, 68 + i * 4).unwrap_or(0));
    }
    let dt = 1.0 / sample_rate_hz;
    let effective_offset = if model.to_ascii_uppercase().starts_with("DS2A")
        && firmware == "00.03.00.01.03"
    {
        0.0
    } else {
        time_offset_ps as f64 * 1e-12
    };
    let start_sec = effective_offset + z_pt_offset as f64 * dt
        - storage_depth as f64 * dt / 2.0;
    let mut channels = Vec::new();
    let mut rows = 0u64;
    for ch in 0..4usize {
        let base = 124 + ch * 28;
        let enabled_temp = header.get(base).copied().unwrap_or(0);
        if enabled_temp == 0 || channel_offsets[ch] == 0 {
            continue;
        }
        let vpd = f64::from(LE.read_f32(&header, base + 8).unwrap_or(1.0));
        let v_offset = f64::from(LE.read_f32(&header, base + 12).unwrap_or(0.0));
        let inverted_temp = header.get(base + 16).copied().unwrap_or(0);
        let unit_temp = header.get(base + 17).copied().unwrap_or(0);
        let legacy = enabled_temp == 1;
        let inverted_actual = if legacy { inverted_temp } else { unit_temp };
        let inverted = inverted_actual == 1;
        let volt_signed = if inverted { -vpd } else { vpd };
        let volt_scale = volt_signed / 25.0;
        if rows == 0 {
            rows = wfm_len;
        } else if rows != wfm_len {
            return Err("Rigol DS2000 各通道采样点数不一致".into());
        }
        channels.push((
            ch,
            ChannelSpec::single(SampleSource {
                offset: channel_offsets[ch] + z_pt_offset,
                stride: 1,
                encoding: SampleEncoding::U8,
                scale: volt_scale,
                bias: -127.0 * volt_scale - v_offset,
            }),
        ));
    }
    finalize_channels(channels, rows, start_sec, dt, file, "Rigol DS2000 WFM")
}

fn parse_4000(mut file: File) -> Result<PreparedWave, String> {
    let header = read_at(&mut file, 0, 603, "Rigol DS4000 文件头")?;
    let model = cstr(&header, 4, 20);
    let sample_rate_hz = f64::from(LE.read_f32(&header, 100).unwrap_or(0.0));
    if !sample_rate_hz.is_finite() || sample_rate_hz <= 0.0 {
        return Err(format!("Rigol DS4000 采样率无效：{sample_rate_hz}"));
    }
    let enabled_mask = header.get(64).copied().unwrap_or(0);
    let mem_depth = u64::from(LE.read_u32(&header, 268).unwrap_or(0));
    if mem_depth == 0 {
        return Err("Rigol DS4000 文件没有采样点".into());
    }
    let time_offset_ps = LE.read_i64(&header, 568).unwrap_or(0);
    let dt = 1.0 / sample_rate_hz;
    let start_sec = time_offset_ps as f64 * 1e-12 - mem_depth as f64 * dt / 2.0;
    let divisor = if model.as_bytes().get(2) == Some(&b'2') { 25.0 } else { 32.0 };
    let mut channels = Vec::new();
    for ch in 0..4usize {
        if enabled_mask & (1 << ch) == 0 {
            continue;
        }
        let position = u64::from(LE.read_u32(&header, 68 + ch * 4).unwrap_or(0));
        if position == 0 {
            continue;
        }
        let base = 124 + ch * 28;
        let vpd = f64::from(LE.read_f32(&header, base + 8).unwrap_or(1.0));
        let v_offset = f64::from(LE.read_f32(&header, base + 12).unwrap_or(0.0));
        let inverted = header.get(base + 16).copied().unwrap_or(0) != 0;
        let volt_signed = if inverted { -vpd } else { vpd };
        let volt_scale = volt_signed / divisor;
        channels.push((
            ch,
            ChannelSpec::single(SampleSource {
                offset: position,
                stride: 1,
                encoding: SampleEncoding::U8,
                scale: volt_scale,
                bias: -127.0 * volt_scale - v_offset,
            }),
        ));
    }
    finalize_channels(channels, mem_depth, start_sec, dt, file, "Rigol DS4000 WFM")
}
