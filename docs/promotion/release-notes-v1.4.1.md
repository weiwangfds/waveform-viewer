## 亮点

- **内置图文使用手册（SOP）**：文件库右上角新增「使用手册」，11 个章节覆盖全部功能——存储目录、文件库、波形查看、光标与自动测量、FFT/PSD 频谱、事件触发搜索、幅度直方图、数学通道与参考波形、对比报告、标注、设置。9 张真实界面截图配编号标注点，图下逐一讲解，中英双语
- **应用内 GitHub 入口与 Star 引导**：文件库头部新增 GitHub 按钮（直达项目主页）；导入波形后出现一次性 Star 提示条，可点 Star / 稍后，不再打扰
- **README 升级**：动图下方新增 Star 引导，新增「与替代方案对比」表（sigrok/PulseView、glscopeclient、自写脚本六个维度对照）

## 修复与改进

- `nsh.json` 新增 `openUrl` capability（仅 https），GitHub 链接在系统浏览器打开
- 新增 `SopShots.test.tsx`：驱动真实应用自动重拍手册截图（`nsh test --target macos SopShots.test.tsx`），headless 运行自动跳过

## 下载

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行），同时推送 `ghcr.io/weiwangfds/waveform-viewer-web`

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v1.4.0...v1.4.1
