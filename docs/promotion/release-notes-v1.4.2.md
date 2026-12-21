## 亮点

- **Web 版上传体验重做**：选完文件立即全部进入列表排队并逐个上传；上传过程实时显示百分比与速度（如 `正在上传 45% · 8.3 MB/s`）；上传完成后原地切换到解析与金字塔分层进度，完成后从列表消失
- **浏览器上传改走分片/断点续传通道**：大文件不再一次性 POST（此前进度一直停在 0%），分片 4 并发 + 失败自动重试，中断后重传可从已传分片继续
- **多文件并发**：两个文件同时上传，解析不互相阻塞
- **缩放更跟手**：滚轮/双指手势按帧合并提交，不再逐个排队回放；大时间范围下的放大缩小即时响应，预览曲线重变换增加顶点上限，避免长范围逐帧卡顿

## 修复与改进

- 文件队列状态文案更清晰：排队中 / 上传中（含速度）/ 解析与金字塔分层中（含百分比）
- 修复 `.dockerignore` 排除 `docs/` 导致 Web 镜像构建失败、发版被跳过的问题（v1.4.1 引入）
- 服务端默认并发上限放宽以适配大内存多核主机（上传 4→16、转换 2→16、查询 8→64；仍可用 `WAVEFORM_MAX_CONCURRENT_*` 环境变量覆盖）

## 下载

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行），同时推送 `ghcr.io/weiwangfds/waveform-viewer-web`

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v1.4.1...v1.4.2
