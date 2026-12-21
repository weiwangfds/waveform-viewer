# Waveform Viewer

[English](README.md) | [简体中文](README.zh-CN.md)

[![Build and Release](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/weiwangfds/waveform-viewer)](https://github.com/weiwangfds/waveform-viewer/releases)

An offline oscilloscope waveform viewer built with [NSH](https://nsh.dev) (TSX + Rust) for macOS, Windows and Linux. It ingests multi-channel CSV and mainstream oscilloscope binary exports, converts them into a disk-backed `.wfm` file with an M4 min/max pyramid, and renders large waveforms smoothly in a native desktop UI.

<p align="center">
  <img src="docs/screenshots/waveform-zoom-pan.gif" alt="Waveform Viewer zoom and pan demo" width="100%" />
</p>
<p align="center"><sub>Wheel zoom into nanosecond detail, drag panning and smooth zoom-out on a 7-channel capture.</sub></p>

<p align="center">⭐ <b>If Waveform Viewer helps you, please give it a star</b> — it is free, offline and MIT-licensed, and every star helps more engineers find it.</p>

## Screenshots

<img src="docs/screenshots/waveform.png" alt="Waveform Viewer showing seven channels" width="100%" />

## Who is it for

- **Hardware and test & measurement engineers**: inspect long multi-channel oscilloscope captures with cursors, automatic measurements, FFT and trigger search, annotate issues and put them into debug reports.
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
- **Complete analysis workflow**: library management, cursor measurements, automatic measurements, and right-click sketch annotations persisted per waveform file.
- **English by default, bilingual UI**: switch between English and Simplified Chinese at any time; the last selected language is remembered across launches.

## Features

- Upload CSV/TSV/TXT or mainstream oscilloscope binary captures asynchronously with per-file build progress, retry and failure recovery
- Native file picker with built-in file picker fallback
- Multi-channel stacked lanes or merged overlay, channel count follows the imported data (up to 64 channels) with Tektronix-style color order (yellow, cyan, red, green, orange, blue, magenta), theme-aware contrast and oscilloscope-style trace widths
- Drag channels to reorder, resize lane heights, rename channels, hide or merge channels
- Wheel zoom, drag pan, box zoom, reset view and per-channel auto-range
- Optional display-only waveform smoothing (shape-preserving cubic interpolation passing through every sample, no peak overshoot) toggle, persisted per user
- Disk-backed `.wfm` format with an M4 min/max pyramid and visible-window queries for large captures
- Measurement cursor lines (X time / Y voltage) with Δt, ΔV and frequency readouts
- Automatic visible-range measurements: Vpp, Vmax, Vmin, Mean, RMS, AC RMS, Frequency, Duty, Period, Rise/Fall time, Pulse widths, Top/Base/Vamp, Overshoot/Preshoot and edge counts
- Offline FFT spectrum per visible channel: Rectangular, Hann, Hamming, Blackman-Harris and Flat-top windows, Vpk / dB re 1 Vpk / PSD scales, candidate peaks, band RMS, quality warnings, peak frequency/amplitude and THD
- Compare & report panel: side-by-side channel metrics with B−A and relative change, lightweight JSON / CSV / PNG export
- Batch export: full-capture metrics for every library file as JSON and CSV
- Multiple virtual math channels M and M2 with A+B, A−B, A×B, A÷B, −A, |A|, A² and A−REF operations; math values work with waveform lanes, cursors, auto measurements, FFT, trigger search and histograms
- Reference waveform overlay from library captures aligned by time, with reference range and channel metadata
- Offline oscilloscope-style trigger search over the full capture: level, transition, pulse width, glitch, runt, dropout, window and slew-rate conditions, multi-channel AND/OR combinations, click-to-jump with a dashed trigger marker, plus per-channel amplitude histograms (visible or full capture)
- Auto measurement, FFT spectrum, compare & report, trigger search, histogram and math panels can be dragged, resized, and popped out into separate native windows
- Right-click sketch annotations: text, time range, rectangle, ellipse, arrow and freehand pen with live preview, color palette, undo, editing, deletion and per-file persistence
- Library management: rename, delete, upload time, tags and remarks persisted locally
- English and Simplified Chinese UI via NSH's official `nsh/i18n` and `locales/`; English is the default and the last language choice is persisted
- Light/dark/system appearance with persistent channel and display settings

## How it works

- **Native ingestion & storage** (`ext/waveform-viewer-native`): Rust detects the capture format and streams calibrated samples into a `.wfm` intermediate file with a header, bounded chunk storage and per-channel M4 min/max pyramid levels.
- **Visible-window queries**: the TSX viewer asks Rust for aggregated min/max columns for the current time range and lane width, keeping memory bounded even for multi-gigabyte captures.
- **Canvas renderer** (`src/ScopeChart.tsx`, `src/scope/`): cached tiles, adaptive preview during gestures, channel lanes/axes and annotation overlays are drawn on Canvas for smooth zooming and panning.
- **Persistence**: channel names, layout settings, annotations, library metadata and language preference are stored locally.

## Download

Get the latest packaged builds from [GitHub Releases](https://github.com/weiwangfds/waveform-viewer/releases):

- **macOS**: universal `.tar.gz` (Apple silicon + Intel)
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

Spreadsheet/other containers (`.xlsx`, `.mat`, `.psdata`, HDF5) and interactive column-mapping UI are not supported. Exact rules and synthetic/reproducible fixtures are listed in [docs/measurements.md](docs/measurements.md). If a scope export fails, please open a [format issue](https://github.com/weiwangfds/waveform-viewer/issues/new/choose) with the scope model and a redacted header/first rows.

Format references used for verification: [Tektronix `tm_data_types`](https://github.com/tektronix/tm_data_types) and the Tektronix WFM reference manual (`077-0220-11`); [Keysight BIN file format documentation](https://helpfiles.keysight.com/csg/d9300a/Help/Infiniium-UG/Content/Topics/Files/BIN_File_Format.htm) plus [wavebin](https://github.com/sam210723/wavebin) and [RigolWFM](https://github.com/scottprahl/RigolWFM); the [Siglent binary waveform format application note](https://www.int.siglent.com/u_file/download/25_10_21/How%20to%20Extract%20Data%20from%20the%20Binary%20File(EN03B).pdf); and the format descriptions in [RigolWFM](https://github.com/scottprahl/RigolWFM) / [sigrok](https://sigrok.org/wiki/Input_output_formats).

## Web deployment (Docker)

A browser build is available with an NSH web frontend (`AppWeb.tsx`) and a Rust/Axum backend (`server/`) that reuses the same `.wfm` engine.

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

Open `http://localhost:8080`. Upload CSV or supported oscilloscope captures in the browser, then use the same viewer, measurements, FFT, trigger search, histogram, math channels and reference waveform features. Data and caches are stored in the `/data` volume.

Uploads are chunked from the browser, resumable after interruption/reload, and show separate upload and parsing progress. Server settings live in `config/web.toml` (or `WAVEFORM_CONFIG`): `WAVEFORM_DATA_DIR`, `WAVEFORM_UPLOAD_DIR`, `WAVEFORM_CHUNK_SIZE`, `WAVEFORM_MAX_UPLOAD_BYTES`, `WAVEFORM_MAX_CONCURRENT_UPLOADS`, `WAVEFORM_MAX_CONCURRENT_CONVERSIONS`, `WAVEFORM_MAX_CONCURRENT_QUERIES`. Defaults bound concurrent chunk writes, conversions and queries so multiple users cannot exhaust the server; `max_upload_bytes = 0` means unlimited.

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
src/                            TSX modules (viewer, library, rendering, annotations, web/native backends)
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

- builds desktop packages on macOS, Linux and Windows;
- builds the web Docker image and pushes it to `ghcr.io/<owner>/waveform-viewer-web` with the version tag (for example `v1.0.0`) and commit SHA tags, plus `latest` for stable releases (prereleases do not move `latest`);
- publishes a GitHub Release with all desktop packages, the compressed Docker image `waveform-viewer-web-image.tar.gz`, and its `.sha256` checksum.

Running that workflow manually with an **empty tag** builds and uploads the macOS/Linux/Windows desktop package artifacts without building the Docker image or creating a release.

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
