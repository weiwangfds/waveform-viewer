# Waveform Viewer

[English](README.md) | [简体中文](README.zh-CN.md)

[![Build and Release](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml/badge.svg)](https://github.com/weiwangfds/waveform-viewer/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/weiwangfds/waveform-viewer)](https://github.com/weiwangfds/waveform-viewer/releases)
[![在线 Demo](https://img.shields.io/badge/在线_Demo-浏览器直接体验-33e67a)](https://waveform-viewer-website.vercel.app/zh/demo)

离线示波器波形查看器，基于 [NSH](https://nsh.dev)（TSX + Rust）构建，支持 macOS、Windows 和 Linux。可导入多通道 CSV 与主流示波器二进制导出，并在后台转换为带 M4 min/max 金字塔的磁盘存储 `.wfm` 文件，在原生桌面界面中流畅浏览超大波形。

**🌐 在线体验，无需安装**：直接打开 **[在线 Demo](https://waveform-viewer-website.vercel.app/zh/demo)**（真实 Web 版，WebAssembly 引擎在浏览器运行，内置常驻示例波形；Demo 上传限制 5 MB，数据 24 小时后自动删除），或访问[项目官网](https://waveform-viewer-website.vercel.app/zh)查看截图、下载与博客。

<p align="center">
  <img src="docs/screenshots/waveform-zoom-pan.gif" alt="波形查看器放大缩小与拖动演示" width="100%" />
</p>
<p align="center"><sub>七通道波形的滚轮深度缩放（纳秒级细节）、拖动平移与平滑缩回全览演示。</sub></p>

<p align="center">⭐ <b>如果这个项目帮到了你，请点一个 Star</b> —— 它免费、离线、MIT 开源，你的 Star 能让更多工程师看到它。</p>

## 界面截图

<img src="docs/screenshots/waveform.png" alt="七通道示波器波形界面" width="100%" />

## 适合谁

- **硬件 / 测试测量工程师**：查看示波器导出的长存储多通道波形，做辅助线量测、自动测量、FFT 和触发搜索，将结果写进调试报告。
- **嵌入式工程师**：离线分析 SPI / I2C / UART / GPIO 等时序波形，对比参考波形。
- **电子专业学生与实验室**：免费、跨平台，不需要 MATLAB 授权或自己写绘图脚本。
- **开源工具爱好者**：本地离线、MIT 开源，可自行构建或参与贡献。

## 与替代方案对比

| | Waveform Viewer | sigrok / PulseView | glscopeclient | Python 脚本（pandas + matplotlib） |
| --- | --- | --- | --- | --- |
| 上手 | 安装包即用，无依赖 | 安装后常需手动配 libsigrok 解码 | 需从源码构建（C++/GTK） | 自己维护一套环境 |
| 多 GB 大文件（80 GB CSV） | 流式转磁盘金字塔，缩放平移流畅 | 数据进内存，大文件卡顿 | 面向在线示波器，离线文件偏重 | 全部读进内存 |
| 示波器二进制导入 | 泰克/是德/力科/普源/鼎阳/罗德/横河，内容自动识别 | 取决于厂商协议支持 | 仅限支持的型号 | 每种格式自己写解析 |
| 测量 / FFT / THD / 报告导出 | 内置，支持 A/B 对比与批量导出 | 解码器 + 基础测量 | 支持型号内功能丰富 | 每项分析自己写 |
| 界面 | 原生桌面 UI，中英双语 | GTK 桌面 UI | GTK 桌面 UI | 每次重新搭的 Notebook |
| 开源协议 | MIT | GPL | GPL | — |

## 核心亮点

- **大文件依旧流畅**：CSV 与示波器二进制导出在 UI 线程之外流式解析并转换为 `.wfm`；查看器只查询当前可见时间窗口，不把整个波形文件加载进内存。
- **顺滑的缩放与拖动**：M4 min/max 金字塔分块、缓存列查询和手势期间的降采样预览渲染，让千万到亿级采样点的波形也能流畅交互（已用 40 亿采样点、约 80 GB 的 CSV 数据实测验证）。
- **示波器视觉习惯**：通道数按导入数据自动识别（最多 64 通道），采用泰克风格通道配色、主题感知对比度、清晰迹线宽度，并支持上下分轨布局与拖动调整。
- **完整分析工作流**：文件库管理、自动测量，以及按文件保存的辅助线与双向量测线。
- **默认英文、支持中英切换**：可随时切换 English / 简体中文，并记住上次选择的语言。

## 功能特性

- 异步上传 CSV/TSV/TXT 或主流示波器二进制导出，显示单文件解析构建进度，支持重试与失败恢复
- 支持原生文件选择器，并在不可用时回退到内置文件选择器
- 多通道分轨显示或合并叠加显示，通道数按导入数据自动识别（最多 64 通道），采用泰克风格配色顺序（黄、青、红、绿、橙、蓝、洋红），适配明暗主题并保持示波器风格迹线宽度
- 拖动通道调整顺序、拖动分隔线调整轨道高度、重命名通道、隐藏或合并通道
- 通道时移（skew）：在通道图例上右键（或点击时移徽标）可把该通道向左或向右移动指定时间（如 `5 ns`、`-1.5 us`，正值向右、负值向左）；时移仅在当前查看窗口生效（退出后清零），物理通道、数学通道与参考波形均可设置；数学通道会按各输入通道的时移重采样对齐，时移作用于波形绘制、悬停/中心读数、自动测量、FFT、直方图、辅助线吸附与报告导出
- 滚轮缩放、拖动平移、框选放大、重置视图，以及按通道自动设置电压范围
- 点击通道轨上方/下方的电压数字即可手动设定显示范围（回车或点击别处生效，Esc 取消，右键恢复自动）；手动范围缩放时保持不变、优先于自动量程，并按文件保存，合并的轨道同样可以设置，小信号不会再被拉伸占满整轨
- 轨道标签和实时读数带电压单位，按范围大小自动选择：1 V 以下默认显示 mV，1 V 起显示 V，极小信号显示 µV；输入框里的数字按该轨道单位解释，也可以直接带单位输入（`5V`、`200mV`）
- 可选的波形平滑显示开关（保形三次插值，经过全部原始采样点且不产生峰值过冲，仅影响绘制）并持久化
- 磁盘存储的 `.wfm` 格式，包含 M4 min/max 金字塔和可见窗口查询，适合超大波形文件
- 右键添加可命名的 X 时间线和 Y 电压线，任意两条同轴线之间均可显示双向量测箭头
- 可见区域自动测量：Vpp、Vmax、Vmin、Mean、RMS、AC RMS、Frequency、Duty、Period、上升/下降时间、正负脉冲宽度、Top/Base/Vamp、过冲/预冲与边沿计数
- 按可见通道离线计算 FFT 频谱：支持矩形、Hann、Hamming、Blackman-Harris、Flat-top 窗，可切换 Vpk / dB (1 Vpk) / PSD 刻度，显示候选峰、带内有效值、质量提示、峰值频率/幅度与 THD
- 对比与报告面板：两通道时域指标并排对比，给出 B−A 与相对变化，支持导出 JSON / CSV / PNG
- 按住 Shift 连选，按 Ctrl/Cmd+A 跨页全选当前筛选结果。可批量移动、删除或导出 ZIP。桌面版中只有缓存的波形会放在压缩包的 `.waveforms/` 目录下。
- 未勾选文件时，可用「批量导出」将整个文件库的全记录指标导出为 JSON 和 CSV。
- 多数学通道 M / M2：支持 A+B、A−B、A×B、A÷B、−A、|A|、A² 与 A−REF 运算，结果可用于波形分轨、辅助线量测、自动测量、FFT、事件触发和直方图
- 参考波形叠加：可从波形库选择参考文件与通道，按时间轴对齐显示并参与差值运算
- 离线示波器风格事件触发搜索（全波形扫描）：支持电平、跳变、脉宽、毛刺、欠幅、丢失、窗口和压摆率条件，多通道 AND/OR 组合，点击触发点跳转到对应位置并显示虚线标记，同时提供按通道幅度直方图（当前视窗或全局）
- 自动测量、FFT 频谱、对比与报告、事件触发、直方图与数学通道面板支持拖动、调整大小，并可在独立窗口中查看
- 文件库管理：重命名、删除、上传时间、标签与备注，本地持久化保存
- 文件夹管理：用文件夹整理波形，目录数据保存在 SQLite（`.waveforms/library.sqlite3`）；支持新建、重命名、嵌套与删除文件夹，在目录树里拖动文件或整个文件夹完成移动，上传直接进入当前选中的文件夹，也可以从系统文件管理器把波形文件直接拖进窗口（桌面版与网页版）；未整理的文件归入默认文件夹，现有文件库自动兼容迁移
- 使用 NSH 官方 `nsh/i18n` 与 `locales/` 实现中英文界面；默认英文，并保留上次选择的语言
- 浅色 / 深色 / 跟随系统外观，通道配置与显示设置本地持久化

## 辅助线与量测

1. 右键绘图区，添加 X（时间）或 Y（电压）辅助线。拖动线或标签调整位置，右键线可改名或输入时间，如 `2.5 ns`，省略单位时按 µs 处理。Y 线也能输入精确电压，如 `250 mV`，省略单位时使用该轨道的单位。
2. X 线采用磁性吸附：只有当交点（Y 线与波形的交点，按原始采样线性插值）或采样点位于指针约 22px 范围内才吸附，其余位置自由放置、可停在任何位置。按住 Alt（Mac 上为 Option）只吸附采样点。
3. 双击框外的辅助线，点击另一条同轴线即可量测，点击空白处则新建第二条线。交叉处优先选择同轴线，预览显示目标名称和 Δt 或 ΔV。按 Esc、右键或再次点击起点可取消。右键「添加量测线」和「辅助线与量测」面板仍可使用。
4. 默认右减左、高减低。右键双向箭头可固定相减顺序或反向，线的位置互换后会保留正负号。拖动箭头或读数可单独调整其位置。
5. 颜色自动分配：每条量测从六色盘取一个专属色相，它的两条辅助线与双向箭头同色，一眼可辨成组关系；未参与量测的辅助线保持轴色（时间青色、电压橙色）。两者都可以手动修改：打开辅助线编辑器（或量测行的色点）从八个色板中选色，选「自动」恢复自动分配；手动选色在深浅主题下各自使用合适的变体。
6. 右键「辅助线与量测」可管理所有线。缩放、平移和重置视图会保留数据坐标，删除一条辅助线只会一并删除引用它的量测线。
7. 点击「辅助线与量测」里的名称即可跳转：X 线跳到以它为中心的合适视窗（全幅的 10%），量测线会缩放到同时容纳它的两条线，Y 线则在原位高亮提示。
8. **框选固定量测**（`F`）：量测完成后，框住双向箭头的两端或独立辅助线的标签，松开即可锁定。辅助线和读数只显示在框内，不参与框外的吸附和配对。跨框的量测保留原有端点，与框内量测共用的辅助线会建立独立副本。
9. 双击框内可拖动辅助线、量测箭头或四角，按 `Esc` 或点击框外完成编辑。右键可重命名、隐藏边框、隐藏量测、解除固定或删除整组。点击「辅助线与量测」面板中的区域名称可跳转，隐藏的量测也可从面板恢复。
10. 在「自动测量」顶部切换当前视图、整段波形或已有的 Δt 区间。也可右键 Δt 箭头选择「自动量测此区间」。列表里的固定区间带区域名。缩放或移动视图不会改变已选的时间线，移动端点会重新计算。区间包含两端的采样点。
11. 面板中的 `1/|Δt|` 是时间差的倒数。两条线相隔一个周期时，它就是信号频率。自动测出的 Freq 和 Duty 使用区间内的完整周期，缺少周期时显示 `—`。
12. 普通模式下，`Cmd/Ctrl + Z` 和 `Cmd/Ctrl + Shift + Z` 可撤销、重做最近 40 步量测操作。拖动期间按 `Esc` 可取消。标注模式使用独立的历史记录。

![跨越中间辅助线的时间量测与电压量测](docs/sop/guides.jpg)

## 精细量测与复核

- 右键 Δt 箭头选「保持间距联动」，或在辅助线面板点 ⇆。拖动任一端点可平移整组。共用线会先复制，固定框内需先双击进入编辑。拖动箭头仍只改变排版。
- 自动测量选中一对时间线后，会列出各通道两端电压及差值。点击某行高亮该通道的两个取值点。「阈值」设置参考电平及迟滞，「逐次统计」可点击最小值和最大值定位异常。「全量计算」用于复核长记录。
- 底部时间概览条支持点击和拖动。紫色区间代表固定框，绿色刻度代表书签。事件搜索逐点扫描，按 500 条分页。
- 「对比与报告」默认跟随自动量测，支持首个同向边沿的延时、滞后角对照，以及保存和恢复本机分析现场。「PNG」导出统计表，「波形图 PNG」导出含标注的当前视图。详见[量测定义与限制](docs/measurements.md)。

## 波形标注

按 `A` 或点击画笔图标。点击放置文字或电压书签，拖动绘制箭头、直线、矩形、椭圆或自由笔迹。双击图形轮廓可添加说明、修改颜色、字号和线宽。关闭工具栏后标注继续显示，拖动操作回到波形与量测线。

书签记录点击时刻的插值电压，拖动圆点重新取值，拖动文字只调整显示位置。标注按文件路径在本机保存，可从列表跳转、隐藏、锁定或删除。详见[标注与量测交互说明](docs/waveform-annotations.md)。

## 实现方式

- **原生解析与存储**（`ext/waveform-viewer-native`）：Rust 自动识别导入格式，将校准后的采样流式写入 `.wfm` 中间文件，包含文件头、有界分块存储和每通道 M4 min/max 金字塔层。
- **可见窗口查询**：TSX 查看器按当前时间范围和轨道宽度向 Rust 查询聚合后的 min/max 列，即使面对多 GB 级波形也能控制内存占用。
- **Canvas 渲染**（`src/ScopeChart.tsx`、`src/scope/`）：缓存分块、手势期间的自适应预览、通道轨道与坐标轴、辅助线和量测图层均通过 Canvas 绘制，保证缩放和拖动流畅。
- **本地持久化**：通道名称、布局设置、辅助线与量测、文件库元数据与语言偏好均保存在本地。

## 下载

从 [GitHub Releases](https://github.com/weiwangfds/waveform-viewer/releases) 获取最新构建包：

- **Windows**：`.zip`（使用 Inno Setup 构建时附带 `-setup.exe` 安装包）
- **Linux**：`.tar.gz`

**格式自动识别**：导入时按文件内容（魔数、块结构、文本布局）自动判断格式，不依赖扩展名，因此改名或无扩展名的导出也能导入；文件选择器不再限制扩展名。**支持的导入格式**：

| 厂商 / 格式 | 文件 | 说明 |
| --- | --- | --- |
| 文本波形 | `.csv`、`.tsv`、`.txt` | 自动识别逗号/分号/Tab/空白分隔符、UTF-8/UTF-16 BOM、数据前元数据、单位、`Start/Increment` 计数器、`Record Length` 侧边列布局，以及分号分隔导出中的欧洲小数逗号。首列为时间，其余列为通道（最多 64 通道）。 |
| Tektronix | `.isf`、`.wfm` | ISF 二进制头（`BYT_NR`/`NR_PT`/`YMULT`/`YOFF`/`YZERO`，支持包络）；WFM#001/#002/#003 大小端及旧版 LLWFM。FastFrame 导入首帧。 |
| Keysight / Agilent | `.bin` | AG01 / AG03 / AG10 容器，float32 模拟通道；Peak Detect 的 max/min 缓冲区取平均。通道时间轴不一致的分段/历史捕获会明确报错。 |
| Teledyne LeCroy | `.trc`、`.000` | LECROY_1_0 与 LECROY_2_3，8/16 位采样，大小端，支持 SCPI 块前缀。 |
| Rigol | `.wfm`、`.bin` | DS1000Z、DS1000E/D、DS2000、DS4000 `.wfm`；DHO800/DHO1000 专有 `.wfm` 与官方 `.bin`；MSO5000 / MSO7000 / MSO8000 `.bin`。暂不支持 DS6000/DS1000B/C 与 DS2000 交织捕获。 |
| Siglent | `.bin` | 官方文档 Binary Format V0.1–V6.0，包含 V4.0 8/16 位与 zoom 记录；旧 SDS1000X/SDS2000X 平台格式会明确拒绝。 |
| Rohde & Schwarz | `.bin` + `.Wfm.bin` | RTP/RTO/RTM XML 元数据与配对二进制数据；支持 int8/int16/float32/XY，单次采集。历史/多采集导出会明确拒绝。 |
| Yokogawa | `.wfm`、`.hdr` + `.wvf` | 单文件 ASCII 头 `.wfm`（32 位浮点）与 DL/WE `.hdr` + `.wvf` TRACE/BLOCK 配对（有/无符号整数或浮点采样）。 |
| HDF5 | `.h5`、`.hdf5` | Keysight InfiniiVision（`ChannelN/data` + `horizontal_interval`/`vertical_gain`/`vertical_offset`）、Keysight Infiniium（`Waveforms/Channel N/Channel NData` + `XInc`/`XOrg`/`YInc`/`YOrg`）以及通用布局（`time` 数据集 + 通道数据集）；支持分块及 gzip/shuffle 压缩数据集。逻辑/直方图通道与多采样率捕获会跳过或明确拒绝。 |

暂不支持 `.xlsx`、`.mat`、`.psdata` 及交互式列映射界面。详细规则、合成样例与验证说明见 [docs/measurements.md](docs/measurements.md)。如导入失败，欢迎通过 [格式反馈 Issue](https://github.com/weiwangfds/waveform-viewer/issues/new/choose) 提供示波器型号与脱敏后的文件头/前几行。

格式依据：[Tektronix 官方 `tm_data_types`](https://github.com/tektronix/tm_data_types) 与官方 WFM 参考手册（`077-0220-11`）；[Keysight BIN 格式官方说明](https://helpfiles.keysight.com/csg/d9300a/Help/Infiniium-UG/Content/Topics/Files/BIN_File_Format.htm)、[wavebin](https://github.com/sam210723/wavebin) 与 [RigolWFM](https://github.com/scottprahl/RigolWFM)；[Siglent 二进制波形格式应用笔记](https://www.int.siglent.com/u_file/download/25_10_21/How%20to%20Extract%20Data%20from%20the%20Binary%20File(EN03B).pdf)；以及 [RigolWFM](https://github.com/scottprahl/RigolWFM) / [sigrok](https://sigrok.org/wiki/Input_output_formats) 中的格式描述。

## Web 版本部署（Docker）

提供浏览器版本：前端使用 NSH web（`AppWeb.tsx`），后端使用 Rust/Axum（`server/`），复用同一套 `.wfm` 波形引擎。该 Web 构建的托管实例运行在 [waveform-viewer-website.vercel.app/zh/demo](https://waveform-viewer-website.vercel.app/zh/demo)——Demo 实例上传限制 5 MB，数据 24 小时后自动删除。

```sh
# 本地构建镜像
docker build -t waveform-viewer-web .
docker run --rm -p 8080:8080 -v waveform-data:/data waveform-viewer-web

# 或使用 Compose
docker compose up --build
```

本地 Docker Hub 较慢时，可通过构建参数指定镜像源：

```sh
docker build \
  --build-arg RUST_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/rust:1.98-bookworm \
  --build-arg DEBIAN_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/debian:bookworm-slim \
  --build-arg APT_MIRROR=mirrors.huaweicloud.com \
  --build-arg CARGO_MIRROR=sparse+https://rsproxy.cn/index/ \
  -t waveform-viewer-web .
```

GitHub Actions 中始终使用官方 `rust:1.98-bookworm` 和 `debian:bookworm-slim` 镜像进行完整构建。

**共享范围**　所有能访问该服务的人都可以下载、移动、重命名和删除共享文件。数据目录中请只存放可共享的波形。标注、辅助线、标签和备注保存在当前浏览器的配置文件中，分享波形链接不会传递这些内容。同一浏览器的多个标签页发生冲突时，后保存的一方可以载入最新版本或明确选择覆盖。清除站点数据会清除本地修改。

浏览器访问 `http://localhost:8080`，上传 CSV 或受支持的示波器捕获后可使用波形查看、自动测量、FFT、事件触发搜索、直方图、数学通道和参考波形等功能。数据和缓存保存在 `/data` 卷中。打开某个波形时页面地址会带上文件名（`/?file=capture.h5`），复制该链接即可直接分享并打开对应波形；浏览器前进/后退会在文件库与已打开的波形之间切换。

上传采用浏览器分片、断点续传，并分别显示上传进度与解析进度。后端配置在 `config/web.toml`（或用 `WAVEFORM_CONFIG` 指定）：`WAVEFORM_DATA_DIR`、`WAVEFORM_UPLOAD_DIR`、`WAVEFORM_CHUNK_SIZE`、`WAVEFORM_MAX_UPLOAD_BYTES`、`WAVEFORM_MAX_CONCURRENT_UPLOADS`、`WAVEFORM_MAX_CONCURRENT_CONVERSIONS`、`WAVEFORM_MAX_CONCURRENT_QUERIES`。默认限制并发分片写入、解析转换和查询任务，避免多用户同时上传/缩放拖垮后端；`max_upload_bytes = 0` 表示不限制大小。设置 `WAVEFORM_DESKTOP_URL`（或 `config/web.toml` 的 `[desktop] download_url`）为公开的下载页地址后，Web 首页会显示「下载桌面端」按钮；未设置时不显示。

**Build Web Docker Image** 工作流（`.github/workflows/web-docker.yml`）在推送到 `main`、手动触发或由发版工作流调用时构建镜像，推送到 `ghcr.io/<owner>/waveform-viewer-web`，并上传压缩镜像包 `waveform-viewer-web-image.tar.gz` 作为 Actions artifact。`main` 推送会更新 `latest` 和提交 SHA 标签；发版时会额外推送版本标签（如 `v1.1.0`），稳定版同时更新 `latest`。下载后加载：

```sh
docker load -i waveform-viewer-web-image.tar.gz
```

也可以在本地构建静态前端并由后端服务：

```sh
rustup target add wasm32-unknown-unknown
nsh package --target web AppWeb.tsx --out dist-web
cargo run --release --manifest-path server/Cargo.toml
# 环境变量：WEB_DIST_DIR=dist-web/waveform-viewer WAVEFORM_DATA_DIR=./data WAVEFORM_BIND=0.0.0.0:8080
```

## 开发

需要安装 [NSH](https://nsh.dev/docs/installation) 和 Rust 工具链（应用在 `ext/waveform-viewer-native` 中自带 Rust crate）。平台打包还需要参考 NSH 文档安装对应宿主工具。

```sh
nsh run          # 在当前桌面运行，支持热重载
nsh check        # 检查 TSX 与 Rust crate 类型
nsh test         # 运行应用测试与 Rust 测试
nsh package --target macos    # 或 linux / windows
```

Linux 的 GTK/WebKit 开发包和 Windows 构建工具请参考 [NSH 安装与打包文档](https://nsh.dev/docs/installation)。

### 项目结构

```text
App.tsx                         桌面端应用入口
AppWeb.tsx                      NSH web 应用入口
src/                            TSX 模块（查看器、文件库、渲染、辅助线、web/native 后端适配）
server/                         Rust/Axum web HTTP 后端
Dockerfile                      多阶段 web 镜像（NSH 静态前端 + Rust 后端）
docker-compose.yml              本地 web 容器编排
locales/                        中英文翻译（rust-i18n 格式）
ext/waveform-viewer-native/     Rust 原生模块（CSV/二进制格式解析、.wfm 读取、金字塔查询）
docs/screenshots/               README 截图与缩放/拖动演示 GIF
nsh.json                        应用元数据与依赖
.github/workflows/release.yml   跨平台桌面端、Docker 镜像构建与 GitHub Release 发布工作流
.github/workflows/web-docker.yml 可复用的 web Docker 镜像构建与压缩包产物工作流
```

## 发布

推送类似 `v1.0.0` 的 tag（或带 tag 手动运行 **Build and Release** workflow）会自动完成整套发布流程：

- 在 Linux 和 Windows 上构建桌面端安装包；
- 构建 web Docker 镜像，推送到 `ghcr.io/<owner>/waveform-viewer-web`，标签包括版本 tag（如 `v1.0.0`）和提交 SHA，稳定版同时更新 `latest`（预发布版本不更新 `latest`）；
- 创建 GitHub Release，附带所有桌面端安装包、Docker 压缩镜像包 `waveform-viewer-web-image.tar.gz` 及其 `.sha256` 校验文件。

手动运行该 workflow 时 `tag` 留空，只会构建并上传 Linux/Windows 桌面端安装包 artifact，不会构建 Docker 镜像或创建 Release。

```sh
git tag v1.0.0
git push origin v1.0.0
```

## 反馈与贡献

- 遇到 Bug 或有功能建议，欢迎通过 [Issues](https://github.com/weiwangfds/waveform-viewer/issues/new/choose) 反馈；
- 如果有无法导入的示波器导出，请使用「CSV 格式兼容」模板，附上示波器型号以及脱敏后的文件头/前几行（二进制格式请注明格式名称）；
- 欢迎提交 PR 或 Star 支持项目。

## 许可证

[MIT](LICENSE)
