//! Teledyne LeCroy binary trace (.trc / .000) parsing for LECROY_1_0 and
//! LECROY_2_3, both little- and big-endian, including SCPI-prefixed captures.

use std::fs::File;

use super::super::formats::util::{cstr, read_at, Endian, SampleEncoding, SampleSource, WaveSpec};
use super::util::ChannelSpec;
use super::PreparedWave;

fn find_wavedesc(prefix: &[u8]) -> Option<usize> {
    let mut start = 0usize;
    while let Some(rel) = prefix[start..]
        .windows(8)
        .position(|w| w == b"WAVEDESC")
    {
        let pos = start + rel;
        if prefix.len() > pos + 35
            && prefix[pos + 34] <= 1
            && prefix[pos + 16..pos + 24].starts_with(b"LECROY_")
        {
            return Some(pos);
        }
        start = pos + 1;
    }
    None
}

pub(super) fn parse_trc(
    mut file: File,
    prefix: &[u8],
) -> Result<PreparedWave, String> {
    let base = find_wavedesc(prefix)
        .ok_or_else(|| "未找到 LeCroy WAVEDESC 波形描述符".to_owned())? as u64;
    // The template name sits at WAVEDESC+16. When the descriptor starts after a
    // SCPI transport prefix, read it from the actual block.
    let probe = read_at(&mut file, base, 48, "LeCroy WAVEDESC")?;
    let template = cstr(&probe, 16, 16);
    let is_v1 = template == "LECROY_1_0";
    let block_len = if is_v1 { 320usize } else { 346usize };
    let block = read_at(&mut file, base, block_len, "LeCroy WAVEDESC")?;
    let endian = if block[34] == 1 {
        Endian::Little
    } else {
        Endian::Big
    };
    let comm_type = endian.read_u16(&block, 32).unwrap_or(0);
    let wave_descriptor = endian.read_i32(&block, 36).unwrap_or(block_len as i32).max(0) as u64;
    let user_text_len = endian.read_i32(&block, 40).unwrap_or(0).max(0) as u64;
    let trigtime_len = if is_v1 {
        endian.read_i32(&block, 44).unwrap_or(0).max(0) as u64
    } else {
        endian.read_i32(&block, 48).unwrap_or(0).max(0) as u64
    };
    let ris_time_len = if is_v1 {
        0
    } else {
        endian.read_i32(&block, 52).unwrap_or(0).max(0) as u64
    };
    let wave_len = if is_v1 {
        endian.read_i32(&block, 48).unwrap_or(0).max(0) as u64
    } else {
        endian.read_i32(&block, 60).unwrap_or(0).max(0) as u64
    };
    let wave_count = if is_v1 {
        endian.read_i32(&block, 92).unwrap_or(0).max(0) as u64
    } else {
        endian.read_i32(&block, 116).unwrap_or(0).max(0) as u64
    };
    let (vertical_gain, vertical_offset, horiz_interval, horiz_offset) = if is_v1 {
        (
            endian.read_f32(&block, 120).unwrap_or(1.0) as f64,
            endian.read_f32(&block, 290).unwrap_or(0.0) as f64,
            endian.read_f32(&block, 134).unwrap_or(0.0) as f64,
            endian.read_f64(&block, 138).unwrap_or(0.0),
        )
    } else {
        (
            endian.read_f32(&block, 156).unwrap_or(1.0) as f64,
            endian.read_f32(&block, 160).unwrap_or(0.0) as f64,
            endian.read_f32(&block, 176).unwrap_or(0.0) as f64,
            endian.read_f64(&block, 180).unwrap_or(0.0),
        )
    };
    let is_word = comm_type == 1;
    let encoding = match (is_word, endian) {
        (true, Endian::Little) => SampleEncoding::I16Le,
        (true, Endian::Big) => SampleEncoding::I16Be,
        (false, _) => SampleEncoding::I8,
    };
    let width = encoding.width() as u64;
    let data_start = base
        .checked_add(wave_descriptor)
        .and_then(|v| v.checked_add(user_text_len))
        .and_then(|v| v.checked_add(trigtime_len))
        .and_then(|v| v.checked_add(ris_time_len))
        .ok_or_else(|| "LeCroy 波形数组偏移溢出".to_owned())?;
    let available = wave_len / width;
    let rows = if wave_count > 0 && wave_count <= available {
        wave_count
    } else {
        available
    };
    if rows == 0 {
        return Err("LeCroy TRC 文件没有采样点".into());
    }
    if !horiz_interval.is_finite() || horiz_interval <= 0.0 {
        return Err(format!("LeCroy 文件采样间隔无效：{horiz_interval}"));
    }
    let source = SampleSource::new(
        data_start,
        encoding,
        vertical_gain,
        -vertical_offset,
    );
    Ok(PreparedWave {
        file,
        spec: WaveSpec {
            channels: vec![ChannelSpec::single(source)],
            rows,
            start_sec: horiz_offset,
            step_sec: horiz_interval,
        },
        name: "Teledyne LeCroy TRC",
    })
}
