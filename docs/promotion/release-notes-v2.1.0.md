## 亮点

- **通道时移（skew）**：在图例上右键（或点击时移徽标）可把任意通道向左/向右移动指定时间（如 `5 ns`、`-1.5 us`，正值向右、负值向左）；物理通道、数学通道（M / M2）与参考波形（REF）均可单独设置；数学通道计算时按各输入通道的时移重采样对齐（A−REF 同时按参考通道时移），时移作用于波形绘制、悬停/中心读数、自动测量、FFT、直方图、触发搜索（条件通道时移一致时）、辅助线吸附与报告导出；时移仅在当前查看窗口生效，退出后清零
- **HDF5（`.h5` / `.hdf5`）示波器波形导入**：支持 Keysight InfiniiVision（`ChannelN/data` + `horizontal_interval`/`vertical_gain`/`vertical_offset`）、Keysight Infiniium（`Waveforms/Channel N/Channel NData` + `XInc`/`XOrg`/`YInc`/`YOrg`）以及通用 `time` + 通道数据集布局；支持分块与 gzip/shuffle 压缩，纯 Rust 解析无需本地 HDF5 库
- **文件库搜索与上传交互**：文件列表新增搜索框，跨文件夹匹配文件名/标签/备注；上传按钮旁显示当前上传目标文件夹，文件卡片显示所属文件夹徽标（可点击跳转）；记住上次选中的文件夹，重启/刷新后仍绑定；首页移除 GitHub 推广内容
- **拖拽上传投放区**：可直接把波形文件拖到窗口上传区完成上传（桌面端与 Web 端），悬停时高亮提示
- **Web 端可直接分享波形链接**：打开波形时地址栏自动带上 `?file=<文件名>`，复制链接即可直达该波形；支持浏览器前进/后退；链接中的文件已删除时回到文件库并给出提示；可在部署时用 `WAVEFORM_DESKTOP_URL` 配置首页「下载桌面端」按钮
- **小数显示统一 3 位**：电压、时间、频率、百分比、读数、轴刻度、报告导出等波形与测量数值统一固定 3 位小数（如 `2.000 V`、`50.000%`、`1.500 µs`）
- **桌面端关闭即退出**：关闭最后一个窗口即退出应用（macOS 不再驻留 Dock）

## 下载

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` / `-setup.exe` 安装包
- **Linux**：`.tar.gz`
- **Web（Docker）**：`waveform-viewer-web-image.tar.gz`（`docker load -i` 后运行），同时推送 `ghcr.io/weiwangfds/waveform-viewer-web`

**完整变更**：https://github.com/weiwangfds/waveform-viewer/compare/v2.0.0...v2.1.0
