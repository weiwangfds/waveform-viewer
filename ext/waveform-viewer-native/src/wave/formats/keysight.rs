//! Keysight / Agilent AGxx binary waveform containers (AG01 / AG03 / AG10).

use std::fs::File;

use super::super::formats::util::{
    cstr, read_at, Endian, SampleEncoding, SampleSource, WaveSpec,
};
use super::util::ChannelSpec;
use super::PreparedWave;

const LE: Endian = Endian::Little;

fn slot_from_label(label: &str, fallback: usize) -> usize {
    let upper = label.trim().to_ascii_uppercase();
    if upper.starts_with("LA") || upper == "EXT" || upper == "EXTERNAL" {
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

fn approx_same(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0)
}

pub(super) fn parse_bin(
    mut file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    if prefix.len() < 12 || &prefix[..2] != b"AG" {
        return Err("不是有效的 Keysight/Agilent AGxx 二进制文件".into());
    }
    let version_text = std::str::from_utf8(&prefix[2..4])
        .map_err(|_| "Keysight 文件版本字段无效".to_owned())?;
    let version_num = version_text
        .trim()
        .parse::<u32>()
        .map_err(|_| format!("不支持的 Keysight 版本 {version_text}"))?;
    if !matches!(version_num, 1 | 3 | 10) {
        return Err(format!("不支持的 Keysight AGxx 版本 {version_num}"));
    }
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let (n_waveforms, header_len) = if version_num == 3 {
        let count = LE.read_u32(prefix, 12).unwrap_or(0) as usize;
        (count, 16u64)
    } else {
        let count = LE.read_u32(prefix, 8).unwrap_or(0) as usize;
        (count, 12u64)
    };
    if n_waveforms == 0 || n_waveforms > 10_000 {
        return Err(format!("Keysight 文件声明的波形数量无效：{n_waveforms}"));
    }
    let data_header_len = if version_num == 3 { 16u64 } else { 12u64 };
    let mut offset = header_len;
    let mut channels: Vec<(usize, ChannelSpec)> = Vec::new();
    let mut rows: u64 = 0;
    let mut start_sec = 0.0f64;
    let mut step_sec = 0.0f64;
    let mut has_time = false;

    for wf_index in 0..n_waveforms {
        let header = read_at(&mut file, offset, 140, "Keysight 波形头")?;
        let header_size = LE.read_u32(&header, 0).unwrap_or(0) as u64;
        if header_size < 140 || header_size > 1_000_000 {
            return Err(format!("Keysight 波形 {wf_index} 头长度无效：{header_size}"));
        }
        let wfm_type = LE.read_u32(&header, 4).unwrap_or(0);
        let n_buffers = LE.read_u32(&header, 8).unwrap_or(0) as usize;
        let n_pts = LE.read_u32(&header, 12).unwrap_or(0) as u64;
        let x_increment = LE.read_f64(&header, 32).unwrap_or(0.0);
        let x_origin = LE.read_f64(&header, 40).unwrap_or(0.0);
        let label = cstr(&header, 112, 16);
        offset += header_size;
        if n_buffers > 10_000 {
            return Err(format!("Keysight 波形 {wf_index} 缓冲区数量过大"));
        }
        let is_logic = wfm_type == 6 || label.to_ascii_uppercase().starts_with("LA");
        let mut normal: Option<SampleSource> = None;
        let mut maximum: Option<SampleSource> = None;
        let mut minimum: Option<SampleSource> = None;
        let mut fallback: Option<SampleSource> = None;
        for buffer_index in 0..n_buffers {
            let data_header = read_at(&mut file, offset, data_header_len as usize, "Keysight 数据头")?;
            let data_header_size = LE.read_u32(&data_header, 0).unwrap_or(0) as u64;
            if data_header_size < data_header_len || data_header_size > 1_000_000 {
                return Err(format!(
                    "Keysight 波形 {wf_index} 数据头长度无效：{data_header_size}"
                ));
            }
            let buffer_type = LE.read_u16(&data_header, 4).unwrap_or(0);
            let bytes_per_point = LE.read_u16(&data_header, 6).unwrap_or(0);
            let buffer_size = if version_num == 3 {
                LE.read_u64(&data_header, 8).unwrap_or(0)
            } else {
                u64::from(LE.read_u32(&data_header, 8).unwrap_or(0))
            };
            let data_offset = offset
                .checked_add(data_header_size)
                .ok_or_else(|| "Keysight 数据偏移溢出".to_owned())?;
            let next_offset = data_offset
                .checked_add(buffer_size)
                .ok_or_else(|| "Keysight 数据长度溢出".to_owned())?;
            if next_offset > file_len {
                return Err(format!(
                    "Keysight 波形 {wf_index} 缓冲区数据超出文件长度"
                ));
            }
            if !is_logic && bytes_per_point == 4 && matches!(buffer_type, 1 | 2 | 3) {
                let source = SampleSource::new(
                    data_offset,
                    SampleEncoding::F32Le,
                    1.0,
                    0.0,
                );
                match buffer_type {
                    1 => normal = Some(source),
                    2 => maximum = Some(source),
                    3 => minimum = Some(source),
                    _ => {}
                }
                if fallback.is_none() {
                    fallback = Some(source);
                }
            }
            offset = next_offset;
            let _ = buffer_index;
        }
        let selected = if let Some(normal) = normal {
            Some(ChannelSpec::single(normal))
        } else if let (Some(maximum), Some(minimum)) = (maximum, minimum) {
            Some(ChannelSpec {
                source: maximum,
                pair: Some(minimum),
            })
        } else {
            fallback.map(ChannelSpec::single)
        };
        let Some(channel) = selected else {
            continue;
        };
        if n_pts == 0 {
            return Err(format!("Keysight 波形 {wf_index} 没有采样点"));
        }
        if !x_increment.is_finite() || x_increment <= 0.0 {
            return Err(format!("Keysight 波形 {wf_index} 采样间隔无效：{x_increment}"));
        }
        if !has_time {
            rows = n_pts;
            start_sec = x_origin;
            step_sec = x_increment;
            has_time = true;
        } else if rows != n_pts || !approx_same(start_sec, x_origin) || !approx_same(step_sec, x_increment) {
            return Err(
                "Keysight/Agilent 各通道的时间轴不一致，暂不支持导入这种分段/历史捕获".into(),
            );
        }
        let slot = slot_from_label(&label, wf_index);
        if slot != usize::MAX {
            channels.push((slot, channel));
        }
    }
    if channels.is_empty() || !has_time {
        return Err("Keysight/Agilent 文件中没有可用的模拟 float32 波形".into());
    }
    channels.sort_by_key(|(slot, _)| *slot);
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: channels.into_iter().map(|(_, spec)| spec).collect(),
            rows,
            start_sec,
            step_sec,
        },
        name: "Keysight/Agilent AGxx",
    })
}
