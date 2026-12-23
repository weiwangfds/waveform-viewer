//! Selected waveforms are copied in bounded chunks, including ZIP64 captures.
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Seek, Write};
use std::path::Path;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

/// Web libraries keep source files. Desktop imports from external paths may
/// have only a cache, which retains its real name and directory in the ZIP.
pub fn write<W: Write + Seek>(
    output: W,
    root: &Path,
    names: &[String],
    allow_cache: bool,
) -> Result<usize, String> {
    if names.is_empty() {
        return Err("No files selected".into());
    }
    let mut writer = ZipWriter::new(output);
    let mut seen = HashSet::new();
    let mut cached = 0;
    for name in names {
        if name.is_empty()
            || name.starts_with('.')
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
            || !seen.insert(name)
        {
            return Err("Invalid or duplicate waveform name".into());
        }
        let mut entry = name.clone();
        let source = root.join(name);
        if allow_cache && !source.try_exists().map_err(|e| e.to_string())? {
            entry = format!(".waveforms/{name}.wfm");
            cached += 1;
        }
        let path = root.join(&entry);
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
            return Err(format!("File unavailable: {name}"));
        }
        let mut file = File::open(&path).map_err(|e| format!("{name}: {e}"))?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(size >= u32::MAX as u64);
        writer.start_file(entry, options).map_err(|e| e.to_string())?;
        if io::copy(&mut file, &mut writer).map_err(|e| e.to_string())? != size {
            return Err(format!("File changed during export: {name}"));
        }
    }
    writer.finish().map_err(|e| e.to_string())?.flush().map_err(|e| e.to_string())?;
    Ok(cached)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    #[test]
    fn selected_sources_and_cache_only_entries_stay_distinct() {
        let dir = std::env::temp_dir().join(format!("wv-zip-{}", std::process::id()));
        fs::create_dir_all(dir.join(".waveforms")).unwrap();
        fs::write(dir.join("波形.csv"), b"0,1\n").unwrap();
        fs::write(dir.join("other.csv"), b"omit").unwrap();
        fs::write(dir.join(".waveforms/demo.trc.wfm"), b"cached").unwrap();
        let mut data = Cursor::new(Vec::new());
        let names = ["波形.csv".into(), "demo.trc".into()];
        assert_eq!(write(&mut data, &dir, &names, true).unwrap(), 1);
        let mut zip = zip::ZipArchive::new(data).unwrap();
        assert_eq!(zip.len(), 2);
        let mut bytes = Vec::new();
        zip.by_name("波形.csv").unwrap().read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"0,1\n");
        assert!(zip.by_name(".waveforms/demo.trc.wfm").is_ok());
        for name in ["../other.csv", ".waveforms/demo.trc.wfm", "demo.trc"] {
            assert!(write(Cursor::new(Vec::new()), &dir, &[name.into()], false).is_err());
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
