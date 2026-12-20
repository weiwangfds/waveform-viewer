//! .wfm binary header, chunk index and low-level readers.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use super::{
    CHUNK_INDEX_ENTRY, CHUNK_ROWS, HEADER_SIZE, MAGIC, MAX_CHANNELS, MAX_LEVELS, VERSION,
};

const OFF_VERSION: usize = 8;
const OFF_CHANNELS: usize = 12;
const OFF_ROWS: usize = 16;
const OFF_INVALID: usize = 24;
const OFF_CHUNK_ROWS: usize = 32;
const OFF_CHUNK_COUNT: usize = 40;
const OFF_CHUNK_INDEX: usize = 48;
const OFF_LEVELS: usize = 56;
const OFF_SPAN: usize = 64;
const OFF_STEP: usize = 72;
const OFF_RANGES: usize = 80;
// Header offsets are fixed by MAX_CHANNELS so the channel count lives in the
// header while the on-disk layout stays independent of the CSV column count.
const OFF_LEVEL_OFFSETS: usize = OFF_RANGES + MAX_CHANNELS * 16;
const OFF_LEVEL_COUNTS: usize = OFF_LEVEL_OFFSETS + MAX_LEVELS * 8;
const OFF_SOURCE_SIZE: usize = OFF_LEVEL_COUNTS + MAX_LEVELS * 8;
const OFF_SOURCE_MTIME: usize = OFF_SOURCE_SIZE + 8;

#[inline]
pub(crate) fn put_u32(buf: &mut [u8], at: usize, value: u32) {
    buf[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

#[inline]
pub(crate) fn put_u64(buf: &mut [u8], at: usize, value: u64) {
    buf[at..at + 8].copy_from_slice(&value.to_le_bytes());
}

#[inline]
pub(crate) fn put_f32(buf: &mut [u8], at: usize, value: f32) {
    buf[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

#[inline]
pub(crate) fn put_f64(buf: &mut [u8], at: usize, value: f64) {
    buf[at..at + 8].copy_from_slice(&value.to_le_bytes());
}

#[inline]
pub(crate) fn get_u32(buf: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(buf[at..at + 4].try_into().unwrap())
}

#[inline]
pub(crate) fn get_u64(buf: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(buf[at..at + 8].try_into().unwrap())
}

#[inline]
pub(crate) fn get_f32(buf: &[u8], at: usize) -> f32 {
    f32::from_le_bytes(buf[at..at + 4].try_into().unwrap())
}

#[inline]
pub(crate) fn get_f64(buf: &[u8], at: usize) -> f64 {
    f64::from_le_bytes(buf[at..at + 8].try_into().unwrap())
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Header {
    pub(crate) channels: usize,
    pub(crate) rows: u64,
    pub(crate) invalid: u64,
    pub(crate) chunk_rows: u64,
    pub(crate) chunk_count: u64,
    pub(crate) chunk_index_offset: u64,
    pub(crate) pyramid_levels: u64,
    pub(crate) span: f64,
    pub(crate) step: f64,
    pub(crate) ranges: [(f64, f64); MAX_CHANNELS],
    pub(crate) level_offsets: [u64; MAX_LEVELS],
    pub(crate) level_counts: [u64; MAX_LEVELS],
    pub(crate) source_size: u64,
    pub(crate) source_mtime: u64,
}

impl Default for Header {
    fn default() -> Self {
        Self {
            channels: 0,
            rows: 0,
            invalid: 0,
            chunk_rows: CHUNK_ROWS as u64,
            chunk_count: 0,
            chunk_index_offset: 0,
            pyramid_levels: 0,
            span: 0.0,
            step: 0.0,
            ranges: [(f64::INFINITY, f64::NEG_INFINITY); MAX_CHANNELS],
            level_offsets: [0; MAX_LEVELS],
            level_counts: [0; MAX_LEVELS],
            source_size: 0,
            source_mtime: 0,
        }
    }
}

impl Header {
    /// Bytes per stored pyramid bucket: `time_first` plus per-channel first/min/max/last.
    pub(crate) fn bucket_bytes(&self) -> usize {
        8 + self.channels * 16
    }

    pub(crate) fn encode(self) -> Vec<u8> {
        let mut buf = vec![0u8; HEADER_SIZE];
        buf[0..8].copy_from_slice(MAGIC);
        put_u32(&mut buf, OFF_VERSION, VERSION);
        put_u32(&mut buf, OFF_CHANNELS, self.channels as u32);
        put_u64(&mut buf, OFF_ROWS, self.rows);
        put_u64(&mut buf, OFF_INVALID, self.invalid);
        put_u64(&mut buf, OFF_CHUNK_ROWS, self.chunk_rows);
        put_u64(&mut buf, OFF_CHUNK_COUNT, self.chunk_count);
        put_u64(&mut buf, OFF_CHUNK_INDEX, self.chunk_index_offset);
        put_u64(&mut buf, OFF_LEVELS, self.pyramid_levels);
        put_f64(&mut buf, OFF_SPAN, self.span);
        put_f64(&mut buf, OFF_STEP, self.step);
        for c in 0..self.channels.min(MAX_CHANNELS) {
            let (lo, hi) = self.ranges[c];
            put_f64(&mut buf, OFF_RANGES + c * 16, lo);
            put_f64(&mut buf, OFF_RANGES + c * 16 + 8, hi);
        }
        for l in 0..MAX_LEVELS {
            put_u64(&mut buf, OFF_LEVEL_OFFSETS + l * 8, self.level_offsets[l]);
            put_u64(&mut buf, OFF_LEVEL_COUNTS + l * 8, self.level_counts[l]);
        }
        put_u64(&mut buf, OFF_SOURCE_SIZE, self.source_size);
        put_u64(&mut buf, OFF_SOURCE_MTIME, self.source_mtime);
        buf
    }

    pub(crate) fn decode(buf: &[u8]) -> Result<Self, String> {
        if buf.len() < HEADER_SIZE || &buf[0..8] != MAGIC {
            return Err("不是有效的波形中间文件".into());
        }
        let version = get_u32(buf, OFF_VERSION);
        if version != VERSION {
            return Err(format!("不支持的波形文件版本：{version}"));
        }
        let channels = get_u32(buf, OFF_CHANNELS) as usize;
        if channels == 0 || channels > MAX_CHANNELS {
            return Err(format!("不支持的波形通道数：{channels}"));
        }
        let mut ranges = [(f64::INFINITY, f64::NEG_INFINITY); MAX_CHANNELS];
        for (c, range) in ranges.iter_mut().enumerate().take(channels) {
            *range = (
                get_f64(buf, OFF_RANGES + c * 16),
                get_f64(buf, OFF_RANGES + c * 16 + 8),
            );
        }
        let mut level_offsets = [0u64; MAX_LEVELS];
        let mut level_counts = [0u64; MAX_LEVELS];
        for l in 0..MAX_LEVELS {
            level_offsets[l] = get_u64(buf, OFF_LEVEL_OFFSETS + l * 8);
            level_counts[l] = get_u64(buf, OFF_LEVEL_COUNTS + l * 8);
        }
        let header = Self {
            channels,
            rows: get_u64(buf, OFF_ROWS),
            invalid: get_u64(buf, OFF_INVALID),
            chunk_rows: get_u64(buf, OFF_CHUNK_ROWS),
            chunk_count: get_u64(buf, OFF_CHUNK_COUNT),
            chunk_index_offset: get_u64(buf, OFF_CHUNK_INDEX),
            pyramid_levels: get_u64(buf, OFF_LEVELS),
            span: get_f64(buf, OFF_SPAN),
            step: get_f64(buf, OFF_STEP),
            ranges,
            level_offsets,
            level_counts,
            source_size: get_u64(buf, OFF_SOURCE_SIZE),
            source_mtime: get_u64(buf, OFF_SOURCE_MTIME),
        };
        if header.chunk_rows == 0 || header.pyramid_levels as usize > MAX_LEVELS {
            return Err("波形文件头损坏".into());
        }
        Ok(header)
    }

    pub(crate) fn meta_vec(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(5 + self.channels * 2);
        out.push(self.rows as f64);
        out.push(self.channels as f64);
        out.push(self.span);
        out.push(self.step);
        out.push(self.invalid as f64);
        for (lo, hi) in self.ranges.iter().take(self.channels) {
            out.push(*lo);
            out.push(*hi);
        }
        out
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ChunkInfo {
    pub(crate) offset: u64,
    pub(crate) rows: u32,
    pub(crate) first_time: f64,
    pub(crate) last_time: f64,
    pub(crate) clean_times: bool,
}

pub(crate) struct OpenedWave {
    pub(crate) file: File,
    pub(crate) header: Header,
    pub(crate) chunks: Vec<ChunkInfo>,
}

pub(crate) fn open_wave(path: &str) -> Result<OpenedWave, String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开波形文件：{e}"))?;
    let mut head = vec![0u8; HEADER_SIZE];
    file.read_exact(&mut head)
        .map_err(|e| format!("读取波形文件头失败：{e}"))?;
    let header = Header::decode(&head)?;
    let count = header.chunk_count as usize;
    let bytes = count
        .checked_mul(CHUNK_INDEX_ENTRY)
        .ok_or_else(|| "波形索引过大".to_owned())?;
    let mut index = vec![0u8; bytes];
    if bytes > 0 {
        file.seek(SeekFrom::Start(header.chunk_index_offset))
            .map_err(|e| format!("定位波形索引失败：{e}"))?;
        file.read_exact(&mut index)
            .map_err(|e| format!("读取波形索引失败：{e}"))?;
    }
    let mut chunks = Vec::with_capacity(count);
    for entry in index.chunks_exact(CHUNK_INDEX_ENTRY) {
        chunks.push(ChunkInfo {
            offset: get_u64(entry, 0),
            rows: get_u32(entry, 8),
            first_time: get_f64(entry, 16),
            last_time: get_f64(entry, 24),
            clean_times: get_u32(entry, 12) != 0,
        });
    }
    Ok(OpenedWave {
        file,
        header,
        chunks,
    })
}
