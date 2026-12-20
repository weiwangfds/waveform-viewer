//! Yokogawa single-file ASCII-header `.wfm` and two-file `.hdr` + `.wvf`.

use std::collections::HashMap;
use std::fs::File;

use super::super::formats::util::{
    read_prefix, Endian, SampleEncoding, SampleSource, WaveSpec,
};
use super::util::ChannelSpec;
use super::PreparedWave;

fn parse_info_line(data: &[u8]) -> HashMap<String, String> {
    let text = String::from_utf8_lossy(&data[..data.len().min(1024)]);
    let lines: Vec<&str> = text.lines().collect();
    let mut info = HashMap::new();
    if lines.len() < 2 {
        return info;
    }
    let Some((_, rest)) = lines[1].trim().split_once(char::is_whitespace) else {
        return info;
    };
    for fragment in rest.split(',') {
        let fragment = fragment.trim();
        let Some((key, value)) = fragment.split_once(':') else {
            continue;
        };
        info.insert(key.trim().replace('.', "_"), value.trim().to_owned());
    }
    info
}

/// Yokogawa single-file ASCII-header `.wfm` (32-bit float payload at EOF).
pub(super) fn parse_wfm(
    mut file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    let info = parse_info_line(prefix);
    let req_float = |key: &str| -> Result<f64, String> {
        info.get(key)
            .and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("Yokogawa WFM 缺少或无法解析字段 {key}"))
    };
    let req_int = |key: &str| -> Result<i64, String> { req_float(key).map(|v| v.round() as i64) };
    let n_pts = req_int("NR_PT")?;
    let pt_off = req_float("PT_O")?;
    let x_increment = req_float("XIN")?;
    let y_scale = req_float("YMU")?;
    let y_offset = req_float("YOF")?;
    let bit_width = req_int("BIT")?;
    let byte_width = req_int("BYT")?;
    if bit_width != 32 || byte_width != 4 {
        return Err(format!(
            "不支持的 Yokogawa 采样格式 BIT={bit_width}, BYT={byte_width}（仅支持 32 位浮点）"
        ));
    }
    if n_pts <= 0 {
        return Err("Yokogawa WFM 没有采样点".into());
    }
    if !x_increment.is_finite() || x_increment <= 0.0 {
        return Err(format!("Yokogawa WFM 采样间隔无效：{x_increment}"));
    }
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    let data_bytes = n_pts as u64 * 4;
    if data_bytes > file_len {
        return Err("Yokogawa WFM 文件长度小于声明的采样数据".into());
    }
    let data_start = file_len - data_bytes;
    let _ = &mut file;
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: vec![ChannelSpec::single(SampleSource::new(
                data_start,
                SampleEncoding::F32Le,
                y_scale,
                y_offset,
            ))],
            rows: n_pts as u64,
            start_sec: -pt_off * x_increment,
            step_sec: x_increment,
        },
        name: "Yokogawa WFM",
    })
}

#[derive(Default)]
struct HdrTrace {
    block_size: u64,
    v_resolution: f64,
    v_offset: f64,
    data_type: String,
    h_resolution: f64,
    h_offset: f64,
}

fn parse_float_tokens(line: &str, count: usize) -> Result<Vec<f64>, String> {
    let values: Vec<f64> = line
        .split_whitespace()
        .take(count)
        .filter_map(|s| s.parse::<f64>().ok())
        .collect();
    if values.len() < count {
        return Err(format!("Yokogawa HDR 字段值数量不足（需要 {count} 个）"));
    }
    Ok(values)
}

fn parse_int_tokens(line: &str, count: usize) -> Result<Vec<u64>, String> {
    let values: Vec<u64> = line
        .split_whitespace()
        .take(count)
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    if values.len() < count {
        return Err(format!("Yokogawa HDR 整数字段值数量不足（需要 {count} 个）"));
    }
    Ok(values)
}

fn parse_hdr_text(text: &str) -> Result<(String, bool, String, u64, u64, Vec<HdrTrace>), String> {
    let mut section = "";
    let mut public: HashMap<String, String> = HashMap::new();
    let mut group: HashMap<String, (String, String)> = HashMap::new();
    for raw in text.lines() {
        let line = raw.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('$') {
            if trimmed == "$PublicInfo" {
                section = "public";
            } else if trimmed.starts_with("$Group") {
                if section == "group" && !group.is_empty() {
                    break; // Only the primary group is imported.
                }
                section = "group";
            } else {
                section = "other";
            }
            continue;
        }
        if section == "public" {
            if let Some((key, _)) = trimmed.split_once(char::is_whitespace) {
                let value = trimmed[key.len()..].trim().to_owned();
                public.entry(key.to_owned()).or_insert(value);
            }
        } else if section == "group" {
            let Some((key, rest)) = line.split_once(char::is_whitespace) else {
                continue;
            };
            let key = key.trim();
            group
                .entry(key.to_owned())
                .or_insert_with(|| (line.to_owned(), rest.trim().to_owned()));
        }
    }
    if public.is_empty() || group.is_empty() {
        return Err("Yokogawa HDR 文件缺少 $PublicInfo 或 $Group 段".into());
    }
    let req = |key: &str| -> Result<&str, String> {
        public
            .get(key)
            .map(String::as_str)
            .ok_or_else(|| format!("Yokogawa HDR 缺少字段 {key}"))
    };
    let model = req("Model")?.to_owned();
    let endian_big = req("Endian")?.trim().to_ascii_uppercase().starts_with('B');
    let data_format = req("DataFormat")?.trim().to_ascii_uppercase();
    let data_offset = req("DataOffset")?
        .trim()
        .parse::<u64>()
        .map_err(|_| "Yokogawa HDR DataOffset 无效".to_owned())?;
    let g_val = |key: &str| -> Result<&str, String> {
        group
            .get(key)
            .map(|(_, v)| v.as_str())
            .ok_or_else(|| format!("Yokogawa HDR $Group 缺少字段 {key}"))
    };
    let trace_number = g_val("TraceNumber")?
        .trim()
        .parse::<usize>()
        .map_err(|_| "Yokogawa HDR TraceNumber 无效".to_owned())?;
    let block_number = g_val("BlockNumber")?
        .trim()
        .parse::<u64>()
        .map_err(|_| "Yokogawa HDR BlockNumber 无效".to_owned())?;
    if trace_number == 0 || trace_number > 64 {
        return Err(format!("Yokogawa HDR 通道数无效：{trace_number}"));
    }
    let names: Vec<String> = g_val("TraceName")?
        .split_whitespace()
        .take(trace_number)
        .map(str::to_owned)
        .collect();
    let block_sizes = parse_int_tokens(g_val("BlockSize")?, trace_number)?;
    let v_resolutions = parse_float_tokens(g_val("VResolution")?, trace_number)?;
    let v_offsets = parse_float_tokens(g_val("VOffset")?, trace_number)?;
    let data_types: Vec<String> = g_val("VDataType")?
        .split_whitespace()
        .take(trace_number)
        .map(str::to_owned)
        .collect();
    let h_resolutions = parse_float_tokens(g_val("HResolution")?, trace_number)?;
    let h_offsets = parse_float_tokens(g_val("HOffset")?, trace_number)?;
    if data_types.len() < trace_number {
        return Err("Yokogawa HDR VDataType 数量不足".into());
    }
    let mut traces = Vec::with_capacity(trace_number);
    for i in 0..trace_number {
        let _ = names.get(i);
        traces.push(HdrTrace {
            block_size: block_sizes[i],
            v_resolution: v_resolutions[i],
            v_offset: v_offsets[i],
            data_type: data_types[i].to_ascii_uppercase(),
            h_resolution: h_resolutions[i],
            h_offset: h_offsets[i],
        });
    }
    Ok((model, endian_big, data_format, data_offset, block_number, traces))
}

fn encoding_for_hdr(code: &str, endian: Endian) -> Option<(SampleEncoding, u64)> {
    let bytes = code.get(2..)?.parse::<u64>().ok()?;
    let signed = code.starts_with("IS");
    let unsigned = code.starts_with("IU");
    let float = code.starts_with("FS") || code.starts_with("FU");
    Some(match (float, signed, unsigned, bytes, endian) {
        (true, _, _, 4, Endian::Little) => (SampleEncoding::F32Le, 4),
        (true, _, _, 4, Endian::Big) => (SampleEncoding::F32Be, 4),
        (true, _, _, 8, Endian::Little) => (SampleEncoding::F64Le, 8),
        (true, _, _, 8, Endian::Big) => (SampleEncoding::F64Be, 8),
        (false, true, _, 1, _) => (SampleEncoding::I8, 1),
        (false, true, _, 2, Endian::Little) => (SampleEncoding::I16Le, 2),
        (false, true, _, 2, Endian::Big) => (SampleEncoding::I16Be, 2),
        (false, true, _, 4, Endian::Little) => (SampleEncoding::I32Le, 4),
        (false, true, _, 4, Endian::Big) => (SampleEncoding::I32Be, 4),
        (false, true, _, 8, Endian::Little) => (SampleEncoding::I64Le, 8),
        (false, true, _, 8, Endian::Big) => (SampleEncoding::I64Be, 8),
        (false, false, true, 1, _) => (SampleEncoding::U8, 1),
        (false, false, true, 2, Endian::Little) => (SampleEncoding::U16Le, 2),
        (false, false, true, 2, Endian::Big) => (SampleEncoding::U16Be, 2),
        (false, false, true, 4, Endian::Little) => (SampleEncoding::U32Le, 4),
        (false, false, true, 4, Endian::Big) => (SampleEncoding::U32Be, 4),
        (false, false, true, 8, Endian::Little) => (SampleEncoding::U64Le, 8),
        (false, false, true, 8, Endian::Big) => (SampleEncoding::U64Be, 8),
        _ => return None,
    })
}

/// Yokogawa DL/WE two-file capture: `.hdr` metadata + flat `.wvf` samples.
pub(super) fn parse_hdr_wvf(
    file: File,
    source_path: &str,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    let lower = source_path.to_ascii_lowercase();
    let (wvf_path, mut hdr_file) = if lower.ends_with(".hdr") {
        let wvf_path = format!("{}.wvf", &source_path[..source_path.len() - 4]);
        (wvf_path, file)
    } else if lower.ends_with(".wvf") {
        let hdr_path = format!("{}.hdr", &source_path[..source_path.len() - 4]);
        let hdr_file = File::open(&hdr_path)
            .map_err(|e| format!("无法打开 Yokogawa 配对元数据文件 {hdr_path}：{e}"))?;
        (source_path.to_owned(), hdr_file)
    } else {
        return Err("Yokogawa HDR/WVF 文件扩展名无效".into());
    };
    let _ = prefix;
    let hdr_bytes = read_prefix(&mut hdr_file, 1024 * 1024)?;
    let hdr_text = String::from_utf8_lossy(&hdr_bytes);
    let (_model, endian_big, data_format, data_offset, block_number, traces) = parse_hdr_text(&hdr_text)?;
    if !matches!(data_format.as_str(), "TRACE" | "BLOCK") {
        return Err(format!("不支持的 Yokogawa DataFormat：{data_format}"));
    }
    let wvf_file =
        File::open(&wvf_path).map_err(|e| format!("无法打开 Yokogawa 数据文件 {wvf_path}：{e}"))?;
    let file_len = wvf_file.metadata().map_err(|e| e.to_string())?.len();
    let endian = if endian_big { Endian::Big } else { Endian::Little };
    let rows = traces[0].block_size;
    if rows == 0 {
        return Err("Yokogawa WVF 没有采样点".into());
    }
    let step_sec = traces[0].h_resolution;
    let start_sec = traces[0].h_offset;
    if !step_sec.is_finite() || step_sec <= 0.0 {
        return Err(format!("Yokogawa WVF 采样间隔无效：{step_sec}"));
    }
    // DataOffset plus layout-dependent offsets for block 0.
    let group = &traces;
    let mut offset = data_offset;
    let mut channels = Vec::new();
    for (idx, trace) in group.iter().enumerate() {
        if trace.block_size != rows {
            return Err("Yokogawa WVF 各通道采样点数不一致，暂不支持合并导入".into());
        }
        if (trace.h_resolution - step_sec).abs() > 1e-15
            || (trace.h_offset - start_sec).abs() > 1e-15
        {
            return Err("Yokogawa WVF 各通道时间轴不一致，暂不支持合并导入".into());
        }
        let Some((encoding, width)) = encoding_for_hdr(&trace.data_type, endian) else {
            if trace.data_type.starts_with('B') {
                continue;
            }
            return Err(format!(
                "不支持的 Yokogawa VDataType：{}（通道 {}）",
                trace.data_type,
                idx + 1
            ));
        };
        let data_offset_for_trace = offset;
        if idx == 0 {
            let _ = &wvf_file;
        }
        if data_offset_for_trace
            .checked_add(rows.saturating_mul(width))
            .is_none_or(|end| end > file_len)
        {
            return Err(format!("Yokogawa WVF 通道 {} 数据超出文件长度", idx + 1));
        }
        channels.push((
            idx,
            ChannelSpec::single(SampleSource {
                offset: data_offset_for_trace,
                stride: width,
                encoding,
                scale: trace.v_resolution,
                bias: trace.v_offset,
            }),
        ));
        // For block 0, TRACE advances by all blocks of this trace, while BLOCK
        // advances by just the first block of this trace.
        let advance = if data_format == "TRACE" {
            rows.saturating_mul(block_number.max(1)).saturating_mul(width)
        } else {
            rows.saturating_mul(width)
        };
        offset = offset.saturating_add(advance);
    }
    if channels.is_empty() {
        return Err("Yokogawa WVF 文件中没有可用的模拟通道".into());
    }
    Ok(PreparedWave {
        file: wvf_file,
        spec: WaveSpec {
            channels: channels.into_iter().map(|(_, c)| c).collect(),
            rows,
            start_sec,
            step_sec,
        },
        name: "Yokogawa HDR/WVF",
    })
}
