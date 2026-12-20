## 亮点

- **新增 Web 版与 Docker 镜像**：NSH web 前端（WASM）与 Rust/Axum 后端复用同一套 `.wfm` 波形引擎，支持浏览器分片上传、断点续传与上传/解析进度显示；发版附带离线镜像包 `waveform-viewer-web-image.tar.gz`，并推送 `ghcr.io/weiwangfds/waveform-viewer-web`
- **通道数按 CSV 列自动识别**：首列为时间，其余每列为通道，最多 64 通道
- **标注与测量锚定数据坐标**：缩放、平移后标注与 Δ 测量箭头不再偏移；新增「跳转到标注」功能
- **Web 交互优化**：恢复右键菜单与鼠标拖动平移，拖动期间保持顺滑

## 修复与改进

- Web 后端支持流式上传大 CSV
- 修复 Docker 构建阶段的 Cargo 缓存挂载问题，补齐 web 镜像构建依赖（llvm-ar / wasm-ld）
- 发布工作流：支持手动只构建桌面端安装包而不创建 Release，统一发版流程

## 下载

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行）

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v1.2.0...v1.3.0
