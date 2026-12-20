# 测量定义、导入规则与可复核样例

本文档描述 Waveform Viewer 当前版本中导入、时域测量、频谱与导出的实际行为。阈值是工程选择，不能替代仪器精度、带宽、探头与不确定度评估。

## 1. 导入与单位

### 1.1 支持的波形格式

导入格式按文件内容自动识别（魔数/块结构/文本布局），不依赖扩展名；文件选择器允许选择任意文件，无法识别时返回明确的格式错误。配对格式（Rohde & Schwarz 的 `.bin` + `.Wfm.bin`、Yokogawa 的 `.hdr` + `.wvf`）仍依赖约定的配对文件名定位同目录数据。

- **文本波形**：`.csv`、`.tsv`、`.txt`。UTF-8、UTF-8 BOM、UTF-16 LE/BE（带 BOM，最大 128 MiB）可解析；GB18030 文件中的 ASCII 数字与分隔符同样可读。分号分隔的欧洲导出支持小数逗号（如 `1,234E-3`）。
- **Tektronix**：`.isf`（ISF 二进制，长/短字段名，8/16/32/64 位整数、ENV 包络取 min/max 平均）；`.wfm`（WFM#001/#002/#003 大/小端与旧版 `LLWFM`，YT 单通道；FastFrame 导入首帧）。
- **Keysight / Agilent**：`.bin`（AG01/AG03/AG10；float32 模拟记录；Peak Detect 的 max/min 两缓冲区取平均；分段/历史捕获在时间轴不一致时明确报错）。
- **Teledyne LeCroy**：`.trc` / `.000`（LECROY_1_0 与 LECROY_2_3，8/16 位采样，大小端，自动跳过 SCPI 传输前缀并定位 `WAVEDESC`）。
- **Rigol**：`.wfm`（DS1000Z、DS1000E/D、DS2000、DS4000；DHO800/DHO1000 专有块压缩格式）与 `.bin`（DHO800/DHO1000 RG03、MSO5000/7000/8000 RG01，float32）。DS6000/DS1000B/C 及 DS2000 交织捕获暂不支持。
- **Siglent**：`.bin`（Binary Format V0.1、V0.2、V1.0–V6.0，含 V4.0 8/16 位与 zoom 记录；旧 SDS1000X/SDS2000X 平台格式明确拒绝）。
- **Rohde & Schwarz**：`.bin` XML 元数据 + 同名 `.Wfm.bin` 数据（RTP/RTO/RTM；int8/int16/float32/XYDOUBLEFLOAT；单次采集；多采集/历史导出明确拒绝）。元数据文件与配对数据文件需位于同一目录。
- **Yokogawa**：单文件 ASCII 头 `.wfm`（32 位浮点数据位于文件尾）；`.hdr` + `.wvf` 配对（DL/WE TRACE/BLOCK 布局，有/无符号整数或浮点采样，解析首组首块）。
- **暂不支持**：`.xlsx`、`.mat`、`.psdata`、HDF5、交互式列映射对话框。FastFrame/序列采集的多个分段、Siglent 数学/数字通道、Keysight/R&S 历史分段等仅保留明确支持的主记录，或在无法保持单一公共时间轴时直接报错，不静默拼接。

二进制格式的通道统一输出为内部伏特值；时间轴仍以第一条有效采样为 0（文件中的负起始时间被平移掉），采样单位换算为微秒后写入 `.wfm`。所有解析器都通过同一个分块写入器生成 `.wfm` 与 M4 min/max 金字塔，不把整份二进制文件读入内存。

### 1.2 文本 CSV/TSV/TXT 规则

- 分隔符自动检测：按出现行数优先选择逗号、分号、Tab；三种都不存在时按空白字符分隔。
- 前 500 行用于识别表头、元数据与数据首行：取「连续 4 行数值列位置一致」且数值列最多、出现最早的位置作为数据起点；没有连续 4 行时取首条非元数据数值行。
- 单位解析：时间列支持 `s`、`ms`、`µs`/`us`、`ns`、`ps`；电压列支持 `V`、`mV`、`µV`/`uV`、`kV`。单位可来自表头（`time_us,ch1_mV`）、独立单位行（`(s),(mV),(V)`）或 `Horizontal Units` / `Vertical Units` 元数据行。所有数据统一换算为秒（再转为微秒存储）与伏特，未标注时默认 `s` 与 `V`。
- 时间轴以第一条有效数据行为 0，内部单位为微秒；不保留文件中的负起始时间。
- 支持的元数据与布局：
  - `Sample Interval`：单电压列文件可用它重建时间轴（`t = index × interval`）；多列文件仍以时间列为准。
  - `Start / Increment` 计数器布局（`Second,Volt,start,increment`）：`t = start + counter × increment`。
  - `Record Length` 侧边元数据布局：数据位于第 4、5 列（0 基索引 3、4）。
  - `Model`、`Record Length`、`Scale`、`Offset`、`Atten`、`Trigger` 等元数据行会被跳过。
- 拒绝导入：首列或前三列出现 `fft` / `spectrum` 标记；时间列或通道表头含 `freq`、`频率`、`Hz`（视为频谱导出）。
- 容错：数据区内无法解析的字段记为无效（`invalid` 计数），该采样保留为 `NaN`，测量与频谱计算跳过非有限值；不静默排序、补点或重采样。时间非单调或存在缺点的文件不会被拒绝，分析时按采样间隔估计值（前两行时间差）处理，请自行核对原始波形。

### 1.3 格式依据与验证

- Tektronix：[官方 `tm_data_types`](https://github.com/tektronix/tm_data_types)（Apache-2.0）与官方 WFM 参考手册（`077-0220-11`）、ISF FAQ；官方示例 `AM_1Mhz.wfm` 已用于解析验证。
- Keysight/Agilent：Keysight 官方 BIN 文件格式文档；[wavebin](https://github.com/sam210723/wavebin) 与 [RigolWFM](https://github.com/scottprahl/RigolWFM) 的 AGxx 规范及实测样本。
- LeCroy：RigolWFM 中依据 LeCroy 2.3 WAVEDESC 模板整理的字段定义；真实 `lecroy_4.trc` / `trace1.000` 已用于验证。
- Rigol：RigolWFM 的 KSY 定义与官方 DHO/MSO 手册；真实 DS1054Z、DS1102E、MSO5000 样本已用于验证。
- Siglent：Siglent 官方应用笔记《How to Extract Data from the Binary File of SIGLENT Oscilloscope》及 RigolWFM 各版本定义。
- R&S：RigolWFM RTP XML/`Wfm.bin` 规范；Yokogawa：RigolWFM 单文件 `.wfm` 与 DL/WE `.hdr`/`.wvf` 规范。
- 所有格式均在 Rust `wave::formats` 中实现并有合成样本测试（见 `ext/waveform-viewer-native/src/wave/tests.rs`）。

## 2. 时域自动测量

测量窗口为当前可见时间范围；通道数为 CSV 的数值列数（最多 64），加上数学通道与参考波形。

- 基本统计：最小值、最大值、峰峰值 `Vpp = max − min`、平均值、总有效值 `RMS = sqrt(mean(x²))`、交流有效值 `AC RMS = sqrt(mean((x − mean)²))`。
- 高/低电平：在最小–最大值之间划分 256 个直方图桶，上限半区与下限半区的众数桶取桶内均值，分别作为 `Top` 与 `Base`；`Vamp = Top − Base`。过冲 `(max − Top) / Vamp × 100%`，预冲 `(Base − min) / Vamp × 100%`。
- 信号判定：`Vamp` 必须大于 0 且不小于最小量化步长的 4 倍，否则只报告基本统计，周期/边沿类字段留空（显示 `—`）。
- 边沿：以 `(Top + Base) / 2` 为阈值，对相邻采样线性插值得到上升/下降穿越时刻。
- 周期与频率：相邻上升沿间隔经「空闲间隔剔除」后取平均（间隔大于前后各 4 个间隔中位数最大值的 4 倍时视为空闲段）；`Frequency = 1e6 / Period(µs)`。至少需要两个上升沿。
- 占空比与脉宽：正脉宽为上升沿到下降沿的平均间隔，负脉宽为下降沿到上升沿的平均间隔；有周期时 `Duty = 正脉宽 / 周期 × 100%`（限制在 0–100%），否则退回阈值以上采样比例。
- 上升/下降时间：围绕每个 50% 穿越向前/向后搜索 10% 与 90% 穿越并线性插值，取平均；只在阈值附近找到有效交叉时计入。
- 边沿计数：上升沿数与下降沿数。
- 数学通道（`A+B`、`A−B`、`A×B`、`A÷B`、`−A`、`|A|`、`A²`、`A−REF`）与参考波形通道同样适用以上测量。

## 3. FFT 频谱

- 频谱基于当前可见范围，去除均值后加窗。
- 窗函数：矩形、Hann、Hamming、Blackman-Harris、Flat-top。
- FFT 长度：不超过 `min(选区内采样数, 65536)` 的最大 2 的幂；选区内样本数超过该长度时，最多取 16 个等间隔分段，各段功率取平均后开方。
- 幅度：单边峰值幅度 `Vpk`。内部频点 `2|X|/Σw`，直流与奈奎斯特频点 `|X|/Σw`。界面提供三种刻度：
  - `Vpk`：线性峰值幅度，单位 Vpk。
  - `dB re 1 Vpk`：`20·log10(max(Vpk, 1e-10))`，下限 −200 dB。
  - `PSD`：单边功率谱密度 `V²/Hz`。由幅度与 `psd_factor` 计算：内部频点 `PSD = Vpk² × psd_factor`，直流/奈奎斯特 `× 2`，其中 `psd_factor = (Σw)² / (2·Fs·Σw²)`。
- 带内有效值：对 `[下限, 上限]`（闭区间，需满足 `0 ≤ 下限 < 上限 ≤ 奈奎斯特频率`）内所有频点求和 `sqrt(Σ PSD·Δf)`，其中 `Δf = Fs/N` 为返回的频点间隔。
- 主峰：跳过直流后在幅度谱上取最大值；频率用相邻三点抛物线插值，幅度取该频点 `Vpk`。主峰为直流附近 3 个频点内或高于 0.4N 时给出提示；主峰之外无候选峰时留空。
- 候选峰：所有局部极大值（含奈奎斯特端点，若高于前一点）中幅度大于 `max(1e-12, 1% × 最大非直流幅度)` 者，按幅度降序取前 5，界面显示前 3。
- THD：取主峰频点 2–5 次谐波整数倍附近 ±2 个频点内的最大幅度，合成平方和除以主峰幅度再开方，乘以 100%；无谐波时显示 0%。
- 告警位（`warning_mask`）：
  - `1` 主峰靠近直流（峰值频点索引 < 3）
  - `2` 主峰靠近奈奎斯特（峰值频点索引 > 0.4N）
  - `4` 重复极值：最大值或最小值占比超过 5%（可能削顶或存在方波平台）
  - `8` 选区内少于 16 个采样点

## 4. 对比与导出

- 「对比与报告」面板独立测量两个通道的 20 项时域指标，给出 `B − A` 与相对变化 `(B − A) / A × 100%`（A 接近 0 或测量不可用时留空）。
- 通道切换：点击 A/B 通道按钮立即更新表头与指标；若所选通道与另一侧相同则自动交换 A/B，也可用「交换 A / B」按钮；切换期间保留上一组数据并显示「正在更新…」，此时导出按钮禁用，数据到达后 JSON/CSV/PNG 使用当前 A/B 选择。
- 导出目录：桌面端保存到存储目录下的 `exports/<源文件名>_<时间戳>/`。
  - `metrics.json`：生成时间、源文件名、选区起止（µs）、采样步长与采样率、通道标签/名称、各指标原始数值、差值与相对变化、指标单位列表。
  - `metrics.csv`：UTF-8 BOM；列为 `Metric,Unit,A,B,B-A,RelativePct`，数值保持原始精度。
  - `report.png`：白底报告页，包含源、选区、采样率、生成时间与 A/B/差值指标表（需要平台的离屏画布；不可用的环境会提示导出失败）。
- Web 端通过页面 host 的下载通道触发浏览器下载，不再写入本地目录。
- 未包含源文件哈希与完整分析参数快照；分享前请检查文件名与测量数据。

### 批量导出

- 波形库的「批量导出」对当前库中所有可用文件（跳过仍在构建的项）执行全记录、全物理通道的 20 项时域指标统计，导出位置为 `exports/batch_<时间戳>/`（桌面端）。
- 输出文件：
  - `batch-metrics.json`：生成时间、文件列表（名称、行数、通道数、采样率、时间范围 µs、各通道指标数值）、失败列表及错误信息。
  - `batch-metrics.csv`：UTF-8 BOM；列为 `File,Channel` + 20 项指标名；每个通道一行。
- 单个文件解析或测量失败不会中断整批任务，错误记录在 JSON 的 `failed` 字段中；全部失败时面板/通知给出错误提示。
- 批量导出直接使用原始数据计算指标，不包含任何滤波处理。
- Web 端批量导出通过浏览器下载 `waveform-batch-<时间戳>.json` 与 `.csv`。

## 5. 可复核样例 `example/demo.csv`

合成数据：2000 点，采样间隔 10 µs（`Fs = 100 kSa/s`），时长 20 ms，基波 1000 Hz（整段记录 20 个周期，`Δf = 50 Hz`，基波位于第 20 个频点）。

- CH1：`0.5 + 0.9·sin(2π·1000·t) + 0.09·sin(2π·3000·t + 0.5)`
- CH2：`0.45·sin(2π·1000·t + 0.5) + 0.03·sin(2π·3000·t + 1.0)`

期望结果（容差见 `ext/waveform-viewer-native/src/wave/tests.rs` 的 `demo_fixture_matches_documented_values`）：

| 项目 | CH1 | CH2 |
| --- | --- | --- |
| 峰峰值 Vpp | 1.6889 V | 0.8550 V |
| 平均值 | 0.5000 V | 0.0000 V |
| 总有效值 RMS | 0.8118 V | 0.3189 V |
| 交流有效值 AC RMS | 0.6396 V | 0.3189 V |
| 频率 | 1000.0 Hz | 1000.0 Hz |
| 占空比 | 50.01% | 50.01% |
| 上升 / 下降时间 | 242.8 / 243.0 µs | 258.0 / 257.9 µs |

- 频谱面板使用 2 的幂截断（2000 → 1024 点，`Δf = 97.656 Hz`），Hann 窗下主峰约 995.2 Hz / 0.867 Vpk，THD 约 9.86%。
- 操作步骤：打开 `example/demo.csv`，打开「自动测量」核对 Vpp/频率/占空比；打开「FFT 频谱」核对峰值约 1 kHz 与 THD；在「对比与报告」选择 A=CH0、B=CH1 查看差值与导出。

## 6. 参考

- ScopeLab（MIT）：`records.py`、`analysis_core.py` 的讲解与阈值设计。
- Hantek oscilloscope 的 `h6022-dsp`（Apache-2.0）：本项目 Rust 侧频谱与自动测量基线。
- `docs/measurements.md` 随实现更新；如发现文档与测试不一致，以 `cargo test` 覆盖的行为为准并提 issue/PR。
