## 修复与改进

- **修复 Web 端文件夹分配不生效**：修正 `/api/library` 响应在 Web 端被重复解析的问题；上传到选中文件夹、移动文件到文件夹、文件夹计数与文件夹视图筛选现在在 Web 首页立即生效
- **修复文件夹与文件卡片刷新**：文件夹重命名/移动后目录树即时更新；在「全部文件」视图把文件移动到其他文件夹后，文件卡片上的所属文件夹徽标即时刷新
- **保留当前文件夹选择**：删除非空文件夹、把文件夹移动到自身子级等失败操作不再把当前选中的上传目标重置为「全部文件」
- **首页显示版本号**：首页标题旁显示当前应用版本（如 `v2.1.1`），随构建版本自动更新
- 补充桌面端与 Web 端回归测试，覆盖文件夹重命名、失败删除保留选中状态和版本显示

## 下载

- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行），同时推送 `ghcr.io/weiwangfds/waveform-viewer-web`；启动时可用 `-e WAVEFORM_DESKTOP_URL=https://...` 指定首页「下载桌面端」按钮链接（仅支持公开 `http/https` 地址）

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v2.1.0...v2.1.1
