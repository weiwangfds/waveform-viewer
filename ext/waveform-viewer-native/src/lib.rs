//! The app's Rust, an nshm of its own (`nsh.json` `"dependencies"`): what
//! `App.tsx` imports from `waveform-viewer-native`. Their TypeScript declarations are
//! generated from these types into `.nsh/types/waveform-viewer-native.d.ts`.

use nsh_base::theme;
use nsh_core::file_dialog::{OpenDialog};
use nsh_core::prelude::*;

/// The web runtime has no blocking worker pool. Native file code is not
/// called on the web build, but the module still has to compile there.
#[cfg(target_arch = "wasm32")]
async fn blocking<R>(f: impl FnOnce() -> R) -> Result<R, String> {
    Ok(f())
}

#[cfg(not(target_arch = "wasm32"))]
pub mod archive;
#[cfg(not(target_arch = "wasm32"))]
pub mod catalog;
pub mod wave;
pub use wave::WaveFile;

/// What the nshm exports to TSX, imported from `waveform-viewer-native`.
#[native_module("waveform-viewer-native")]
fn native(registry: &mut Registry) {
    registry
        .register::<Badge>()
        .module::<Format>()
        .module::<WaveFiles>()
        .class::<WaveFile>()
        .class::<Counter>();
}

// A component: `<Badge label="…" onPress={…} />`. The function's doc comment
// is the component's in TS, the fields' its props'.
/// The props of [`Badge`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct BadgeProps {
    /// The text.
    pub label: Prop<SharedString>,
}

/// The events of a [`Badge`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum BadgeEvent {
    /// The badge was pressed.
    Press,
}

/// A pill with a label; pressing it reports `onPress`.
#[component]
pub fn Badge(props: BadgeProps, cx: Scope<BadgeEvent>) -> impl IntoElement {
    view()
        .px_4()
        .py_2()
        .rounded_full()
        .bg(move || theme().primary)
        .active(|s| s.bg(move || theme().primary.opacity(0.9)))
        .on_press(move || cx.emit(BadgeEvent::Press))
        .child(text(props.label).text_color(move || theme().primary_foreground))
}

/// Text helpers.
#[module]
pub struct Format;

// A module: `Format.times(3)`. The struct's doc comment is the module's in
// TS (`#[module]` on it and on this block).
#[module]
impl Format {
    /// "once", "twice", "3 times".
    pub fn times(count: u32) -> String {
        match count {
            1 => "once".to_owned(),
            2 => "twice".to_owned(),
            n => format!("{n} times"),
        }
    }
}

/// Waveform library file helpers.
#[module]
pub struct WaveFiles;

#[module]
impl WaveFiles {
    /// Runs a folder operation in the SQLite catalog of the active library.
    pub async fn library_folders(root: String, request: String) -> Result<String, String> {
        #[cfg(not(target_arch = "wasm32"))]
        return blocking(move || {
            let command = serde_json::from_str(&request).map_err(|e| e.to_string())?;
            catalog::execute(std::path::Path::new(&root), command).map(|data| data.to_string())
        }).await.map_err(|error| error.to_string())?;
        #[cfg(target_arch = "wasm32")]
        Err("Use the web library service".into())
    }

    /// Saves the selected files as a ZIP and returns the number of cache-only entries.
    pub async fn export_archive(root: String, path: String, names: Vec<String>) -> Result<u32, String> {
        #[cfg(not(target_arch = "wasm32"))]
        return blocking(move || {
            let dir = std::path::Path::new(&root);
            std::fs::create_dir_all(dir.join("exports")).map_err(|e| e.to_string())?;
            let file = std::fs::File::create_new(&path).map_err(|e| e.to_string())?;
            match archive::write(file, dir, &names, true) {
                Ok(count) => Ok(count as u32),
                Err(error) => {
                    let _ = std::fs::remove_file(&path);
                    Err(error)
                }
            }
        }).await.map_err(|error| error.to_string())?;
        #[cfg(target_arch = "wasm32")]
        Err("Use the web library service".into())
    }

    /// Writes bytes to a file, creating its parent directories.
    pub async fn save_file(path: String, data: Vec<u8>) -> Result<(), String> {
        blocking(move || -> Result<(), String> {
            if let Some(parent) = std::path::Path::new(&path).parent() {
                std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            std::fs::write(&path, data).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Opens the native file picker for oscilloscope waveform files and resolves with their paths, or null.
    pub async fn pick_wave_files() -> Result<Option<Vec<String>>, String> {
        let dialog = OpenDialog::files()
            .multiple(true)
            .button_label("选择波形文件");
        match pick_paths(dialog).await {
            Ok(Some(paths)) => Ok(Some(
                paths
                    .into_iter()
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect(),
            )),
            Ok(None) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    /// Streams any supported oscilloscope waveform file into a precomputed `.wfm` intermediate file off the UI thread.
    pub async fn convert_wave(source_path: String, dest_path: String) -> Result<Vec<f64>, String> {
        wave::set_convert_progress(&dest_path, 0.0);
        let progress_key = dest_path.clone();
        blocking(move || {
            let result = wave::convert_file(&source_path, &dest_path);
            if result.is_ok() {
                wave::set_convert_progress(&progress_key, 1.0);
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Current progress of `convert_wave` for `dest_path`, from 0 to 1.
    pub fn convert_progress(dest_path: String) -> f64 {
        wave::convert_progress(dest_path)
    }

    /// Opens the native folder picker and resolves with the selected path, or null.
    pub async fn pick_folder(initial: Option<String>) -> Result<Option<String>, String> {
        let mut dialog = OpenDialog::folders()
            .multiple(false)
            .button_label("选择此文件夹");
        if let Some(dir) = initial.filter(|dir| !dir.trim().is_empty()) {
            dialog = dialog.directory(dir);
        }
        match pick_paths(dialog).await {
            Ok(Some(paths)) => Ok(paths
                .into_iter()
                .next()
                .map(|path| path.to_string_lossy().into_owned())),
            Ok(None) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }
}

/// A count kept in Rust.
#[class]
pub struct Counter {
    count: u32,
}

// A class: `new Counter()`, `counter.increment()`, `counter.count`.
#[class]
impl Counter {
    /// A counter at 0.
    pub fn new() -> Self {
        Counter { count: 0 }
    }

    /// Adds one; the new count.
    pub fn increment(&mut self) -> u32 {
        self.count += 1;
        self.count
    }

    /// The count.
    #[getter]
    pub fn count(&self) -> u32 {
        self.count
    }
}
