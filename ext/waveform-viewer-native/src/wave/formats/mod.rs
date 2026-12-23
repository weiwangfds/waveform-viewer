//! Oscilloscope waveform format detection and conversion into `.wfm`.

mod hdf5_wave;
mod keysight;
mod lecroy;
mod rigol;
mod rohde_schwarz;
mod siglent;
mod tek;
mod util;
mod yokogawa;

use std::fs::File;

use super::ingest::{convert_source, ingest_csv, WaveWriter};
use super::MAX_CHANNELS;
use util::{ingest_wave_spec, read_prefix, WaveSpec};

pub(crate) struct PreparedWave {
    pub(crate) file: File,
    pub(crate) spec: WaveSpec,
    pub(crate) name: &'static str,
}

fn has_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn extension_lower(path: &str) -> String {
    std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_text_extension(ext: &str) -> bool {
    matches!(ext, "csv" | "tsv" | "txt")
}

fn looks_like_text(prefix: &[u8]) -> bool {
    if prefix.starts_with(&[0xFF, 0xFE]) || prefix.starts_with(&[0xFE, 0xFF]) {
        return true;
    }
    let probe = &prefix[..prefix.len().min(512)];
    !probe.contains(&0)
}

/// Converts any supported oscilloscope capture (text CSV/TSV/TXT or a binary
/// format) into the app's `.wfm` cache file.
pub(crate) fn convert_file(source_path: &str, dest_path: &str) -> Result<Vec<f64>, String> {
    convert_source(
        source_path,
        dest_path,
        |source, mut file, tmp_path, tmp_base, size, mtime, key| {
            let prefix = read_prefix(&mut file, 64 * 1024)?;
            let ext = extension_lower(source);
            let lower_source = source.to_ascii_lowercase();

            // HDF5 capture exports (Keysight/LeCroy .h5): the 8-byte signature
            // sits at offset 0 or after a user block inside the prefix.
            let hdf5_probe = &prefix[..prefix.len().min(8192)];
            if has_bytes(hdf5_probe, b"\x89HDF\r\n\x1a\n") || matches!(ext.as_str(), "h5" | "hdf5") {
                return hdf5_wave::parse_h5(source, tmp_path, tmp_base, size, mtime, key);
            }

            // Strong binary signatures first, independent of extension.
            if prefix.len() >= 8
                && prefix[..prefix.len().min(8)].windows(5).any(|w| w == b"LLWFM")
            {
                let prepared = tek::parse_wfm(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.len() >= 1
                && matches!(prefix[0], 0x0F | 0xF0)
                && prefix.get(1).is_some_and(|b| *b == prefix[0])
                && prefix.get(3..7) == Some(b"WFM#")
            {
                let prepared = tek::parse_wfm(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if has_bytes(&prefix, b":CURV")
                && has_bytes(&prefix, b"NR_P")
                && has_bytes(&prefix, b"#")
            {
                let prepared = tek::parse_isf(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if has_bytes(&prefix, b"WAVEDESC") || matches!(ext.as_str(), "trc" | "000") {
                let prepared = lecroy::parse_trc(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.len() >= 4
                && &prefix[..2] == b"AG"
                && matches!(&prefix[2..4], b"01" | b"03" | b"10")
            {
                let prepared = keysight::parse_bin(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.len() >= 4 && &prefix[..2] == b"RG" {
                let prepared = rigol::parse_rg_bin(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.starts_with(&[0x01, 0xFF, 0xFF, 0xFF]) {
                let prepared = rigol::parse_1000z(file)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if rigol::detect_dho_wfm(&prefix, size) {
                let prepared = rigol::parse_dho_wfm(file)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.starts_with(&[0xA5, 0xA5, 0x00, 0x00]) {
                let prepared = rigol::parse_1000e(file)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if prefix.starts_with(&[0xA5, 0xA5, 0x38, 0x00]) {
                let prepared = rigol::parse_2000_4000(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            // Rohde & Schwarz RTP: XML metadata (.bin) or its .Wfm.bin payload.
            let has_bom = prefix.starts_with(&[0xEF, 0xBB, 0xBF]);
            let trimmed: &[u8] = if has_bom { &prefix[3..] } else { &prefix };
            let trimmed: Vec<u8> = trimmed
                .iter()
                .copied()
                .skip_while(|b| b.is_ascii_whitespace())
                .collect();
            if (trimmed.starts_with(b"<") && has_bytes(&prefix, b"SaveItemType=\"Data\""))
                || lower_source.ends_with(".wfm.bin")
            {
                let prepared = rohde_schwarz::parse(file, source, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            // Yokogawa single-file ASCII-header .wfm.
            if has_bytes(&prefix, b"NR_PT:")
                && has_bytes(&prefix, b"PT_O:")
                && has_bytes(&prefix, b"XIN:")
                && has_bytes(&prefix, b"YMU:")
            {
                let prepared = yokogawa::parse_wfm(file, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            if has_bytes(&prefix, b"$PublicInfo") || ext == "hdr" || ext == "wvf" {
                let prepared = yokogawa::parse_hdr_wvf(file, source, &prefix)?;
                return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
            }
            // Siglent binary revisions (V0.1..V6.0), recognized by header layout.
            if !looks_like_text(&prefix) {
                if let Some(revision) = siglent::detect(&prefix, size) {
                    let prepared = siglent::parse(file, &prefix, revision)?;
                    return write_prepared(prepared, tmp_path, tmp_base, size, mtime, key);
                }
            }
            if is_text_extension(&ext) || looks_like_text(&prefix) {
                return ingest_csv(file, tmp_path, tmp_base, size, mtime, key);
            }
            Err(format!(
                "无法识别波形格式（{}）。支持 CSV/TSV/TXT、Tektronix ISF/WFM、Keysight AGxx BIN、Teledyne LeCroy TRC、Rigol DS1000E/DS1000Z/DHO/MSO BIN/WFM、Siglent BIN、Rohde & Schwarz RTP BIN、Yokogawa WFM/HDR+WVF 与 HDF5 (.h5)",
                if source.is_empty() { "未知文件" } else { source }
            ))
        },
    )
}

fn write_prepared(
    prepared: PreparedWave,
    tmp_path: &std::path::Path,
    tmp_base: &std::path::Path,
    source_size: u64,
    source_mtime: u64,
    progress_key: &str,
) -> Result<super::format::Header, String> {
    if prepared.spec.channels.len() > MAX_CHANNELS {
        return Err(format!(
            "波形通道数 {} 超过上限 {MAX_CHANNELS}",
            prepared.spec.channels.len()
        ));
    }
    let mut file = prepared.file;
    let mut writer = WaveWriter::new(
        tmp_path,
        tmp_base,
        prepared.spec.channels.len(),
        source_size,
        source_mtime,
        progress_key,
    )?;
    ingest_wave_spec(&mut file, &mut writer, &prepared.spec, prepared.name)?;
    writer.finish()
}
