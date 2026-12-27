# Waveform Viewer

[English](README.md) | [简体中文](README.zh-CN.md)

[![Build and Release](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/weiwangfds/waveform-viewer)](https://github.com/weiwangfds/waveform-viewer/releases)
[![Live Demo](https://img.shields.io/badge/Live_Demo-Try_in_browser-33e67a)](https://waveform-viewer-website.vercel.app/demo)

An offline oscilloscope waveform viewer built with [NSH](https://nsh.dev) (TSX + Rust) for macOS, Windows and Linux. It ingests multi-channel CSV and mainstream oscilloscope binary exports, converts them into a disk-backed `.wfm` file with an M4 min/max pyramid, and renders large waveforms smoothly in a native desktop UI.

**🌐 Try it in your browser — no install**: open the **[live demo](https://waveform-viewer-website.vercel.app/demo)** (the real web build running as WebAssembly, with seeded demo captures; demo uploads are capped at 5 MB and auto-deleted after 24 h), or visit the [project homepage](https://waveform-viewer-website.vercel.app) for screenshots, downloads and the blog.

<p align="center">
  <img src="docs/screenshots/waveform-zoom-pan.gif" alt="Waveform Viewer zoom and pan demo" width="100%" />
</p>
<p align="center"><sub>Wheel zoom into nanosecond detail, drag panning and smooth zoom-out on a 7-channel capture.</sub></p>

<p align="center">⭐ <b>If Waveform Viewer helps you, please give it a star</b> — it is free, offline and MIT-licensed, and every star helps more engineers find it.</p>

## Screenshots

<img src="docs/screenshots/waveform.png" alt="Waveform Viewer showing seven channels" width="100%" />

## Who is it for

- **Hardware and test & measurement engineers**: inspect long multi-channel oscilloscope captures with guides, automatic measurements, FFT and trigger search, put results into debug reports.
- **Embedded engineers**: analyze SPI / I2C / UART / GPIO timing offline and compare against reference captures.
- **Electronics students and labs**: free and cross-platform — no MATLAB license or custom plotting scripts required.
- **Open-source tool enthusiasts**: fully local and offline, MIT licensed, easy to build and contribute to.

## How it compares

| | Waveform Viewer | sigrok / PulseView | glscopeclient | Python scripts (pandas + matplotlib) |
| --- | --- | --- | --- | --- |
| Setup | Installer, no dependencies | Install + often manual libsigrok decode setup | Build from source (C++/GTK) | Environment you maintain yourself |
| Multi-GB captures (80 GB CSV) | Streams into a disk-backed pyramid; smooth zoom/pan | Loads into memory; slows on large captures | Designed for live scopes, heavy on offline files | Loads everything into RAM |
| Oscilloscope binary imports | Tek/Keysight/LeCroy/Rigol/Siglent/R&S/Yokogawa, auto-detected | Vendor-dependent protocol support | Limited to supported scopes | You write every parser |
| Measurements, FFT/PSD, THD, report export | Built-in, with A/B compare and batch export | Decoders + basic measurements | Extensive for supported scopes | You write every analysis |
| Interface | Native desktop UI, English/中文 | GTK desktop UI | GTK desktop UI | Notebooks you re-derive each time |
| License | MIT | GPL | GPL | — |


## Highlights

- **Large captures stay responsive**: CSV and oscilloscope binary exports are parsed and converted off the UI thread while streaming into `.wfm`; the viewer queries only the visible time window instead of loading the whole capture.
- **Smooth zoom and pan**: M4 min/max pyramid tiles, cached column queries and adaptive preview rendering keep interaction fluid on huge captures — tested with 4 billion samples (~80 GB CSV).
- **Scope-style visuals**: channel count follows the imported data (up to 64 channels) with a Tektronix-inspired trace palette, theme-aware contrast, crisp trace widths and draggable stacked lanes.
- **Complete analysis workflow**: library management, automatic measurements, and named guides and measurements saved per file.
- **English by default, bilingual UI**: switch between English and Simplified Chinese at any time; the last selected language is remembered across launches.

## Features

- Upload CSV/TSV/TXT or mainstream oscilloscope binary captures asynchronously with per-file build progress, retry and failure recovery
- Native file picker with built-in file picker fallback
- Multi-channel stacked lanes or merged overlay, channel count follows the imported data (up to 64 channels) with Tektronix-style color order (yellow, cyan, red, green, orange, blue, magenta), theme-aware contrast and oscilloscope-style trace widths
- Drag channels to reorder, resize lane heights, rename channels, hide or merge channels
- Per-channel time skew (deskew): right-click a channel in the legend (or click its skew badge) to shift that channel left or right by a time value such as `5 ns` or `-1.5 us`; positive moves right, negative left. Skews apply to the current viewer window only (they reset when the viewer closes) and cover physical, math and reference channels; math channels resample their inputs by each channel's skew, and the shift carries through the trace, hover/center readouts, auto measurements, FFT, histograms, guide snap and report exports
- Wheel zoom, drag pan, box zoom, reset view and per-channel auto-range
- Click a lane's top or bottom voltage to set that range by hand (Enter or click away to apply, Escape to cancel, right-click to reset); the range stays put while zooming, wins over auto-range and is saved per file, merged lanes included
- Lane labels and live readouts show their voltage unit, chosen from the size of the range: millivolts for sub-volt signals, volts from 1 V up, µV for tiny ones; the editor takes a bare number in the lane's unit, or one with its unit typed (`5V`, `200mV`)
- Optional display-only waveform smoothing (shape-preserving cubic interpolation passing through every sample, no peak overshoot) toggle, persisted per user
- Disk-backed `.wfm` format with an M4 min/max pyramid and visible-window queries for large captures
- Named time and voltage guides with double-headed measurement arrows between any two guides on the same axis
- Automatic visible-range measurements: Vpp, Vmax, Vmin, Mean, RMS, AC RMS, Frequency, Duty, Period, Rise/Fall time, Pulse widths, Top/Base/Vamp, Overshoot/Preshoot and edge counts
- Offline FFT spectrum per visible channel: Rectangular, Hann, Hamming, Blackman-Harris and Flat-top windows, Vpk / dB re 1 Vpk / PSD scales, candidate peaks, band RMS, quality warnings, peak frequency/amplitude and THD
- Compare & report panel: side-by-side channel metrics with B−A and relative change, lightweight JSON / CSV / PNG export
- Use Shift to select a range or Ctrl/Cmd+A to select all matches across pages. Move or delete the selection, or download it as a ZIP. Desktop imports with only a cache are included under `.waveforms/`.
- With no files selected, use Batch export to save full-capture metrics for the entire library as JSON and CSV.
- Multiple virtual math channels M and M2 with A+B, A−B, A×B, A÷B, −A, |A|, A² and A−REF operations; math values work with waveform lanes, guides, auto measurements, FFT, trigger search and histograms
- Reference waveform overlay from library captures aligned by time, with reference range and channel metadata
- Offline oscilloscope-style trigger search over the full capture: level, transition, pulse width, glitch, runt, dropout, window and slew-rate conditions, multi-channel AND/OR combinations, click-to-jump with a dashed trigger marker, plus per-channel amplitude histograms (visible or full capture)
- Auto measurement, FFT spectrum, compare & report, trigger search, histogram and math panels can be dragged, resized, and popped out into separate native windows
- Library management: rename, delete, upload time, tags and remarks persisted locally
- Folder management: organize captures in folders stored in a SQLite catalog (`.waveforms/library.sqlite3`); create, rename, nest and delete folders, drag files or whole folders in the tree to move them, upload into the selected folder, and drag captures straight from the file manager into the window (desktop and web); unorganized files live in the default folder and existing libraries are adopted as-is
- English and Simplified Chinese UI via NSH's official `nsh/i18n` and `locales/`; English is the default and the last language choice is persisted
- Light/dark/system appearance with persistent channel and display settings

## Guides and measurements

1. Right-click the plot to add an X (time) or Y (voltage) guide. Drag its line or label to move it. Right-click to rename it or enter a time such as `2.5 ns` or a voltage such as `250 mV`. Bare numbers use µs for X or the lane’s unit for Y.
2. Adding or dragging X is magnetic only: when a crossing (a Y guide meeting a waveform, interpolated between raw samples) or a sample sits within about 22 px of the pointer, the guide snaps to it; anywhere else it parks exactly where dropped, at any position. Hold Alt (Option on Mac) to consider samples only.
3. Double-click a guide outside a pinned frame. Click a second guide on the same axis or click empty space to create one. At intersections the matching axis takes priority. The preview shows the target and Δt or ΔV. Press Esc, right-click or click the starting guide to cancel. The context menu and guides panel still support pairing.
4. The default order is right minus left or high minus low. Right-click an arrow to fix or reverse the operands for signed readings. Drag the arrow or its label to reposition it.
5. Colors are assigned automatically: each measurement takes the next hue from a six-color palette, and its two guides plus its arrow all wear that color, so a pair reads as one unit; unmeasured guides keep the axis hues (cyan for time, orange for voltage). Both are editable: open a guide's editor (or a measurement's color dot) to pick any of the eight swatches, or **Auto** to return to the automatic assignment; manual picks keep their own light/dark variants.
6. Right-click **Guides and measurements** to manage all lines. Zoom, pan and reset preserve data coordinates. Removing a guide removes only the measurements referencing it.
7. Click a name in **Guides and measurements** to jump there: a time guide opens a readable window (10% of the capture) centered on it, a measurement zooms to frame both of its guides, and a voltage guide flashes in place.
8. **Pin measurements** (`F`). After measuring, drag around both arrowheads or a free guide label and release. Pinned guides and readings stay inside the frame and are excluded from outside snapping and pairing. Measurements spanning the frame keep their original endpoints. Shared guides get independent copies inside the frame.
9. Double-click inside a frame to edit guides and arrows or drag its corners. Press `Esc` or click outside to finish. Right-click to rename, hide the border or measurements, unpin, or delete the group. In **Guides and measurements**, click a group name to jump to it or show a hidden group.
10. In **Auto measurements**, choose the current view, the entire trace, or a Δt pair. You can also right-click a Δt arrow and select **Measure within this interval**. Pinned pairs include their frame name. The interval includes both endpoints and follows the guides through zoom and pan.
11. The reciprocal `1/|Δt|` represents signal frequency when the guides span one period. Automatic frequency and duty measurements use complete cycles within the selected interval. Missing readings appear as `—`.
12. Use `Cmd/Ctrl + Z` and `Cmd/Ctrl + Shift + Z` to undo or redo up to 40 guide changes per session. Esc cancels a drag. Annotation mode has separate history.

Link a time pair with ⇆ to move both endpoints at a fixed separation. Shared endpoints are copied. The auto measurement panel shows per-channel endpoint voltages, configurable thresholds, hysteresis, a full-resolution mode, and clickable timing extrema. Reports follow the selected interval by default. The report panel also saves local sessions and exports an annotated plot PNG separately from the metrics table. Event searches scan raw samples and show 500 hits per page.

![Time and voltage measurements spanning other guides](docs/sop/guides.jpg)

## Waveform annotations

Press `A` or click the pencil. Click to place text or a voltage bookmark. Drag to draw an arrow, line, rectangle, ellipse or freehand stroke. Double-click an outline to add a caption or change color, text size and line width. Close the toolbar to leave annotations visible while working with guides.

A bookmark records the interpolated voltage at the chosen time. Drag the point to sample again or drag the caption to move only the text. Annotations are stored locally by file path. Use the list to jump, hide, lock or delete them.

## How it works

- **Native ingestion & storage** (`ext/waveform-viewer-native`): Rust detects the capture format and streams calibrated samples into a `.wfm` intermediate file with a header, bounded chunk storage and per-channel M4 min/max pyramid levels.
- **Visible-window queries**: the TSX viewer asks Rust for aggregated min/max columns for the current time range and lane width, keeping memory bounded even for multi-gigabyte captures.
- **Canvas renderer** (`src/ScopeChart.tsx`, `src/scope/`): cached tiles, adaptive preview during gestures, channel lanes/axes and guide overlays are drawn on Canvas for smooth zooming and panning.
- **Persistence**: channel names, layout settings, guides and measurements, library metadata and language preference are stored locally.

## Download

Get the latest packaged builds from [GitHub Releases](https://github.com/weiwangfds/waveform-viewer/releases):

- **Windows**: `.zip` (plus a `-setup.exe` installer when built with Inno Setup)
- **Linux**: `.tar.gz`

**Format detection is automatic**: the importer sniffs file contents (magic headers, block structure, text layout) regardless of extension, so renamed or extensionless captures still import. The file picker accepts any file. **Supported import formats**:

| Vendor / format | Files | Notes |
| --- | --- | --- |
| Text waveforms | `.csv`, `.tsv`, `.txt` | Delimiter auto-detection (comma/semicolon/tab/whitespace), UTF-8/UTF-16 BOM, preamble metadata, units, `Start/Increment`, `Record Length` side columns, and European decimal commas in semicolon exports. First column is time, remaining columns are channels (up to 64). |
| Tektronix | `.isf`, `.wfm` | ISF binary headers (`BYT_NR`/`NR_PT`/`YMULT`/`YOFF`/`YZERO`, envelope included); WFM#001/#002/#003 little/big-endian and legacy LLWFM. FastFrame imports the first frame. |
| Keysight / Agilent | `.bin` | AG01 / AG03 / AG10 containers, float32 analog records; Peak Detect min/max buffers are averaged. Segmented/history captures with per-channel time-axis mismatch are rejected. |
| Teledyne LeCroy | `.trc`, `.000` | LECROY_1_0 and LECROY_2_3, 8/16-bit samples, little/big-endian, optional SCPI block prefix. |
| Rigol | `.wfm`, `.bin` | DS1000Z, DS1000E/D, DS2000, DS4000 `.wfm`; DHO800/DHO1000 proprietary `.wfm` and official `.bin`; MSO5000 / MSO7000 / MSO8000 `.bin`. DS6000/DS1000B/C and DS2000 interwoven captures are not supported yet. |
| Siglent | `.bin` | Documented Binary Format V0.1–V6.0, including V4.0 8/16-bit and zoom records. Old SDS1000X/SDS2000X platform format is rejected. |
| Rohde & Schwarz | `.bin` + `.Wfm.bin` | RTP/RTO/RTM XML metadata paired with the binary payload; int8/int16/float32/XY formats, single acquisition. History/multi-acquisition exports are rejected. |
| Yokogawa | `.wfm`, `.hdr` + `.wvf` | Single-file ASCII-header `.wfm` (32-bit float) and DL/WE `.hdr` + `.wvf` TRACE/BLOCK pairs (signed/unsigned integer or float samples). |
| HDF5 | `.h5`, `.hdf5` | Keysight InfiniiVision (`ChannelN/data` + `horizontal_interval`/`vertical_gain`/`vertical_offset`), Keysight Infiniium (`Waveforms/Channel N/Channel NData` + `XInc`/`XOrg`/`YInc`/`YOrg`), and generic layouts (`time` dataset + channel datasets); chunked, gzip/shuffle-compressed datasets included. Logic/histogram channels and multi-rate captures are skipped or rejected. |

Spreadsheet/other containers (`.xlsx`, `.mat`, `.psdata`) and interactive column-mapping UI are not supported. Exact rules and synthetic/reproducible fixtures are listed in [docs/measurements.md](docs/measurements.md). If a scope export fails, please open a [format issue](https://github.com/weiwangfds/waveform-viewer/issues/new/choose) with the scope model and a redacted header/first rows.

Format references used for verification: [Tektronix `tm_data_types`](https://github.com/tektronix/tm_data_types) and the Tektronix WFM reference manual (`077-0220-11`); [Keysight BIN file format documentation](https://helpfiles.keysight.com/csg/d9300a/Help/Infiniium-UG/Content/Topics/Files/BIN_File_Format.htm) plus [wavebin](https://github.com/sam210723/wavebin) and [RigolWFM](https://github.com/scottprahl/RigolWFM); the [Siglent binary waveform format application note](https://www.int.siglent.com/u_file/download/25_10_21/How%20to%20Extract%20Data%20from%20the%20Binary%20File(EN03B).pdf); and the format descriptions in [RigolWFM](https://github.com/scottprahl/RigolWFM) / [sigrok](https://sigrok.org/wiki/Input_output_formats).

## Web deployment (Docker)

A browser build is available with an NSH web frontend (`AppWeb.tsx`) and a Rust/Axum backend (`server/`) that reuses the same `.wfm` engine. A hosted instance of this web build runs at [waveform-viewer-website.vercel.app/demo](https://waveform-viewer-website.vercel.app/demo) — demo uploads there are capped at 5 MB and auto-deleted after 24 h.

```sh
# Local image
docker build -t waveform-viewer-web .
docker run --rm -p 8080:8080 -v waveform-data:/data waveform-viewer-web

# Or with Compose
docker compose up --build
```

If Docker Hub is slow, the base images and mirrors are build arguments:

```sh
docker build \
  --build-arg RUST_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/rust:1.98-bookworm \
  --build-arg DEBIAN_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/debian:bookworm-slim \
  --build-arg APT_MIRROR=mirrors.huaweicloud.com \
  --build-arg CARGO_MIRROR=sparse+https://rsproxy.cn/index/ \
  -t waveform-viewer-web .
```

GitHub Actions always builds with the official `rust:1.98-bookworm` and `debian:bookworm-slim` images.

**Shared library.** Anyone with access to this service can download, move, rename and delete shared files. Keep only shareable captures in the data directory. Annotations, guides, tags and remarks are stored in the current browser profile. A shared link opens the waveform without transferring these edits. When tabs edit the same record, the second tab can load the latest changes or explicitly overwrite them. Clearing site data removes local edits.

Open `http://localhost:8080`. Upload CSV or supported oscilloscope captures in the browser, then use the same viewer, measurements, FFT, trigger search, histogram, math channels and reference waveform features. Data and caches are stored in the `/data` volume. Opening a waveform puts its file name in the page address (`/?file=capture.h5`), so the link can be shared and reopens that capture directly; the browser back/forward buttons move between the library and the opened waveform.

Uploads are chunked from the browser, resumable after interruption/reload, and show separate upload and parsing progress. Server settings live in `config/web.toml` (or `WAVEFORM_CONFIG`): `WAVEFORM_DATA_DIR`, `WAVEFORM_UPLOAD_DIR`, `WAVEFORM_CHUNK_SIZE`, `WAVEFORM_MAX_UPLOAD_BYTES`, `WAVEFORM_MAX_CONCURRENT_UPLOADS`, `WAVEFORM_MAX_CONCURRENT_CONVERSIONS`, `WAVEFORM_MAX_CONCURRENT_QUERIES`. Defaults bound concurrent chunk writes, conversions and queries so multiple users cannot exhaust the server; `max_upload_bytes = 0` means unlimited. Set `WAVEFORM_DESKTOP_URL` (or `[desktop] download_url` in `config/web.toml`) to a public download page and the web home page shows a **Desktop app** button linking there; unset, the button stays hidden.

The **Build Web Docker Image** workflow (`.github/workflows/web-docker.yml`) builds the image on pushes to `main`, manual runs, or when called by the release workflow, pushes it to `ghcr.io/<owner>/waveform-viewer-web`, and uploads a compressed image package (`waveform-viewer-web-image.tar.gz`) as an Actions artifact. Pushes to `main` update `latest` and the commit SHA tag; releases also push the version tag (for example `v1.1.0`), and stable releases move `latest` while prereleases do not. Load the archive with:

```sh
docker load -i waveform-viewer-web-image.tar.gz
```

The web server can also serve a locally built static bundle:

```sh
rustup target add wasm32-unknown-unknown
nsh package --target web AppWeb.tsx --out dist-web
cargo run --release --manifest-path server/Cargo.toml
# env: WEB_DIST_DIR=dist-web/waveform-viewer WAVEFORM_DATA_DIR=./data WAVEFORM_BIND=0.0.0.0:8080
```

## Development

Requirements: [NSH](https://nsh.dev/docs/installation) and the Rust toolchain (the app includes a Rust crate in `ext/waveform-viewer-native`). Platform packaging also needs the host tools documented by NSH.

```sh
nsh run          # run on this desktop with hot reload
nsh check        # type check TSX and Rust crates
nsh test         # app tests and Rust tests
nsh package --target macos    # or linux / windows
```

See the [NSH installation and packaging docs](https://nsh.dev/docs/installation) for the Linux GTK/WebKit development packages and Windows build tools.

### Project layout

```text
App.tsx                         native desktop app entry
AppWeb.tsx                      NSH web app entry
src/                            TSX modules (viewer, library, rendering, guides, web/native backends)
server/                         Rust/Axum HTTP backend for the web build
Dockerfile                      multi-stage web image (NSH static frontend + Rust backend)
docker-compose.yml              local web container compose file
locales/                        English and Simplified Chinese translations (rust-i18n format)
ext/waveform-viewer-native/     Rust native module (CSV/binary format ingestion, .wfm reader, pyramid queries)
docs/screenshots/               README screenshots and zoom/pan demo GIF
nsh.json                        app metadata and dependencies
.github/workflows/release.yml   cross-platform desktop + Docker image build and GitHub Release workflow
.github/workflows/web-docker.yml reusable web Docker image build and artifact workflow
```

## Releases

Pushing a tag like `v1.0.0` (or running the **Build and Release** workflow manually with a tag) runs the full release pipeline:

- builds desktop packages on Linux and Windows;
- builds the web Docker image and pushes it to `ghcr.io/<owner>/waveform-viewer-web` with the version tag (for example `v1.0.0`) and commit SHA tags, plus `latest` for stable releases (prereleases do not move `latest`);
- publishes a GitHub Release with all desktop packages, the compressed Docker image `waveform-viewer-web-image.tar.gz`, and its `.sha256` checksum.

Running that workflow manually with an **empty tag** builds and uploads the Linux/Windows desktop package artifacts without building the Docker image or creating a release.

```sh
git tag v1.0.0
git push origin v1.0.0
```

## Feedback and contributing

- Found a bug or have a feature idea? Open an [issue](https://github.com/weiwangfds/waveform-viewer/issues/new/choose).
- If a scope export fails to import, please use the "CSV format" issue template and include the scope brand/model plus a redacted header/first rows (or format name for binary exports).
- PRs and stars are welcome.

## License

[MIT](LICENSE)
