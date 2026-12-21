## 亮点

- **主流示波器二进制格式导入**：支持 Tektronix（`.isf`/`.wfm`，含旧版 LLWFM 与 FastFrame）、Keysight/Agilent（AG01/AG03/AG10 `.bin`）、Teledyne LeCroy（LECROY_1_0/2_3 `.trc`）、Rigol（DS1000Z/E、DS2000/4000、DHO800/1000 `.wfm` 与 MSO5000/7000/8000 `.bin`）、Siglent（Binary Format V0.1–V6.0）、Rohde & Schwarz（RTP/RTO/RTM XML+配对二进制）、Yokogawa（`.wfm` / `.hdr`+`.wvf`）
- **格式自动识别**：导入时按文件内容（魔数、块结构、文本布局）判断格式，不依赖扩展名；改名或无扩展名的导出文件也能直接导入，文件选择器不再限制扩展名
- **FFT/PSD 频谱面板**：窗函数与刻度选择、峰值候选、频带 RMS 与 THD 总谐波失真
- **自动测量 + 对比报告**：自动测量面板、A/B 波形响应式对比、JSON/CSV/PNG 报告导出，以及波形库批量导出
- **波形平滑显示**：可选保形三次插值平滑开关，曲线经过全部原始采样点且不产生峰值过冲，仅影响绘制，开关状态持久化

## 修复与改进

- CSV 文本导入更健壮：格式校验、单位换算（`s/ms/µs/ns/ps`、`V/mV/µV/kV`）、通道元数据处理，支持分号分隔导出中的欧洲小数逗号
- 叠加显示的曲线加宽，不同来源的 `.wfm` 缓存相互独立
- 新增测量定义文档 [docs/measurements.md](../measurements.md) 与合成演示数据 `example/demo.csv`

## 下载

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行），同时推送 `ghcr.io/weiwangfds/waveform-viewer-web`

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v1.3.0...v1.4.0
