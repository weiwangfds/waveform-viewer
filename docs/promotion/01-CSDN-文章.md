# CSDN 发布草稿

> 发布入口：https://mp.csdn.net/mp_blog/creation/editor
> 配图文件：`docs/screenshots/waveform.png`、`docs/screenshots/waveform-zoom-pan.gif`（上传前建议把 GIF 压到 3 MB 内，或截取 2–3 张静态图）
> 发布时：勾选「原创」，分类选「硬件开发 / 嵌入式 / 软件工程」相关专栏，标签最多选 5 个。

---

## 标题（三选一，推荐 ①）

1. 示波器导出的 CSV 太大 Excel 打不开？分享一个免费开源的波形查看器（支持 FFT / 触发搜索 / 自动测量）
2. 40 亿采样点也不卡：开源示波器波形查看器 Waveform Viewer，Windows/macOS/Linux 可用
3. 替代 SPICE Explorer：免费开源的示波器 CSV 波形查看器，支持大文件、FFT、自动测量与标注

## 摘要（≤120 字，供列表展示）

示波器导出的多通道 CSV 动辄几十 MB 到几 GB，Excel 超过 100 万行就打不开，Python 画图缩放又卡。本文分享一个用 Rust 写的开源离线波形查看器 Waveform Viewer，40 亿采样点也能流畅缩放，内置自动测量、FFT、触发搜索、数学通道和草图标注。

## 标签

`示波器` `波形查看器` `CSV` `Rust` `硬件工程师`

## 正文（Markdown）

做硬件调试的同学应该都遇到过这样的场景：示波器上抓到了一段长存储波形，想导出来仔细分析，结果导出的 CSV 少则几十 MB，多则几个 GB。用 Excel 打开，超过 104 万行直接截断或者卡死；用 Python + Matplotlib 画图，拖一下缩放要等半天；网上的 SPICE Explorer 教程是 2007 年的版本，还要破解、还要手动给文件加 `#format table`。

最近我用 **NSH（TSX + Rust）** 写了一个开源桌面工具 **Waveform Viewer**，专门解决"示波器 CSV 在电脑上怎么看、怎么量、怎么标"的问题，已经发布 v1.2.0，支持 Windows / macOS / Linux，也可以 Docker 部署 Web 版，MIT 协议开源。

项目地址（求个 Star 和反馈）：
**https://github.com/weiwangfds/waveform-viewer**

先看效果：

![七通道示波器波形界面](https://i-blog.csdnimg.cn/direct/fbcb705f67de4c19a22c30248f4d57c5.png#pic_center)

> 七通道 CSV 导入后的界面：示波器风格配色、分轨显示、每通道独立坐标与自动量程。

![波形查看器缩放与拖动演示](https://i-blog.csdnimg.cn/direct/9d788ba668f84352a6bbb33506d6ac2c.gif#pic_center)

> 滚轮深度缩放到纳秒级细节、拖动平移、缩回全览。

## 它都能做什么

### 1. 大文件不卡：只查当前可见窗口

- CSV 在后台由 Rust 流式解析，转换成磁盘存储的 `.wfm` 文件，带每通道 **M4 min/max 金字塔**；
- 查看时只向 Rust 查询当前时间窗口的聚合列，不把整个波形读进内存；
- 实测 **40 亿采样点（约 80 GB CSV）** 的数据依然可以流畅缩放和拖动。

### 2. 像示波器一样的浏览体验

- 通道数按 CSV 列数自动识别（首列时间，其余每列一个通道，最多 64 通道）；
- 泰克风格配色（黄、青、红、绿、橙、蓝、洋红），明暗主题自适应；
- 拖动调整通道顺序、拖动分隔线调整轨道高度、重命名、隐藏、合并叠加显示；
- 滚轮缩放、拖动平移、框选放大、重置视图，支持按通道自动量程（AUTO）。

### 3. 测量与分析

- **游标测量**：X 时间 / Y 电压光标，实时显示 Δt、ΔV 和频率；
- **可见区域自动测量**：Vpp、Vmax、Vmin、Mean、RMS、AC RMS、Frequency、Duty、Period、上升/下降时间、正负脉宽、Top/Base/Vamp、过冲/预冲、边沿计数；
- **离线 FFT 频谱**：矩形、Hann、Hamming、Blackman-Harris、Flat-top 窗，dBV 曲线、峰值频率/幅度和 THD；
- **事件触发搜索**：电平、跳变、脉宽、毛刺、欠幅、丢失、窗口、压摆率条件，多通道 AND/OR 组合，点击触发点直接跳转并显示虚线标记；
- **幅度直方图**：当前视窗或全局；
- **数学通道 M / M2**：A+B、A−B、A×B、A÷B、−A、|A|、A²、A−REF；
- **参考波形叠加**：从波形库选参考文件和通道，按时间轴对齐，可参与差值运算。

### 4. 写报告更省事

- 右键草图标注：文字、时间区间、矩形、椭圆、箭头、自由画笔，支持撤销、编辑、删除，按文件持久化保存；
- 自动测量、FFT、触发搜索、直方图、数学通道面板都可以拖动、调整大小，甚至拆成独立窗口；
- 文件库管理：重命名、删除、标签、备注，本地持久化；
- 界面支持 English / 简体中文 切换。

## 和常见方案对比

| 方案 | 打开大文件 | 缩放/平移 | 测量/FFT | 触发搜索 | 标注入报告 | 价格 |
| --- | --- | --- | --- | --- | --- | --- |
| Excel | 超过 104 万行受限，易卡顿 | 不适合看波形 | 弱 | 无 | 难 | Office 授权 |
| Python + Matplotlib | 取决于脚本和内存 | 自己写 | 自己写 | 自己写 | 自己写 | 免费但费时间 |
| MATLAB | 大文件吃内存 | 较好 | 强 | 需写脚本 | 一般 | 商业授权 |
| SPICE Explorer | 老软件 | 一般 | 基础 | 无 | 弱 | 商业/来源复杂 |
| **Waveform Viewer** | **磁盘金字塔 + 可见窗口查询，40 亿点** | **顺滑** | **内置自动测量 + FFT + 数学通道** | **内置 8 类条件** | **内置草图标注** | **免费开源 MIT** |

## 怎么用

### 桌面版

从 GitHub Releases 下载对应平台安装包：

- **macOS**：通用 `.tar.gz`（Apple silicon + Intel）
- **Windows**：`.zip` 或 `-setup.exe` 安装包
- **Linux**：`.tar.gz`

下载地址：https://github.com/weiwangfds/waveform-viewer/releases

打开软件后导入 CSV 即可。CSV 格式要求很简单：**第一列是时间，其余每列是一个通道，纯数值 CSV，最多 64 个通道**。

### Web 版（Docker）

```sh
docker run --rm -p 8080:8080 -v waveform-data:/data \
  ghcr.io/weiwangfds/waveform-viewer-web
```

或者下载 Release 里的 `waveform-viewer-web-image.tar.gz`，`docker load -i` 后运行。浏览器访问 `http://localhost:8080`，上传和解析都有进度显示，数据保存在 `/data` 卷中。实验室可以把它部署在一台机器上，多人共用。

## 为什么能这么快？

简单说一下实现，对技术感兴趣的朋友可以看看：

1. **Rust 流式解析 CSV**：一边读一边写入 `.wfm` 分块文件（每 65,536 行一个 chunk），不会把整个 CSV 放进内存；
2. **M4 min/max 金字塔**：每层按 16 个桶聚合 first/min/max/last，最多 12 层，缩放到任何尺度都能快速拿到代表点；
3. **可见窗口查询**：前端按当前时间范围和轨道宽度向 Rust 请求聚合列，只读需要的块；
4. **Canvas 渲染**：TSX 端缓存分块、手势期间自适应预览，保持缩放平移跟手。

更细的设计我后面会单独写一篇技术文。

## 目前需要你帮忙的地方

- 项目刚起步，遇到 Bug 或有功能建议，欢迎在 GitHub 提 Issue；
- 如果你手上有 **泰克 / 普源 / 鼎阳 / 是德 / 致远** 等不同品牌示波器导出的 CSV（有些带元数据表头行），欢迎把**格式样例或报错截图**发到 Issue，我会优先适配常见示波器格式；
- 觉得有用的话，点个 Star 就是最大的鼓励。

项目地址：**https://github.com/weiwangfds/waveform-viewer**

---

## 发布后备注（不粘贴进正文）

- 文首两张图必须上传为 CSDN 图床（不要保留相对路径）。
- 若 CSDN 提示外链受限，把 GitHub 链接保留在正文和文末各一次即可，不要放短链。
- 评论区置顶一条："有 CSV 格式不兼容的可以贴前 10 行数据（脱敏）给我。"
- 首日回复评论并同步把高频问题补进 README。
