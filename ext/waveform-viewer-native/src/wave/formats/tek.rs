//! Tektronix ISF and WFM (WFM#001/002/003 plus legacy LLWFM) parsing.

use std::collections::HashMap;
use std::fs::File;

use super::util::{cstr, read_prefix, ChannelSpec, Endian, SampleEncoding, SampleSource, WaveSpec};
use super::PreparedWave;

fn parse_number_text(value: &str, default: f64) -> f64 {
    value
        .trim()
        .trim_matches('"')
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .unwrap_or(default)
}

fn parse_int_text(value: &str, default: i64) -> i64 {
    parse_number_text(value, default as f64) as i64
}

/// Tektronix ISF (Internal Save Format):
/// `<text header> '#' <n_digits> <byte_count> <curve_data>`.
pub(super) fn parse_isf(
    file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    let hash = prefix
        .iter()
        .position(|&b| b == b'#')
        .ok_or_else(|| "ISF 文件缺少 SCPI 二进制数据块起始符 '#'".to_owned())?;
    if hash + 2 > prefix.len() {
        return Err("ISF 文件头不完整".into());
    }
    let digits = prefix[hash + 1];
    if !digits.is_ascii_digit() {
        return Err("ISF 文件的 SCPI 数据块长度字段无效".into());
    }
    let digits = usize::from(digits - b'0');
    if digits == 0 || hash + 2 + digits > prefix.len() {
        return Err("ISF 文件的 SCPI 数据块长度字段不完整".into());
    }
    let data_start = (hash + 2 + digits) as u64;
    let data_len = std::str::from_utf8(&prefix[hash + 2..hash + 2 + digits])
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .ok_or_else(|| "ISF 文件的数据块字节数无法解析".to_owned())?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if data_start.saturating_add(data_len) > file_len {
        return Err(format!(
            "ISF 数据块不完整：声明 {data_len} 字节，文件仅有 {} 字节可用",
            file_len.saturating_sub(data_start)
        ));
    }
    if data_len == 0 {
        return Err("ISF 数据块为空".into());
    }

    let header = String::from_utf8_lossy(&prefix[..hash]);
    let mut fields: HashMap<String, String> = HashMap::new();
    // The separator can be ';' or, in some manual edits, a newline.
    for fragment in header.split([';', '\n']) {
        let fragment = fragment.trim();
        if fragment.is_empty() {
            continue;
        }
        let mut parts = fragment.splitn(2, char::is_whitespace);
        let Some(raw_key) = parts.next() else {
            continue;
        };
        let Some(value) = parts.next() else {
            continue;
        };
        let key = raw_key
            .rsplit(':')
            .next()
            .unwrap_or(raw_key)
            .trim()
            .to_ascii_uppercase();
        let canonical = match key.as_str() {
            "BYT_NR" | "BYT_N" => "byt_nr",
            "BIT_NR" | "BIT_N" => "bit_nr",
            "ENCDG" | "ENC" => "encdg",
            "BN_FMT" | "BN_F" => "bn_fmt",
            "BYT_OR" | "BYT_O" => "byt_or",
            "WFID" | "WFI" => "wfid",
            "NR_PT" | "NR_P" => "nr_pt",
            "PT_FMT" | "PT_F" => "pt_fmt",
            "XINCR" | "XIN" => "xincr",
            "XZERO" | "XZE" => "xzero",
            "PT_OFF" | "PT_O" => "pt_off",
            "YMULT" | "YMU" => "ymult",
            "YOFF" | "YOF" => "yoff",
            "YZERO" | "YZE" => "yzero",
            "VSCALE" => "vscale",
            "XUNIT" | "XUN" => "xunit",
            "YUNIT" | "YUN" => "yunit",
            _ => continue,
        };
        fields.insert(
            canonical.to_owned(),
            value.trim().trim_matches('"').to_owned(),
        );
    }
    let field = |name: &str| fields.get(name).map(String::as_str).unwrap_or("");
    if field("encdg").to_ascii_uppercase().starts_with("ASC") {
        return Err("ISF 文件使用 ASCII 曲线编码，请导出为二进制 ISF".into());
    }
    let byt_nr = parse_int_text(field("byt_nr"), 2);
    let bytes = match byt_nr {
        1 | 2 | 4 | 8 => byt_nr,
        _ => return Err(format!("不支持的 ISF 采样字节宽度 BYT_NR={byt_nr}")),
    };
    let pt_fmt = field("pt_fmt").to_ascii_uppercase();
    let is_env = pt_fmt == "ENV";
    let big_endian = !field("byt_or").to_ascii_uppercase().starts_with("LSB");
    let unsigned = field("bn_fmt").to_ascii_uppercase().starts_with("RP");
    let encoding = match (bytes, big_endian, unsigned) {
        (1, _, false) => SampleEncoding::I8,
        (1, _, true) => SampleEncoding::U8,
        (2, true, false) => SampleEncoding::I16Be,
        (2, true, true) => SampleEncoding::U16Be,
        (2, false, false) => SampleEncoding::I16Le,
        (2, false, true) => SampleEncoding::U16Le,
        (4, true, false) => SampleEncoding::I32Be,
        (4, true, true) => SampleEncoding::U32Be,
        (4, false, false) => SampleEncoding::I32Le,
        (4, false, true) => SampleEncoding::U32Le,
        (8, true, false) => SampleEncoding::I64Be,
        (8, true, true) => SampleEncoding::U64Be,
        (8, false, false) => SampleEncoding::I64Le,
        (8, false, true) => SampleEncoding::U64Le,
        _ => return Err("不支持的 ISF 采样格式".into()),
    };
    let width = encoding.width() as u64;
    let nr_pt = parse_int_text(field("nr_pt"), 0).max(0) as u64;
    let xincr = parse_number_text(field("xincr"), 1e-6);
    let xzero = parse_number_text(field("xzero"), 0.0);
    let pt_off = parse_number_text(field("pt_off"), 0.0);
    let ymult = parse_number_text(field("ymult"), 1.0);
    let yoff = parse_number_text(field("yoff"), 0.0);
    let yzero = parse_number_text(field("yzero"), 0.0);
    let wfid = field("wfid");
    if !xincr.is_finite() || xincr <= 0.0 {
        return Err(format!("ISF 文件采样间隔无效：{xincr}"));
    }

    let scale = ymult;
    let bias = yzero - ymult * yoff;
    let (rows, step_sec, channel) = if is_env {
        let pairs = data_len / (2 * width);
        let rows = if nr_pt > 0 && nr_pt < pairs { nr_pt } else { pairs };
        if rows == 0 {
            return Err("ISF 包络数据块为空".into());
        }
        let first = SampleSource {
            offset: data_start,
            stride: 2 * width,
            encoding,
            scale,
            bias,
        };
        let second = SampleSource {
            offset: data_start + width,
            stride: 2 * width,
            encoding,
            scale,
            bias,
        };
        (
            rows,
            xincr * 2.0,
            ChannelSpec {
                source: first,
                pair: Some(second),
            },
        )
    } else {
        let total = data_len / width;
        let rows = if nr_pt > 0 && nr_pt < total { nr_pt } else { total };
        if rows == 0 {
            return Err("ISF 文件没有采样点".into());
        }
        (
            rows,
            xincr,
            ChannelSpec::single(SampleSource::new(data_start, encoding, scale, bias)),
        )
    };
    let start_sec = xzero - pt_off * xincr;
    let _ = wfid;
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: vec![channel],
            rows,
            start_sec,
            step_sec,
        },
        name: "Tektronix ISF",
    })
}

fn tek_wfm_format_encoding(format: i32, endian: Endian, is_v3: bool) -> Option<SampleEncoding> {
    Some(match (format, endian) {
        (0, Endian::Little) => SampleEncoding::I16Le,
        (0, Endian::Big) => SampleEncoding::I16Be,
        (1, Endian::Little) => SampleEncoding::I32Le,
        (1, Endian::Big) => SampleEncoding::I32Be,
        (2, Endian::Little) => SampleEncoding::U32Le,
        (2, Endian::Big) => SampleEncoding::U32Be,
        (3, Endian::Little) => SampleEncoding::U64Le,
        (3, Endian::Big) => SampleEncoding::U64Be,
        (4, Endian::Little) => SampleEncoding::F32Le,
        (4, Endian::Big) => SampleEncoding::F32Be,
        (5, Endian::Little) => SampleEncoding::F64Le,
        (5, Endian::Big) => SampleEncoding::F64Be,
        (6, _) if is_v3 => SampleEncoding::U8,
        (7, _) if is_v3 => SampleEncoding::I8,
        _ => return None,
    })
}

/// Tektronix WFM#001/002/003 (the layout is also used by modern DPO/MSO
/// instruments) and legacy big-endian LLWFM files.
pub(super) fn parse_wfm(
    mut file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    if prefix[..prefix.len().min(8)].windows(5).any(|w| w == b"LLWFM") {
        return parse_legacy_llwfm(file, prefix);
    }
    if prefix.len() < 80 {
        return Err("Tektronix WFM 文件头不完整".into());
    }
    let endian = match (prefix[0], prefix[1]) {
        (0x0F, 0x0F) => Endian::Little,
        (0xF0, 0xF0) => Endian::Big,
        (a, b) => {
            return Err(format!(
                "无法识别 Tektronix WFM 字节序标记 0x{a:02X}{b:02X}"
            ));
        }
    };
    let version = cstr(prefix, 3, 7);
    let (exp1, imp1, curve_off) = match version.as_str() {
        "WFM#001" => (166usize, 478usize, 790usize),
        "WFM#002" => (168, 480, 792),
        "WFM#003" => (168, 488, 808),
        _ => return Err(format!("不支持的 Tektronix WFM 版本：{version}")),
    };
    let header = read_prefix(&mut file, 1024)?;
    let bytes_per_point = header.get(15).copied().unwrap_or(2);
    let curve_buffer_offset = endian
        .read_i32(&header, 16)
        .filter(|&v| v >= 0)
        .ok_or_else(|| "Tektronix WFM 曲线缓冲区偏移无效".to_owned())?
        as u64;
    let data_type = endian.read_i32(&header, 122).unwrap_or(2);
    if data_type == 6 {
        return Err("该 Tektronix WFM 为数字通道捕获，暂不支持逻辑通道".into());
    }
    if data_type != 2 {
        return Err(format!(
            "不支持的 Tektronix WFM 数据类型 {data_type}（仅支持 YT 向量波形）"
        ));
    }
    let exp_scale = endian
        .read_f64(&header, exp1)
        .ok_or_else(|| "Tektronix WFM 缺少显式维度比例".to_owned())?;
    let exp_offset = endian
        .read_f64(&header, exp1 + 8)
        .ok_or_else(|| "Tektronix WFM 缺少显式维度偏移".to_owned())?;
    let format = endian.read_i32(&header, exp1 + 72).unwrap_or(-1);
    let time_scale = endian
        .read_f64(&header, imp1)
        .ok_or_else(|| "Tektronix WFM 缺少时间间隔".to_owned())?;
    let time_offset = endian
        .read_f64(&header, imp1 + 8)
        .ok_or_else(|| "Tektronix WFM 缺少时间偏移".to_owned())?;
    let dim_size = endian.read_u32(&header, imp1 + 16).unwrap_or(0) as u64;
    let data_start = endian.read_u32(&header, curve_off + 14).unwrap_or(0) as u64;
    let postcharge_start = endian.read_u32(&header, curve_off + 18).unwrap_or(0) as u64;
    let encoding = tek_wfm_format_encoding(format, endian, version == "WFM#003").ok_or_else(|| {
        format!("不支持的 Tektronix WFM 曲线格式代码 {format}（每点 {bytes_per_point} 字节）")
    })?;
    let width = encoding.width() as u64;
    let mut rows = postcharge_start.saturating_sub(data_start) / width;
    if rows == 0 {
        rows = dim_size;
    }
    if rows == 0 {
        return Err("Tektronix WFM 文件没有有效采样点".into());
    }
    if !time_scale.is_finite() || time_scale <= 0.0 {
        return Err(format!("Tektronix WFM 时间间隔无效：{time_scale}"));
    }
    let source = SampleSource::new(
        curve_buffer_offset + data_start,
        encoding,
        exp_scale,
        exp_offset,
    );
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: vec![ChannelSpec::single(source)],
            rows,
            start_sec: time_offset,
            step_sec: time_scale,
        },
        name: "Tektronix WFM",
    })
}

fn parse_legacy_llwfm(mut file: File, prefix: &[u8]) -> Result<PreparedWave, String> {
    let start = prefix[..prefix.len().min(8)]
        .windows(5)
        .position(|w| w == b"LLWFM")
        .ok_or_else(|| "Tektronix LLWFM 文件头无效".to_owned())?;
    let header = read_prefix(&mut file, 1024)?;
    let mut offset = start + 5;
    if header.get(offset) == Some(&b'#') {
        offset += 1;
    }
    let count_len = *header
        .get(offset)
        .ok_or_else(|| "Tektronix LLWFM 文件头截断".to_owned())?;
    offset += 1;
    if !count_len.is_ascii_digit() {
        return Err("Tektronix LLWFM 字节数长度字段无效".into());
    }
    let count_len = usize::from(count_len - b'0');
    if offset + count_len > header.len() {
        return Err("Tektronix LLWFM 字节数元数据截断".into());
    }
    offset += count_len;
    let read = |off: &mut usize, size: usize| -> Result<&[u8], String> {
        let bytes = header
            .get(*off..*off + size)
            .ok_or_else(|| "Tektronix LLWFM 文件头截断".to_owned())?;
        *off += size;
        Ok(bytes)
    };
    let _magic_num = read(&mut offset, 4)?;
    let _length = read(&mut offset, 4)?;
    for _ in 0..4 {
        let _ = read(&mut offset, 8)?; // reference/zoom display state
    }
    let _acq_mode = read(&mut offset, 2)?;
    let _min_max_format = read(&mut offset, 2)?;
    let _duration = read(&mut offset, 8)?;
    let _vert_coupling = read(&mut offset, 2)?;
    let _horz_unit = read(&mut offset, 2)?;
    let horz_scale = f64::from_be_bytes(read(&mut offset, 8)?.try_into().unwrap());
    let _vert_unit = read(&mut offset, 2)?;
    let vert_offset = f64::from_be_bytes(read(&mut offset, 8)?.try_into().unwrap());
    let vert_pos = f64::from_be_bytes(read(&mut offset, 8)?.try_into().unwrap());
    let vert_gain = f64::from_be_bytes(read(&mut offset, 8)?.try_into().unwrap());
    let record_length = u32::from_be_bytes(read(&mut offset, 4)?.try_into().unwrap()) as u64;
    let trig_pos = f64::from(i16::from_be_bytes(read(&mut offset, 2)?.try_into().unwrap()));
    // Remaining header fields are display/trigger metadata.
    let _wfm_header_version = read(&mut offset, 2)?;
    let _sample_density = read(&mut offset, 2)?;
    let _burst_segment_length = read(&mut offset, 2)?;
    let _source_wfm = read(&mut offset, 2)?;
    let _video_header1 = read(&mut offset, 6)?;
    let _video_header2 = read(&mut offset, 8)?;
    let _video_header3 = read(&mut offset, 2)?;
    let preamble_bytes = 32usize;
    let data_offset = (offset + preamble_bytes) as u64;
    if record_length == 0 {
        return Err("Tektronix LLWFM 没有采样点".into());
    }
    let scale = vert_gain / (25.0 * 256.0);
    let bias = vert_offset - vert_pos * vert_gain;
    let start_sec = -(record_length as f64 * trig_pos / 100.0) * horz_scale;
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: vec![ChannelSpec::single(SampleSource::new(
                data_offset,
                SampleEncoding::I16Be,
                scale,
                bias,
            ))],
            rows: record_length,
            start_sec,
            step_sec: horz_scale,
        },
        name: "Tektronix LLWFM",
    })
}
