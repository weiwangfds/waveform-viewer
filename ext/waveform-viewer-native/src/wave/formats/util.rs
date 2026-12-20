//! Small binary helpers and the generic chunked sample reader shared by all
//! oscilloscope format parsers.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use super::super::ingest::WaveWriter;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Endian {
    Little,
    Big,
}

impl Endian {
    pub(crate) fn read_u16(self, bytes: &[u8], off: usize) -> Option<u16> {
        let b: [u8; 2] = bytes.get(off..off + 2)?.try_into().ok()?;
        Some(match self {
            Endian::Little => u16::from_le_bytes(b),
            Endian::Big => u16::from_be_bytes(b),
        })
    }
    pub(crate) fn read_i16(self, bytes: &[u8], off: usize) -> Option<i16> {
        self.read_u16(bytes, off).map(|v| v as i16)
    }
    pub(crate) fn read_u32(self, bytes: &[u8], off: usize) -> Option<u32> {
        let b: [u8; 4] = bytes.get(off..off + 4)?.try_into().ok()?;
        Some(match self {
            Endian::Little => u32::from_le_bytes(b),
            Endian::Big => u32::from_be_bytes(b),
        })
    }
    pub(crate) fn read_i32(self, bytes: &[u8], off: usize) -> Option<i32> {
        self.read_u32(bytes, off).map(|v| v as i32)
    }
    pub(crate) fn read_u64(self, bytes: &[u8], off: usize) -> Option<u64> {
        let b: [u8; 8] = bytes.get(off..off + 8)?.try_into().ok()?;
        Some(match self {
            Endian::Little => u64::from_le_bytes(b),
            Endian::Big => u64::from_be_bytes(b),
        })
    }
    pub(crate) fn read_i64(self, bytes: &[u8], off: usize) -> Option<i64> {
        self.read_u64(bytes, off).map(|v| v as i64)
    }
    pub(crate) fn read_f32(self, bytes: &[u8], off: usize) -> Option<f32> {
        let b: [u8; 4] = bytes.get(off..off + 4)?.try_into().ok()?;
        Some(match self {
            Endian::Little => f32::from_le_bytes(b),
            Endian::Big => f32::from_be_bytes(b),
        })
    }
    pub(crate) fn read_f64(self, bytes: &[u8], off: usize) -> Option<f64> {
        let b: [u8; 8] = bytes.get(off..off + 8)?.try_into().ok()?;
        Some(match self {
            Endian::Little => f64::from_le_bytes(b),
            Endian::Big => f64::from_be_bytes(b),
        })
    }
}

pub(crate) fn cstr(bytes: &[u8], off: usize, len: usize) -> String {
    let Some(slice) = bytes.get(off..off.saturating_add(len)) else {
        return String::new();
    };
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..end]).trim().to_owned()
}

pub(crate) fn read_at(
    file: &mut File,
    offset: u64,
    len: usize,
    what: &str,
) -> Result<Vec<u8>, String> {
    if len == 0 {
        return Ok(Vec::new());
    }
    let end = offset
        .checked_add(len as u64)
        .ok_or_else(|| format!("{what} 偏移溢出"))?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if end > file_len {
        return Err(format!(
            "{what} 数据不完整：需要字节 {offset}..{end}，文件只有 {file_len} 字节"
        ));
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("定位{what}失败：{e}"))?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)
        .map_err(|e| format!("读取{what}失败：{e}"))?;
    Ok(buf)
}

pub(crate) fn read_prefix(file: &mut File, max_len: usize) -> Result<Vec<u8>, String> {
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let take = (len as usize).min(max_len);
    read_at(file, 0, take, "文件头")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SampleEncoding {
    I8,
    U8,
    I16Le,
    I16Be,
    U16Le,
    U16Be,
    I32Le,
    I32Be,
    U32Le,
    U32Be,
    I64Le,
    I64Be,
    U64Le,
    U64Be,
    F32Le,
    F32Be,
    F64Le,
    F64Be,
}

impl SampleEncoding {
    pub(crate) fn width(self) -> usize {
        match self {
            SampleEncoding::I8 | SampleEncoding::U8 => 1,
            SampleEncoding::I16Le
            | SampleEncoding::I16Be
            | SampleEncoding::U16Le
            | SampleEncoding::U16Be => 2,
            SampleEncoding::I32Le
            | SampleEncoding::I32Be
            | SampleEncoding::U32Le
            | SampleEncoding::U32Be
            | SampleEncoding::F32Le
            | SampleEncoding::F32Be => 4,
            SampleEncoding::I64Le
            | SampleEncoding::I64Be
            | SampleEncoding::U64Le
            | SampleEncoding::U64Be
            | SampleEncoding::F64Le
            | SampleEncoding::F64Be => 8,
        }
    }

    pub(crate) fn decode(self, bytes: &[u8], off: usize) -> Option<f64> {
        match self {
            SampleEncoding::I8 => bytes.get(off).map(|&v| f64::from(v as i8)),
            SampleEncoding::U8 => bytes.get(off).map(|&v| f64::from(v)),
            SampleEncoding::I16Le => Some(f64::from(i16::from_le_bytes(
                bytes.get(off..off + 2)?.try_into().ok()?,
            ))),
            SampleEncoding::I16Be => Some(f64::from(i16::from_be_bytes(
                bytes.get(off..off + 2)?.try_into().ok()?,
            ))),
            SampleEncoding::U16Le => Some(f64::from(u16::from_le_bytes(
                bytes.get(off..off + 2)?.try_into().ok()?,
            ))),
            SampleEncoding::U16Be => Some(f64::from(u16::from_be_bytes(
                bytes.get(off..off + 2)?.try_into().ok()?,
            ))),
            SampleEncoding::I32Le => Some(f64::from(i32::from_le_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::I32Be => Some(f64::from(i32::from_be_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::U32Le => Some(f64::from(u32::from_le_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::U32Be => Some(f64::from(u32::from_be_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::I64Le => Some(i64::from_le_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            ) as f64),
            SampleEncoding::I64Be => Some(i64::from_be_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            ) as f64),
            SampleEncoding::U64Le => Some(u64::from_le_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            ) as f64),
            SampleEncoding::U64Be => Some(u64::from_be_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            ) as f64),
            SampleEncoding::F32Le => Some(f64::from(f32::from_le_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::F32Be => Some(f64::from(f32::from_be_bytes(
                bytes.get(off..off + 4)?.try_into().ok()?,
            ))),
            SampleEncoding::F64Le => Some(f64::from_le_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            )),
            SampleEncoding::F64Be => Some(f64::from_be_bytes(
                bytes.get(off..off + 8)?.try_into().ok()?,
            )),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct SampleSource {
    pub offset: u64,
    pub stride: u64,
    pub encoding: SampleEncoding,
    /// Physical value = decoded * scale + bias.
    pub scale: f64,
    pub bias: f64,
}

impl SampleSource {
    pub(crate) fn new(offset: u64, encoding: SampleEncoding, scale: f64, bias: f64) -> Self {
        Self {
            offset,
            stride: encoding.width() as u64,
            encoding,
            scale,
            bias,
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ChannelSpec {
    pub source: SampleSource,
    /// Optional second source averaged with `source` (peak-detect min/max or
    /// envelope pairs). Both sources are calibrated before averaging.
    pub pair: Option<SampleSource>,
}

impl ChannelSpec {
    pub(crate) fn single(source: SampleSource) -> Self {
        Self {
            source,
            pair: None,
        }
    }
}

pub(crate) struct WaveSpec {
    pub channels: Vec<ChannelSpec>,
    pub rows: u64,
    pub start_sec: f64,
    pub step_sec: f64,
}

fn decode_source_chunk(
    file: &mut File,
    source: &SampleSource,
    row_start: u64,
    count: usize,
    out: &mut Vec<f32>,
    raw: &mut Vec<u8>,
    what: &str,
) -> Result<(), String> {
    out.clear();
    out.reserve(count);
    if count == 0 {
        return Ok(());
    }
    let width = source.encoding.width() as u64;
    if source.stride == 0 {
        return Err(format!("{what} 的通道步长为 0"));
    }
    let first = source
        .offset
        .checked_add(row_start.saturating_mul(source.stride))
        .ok_or_else(|| format!("{what} 偏移溢出"))?;
    let last = first
        .checked_add(((count - 1) as u64).saturating_mul(source.stride))
        .and_then(|v| v.checked_add(width))
        .ok_or_else(|| format!("{what} 偏移溢出"))?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if last > file_len {
        return Err(format!(
            "{what} 数据不完整：需要到字节 {last}，文件只有 {file_len} 字节"
        ));
    }
    let needed = (last - first) as usize;
    raw.resize(needed, 0);
    file.seek(SeekFrom::Start(first))
        .map_err(|e| format!("定位{what}失败：{e}"))?;
    file.read_exact(raw)
        .map_err(|e| format!("读取{what}失败：{e}"))?;
    for i in 0..count {
        let Some(decoded) = source.encoding.decode(raw, i * source.stride as usize) else {
            return Err(format!("{what} 样本解码失败"));
        };
        let value = decoded * source.scale + source.bias;
        out.push(if value.is_finite() {
            value as f32
        } else {
            f32::NAN
        });
    }
    Ok(())
}

/// Reads a uniform-grid multi-channel capture in bounded chunks and writes it
/// through the shared `.wfm` writer.
pub(crate) fn ingest_wave_spec(
    file: &mut File,
    writer: &mut WaveWriter,
    spec: &WaveSpec,
    format_name: &str,
) -> Result<(), String> {
    if spec.channels.is_empty() {
        return Err(format!("{format_name} 文件未包含可识别的模拟通道"));
    }
    if spec.rows == 0 {
        return Err(format!("{format_name} 文件没有采样点"));
    }
    if !spec.step_sec.is_finite() || spec.step_sec <= 0.0 {
        return Err(format!(
            "{format_name} 文件的采样间隔无效：{}",
            spec.step_sec
        ));
    }
    if spec.channels.len() > super::super::MAX_CHANNELS {
        return Err(format!(
            "{format_name} 通道数 {} 超过上限 {}",
            spec.channels.len(),
            super::super::MAX_CHANNELS
        ));
    }
    // Validate the first/last sample range up front so truncated files fail
    // before any partial conversion work is committed.
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    for (channel_index, channel) in spec.channels.iter().enumerate() {
        for (label, source) in std::iter::once(("通道", &channel.source))
            .chain(channel.pair.as_ref().map(|p| ("配对通道", p)))
        {
            let width = source.encoding.width() as u64;
            let last = source
                .offset
                .checked_add((spec.rows - 1).saturating_mul(source.stride))
                .and_then(|v| v.checked_add(width))
                .ok_or_else(|| format!("{format_name} 第 {} 通道{label}偏移溢出", channel_index + 1))?;
            if source.stride == 0 || last > file_len {
                return Err(format!(
                    "{format_name} 第 {} 通道{label}数据超出文件长度（需要 {last} 字节，文件 {file_len} 字节）",
                    channel_index + 1
                ));
            }
        }
    }

    const CHUNK_ROWS: u64 = 16_384;
    let channel_count = spec.channels.len();
    let mut chunks: Vec<Vec<f32>> = (0..channel_count).map(|_| Vec::new()).collect();
    let mut pair_chunks: Vec<Vec<f32>> = (0..channel_count).map(|_| Vec::new()).collect();
    let mut raw = Vec::new();
    let mut pair_raw = Vec::new();
    let mut row_values = vec![f32::NAN; channel_count];
    let mut row_start = 0u64;
    while row_start < spec.rows {
        let count = (spec.rows - row_start).min(CHUNK_ROWS) as usize;
        for (channel_index, channel) in spec.channels.iter().enumerate() {
            let what = format!("{format_name} 第 {} 通道", channel_index + 1);
            decode_source_chunk(
                file,
                &channel.source,
                row_start,
                count,
                &mut chunks[channel_index],
                &mut raw,
                &what,
            )?;
            if let Some(pair) = &channel.pair {
                decode_source_chunk(
                    file,
                    pair,
                    row_start,
                    count,
                    &mut pair_chunks[channel_index],
                    &mut pair_raw,
                    &format!("{what}（配对）"),
                )?;
            }
        }
        for i in 0..count {
            for channel_index in 0..channel_count {
                let mut value = chunks[channel_index][i];
                if spec.channels[channel_index].pair.is_some() {
                    let b = pair_chunks[channel_index][i];
                    value = if value.is_finite() && b.is_finite() {
                        (f64::from(value) + f64::from(b)) as f32 * 0.5
                    } else {
                        f32::NAN
                    };
                }
                if !value.is_finite() {
                    writer.add_invalid(1);
                }
                row_values[channel_index] = value;
            }
            let time_s = spec.start_sec + (row_start + i as u64) as f64 * spec.step_sec;
            writer.push_row(time_s * 1e6, &row_values)?;
        }
        row_start += count as u64;
        let progress = 0.05 + (row_start as f64 / spec.rows as f64) * 0.84;
        writer.set_progress(progress);
    }
    Ok(())
}
