//! Rohde & Schwarz RTP/RTO/RTM waveform exports: an XML metadata `.bin` paired
//! with a `<name>.Wfm.bin` sample payload.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use super::super::formats::util::{
    read_at, Endian, SampleEncoding, SampleSource, WaveSpec,
};
use super::util::ChannelSpec;
use super::PreparedWave;

const LE: Endian = Endian::Little;

type TagMap = HashMap<String, HashMap<String, String>>;

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn parse_attrs(tag: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let bytes = tag.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let start = i;
        while i < bytes.len()
            && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'-' | b':'))
        {
            i += 1;
        }
        if i == start {
            i += 1;
            continue;
        }
        let key = &tag[start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if bytes.get(i) != Some(&b'=') {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let quote = match bytes.get(i) {
            Some(&q @ (b'"' | b'\'')) => q,
            _ => continue,
        };
        i += 1;
        let val_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let value = decode_xml_entities(&tag[val_start..i]);
        out.insert(key.to_owned(), value);
        i += 1;
    }
    out
}

fn parse_metadata(text: &str) -> TagMap {
    let mut tags: TagMap = HashMap::new();
    let mut rest = text;
    while let Some(pos) = rest.find("<Prop") {
        let after = &rest[pos + 5..];
        // Ensure the tag name ended at "Prop".
        if !after.starts_with(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/') {
            rest = after;
            continue;
        }
        let Some(end) = after.find('>') else { break };
        let attrs = parse_attrs(&after[..end]);
        if let Some(name) = attrs.get("Name") {
            tags.entry(name.clone()).or_insert(attrs);
        }
        rest = &after[end + 1..];
    }
    tags
}

fn value<'a>(tags: &'a TagMap, key: &str) -> Result<&'a str, String> {
    tags.get(key)
        .and_then(|t| t.get("Value"))
        .map(String::as_str)
        .ok_or_else(|| format!("Rohde & Schwarz XML 缺少字段 {key}"))
}

fn tag_float(tags: &TagMap, key: &str) -> Result<f64, String> {
    value(tags, key)?
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("Rohde & Schwarz XML 字段 {key} 不是有效数值"))
}

fn tag_int(tags: &TagMap, key: &str) -> Result<i64, String> {
    tag_float(tags, key).map(|v| v.round() as i64)
}

fn strip_prefix<'a>(v: &'a str, prefix: &str) -> &'a str {
    v.strip_prefix(prefix).unwrap_or(v)
}

fn source_slot(name: &str) -> Option<usize> {
    let cleaned = strip_prefix(name, "eRS_SIGNAL_SOURCE_").to_ascii_uppercase();
    // Handles CH1_TR1, C1W1, CH2, etc.
    let bytes = cleaned.as_bytes();
    for i in 0..bytes.len().saturating_sub(1) {
        if (bytes[i] == b'C') &&
            (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) &&
            (bytes[i + 1] == b'H' || bytes[i + 1].is_ascii_digit())
        {
            let mut j = i + 1;
            if bytes[j] == b'H' {
                j += 1;
            }
            let start = j;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > start {
                if let Ok(n) = cleaned[start..j].parse::<usize>() {
                    if (1..=64).contains(&n) {
                        return Some(n - 1);
                    }
                }
            }
        }
    }
    None
}

struct ActiveSource {
    label: String,
    slot: usize,
    xml_index: Option<String>,
}

fn active_sources(tags: &TagMap) -> Vec<ActiveSource> {
    let multi = tags
        .get("MultiChannelExport")
        .and_then(|t| t.get("Value"))
        .map(|v| strip_prefix(v, "eRS_ONOFF_") == "ON")
        .unwrap_or(false);
    let mut out = Vec::new();
    if multi {
        let Some(state) = tags.get("MultiChannelExportState") else {
            return out;
        };
        let Some(source) = tags.get("MultiChannelSource") else {
            return out;
        };
        for key in ["I_0", "I_1", "I_2", "I_3"] {
            if state.get(key).map(|v| strip_prefix(v, "eRS_ONOFF_")) != Some("ON") {
                continue;
            }
            let source_name = source.get(key).map(String::as_str).unwrap_or("eRS_SIGNAL_SOURCE_NONE");
            let label = strip_prefix(source_name, "eRS_SIGNAL_SOURCE_").to_ascii_uppercase();
            out.push(ActiveSource {
                label,
                slot: source_slot(source_name).unwrap_or(0),
                xml_index: Some(key.to_owned()),
            });
        }
    } else if let Some(source_name) = tags
        .get("Source")
        .and_then(|t| t.get("Value"))
        .map(String::as_str)
    {
        let label = strip_prefix(source_name, "eRS_SIGNAL_SOURCE_").to_ascii_uppercase();
        out.push(ActiveSource {
            label,
            slot: source_slot(source_name).unwrap_or(0),
            xml_index: None,
        });
    }
    out
}

fn raw_scaling(tags: &TagMap, xml_index: Option<&str>) -> Result<(f64, f64), String> {
    let quant = tag_int(tags, "NofQuantisationLevels")? as f64;
    if !(quant > 0.0) {
        return Err("Rohde & Schwarz 量化级数无效".into());
    }
    let (position_div, vertical_scale, offset, step_factor) = if let Some(index) = xml_index {
        let pos_tag = tags
            .get("MultiChannelVerticalPosition")
            .ok_or_else(|| "缺少 MultiChannelVerticalPosition".to_owned())?;
        let scale_tag = tags
            .get("MultiChannelVerticalScale")
            .ok_or_else(|| "缺少 MultiChannelVerticalScale".to_owned())?;
        let offset_tag = tags
            .get("MultiChannelVerticalOffset")
            .ok_or_else(|| "缺少 MultiChannelVerticalOffset".to_owned())?;
        let parse_attr = |tag: &HashMap<String, String>, key: &str| -> Result<f64, String> {
            tag.get(key)
                .and_then(|v| v.trim().parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .ok_or_else(|| format!("Rohde & Schwarz 多通道字段缺少 {key}"))
        };
        (
            parse_attr(pos_tag, index)?,
            parse_attr(scale_tag, index)?,
            parse_attr(offset_tag, index)?,
            scale_tag
                .get("StepFactor")
                .and_then(|v| v.trim().parse::<f64>().ok())
                .unwrap_or(10.0),
        )
    } else {
        let scale_tag = tags
            .get("VerticalScale")
            .ok_or_else(|| "缺少 VerticalScale".to_owned())?;
        (
            tag_float(tags, "VerticalPosition")?,
            tag_float(tags, "VerticalScale")?,
            tag_float(tags, "VerticalOffset")?,
            scale_tag
                .get("StepFactor")
                .and_then(|v| v.trim().parse::<f64>().ok())
                .unwrap_or(10.0),
        )
    };
    let factor = (step_factor * vertical_scale) / quant;
    let bias = offset - position_div * vertical_scale;
    Ok((factor, bias))
}

pub(super) fn parse(
    file: File,
    source_path: &str,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    let starts_xml = prefix
        .iter()
        .position(|b| !b.is_ascii_whitespace() && *b != 0xEF && *b != 0xBB && *b != 0xBF)
        .is_some_and(|i| prefix[i] == b'<');
    let lower = source_path.to_ascii_lowercase();
    let (metadata_path, payload_path, mut metadata_file) = if starts_xml {
        let payload_path = if lower.ends_with(".wfm.bin") {
            source_path.to_owned()
        } else if lower.ends_with(".bin") {
            format!("{}.Wfm.bin", &source_path[..source_path.len() - 4])
        } else {
            return Err(format!(
                "无法从 {} 推导 Rohde & Schwarz 的 .Wfm.bin 配对文件",
                source_path
            ));
        };
        (source_path.to_owned(), payload_path, file)
    } else if lower.ends_with(".wfm.bin") {
        let metadata_path = format!(
            "{}.bin",
            &source_path[..source_path.len() - ".wfm.bin".len()]
        );
        let metadata_file = File::open(&metadata_path).map_err(|e| {
            format!("无法打开 Rohde & Schwarz 配对元数据文件 {metadata_path}：{e}")
        })?;
        (metadata_path, source_path.to_owned(), metadata_file)
    } else {
        return Err("不是 Rohde & Schwarz XML 波形元数据文件".into());
    };
    metadata_file
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("定位 Rohde & Schwarz XML 元数据失败：{e}"))?;
    let mut meta_text = String::new();
    metadata_file
        .read_to_string(&mut meta_text)
        .map_err(|e| format!("读取 Rohde & Schwarz XML 元数据失败：{e}"))?;
    if !(meta_text.trim_start().starts_with("<?xml") || meta_text.contains("SaveItemType=\"Data\"")) {
        return Err("Rohde & Schwarz 元数据文件不是有效的 XML 波形格式".into());
    }
    let _ = metadata_path;
    let tags = parse_metadata(&meta_text);
    let format_name = value(&tags, "SignalFormat")?;
    let trace_type = strip_prefix(value(&tags, "TraceType")?, "eRS_TRACE_TYPE_");
    if trace_type != "NORMAL" && trace_type != "AVERAGE" {
        return Err(format!(
            "不支持的 Rohde & Schwarz 波形类型 {trace_type}（仅支持普通/平均波形）"
        ));
    }
    let acquisitions = tag_int(&tags, "NumberOfAcquisitions")?;
    if acquisitions != 1 {
        return Err("Rohde & Schwarz 多采集/历史波形（NumberOfAcquisitions != 1）暂不支持".into());
    }
    let record_length = tag_int(&tags, "RecordLength")?;
    let hardware_length = tag_int(&tags, "SignalHardwareRecordLength")?;
    let leading = tag_int(&tags, "LeadingSettlingSamples")?;
    if record_length <= 0 || hardware_length <= 0 || leading < 0 {
        return Err("Rohde & Schwarz XML 记录长度/前导采样数无效".into());
    }
    if leading + record_length > hardware_length {
        return Err("Rohde & Schwarz 前导采样与记录长度超出硬件记录长度".into());
    }
    let active = active_sources(&tags);
    if active.is_empty() {
        return Err("Rohde & Schwarz XML 未启用任何支持的模拟通道".into());
    }
    let channel_count = active.len();
    let x_start = tag_float(&tags, "XStart")?;
    let x_stop = tag_float(&tags, "XStop")?;
    let (expected_format, encoding, width, format_name_done) = if format_name.ends_with("INT8BIT") {
        (0u32, SampleEncoding::I8, 1u64, "Rohde & Schwarz RTP BIN (INT8)")
    } else if format_name.ends_with("INT16BIT") {
        (1, SampleEncoding::I16Le, 2, "Rohde & Schwarz RTP BIN (INT16)")
    } else if format_name.ends_with("_FLOAT") {
        (4, SampleEncoding::F32Le, 4, "Rohde & Schwarz RTP BIN (FLOAT)")
    } else if format_name.ends_with("XYDOUBLEFLOAT") {
        (6, SampleEncoding::F32Le, 4, "Rohde & Schwarz RTP BIN (XY)")
    } else {
        return Err(format!("不支持的 Rohde & Schwarz 信号格式 {format_name}"));
    };
    let mut payload_file = File::open(&payload_path)
        .map_err(|e| format!("无法打开 Rohde & Schwarz 配对数据文件 {payload_path}：{e}"))?;
    let payload_header = read_at(&mut payload_file, 0, 8, "Rohde & Schwarz 数据头")?;
    let actual_format = LE.read_u32(&payload_header, 0).unwrap_or(u32::MAX);
    let payload_record_length = LE.read_u32(&payload_header, 4).unwrap_or(0) as i64;
    if actual_format != expected_format {
        return Err(format!(
            "Rohde & Schwarz 数据头格式代码 {actual_format} 与 XML 声明 {expected_format} 不一致"
        ));
    }
    if payload_record_length != hardware_length {
        return Err(format!(
            "Rohde & Schwarz 数据头记录长度 {payload_record_length} 与 XML 的 {hardware_length} 不一致"
        ));
    }
    let mut channels = Vec::with_capacity(channel_count);
    let mut step_sec = (x_stop - x_start) / record_length as f64;
    let mut start_sec = x_start;
    if format_name.ends_with("XYDOUBLEFLOAT") {
        let row_stride = 8 + 4 * channel_count;
        if record_length > 1 {
            let t0 = read_at(
                &mut payload_file,
                8 + leading as u64 * row_stride as u64,
                8,
                "Rohde & Schwarz XY 时间列",
            )?;
            let t1 = read_at(
                &mut payload_file,
                8 + (leading as u64 + 1) * row_stride as u64,
                8,
                "Rohde & Schwarz XY 时间列",
            )?;
            start_sec = LE.read_f64(&t0, 0).unwrap_or(x_start);
            step_sec = LE.read_f64(&t1, 0).unwrap_or(x_start + step_sec) - start_sec;
        }
        let row_stride = row_stride as u64;
        let base = 8 + leading as u64 * row_stride + 8;
        for idx in 0..channel_count {
            channels.push((
                active[idx].slot,
                ChannelSpec::single(SampleSource {
                    offset: base + (idx * 4) as u64,
                    stride: row_stride,
                    encoding: SampleEncoding::F32Le,
                    scale: 1.0,
                    bias: 0.0,
                }),
            ));
        }
    } else {
        let row_stride = (channel_count as u64) * width;
        let base = 8 + leading as u64 * row_stride;
        for (idx, source) in active.iter().enumerate() {
            let (scale, bias) = if matches!(encoding, SampleEncoding::I8 | SampleEncoding::I16Le) {
                raw_scaling(&tags, source.xml_index.as_deref())?
            } else {
                (1.0, 0.0)
            };
            let _ = &source.label;
            channels.push((
                source.slot,
                ChannelSpec::single(SampleSource {
                    offset: base + idx as u64 * width,
                    stride: row_stride,
                    encoding,
                    scale,
                    bias,
                }),
            ));
        }
    }
    if !step_sec.is_finite() || step_sec <= 0.0 {
        return Err(format!("Rohde & Schwarz 时间间隔无效：{step_sec}"));
    }
    Ok(PreparedWave {
        file: payload_file,
        spec: WaveSpec {
            channels: channels.into_iter().map(|(_, c)| c).collect(),
            rows: record_length as u64,
            start_sec,
            step_sec,
        },
        name: format_name_done,
    })
}
