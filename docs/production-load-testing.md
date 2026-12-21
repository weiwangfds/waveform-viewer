# 生产服务器大数据集验证手册

> 目标：在生产服务器（参考环境 128 核 / 2 TB 内存）上验证 Web 版在真实大数据集下的上传、解析分层与缩放查询性能，并确认 v1.4.2 放宽的服务端并发上限生效。

## 1. 生成大数据集（无依赖，awk 流式生成）

在服务器任意目录执行（先 `cd` 到数据盘目录）。生成 **1 亿行 × 7 通道 ≈ 9 GB**（100 MHz 时钟）：

```sh
awk 'BEGIN {
  rows = 100000000; ch = 7; dt = 1e-8;
  print "time,CH0 (V),CH1 (A),CH2 (V),CH3 (V),CH4 (A),CH5 (V),CH6 (V)";
  burst = 100000;
  for (i = 0; i < rows; i++) {
    printf "%.9e", i * dt;
    for (c = 0; c < ch; c++) {
      v = 0.8 * sin(2 * 3.14159265358979 * (1000000 / (97 + 31 * c)) * i * dt + c * 0.618);
      v += 0.2 * sin(2 * 3.14159265358979 * 3 * (1000000 / (97 + 31 * c)) * i * dt);
      if ((i + c * 17) % burst < 2000) v += 3.0 * sin(4 * 2 * 3.14159265358979 * (1000000 / (97 + 31 * c)) * i * dt);
      if ((i + c * 911) % (burst * 7) == 0) v += 5.0;
      v += (rand() - 0.5) * 0.04;
      printf ",%.7e", v;
    }
    printf "\n";
    if (i % 5000000 == 4999999) { printf "" > "/dev/stderr"; print i+1 " rows done" > "/dev/stderr"; }
  }
}' > capture.csv
```

> 进度打到 stderr；`rand()` 为 awk 内置。磁盘写入速度决定总时长（本地 NVMe 约 5–15 分钟）。生成 90 GB 级：把 `rows = 100000000` 改成 `1000000000`。

## 2. 上传与解析分层计时

```sh
# 单文件 POST 直传（观察服务端转换耗时；或直接走 Web 界面看分片上传进度）
time curl -sS -X POST "http://127.0.0.1:8080/api/files/upload" -F "file=@capture.csv"
```

上传完成立即轮询解析进度（另开终端）：

```sh
watch -n 1 'curl -s "http://127.0.0.1:8080/api/files/capture.csv/progress"'
```

期望：v1.4.2 起 `max_concurrent_conversions = 16`，多文件同时转换不再排队在 2 个槽位上。

## 3. 全范围查询延迟探针（缩放跟手性的服务端指标）

「缩小到全范围时的放大缩小」由 `/trace` 全范围查询决定。执行 5 轮全范围查询并输出耗时：

```sh
for i in 1 2 3 4 5; do
  curl -sS -o /dev/null -w "trace run $i: %{time_total}s (HTTP %{http_code})\n" \
    -X POST "http://127.0.0.1:8080/api/files/capture.csv/trace" \
    -H "Content-Type: application/json" \
    -d '{"channel":0,"opts":[0,0.1,0,1,0,0,1200,800,2,0],"math":{"enabled":false,"op":0,"a":0,"b":1},"reference":{"enabled":false,"path":"","channel":0}}'
done
```

> `opts` 里 x1 填该文件的总时长（open 返回的 values[2]；不确定时先填一个大于总时长的值，服务端会按数据实际范围截断）。数值越大、通道越多，延迟越高；对比放宽并发前后的差异就在这一步体现。

更真实的全链路（open + trace 全范围 ×3）：

```sh
time {
  curl -sS -X POST "http://127.0.0.1:8080/api/files/capture.csv/open" -H "Content-Type: application/json" -d '{}' > /dev/null
  for i in 1 2 3; do
    curl -sS -o /dev/null -w "trace %{time_total}s\n" -X POST "http://127.0.0.1:8080/api/files/capture.csv/trace" \
      -H "Content-Type: application/json" \
      -d '{"channel":0,"opts":[0,0.1,0,1,0,0,1200,800,2,0],"math":{"enabled":false,"op":0,"a":0,"b":1},"reference":{"enabled":false,"path":"","channel":0}}'
  done
}
```

## 4. 判读标准

| 指标 | 通过标准 | 不达标时 |
| --- | --- | --- |
| 9 GB 文件解析分层 | < 60 s（128 核） | 检查 `WAVEFORM_MAX_CONCURRENT_CONVERSIONS` 是否生效 |
| 全范围 trace（单通道） | < 150 ms | 确认 `.wfm` 金字塔已建好（progress=ready 后再测） |
| 并发 16 路 trace | 无 5xx、P95 < 500 ms | 调大 `WAVEFORM_MAX_CONCURRENT_QUERIES`（如 128） |
| 浏览器缩放 | 拖动/滚轮即时反馈，无「划多次才依次缩放」 | 用 v1.4.2+ 镜像（含手势按帧合并修复） |

## 5. 常用变量

```sh
# 临时放开更大并发（无需改文件）
WAVEFORM_MAX_CONCURRENT_QUERIES=128 WAVEFORM_MAX_CONCURRENT_CONVERSIONS=32 waveform-viewer-web

# 验证生效：转换/查询排队次数应显著下降（日志与响应延迟）
```
