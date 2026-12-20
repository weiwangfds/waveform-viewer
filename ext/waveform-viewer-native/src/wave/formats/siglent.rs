//! Siglent `.bin` waveform revisions (V0.1 through V6.0).

use std::fs::File;

use super::super::formats::util::{
    cstr, read_at, Endian, SampleEncoding, SampleSource, WaveSpec,
};
use super::util::ChannelSpec;
use super::PreparedWave;

const LE: Endian = Endian::Little;

fn u16le(b: &[u8], off: usize) -> Option<u16> {
    LE.read_u16(b, off)
}
fn u32le(b: &[u8], off: usize) -> Option<u32> {
    LE.read_u32(b, off)
}
fn f64le(b: &[u8], off: usize) -> Option<f64> {
    LE.read_f64(b, off)
}

fn scaled16(b: &[u8], off: usize) -> Option<f64> {
    let value = f64le(b, off)?;
    let magnitude = u32le(b, off + 8)?;
    if !value.is_finite() || magnitude > 31 {
        return None;
    }
    Some(value * 10f64.powi(3 * (magnitude as i32 - 8)))
}

fn scaled40(b: &[u8], off: usize) -> Option<f64> {
    let value = f64le(b, off)?;
    let magnitude = u32le(b, off + 8)?;
    if !value.is_finite() || magnitude > 31 {
        return None;
    }
    Some(value * 10f64.powi(3 * (magnitude as i32 - 8)))
}

fn looks_like_scaled16(b: &[u8], off: usize) -> bool {
    let Some(value) = f64le(b, off) else { return false };
    let Some(magnitude) = u32le(b, off + 8) else { return false };
    let Some(unit) = u32le(b, off + 12) else { return false };
    value.is_finite() && value.abs() < 1e300 && magnitude <= 16 && unit <= 23
}

fn looks_like_scaled40(b: &[u8], off: usize) -> bool {
    let Some(value) = f64le(b, off) else { return false };
    let Some(magnitude) = u32le(b, off + 8) else { return false };
    let Some(basic_unit) = u32le(b, off + 12) else { return false };
    value.is_finite() && value.abs() < 1e300 && magnitude <= 16 && basic_unit <= 12
}

fn all_flags(b: &[u8], offsets: &[usize]) -> bool {
    offsets
        .iter()
        .all(|&off| u32le(b, off).is_some_and(|v| v <= 1))
}

fn min_payload_ok(file_size: u64, data_offset: u64, enabled: usize, points: u64, width: u64) -> bool {
    enabled > 0
        && points > 0
        && width > 0
        && data_offset
            .checked_add((enabled as u64).saturating_mul(points).saturating_mul(width))
            .is_some_and(|end| file_size >= end)
}

pub(super) fn detect(prefix: &[u8], file_size: u64) -> Option<&'static str> {
    let len = prefix.len();
    // V6: version 6, header >= 108, valid wave count and module string.
    if len >= 108 && file_size >= 108 && u32le(prefix, 0) == Some(6) {
        let header_bytes = u16le(prefix, 4).unwrap_or(0) as u32;
        let wave_number = u32le(prefix, 0x68).unwrap_or(0);
        let module = cstr(prefix, 0x08, 32);
        if header_bytes >= 108 && wave_number > 0 && !module.is_empty() {
            return Some("v6");
        }
    }
    if len >= 0x1BA2 {
        let enabled = [0x76usize, 0xF0, 0x194, 0x238]
            .iter()
            .filter(|&&off| u32le(prefix, off) == Some(1))
            .count();
        if u32le(prefix, 0) == Some(5)
            && looks_like_scaled16(prefix, 0x1B68)
            && looks_like_scaled16(prefix, 0x1B78)
            && u32le(prefix, 0x1B88).is_some_and(|n| n > 0)
            && min_payload_ok(
                file_size,
                0x800,
                enabled,
                u64::from(u32le(prefix, 0x1B88).unwrap_or(0)),
                1,
            )
        {
            return Some("v5");
        }
    }
    if len >= 0x280 && u32le(prefix, 0) == Some(4) {
        let header_bytes = u32le(prefix, 4).unwrap_or(0) as u64;
        let enabled = [0x08usize, 0x0C, 0x10, 0x14]
            .iter()
            .map(|&off| u32le(prefix, off).unwrap_or(0) as usize)
            .sum::<usize>();
        let sample_width = if prefix[0x264] == 0 { 1 } else { 2 };
        let (traces, points) = if enabled > 0 {
            (enabled, u64::from(u32le(prefix, 0x1EC).unwrap_or(0)))
        } else {
            let math = (0..4)
                .filter(|&i| u32le(prefix, 0x280 + 4 * i) == Some(1))
                .map(|i| u64::from(u32le(prefix, 0x3D0 + 4 * i).unwrap_or(0)))
                .sum::<u64>();
            (1usize, math)
        };
        if header_bytes >= 0x1000
            && all_flags(prefix, &[0x08, 0x0C, 0x10, 0x14])
            && looks_like_scaled40(prefix, 0x19C)
            && looks_like_scaled40(prefix, 0x1F0)
            && (prefix[0x264] <= 1 && prefix[0x265] <= 1)
            && min_payload_ok(file_size, header_bytes, traces, points, sample_width)
        {
            return Some("v4");
        }
    }
    if len >= 0x280 {
        let version = u32le(prefix, 0);
        if matches!(version, Some(2) | Some(3)) {
            let flags = [0x04usize, 0x08, 0x0C, 0x10];
            let enabled = flags
                .iter()
                .map(|&off| u32le(prefix, off).unwrap_or(0) as usize)
                .sum::<usize>();
            let points = u64::from(u32le(prefix, 0x1E8).unwrap_or(0));
            let width_off = if version == Some(3) { 0x260 } else { 0x260 };
            let width = if prefix[width_off] == 0 { 1 } else { 2 };
            let base_ok = all_flags(prefix, &flags)
                && looks_like_scaled40(prefix, 0x198)
                && looks_like_scaled40(prefix, 0x1EC)
                && prefix[0x260] <= 1
                && min_payload_ok(file_size, 0x800, enabled, points, width);
            if base_ok {
                if version == Some(3) && prefix[0x261] <= 1
                    && (1..=20).contains(&u32le(prefix, 0x268).unwrap_or(0))
                {
                    return Some("v3");
                }
                if version == Some(2) {
                    return Some("v2");
                }
            }
        }
    }
    if len >= 0x11C && file_size >= 0x11C {
        let flags = [0x00usize, 0x04, 0x08, 0x0C];
        let enabled = flags
            .iter()
            .map(|&off| u32le(prefix, off).unwrap_or(0) as usize)
            .sum::<usize>();
        let points = u64::from(u32le(prefix, 0xF4).unwrap_or(0));
        if all_flags(prefix, &flags)
            && looks_like_scaled16(prefix, 0xD4)
            && looks_like_scaled16(prefix, 0xF8)
            && min_payload_ok(file_size, 0x800, enabled, points, 1)
        {
            return Some("v1");
        }
    }
    if len >= 0xDEC {
        let flags = [0x44usize, 0xE8, 0x18C, 0x230];
        let enabled = flags
            .iter()
            .map(|&off| u32le(prefix, off).unwrap_or(0) as usize)
            .sum::<usize>();
        let points = u64::from(u32le(prefix, 0xDD8).unwrap_or(0));
        if all_flags(prefix, &flags)
            && looks_like_scaled16(prefix, 0xDB8)
            && looks_like_scaled16(prefix, 0xDDC)
            && min_payload_ok(file_size, 0x932C, enabled, points, 1)
        {
            return Some("v0_2");
        }
    }
    if len >= 0xAB8 {
        let flags = [0x44usize, 0xC0, 0x13C, 0x1B8];
        let enabled = flags
            .iter()
            .map(|&off| u32le(prefix, off).unwrap_or(0) as usize)
            .sum::<usize>();
        let points = u64::from(u32le(prefix, 0xAA4).unwrap_or(0));
        if all_flags(prefix, &flags)
            && looks_like_scaled16(prefix, 0xA84)
            && looks_like_scaled16(prefix, 0xAA8)
            && min_payload_ok(file_size, 0x8A60, enabled, points, 1)
        {
            return Some("v0_1");
        }
    }
    None
}

struct FixedLayout {
    enabled: [bool; 4],
    volt_div: [f64; 4],
    vert_offset: [f64; 4],
    probes: [f64; 4],
    code_per_div: [f64; 4],
    wave_length: u64,
    sample_rate: f64,
    x_origin: f64,
    data_start: u64,
    width: u64,
    order: Endian,
    v4_formula: bool,
}

fn build_fixed(
    file: File,
    layout: FixedLayout,
    name: &'static str,
) -> Result<PreparedWave, String> {
    if !layout.sample_rate.is_finite() || layout.sample_rate <= 0.0 {
        return Err(format!("{name} 采样率无效：{}", layout.sample_rate));
    }
    if layout.wave_length == 0 {
        return Err(format!("{name} 没有采样点"));
    }
    let width = layout.width;
    if width != 1 && width != 2 {
        return Err(format!("{name} 不支持的采样宽度：{width} 字节"));
    }
    let center = (1u64 << (8 * width - 1)) as f64;
    let encoding = match (width, layout.order) {
        (1, _) => SampleEncoding::U8,
        (2, Endian::Little) => SampleEncoding::U16Le,
        (2, Endian::Big) => SampleEncoding::U16Be,
        _ => unreachable!(),
    };
    let sample_bytes = layout.wave_length * width;
    let mut channels = Vec::new();
    let mut rank = 0u64;
    for slot in 0..4 {
        if !layout.enabled[slot] {
            continue;
        }
        let code_per_div = layout.code_per_div[slot];
        if !code_per_div.is_finite() || code_per_div <= 0.0 {
            return Err(format!("{name} 通道 {} 的每格码数无效", slot + 1));
        }
        let volt_div = layout.volt_div[slot];
        let offset = if layout.v4_formula {
            let probe = layout.probes[slot];
            // volts = ((code - center) * (vdiv / cpd) - vert_offset) * probe
            (
                (volt_div / code_per_div) * probe,
                (-center * volt_div / code_per_div - layout.vert_offset[slot]) * probe,
            )
        } else {
            // volts = (code - center) * (vdiv / cpd) + vert_offset
            (
                volt_div / code_per_div,
                -center * volt_div / code_per_div + layout.vert_offset[slot],
            )
        };
        channels.push((
            slot,
            ChannelSpec::single(SampleSource {
                offset: layout.data_start + rank * sample_bytes,
                stride: width,
                encoding,
                scale: offset.0,
                bias: offset.1,
            }),
        ));
        rank += 1;
    }
    if channels.is_empty() {
        return Err(format!("{name} 文件未启用可导入的模拟通道"));
    }
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: channels.into_iter().map(|(_, c)| c).collect(),
            rows: layout.wave_length,
            start_sec: layout.x_origin,
            step_sec: 1.0 / layout.sample_rate,
        },
        name,
    })
}

fn parse_v5_v0(
    file: File,
    prefix: &[u8],
    revision: &str,
) -> Result<PreparedWave, String> {
    let flags;
    let volt_offsets;
    let offset_offsets;
    let time_off;
    let wave_len_off;
    let sample_rate_off;
    let data_start;
    let name;
    let (width, order);
    match revision {
        "v5" => {
            flags = [0x76usize, 0xF0, 0x194, 0x238];
            volt_offsets = [0xABusize, 0x160, 0x204, 0x2A8];
            offset_offsets = [0xBCusize, 0x170, 0x214, 0x2B8];
            time_off = 0x1B68;
            wave_len_off = 0x1B88;
            sample_rate_off = 0x1B92;
            data_start = 0x800;
            name = "Siglent V5.0 BIN";
            (width, order) = (1, LE);
        }
        "v0_2" => {
            flags = [0x44usize, 0xE8, 0x18C, 0x230];
            volt_offsets = [0xB4usize, 0x158, 0x1FC, 0x2A0];
            offset_offsets = [0xC4usize, 0x168, 0x20C, 0x2B0];
            time_off = 0xDB8;
            wave_len_off = 0xDD8;
            sample_rate_off = 0xDDC;
            data_start = 0x932C;
            name = "Siglent V0.2 BIN";
            (width, order) = (1, LE);
        }
        "v0_1" => {
            flags = [0x44usize, 0xC0, 0x13C, 0x1B8];
            volt_offsets = [0x90usize, 0x10C, 0x188, 0x204];
            offset_offsets = [0xA0usize, 0x11C, 0x198, 0x214];
            time_off = 0xA84;
            wave_len_off = 0xAA4;
            sample_rate_off = 0xAA8;
            data_start = 0x8A60;
            name = "Siglent V0.1 BIN";
            (width, order) = (1, LE);
        }
        _ => return Err("不支持的 Siglent 版本".into()),
    }
    let mut enabled = [false; 4];
    let mut volt_div = [1.0f64; 4];
    let mut vert_offset = [0.0f64; 4];
    for i in 0..4 {
        enabled[i] = u32le(prefix, flags[i]).unwrap_or(0) == 1;
        volt_div[i] = scaled16(prefix, volt_offsets[i])
            .ok_or_else(|| format!("{name} 通道 {} 垂直档位无效", i + 1))?;
        vert_offset[i] = scaled16(prefix, offset_offsets[i])
            .ok_or_else(|| format!("{name} 通道 {} 垂直偏移无效", i + 1))?;
    }
    let time_div = scaled16(prefix, time_off).ok_or_else(|| format!("{name} 时基无效"))?;
    let sample_rate = scaled16(prefix, sample_rate_off)
        .ok_or_else(|| format!("{name} 采样率无效"))?;
    let wave_length = u64::from(u32le(prefix, wave_len_off).unwrap_or(0));
    let layout = FixedLayout {
        enabled,
        volt_div,
        vert_offset,
        probes: [1.0; 4],
        code_per_div: [25.0; 4],
        wave_length,
        sample_rate,
        x_origin: -(time_div * 14.0 / 2.0),
        data_start,
        width,
        order,
        v4_formula: false,
    };
    build_fixed(file, layout, name)
}

fn parse_v4(file: File, prefix: &[u8]) -> Result<PreparedWave, String> {
    let data_start = u64::from(u32le(prefix, 4).unwrap_or(0));
    let mut enabled = [false; 4];
    let mut volt_div = [1.0f64; 4];
    let mut vert_offset = [0.0f64; 4];
    let mut probes = [1.0f64; 4];
    let mut code_per_div = [25.0f64; 4];
    for i in 0..4 {
        enabled[i] = u32le(prefix, 0x08 + 4 * i).unwrap_or(0) == 1;
        volt_div[i] = scaled40(prefix, 0x18 + 40 * i)
            .ok_or_else(|| format!("Siglent V4.0 通道 {} 垂直档位无效", i + 1))?;
        vert_offset[i] = scaled40(prefix, 0xB8 + 40 * i)
            .ok_or_else(|| format!("Siglent V4.0 通道 {} 垂直偏移无效", i + 1))?;
        probes[i] = f64le(prefix, 0x244 + 8 * i).unwrap_or(1.0);
        code_per_div[i] = f64::from(LE.read_i32(prefix, 0x270 + 4 * i).unwrap_or(0));
    }
    let time_div = scaled40(prefix, 0x19C).ok_or_else(|| "Siglent V4.0 时基无效".to_owned())?;
    let time_delay = scaled40(prefix, 0x1C4).ok_or_else(|| "Siglent V4.0 时延无效".to_owned())?;
    let sample_rate =
        scaled40(prefix, 0x1F0).ok_or_else(|| "Siglent V4.0 采样率无效".to_owned())?;
    let wave_length = u64::from(u32le(prefix, 0x1EC).unwrap_or(0));
    let data_width = prefix.get(0x264).copied().unwrap_or(0);
    let byte_order = prefix.get(0x265).copied().unwrap_or(0);
    let grid = f64::from(LE.read_i32(prefix, 0x26C).unwrap_or(10));
    let zoom_switch = LE.read_i32(prefix, 0xAF4).unwrap_or(0);
    let x_origin = if zoom_switch != 0 {
        let zoom_td = scaled40(prefix, 0xAF8).unwrap_or(time_div);
        let zoom_delay = scaled40(prefix, 0xB20).unwrap_or(0.0);
        zoom_delay - zoom_td * grid / 2.0
    } else {
        -(time_div * grid / 2.0) - time_delay
    };
    let width = if data_width == 0 { 1 } else { 2 };
    let order = if byte_order == 0 { Endian::Little } else { Endian::Big };
    let layout = FixedLayout {
        enabled,
        volt_div,
        vert_offset,
        probes,
        code_per_div,
        wave_length,
        sample_rate,
        x_origin,
        data_start,
        width,
        order,
        v4_formula: true,
    };
    build_fixed(file, layout, "Siglent V4.0 BIN")
}

fn parse_v3_v1(file: File, prefix: &[u8], revision: &str) -> Result<PreparedWave, String> {
    let (flags, volt_off, offset_off, time_div_off, time_delay_off, wave_len_off, rate_off, probe_off, _width_off, byte_order_off, grid_off, cpd_off, width, order, name) =
        if revision == "v3" {
            (
                [0x04usize, 0x08, 0x0C, 0x10],
                0x14usize,
                0xB4usize,
                0x198usize,
                0x1C0usize,
                0x1E8usize,
                0x1ECusize,
                0x240usize,
                0x260usize,
                Some(0x261usize),
                0x268usize,
                0x26Cusize,
                if prefix.get(0x260).copied().unwrap_or(0) == 0 { 1u64 } else { 2u64 },
                if prefix.get(0x261).copied().unwrap_or(0) == 0 { Endian::Little } else { Endian::Big },
                "Siglent V3.0 BIN",
            )
        } else if revision == "v2" {
            (
                [0x04usize, 0x08, 0x0C, 0x10],
                0x14usize,
                0xB4usize,
                0x198usize,
                0x1C0usize,
                0x1E8usize,
                0x1ECusize,
                0x240usize,
                0x260usize,
                None,
                0,
                0,
                if prefix.get(0x260).copied().unwrap_or(0) == 0 { 1u64 } else { 2u64 },
                Endian::Little,
                "Siglent V2.0 BIN",
            )
        } else {
            (
                [0x00usize, 0x04, 0x08, 0x0C],
                0x10usize,
                0x50usize,
                0xD4usize,
                0xE4usize,
                0xF4usize,
                0xF8usize,
                0usize,
                0usize,
                None,
                0usize,
                0usize,
                1u64,
                Endian::Little,
                "Siglent V1.0 BIN",
            )
        };
    let mut enabled = [false; 4];
    let mut volt_div = [1.0f64; 4];
    let mut vert_offset = [0.0f64; 4];
    let mut probes = [1.0f64; 4];
    let mut code_per_div = [25.0f64; 4];
    let entry = if revision == "v1" { 16usize } else { 40usize };
    for i in 0..4 {
        enabled[i] = u32le(prefix, flags[i]).unwrap_or(0) == 1;
        volt_div[i] = if revision == "v1" {
            scaled16(prefix, volt_off + entry * i)
        } else {
            scaled40(prefix, volt_off + entry * i)
        }
        .ok_or_else(|| format!("{name} 通道 {} 垂直档位无效", i + 1))?;
        vert_offset[i] = if revision == "v1" {
            scaled16(prefix, offset_off + entry * i)
        } else {
            scaled40(prefix, offset_off + entry * i)
        }
        .ok_or_else(|| format!("{name} 通道 {} 垂直偏移无效", i + 1))?;
        if revision == "v3" || revision == "v2" {
            probes[i] = f64le(prefix, probe_off + 8 * i).unwrap_or(1.0);
        }
        if revision == "v3" {
            code_per_div[i] = f64::from(LE.read_i32(prefix, cpd_off + 4 * i).unwrap_or(0));
        }
    }
    let time_div = if revision == "v1" {
        scaled16(prefix, time_div_off)
    } else {
        scaled40(prefix, time_div_off)
    }
    .ok_or_else(|| format!("{name} 时基无效"))?;
    let time_delay = if revision == "v1" {
        scaled16(prefix, time_delay_off)
    } else {
        scaled40(prefix, time_delay_off)
    }
    .unwrap_or(0.0);
    let sample_rate = if revision == "v1" {
        scaled16(prefix, rate_off)
    } else {
        scaled40(prefix, rate_off)
    }
    .ok_or_else(|| format!("{name} 采样率无效"))?;
    let wave_length = u64::from(u32le(prefix, wave_len_off).unwrap_or(0));
    let grid = if revision == "v3" {
        f64::from(LE.read_i32(prefix, grid_off).unwrap_or(10))
    } else {
        14.0
    };
    let x_origin = if revision == "v3" {
        -(time_div * grid / 2.0) - time_delay
    } else {
        -(time_div * 14.0 / 2.0)
    };
    let _ = (byte_order_off, probes);
    let layout = FixedLayout {
        enabled,
        volt_div,
        vert_offset,
        probes,
        code_per_div,
        wave_length,
        sample_rate,
        x_origin,
        data_start: 0x800,
        width,
        order,
        v4_formula: false,
    };
    build_fixed(file, layout, name)
}

fn parse_v6(mut file: File, prefix: &[u8]) -> Result<PreparedWave, String> {
    let header_bytes = u64::from(u16le(prefix, 4).unwrap_or(108));
    let wave_number = u32le(prefix, 0x68).unwrap_or(0) as usize;
    let mut offset = header_bytes;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut channels: Vec<(usize, ChannelSpec)> = Vec::new();
    let mut rows = 0u64;
    let mut start_sec = 0.0f64;
    let mut step_sec = 0.0f64;
    let mut has_time = false;
    for index in 0..wave_number.min(10_000) {
        if offset + 264 > file_len {
            return Err("Siglent V6.0 波形头截断".into());
        }
        let h = read_at(&mut file, offset, 264, "Siglent V6.0 波形头")?;
        let base_header_bytes = u64::from(u32le(&h, 4).unwrap_or(0));
        if base_header_bytes < 264 {
            return Err(format!("Siglent V6.0 波形 {index} 头长度无效"));
        }
        let channel_type = u16le(&h, 12).unwrap_or(0);
        let channel_index = usize::from(u16le(&h, 14).unwrap_or(0));
        let label = cstr(&h, 16, 16);
        let hori_origin_pos = f64le(&h, 96).unwrap_or(0.0);
        let hori_interval = f64le(&h, 104).unwrap_or(0.0);
        let vert_origin_pos = f64le(&h, 176).unwrap_or(0.0);
        let vert_interval = f64le(&h, 184).unwrap_or(0.0);
        let add_info_bytes = u64::from(u32le(&h, 240).unwrap_or(0));
        let data_number = LE.read_u64(&h, 248).unwrap_or(0);
        let data_bytes = LE.read_u64(&h, 256).unwrap_or(0);
        let data_start = offset
            .checked_add(base_header_bytes)
            .and_then(|v| v.checked_add(add_info_bytes))
            .ok_or_else(|| "Siglent V6.0 数据偏移溢出".to_owned())?;
        let next = data_start
            .checked_add(data_bytes)
            .ok_or_else(|| "Siglent V6.0 数据长度溢出".to_owned())?;
        if next > file_len {
            return Err(format!("Siglent V6.0 波形 {index} 数据超出文件长度"));
        }
        offset = next;
        if data_number == 0 || data_bytes == 0 {
            continue;
        }
        if data_bytes % data_number != 0 {
            return Err("Siglent V6.0 数据字节数不能被采样点数整除".into());
        }
        let width = data_bytes / data_number;
        let encoding = match width {
            1 => SampleEncoding::U8,
            2 => SampleEncoding::U16Le,
            4 => SampleEncoding::U32Le,
            _ => return Err(format!("Siglent V6.0 不支持的采样宽度 {width} 字节")),
        };
        if !hori_interval.is_finite() || hori_interval <= 0.0 {
            return Err(format!("Siglent V6.0 采样间隔无效：{hori_interval}"));
        }
        let t0 = -hori_origin_pos * hori_interval;
        if !has_time {
            rows = data_number;
            start_sec = t0;
            step_sec = hori_interval;
            has_time = true;
        } else if rows != data_number
            || (start_sec - t0).abs() > 1e-9 * start_sec.abs().max(t0.abs()).max(1.0)
            || (step_sec - hori_interval).abs() > 1e-9 * step_sec.abs().max(hori_interval.abs()).max(1.0)
        {
            return Err("Siglent V6.0 各通道时间轴不一致，暂不支持合并导入".into());
        }
        let _ = channel_type;
        let slot = if (1..=4).contains(&channel_index) {
            channel_index - 1
        } else if channel_index == 0 {
            0
        } else if let Some(n) = label
            .to_ascii_uppercase()
            .strip_prefix("CH")
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|n| (1..=64).contains(n))
        {
            n - 1
        } else {
            1000 + index
        };
        channels.push((
            slot,
            ChannelSpec::single(SampleSource {
                offset: data_start,
                stride: width,
                encoding,
                scale: vert_interval,
                bias: -vert_origin_pos * vert_interval,
            }),
        ));
    }
    if channels.is_empty() || !has_time {
        return Err("Siglent V6.0 文件中没有可用模拟通道".into());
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
        name: "Siglent V6.0 BIN",
    })
}

pub(super) fn parse(
    file: File,
    prefix: &[u8],
    revision: &str,
) -> Result<PreparedWave, String> {
    match revision {
        "v6" => parse_v6(file, prefix),
        "v5" | "v0_2" | "v0_1" => parse_v5_v0(file, prefix, revision),
        "v4" => parse_v4(file, prefix),
        "v3" | "v2" | "v1" => parse_v3_v1(file, prefix, revision),
        "old" => Err("Siglent 旧平台（SDS1000X/SDS2000X）BIN 格式的通道缩放常数存在机型差异，暂不支持；请导出 CSV".into()),
        _ => Err(format!("不支持的 Siglent BIN 版本：{revision}")),
    }
}
