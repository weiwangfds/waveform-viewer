import { computed, effect, OffscreenCanvas, Scroll, signal, Text, token, View, type Accessor, type Signal } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  channelColor,
  channelIds,
  channelLabel,
  computeChannelStats, formatTimeAdaptive, type MeasurementSettings, type MeasurementResult,
  formatFrequencyHz,
  mathRevision,
  meta,
} from "./scopeData";
import type { AnalysisSession } from "./scope/session";
import { Chip, chipRow, small, settingsText } from "./MeasurementControls";
import { saveExportFile } from "./exportFile";
import { formatMetricValue, METRICS } from "./metrics";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "report-popout";

export interface ReportPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  range: Accessor<[number, number]>;
  settings: Signal<MeasurementSettings>;
  gateRange: Accessor<[number, number] | null>;
  gateName: Accessor<string>;
  exportPlot: () => Promise<Uint8Array>;
  session: AnalysisSession;
  follow?: Signal<boolean>;
  visibleChannels: Accessor<boolean[]>;
  channelNames: Accessor<string[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onOpenChange?: (open: boolean) => void;
}

function pathParts(path: string): { dir: string; base: string; sep: string } {
  const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0
    ? { dir: path.slice(0, index), base: path.slice(index + 1), sep }
    : { dir: "", base: path, sep };
}

function exportFolder(): string {
  const current = meta();
  const raw = current?.path ?? "waveform";
  const parts = pathParts(raw);
  let dir = parts.dir;
  const parent = pathParts(dir);
  if (parent.base === ".waveforms") dir = parent.dir;
  const name = parts.base.replace(/\.wfm$/i, "").replace(/\.(csv|tsv|txt)$/i, "") || "waveform";
  const sep = parts.sep;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const prefix = dir ? `${dir}${sep}` : "";
  return `${prefix}exports${sep}${name}_${stamp}`;
}

export function ReportPanel(props: ReportPanelProps) {
  const channelAFallback = signal(0);
  const channelBFallback = signal(1);
  const data = signal<({ key: string; channels: number[] } & MeasurementResult) | null>(null);
  const follow = props.follow ?? signal(true);
  const range = computed<[number, number]>(() => follow() ? props.gateRange() ?? [0,0] : props.range());
  const rangeName = () => follow() ? props.gateName() : t("scope.gateView");
  const falling = signal(false);
  const delay = computed(() => {
    const current = data();
    if (!current || current.rows.length < 2 || current.used !== current.total) return null;
    const [a,b] = current.rows;
    const index = falling() ? 58 : 57;
    const dt = b[index] - a[index];
    if (!Number.isFinite(dt)) return null;
    const period = a[11];
    const comparable = period > 0 && Math.abs(period - b[11]) <= period * 0.01 && Math.abs(dt) <= period / 2;
    return { edge: falling() ? "falling" : "rising", aUs: a[index], bUs: b[index],
      delayUs: dt, lagDegrees: comparable ? 360 * dt / period : null };
  });
  const delayLabel = () => {
    const item = delay();
    return t("measure.delay") + "   " + (item ? formatTimeAdaptive(item.delayUs, 6) +
      "   ·   " + (item.lagDegrees === null ? "—" : item.lagDegrees.toFixed(3) + "°") : "—");
  };
  const status = signal<{ kind: "info" | "error"; text: string } | null>(null);
  const exporting = signal(false);
  const channelCount = computed(() => meta()?.channels ?? 0);
  const channels = computed(() =>
    channelIds(channelCount()).filter((index) => props.visibleChannels()[index]),
  );
  const activeA = computed(() => {
    const list = channels();
    const current = channelAFallback();
    return list.includes(current) ? current : (list[0] ?? current);
  });
  const activeB = computed(() => {
    const list = channels();
    const current = channelBFallback();
    if (current < 0) return -1;
    return list.includes(current) && current !== activeA() ? current : (list.find((c) => c !== activeA()) ?? -1);
  });
  const selectA = (index: number) => {
    const previousA = activeA();
    const currentB = activeB();
    channelAFallback.set(index);
    if (index === currentB && currentB >= 0) channelBFallback.set(previousA);
  };
  const selectB = (index: number) => {
    const currentA = activeA();
    const currentB = activeB();
    if (index === currentA && currentB >= 0) {
      channelAFallback.set(currentB);
      channelBFallback.set(index);
    } else {
      channelBFallback.set(index);
    }
  };
  const swapAB = () => {
    const currentA = activeA();
    const currentB = activeB();
    if (currentB < 0) return;
    channelAFallback.set(currentB);
    channelBFallback.set(currentA);
  };
  const requestKey = computed(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const [x0, x1] = range();
    if (!(x1 > x0)) return null;
    const a = activeA();
    const b = activeB();
    return `${x0}|${x1}|${a}|${b}|${mathRevision()}|${JSON.stringify(props.settings())}`;
  });

  let timer: number | undefined;
  let busy = false;
  let pending: { settings: MeasurementSettings; key: string; channels: number[]; range: [number, number] } | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const result = await computeChannelStats(job.channels, job.range[0], job.range[1], job.settings);
        if (!pending && requestKey() === job.key) data.set({ key: job.key, channels: job.channels, ...result });
      }
    } finally {
      busy = false;
      if (pending) void runQueue();
    }
  };
  effect(() => {
    const key = requestKey();
    clearTimeout(timer);
    if (!key) {
      pending = null;
      return;
    }
    const [x0, x1] = range();
    const list = [activeA()];
    const b = activeB();
    if (b >= 0) list.push(b);
    pending = { key, settings: props.settings(), channels: list, range: [x0, x1] };
    timer = setTimeout(() => {
      void runQueue();
    }, 40);
  });
  effect(() => () => clearTimeout(timer));
  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const view = computed(() => {
    const key = requestKey();
    if (!key) {
      return {
        ready: false,
        loading: true,
        rows: [] as number[][],
        hasB: false,
        channelA: activeA(),
        channelB: -1,
      };
    }
    const current = data();
    if (!current) {
      return {
        ready: false,
        loading: true,
        rows: [] as number[][],
        hasB: false,
        channelA: activeA(),
        channelB: -1,
      };
    }
    const loading = current.key !== key;
    const shownA = current.channels[0] ?? activeA();
    const shownB = current.channels[1] ?? -1;
    return {
      ready: current.rows.some(row => Number.isFinite(row[0])),
      loading,
      rows: current.rows,
      hasB: shownB >= 0 && current.rows.length >= 2,
      channelA: shownA,
      channelB: shownB,
    };
  });

  const metricRows = computed(() => {
    const v = view();
    if (!v.ready) return [];
    return METRICS.map((metric) => {
      const a = v.rows[0]?.[metric.index];
      const b = v.hasB ? v.rows[1]?.[metric.index] : NaN;
      const delta = Number.isFinite(a) && Number.isFinite(b) ? b - a : NaN;
      const relative = Number.isFinite(delta) && Math.abs(a) > 1e-12 ? (delta / a) * 100 : NaN;
      return { metric, a, b, delta, relative };
    });
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <ReportPanel
            open={props.open}
            mode="window"
            range={props.range}
            gateRange={props.gateRange}
            gateName={props.gateName}
            exportPlot={props.exportPlot}
            session={props.session}
            settings={props.settings}
            follow={follow}
            visibleChannels={props.visibleChannels}
            channelNames={props.channelNames}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.report"),
          defaultSize: { width: 480, height: 520 },
          minSize: { width: 320, height: 300 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  const buildReport = () => {
    const v = view();
    if (!v.ready || v.loading || !v.rows.length) return null;
    const current = meta();
    const [x0, x1] = range();
    const a = v.channelA;
    const b = v.channelB;
    const names = props.channelNames();
    const channelEntry = (index: number, values: number[]) => ({
      index,
      label: channelLabel(index, channelCount()),
      name: names[index] ?? "",
      values: Object.fromEntries(METRICS.map((metric) => [metric.name, values[metric.index] ?? null])),
    });
    const channelsOut = [channelEntry(a, v.rows[0])];
    if (v.hasB && v.rows[1]) channelsOut.push(channelEntry(b, v.rows[1]));
    const diff: Record<string, { delta: number | null; relativePct: number | null }> = {};
    if (v.hasB && v.rows[1]) {
      for (const metric of METRICS) {
        const av = v.rows[0][metric.index];
        const bv = v.rows[1][metric.index];
        const delta = Number.isFinite(av) && Number.isFinite(bv) ? bv - av : null;
        const relative = delta !== null && Math.abs(av) > 1e-12 ? (delta / av) * 100 : null;
        diff[metric.name] = { delta, relativePct: relative };
      }
    }
    return {
      version: "1.0",
      generatedAt: new Date().toISOString(),
      source: current?.path ? pathParts(current.path).base.replace(/\.wfm$/i, "") : "",
      range: { startUs: x0, endUs: x1, name: rangeName() },
      measurement: { ...props.settings(), used: data()?.used, total: data()?.total },
      firstEdge: delay(),
      sampleStepUs: current?.step ?? null,
      sampleRateHz: current && current.step > 0 ? 1_000_000 / current.step : null,
      channels: channelsOut,
      diff,
      metrics: METRICS.map((metric) => ({ name: metric.name, unit: metric.unit })),
    };
  };

  const exportFile = async (kind: "json" | "csv" | "png" | "wave") => {
    if (exporting()) return;
    const report = buildReport();
    if (!report && kind !== "wave") return;
    exporting.set(true);
    status.set(null);
    try {
      const folder = exportFolder();
      const filename = kind === "json" ? "metrics.json" : kind === "csv" ? "metrics.csv" : kind === "wave" ? "waveform.png" : "report.png";
      const path = `${folder}/${filename}`;
      const mime = kind === "json" ? "application/json" : kind === "csv" ? "text/csv" : "image/png";
      let bytes: Uint8Array;
      if (kind === "wave" || !report) {
        bytes = await props.exportPlot();
      } else if (kind === "json") {
        bytes = new TextEncoder().encode(JSON.stringify(report, null, 2));
      } else if (kind === "csv") {
        const rows: string[][] = [["Metric", "Unit", "A", "B", "B-A", "RelativePct"]];
        for (const metric of METRICS) {
          const a = report.channels[0]?.values[metric.name];
          const b = report.channels[1]?.values[metric.name];
          const delta = report.diff[metric.name]?.delta ?? null;
          const relative = report.diff[metric.name]?.relativePct ?? null;
          rows.push([
            metric.name,
            metric.unit,
            typeof a === "number" && Number.isFinite(a) ? String(a) : "",
            typeof b === "number" && Number.isFinite(b) ? String(b) : "",
            delta !== null ? String(delta) : "",
            relative !== null ? String(relative) : "",
          ]);
        }
        rows.push(["Start", "µs", String(report.range.startUs)], ["End", "µs", String(report.range.endUs)],
          ["Samples processed", "points", String(report.measurement.used)], ["Samples in range", "points", String(report.measurement.total)],
          ["Thresholds", report.measurement.absolute ? "V" : "%", ...report.measurement.levels.map(String)],
          ["Hysteresis", report.measurement.absolute ? "V" : "%", String(report.measurement.hysteresis)]);
        if (report.firstEdge) rows.push(["First " + report.firstEdge.edge + " edge", "µs",
          String(report.firstEdge.aUs), String(report.firstEdge.bUs), String(report.firstEdge.delayUs)],
          ["Lag", "deg", report.firstEdge.lagDegrees === null ? "" : String(report.firstEdge.lagDegrees)]);
        const text = `\uFEFF${rows.map((row) => row.join(",")).join("\r\n")}\r\n`;
        bytes = new TextEncoder().encode(text);
      } else {
        const canvas = new OffscreenCanvas(960, 780);
        const cx = canvas.getContext("2d");
        if (!cx) throw new Error("canvas unavailable");
        cx.fillStyle = "#ffffff";
        cx.fillRect(0, 0, 960, 780);
        cx.fillStyle = "#10263a";
        cx.textBaseline = "top";
        cx.textAlign = "left";
        cx.font = "bold 26px system-ui";
        cx.fillText("Waveform Viewer Report", 44, 34);
        cx.fillStyle = "#496576";
        cx.font = "13px system-ui";
        cx.fillText(`Source: ${report.source || "—"}    Range: ${report.range.startUs.toFixed(3)} – ${report.range.endUs.toFixed(3)} µs`, 44, 76);
        cx.fillText(
          `Sample rate: ${report.sampleRateHz ? formatFrequencyHz(report.sampleRateHz) : "—"}    Generated: ${report.generatedAt}`,
          44,
          96,
        );
        cx.fillText(`Samples: ${report.measurement.used}/${report.measurement.total}    Levels: ${settingsText(report.measurement)}`, 44, 114);
        if (report.firstEdge) cx.fillText(`First ${report.firstEdge.edge} B-A: ${formatTimeAdaptive(report.firstEdge.delayUs, 6)}    Lag: ${report.firstEdge.lagDegrees?.toFixed(3) ?? "—"}°`, 44, 744);
        const xA = 300;
        const xB = 500;
        const xD = 700;
        let y = 132;
        cx.font = "bold 13px system-ui";
        cx.fillStyle = "#10263a";
        cx.fillText("Metric", 44, y);
        cx.fillText(report.channels[0] ? `A ${report.channels[0].label}` : "A", xA, y);
        if (report.channels[1]) cx.fillText(`B ${report.channels[1].label}`, xB, y);
        cx.fillText("B - A", xD, y);
        y += 8;
        cx.strokeStyle = "#d5e1ea";
        cx.beginPath();
        cx.moveTo(44, y);
        cx.lineTo(916, y);
        cx.stroke();
        for (const metric of METRICS) {
          y += 22;
          cx.font = "13px system-ui";
          cx.fillStyle = "#10263a";
          cx.fillText(metric.name, 44, y);
          const a = report.channels[0]?.values[metric.name];
          const b = report.channels[1]?.values[metric.name];
          cx.fillText(formatMetricValue(typeof a === "number" ? a : undefined, metric.unit), xA, y);
          if (report.channels[1]) {
            cx.fillText(formatMetricValue(typeof b === "number" ? b : undefined, metric.unit), xB, y);
          }
          const diff = report.diff[metric.name];
          if (diff && diff.delta !== null) {
            const sign = diff.delta >= 0 ? "+" : "";
            const relative = diff.relativePct !== null ? ` (${diff.relativePct >= 0 ? "+" : ""}${diff.relativePct.toFixed(3)}%)` : "";
            cx.fillText(`${sign}${formatMetricValue(diff.delta, metric.unit)}${relative}`, xD, y);
          } else {
            cx.fillText("—", xD, y);
          }
        }
        y += 34;
        cx.fillStyle = "#496576";
        cx.font = "12px system-ui";
        cx.fillText(
          "Each channel is measured independently over the selected range; B - A is the difference of statistics.",
          44,
          Math.min(y, 748),
        );
        const blob = await canvas.convertToBlob({ type: "image/png", scale: 2 });
        bytes = new Uint8Array(await blob.arrayBuffer());
      }
      const saved = await saveExportFile(path, filename, bytes, mime);
      status.set({ kind: "info", text: t("report.exported", { path: saved }) });
    } catch (error) {
      status.set({
        kind: "error",
        text: t("report.exportFailed", { error: error instanceof Error ? error.message : String(error) }),
      });
    } finally {
      exporting.set(false);
    }
  };

  const exportButton = (
    kind: "json" | "csv" | "png" | "wave",
    labelKey: "report.exportWave" | "report.exportJson" | "report.exportCsv" | "report.exportPng",
    disabled: boolean,
  ) => (
    <View
      role="button"
      testID={`report-export-${kind}`}
      accessibilityLabel={t(labelKey)}
      accessibilityState={{ disabled: disabled || exporting() }}
      onPress={() => {
        if (!disabled) void exportFile(kind);
      }}
      style={{
        paddingLeft: 11,
        paddingRight: 11,
        paddingTop: 5,
        paddingBottom: 5,
        borderRadius: 7,
        cursor: disabled ? "default" : "pointer",
        backgroundColor: disabled ? "rgba(127,127,127,0.18)" : "#3b82f6",
        opacity: disabled ? 0.7 : 1,
      }}
      hoverStyle={disabled ? undefined : { opacity: 0.88 }}
      activeStyle={disabled ? undefined : { transform: "scale(0.97)" }}
    >
      <Text style={{ fontSize: 11, fontWeight: "600", color: disabled ? token("muted-foreground") : "#ffffff" }}>
        {t(labelKey)}
      </Text>
    </View>
  );

  const channelChip = (channel: number, selected: () => boolean, testID: string, label: string, onPress: () => void) => (
    <View
      role="button"
      testID={testID}
      accessibilityLabel={label}
      accessibilityState={{ selected: selected() }}
      onPress={onPress}
      style={{
        paddingLeft: 8,
        paddingRight: 8,
        paddingTop: 4,
        paddingBottom: 4,
        borderRadius: 6,
        cursor: "pointer",
        borderWidth: 1,
        borderColor: selected() ? channelColor(channel, isDark(props.theme())) : "rgba(127,127,127,0.2)",
        backgroundColor: selected() ? channelColor(channel, isDark(props.theme())) : "rgba(127,127,127,0.06)",
      }}
      hoverStyle={selected() ? { opacity: 0.88 } : { backgroundColor: "rgba(127,127,127,0.14)" }}
      activeStyle={{ transform: "scale(0.97)" }}
    >
      <Text style={{ fontSize: 11, fontWeight: "700", color: selected() ? "#ffffff" : token("foreground") }}>
        {label}
      </Text>
    </View>
  );

  const channelTitle = (index: number): string => {
    if (index < 0) return t("common.none");
    const count = channelCount();
    const label = channelLabel(index, count);
    const name = props.channelNames()[index];
    return name && name !== label ? `${label} ${name}` : label;
  };

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.report")}
      testID={props.mode === "window" ? "report-window" : "report-panel"}
      container={props.container}
      defaultWidth={520}
      defaultHeight={560}
      minWidth={340}
      minHeight={320}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 7 }}>
          <View style={chipRow}>
            <Chip id="report-follow" title={t("measure.follow")} selected={follow()} run={() => follow.set(true)} />
            <Chip id="report-view" title={t("scope.gateView")} selected={!follow()} run={() => follow.set(false)} />
            <Chip id="report-exact" title={t("measure.exact")} selected={props.settings().exact}
              run={() => props.settings.set({ ...props.settings(), exact: !props.settings().exact })} />
          </View>
          <Text testID="report-range" style={small}>{rangeName() + (range()[1] > range()[0] ?
            " · " + formatTimeAdaptive(range()[0], 10) + " – " + formatTimeAdaptive(range()[1], 10) : "")}</Text>
          <If when={view().ready && !view().loading}>
            <Text style={small}>{t("measure.points", { used: data()?.used ?? 0, total: data()?.total ?? 0 }) + " · " + settingsText(props.settings())}</Text>
            <If when={data()?.total !== data()?.used}>
              <Text style={small}>{t("measure.estimate")}</Text>
            </If>
          </If>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              A
            </Text>
            <Each of={channels()}>
              {(index) => {
                const idx = index();
                return channelChip(
                  idx,
                  () => activeA() === idx,
                  `report-channel-a-${idx}`,
                  channelLabel(idx, channelCount()),
                  () => selectA(idx),
                );
              }}
            </Each>
            <Text
              class="text-muted-foreground"
              style={{ fontSize: 10, color: token("muted-foreground"), marginLeft: 6 }}
            >
              B
            </Text>
            <View
              role="button"
              testID="report-channel-b-none"
              accessibilityLabel={t("common.none")}
              accessibilityState={{ selected: activeB() < 0 }}
              onPress={() => selectB(-1)}
              style={{
                paddingLeft: 8,
                paddingRight: 8,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 6,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: activeB() < 0 ? "#3b82f6" : "rgba(127,127,127,0.2)",
                backgroundColor: activeB() < 0 ? "#3b82f6" : "rgba(127,127,127,0.06)",
              }}
              hoverStyle={activeB() < 0 ? { opacity: 0.88 } : { backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ transform: "scale(0.97)" }}
            >
              <Text style={{ fontSize: 11, fontWeight: "600", color: activeB() < 0 ? "#ffffff" : token("foreground") }}>
                {t("common.none")}
              </Text>
            </View>
            <Each of={channels()}>
              {(index) => {
                const idx = index();
                return channelChip(
                  idx,
                  () => activeB() === idx,
                  `report-channel-b-${idx}`,
                  channelLabel(idx, channelCount()),
                  () => selectB(idx),
                );
              }}
            </Each>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text
              testID="report-selection"
              class="text-foreground"
              style={{ fontSize: 11, fontWeight: "600", color: token("foreground") }}
            >
              {`A · ${channelTitle(activeA())}  ↔  B · ${channelTitle(activeB())}`}
            </Text>
            <View
              role="button"
              testID="report-swap"
              accessibilityLabel={t("report.swap")}
              accessibilityState={{ disabled: activeB() < 0 }}
              onPress={swapAB}
              style={{
                paddingLeft: 9,
                paddingRight: 9,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.24)",
                backgroundColor: "rgba(127,127,127,0.06)",
                cursor: activeB() < 0 ? "default" : "pointer",
                opacity: activeB() < 0 ? 0.5 : 1,
              }}
              hoverStyle={activeB() < 0 ? undefined : { backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={activeB() < 0 ? undefined : { opacity: 0.72 }}
            >
              <Text class="text-foreground" style={{ fontSize: 11, fontWeight: "600", color: token("foreground") }}>
                {t("report.swap")}
              </Text>
            </View>
            <If when={view().ready && view().loading}>
              <Text
                testID="report-updating"
                class="text-muted-foreground"
                style={{ fontSize: 11, color: token("muted-foreground") }}
              >
                {t("report.updating")}
              </Text>
            </If>
          </View>

          <Scroll style={{ flex: 1 }}>
            <If when={view().hasB && !view().loading && data()?.total === data()?.used}>
              <View style={chipRow}>
                <Chip id="report-edge" title={falling() ? "↓" : "↑"} run={() => falling.set(!falling())} />
                <Text testID="report-delay" style={{ fontSize: 12, color: token("foreground") }}>{delayLabel()}</Text>
              </View>
            </If>
            <View testID="report-table" style={{ flexDirection: "column", gap: 1 }}>
              <View
                style={{
                  flexDirection: "row",
                  paddingBottom: 4,
                  borderBottomWidth: 1,
                  borderBottomColor: "rgba(127,127,127,0.2)",
                }}
              >
                <Text class="text-muted-foreground" style={{ width: 120, fontSize: 11, fontWeight: "600", color: token("muted-foreground") }}>
                  Metric
                </Text>
                <Text
                  testID="report-header-a"
                  class="text-muted-foreground"
                  style={{ flex: 1, fontSize: 11, fontWeight: "600", color: token("muted-foreground") }}
                >
                  {`A · ${channelLabel(view().channelA, channelCount())}`}
                </Text>
                <If when={view().hasB}>
                  <Text
                    testID="report-header-b"
                    class="text-muted-foreground"
                    style={{ flex: 1, fontSize: 11, fontWeight: "600", color: token("muted-foreground") }}
                  >
                    {`B · ${channelLabel(view().channelB, channelCount())}`}
                  </Text>
                  <Text class="text-muted-foreground" style={{ flex: 1, fontSize: 11, fontWeight: "600", color: token("muted-foreground") }}>
                    B − A
                  </Text>
                </If>
              </View>
              <If when={!view().ready}>
                <Text testID="report-loading" class="text-muted-foreground" style={{ fontSize: 11, paddingTop: 6, color: token("muted-foreground") }}>
                  {!requestKey() ? (props.gateRange() ? t("scope.gateZero") : t("scope.gateMissing")) : view().loading ? t("scope.calculating") : view().rows.length ? t("scope.gateEmpty") : t("scope.gateError")}
                </Text>
              </If>
              <If when={view().ready}>
                <Each of={metricRows()}>
                  {(item) => {
                    const { metric, a, b, delta, relative } = item();
                    return (
                      <View
                        testID={`report-metric-${metric.name}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          paddingTop: 4,
                          paddingBottom: 4,
                          borderBottomWidth: 1,
                          borderBottomColor: "rgba(127,127,127,0.08)",
                        }}
                      >
                        <Text class="text-foreground" style={{ width: 120, fontSize: 11, color: token("foreground") }}>
                          {metric.name}
                        </Text>
                        <Text class="text-foreground" style={{ flex: 1, fontSize: 11, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                          {formatMetricValue(Number.isFinite(a) ? a : undefined, metric.unit)}
                        </Text>
                        <If when={view().hasB}>
                          <Text class="text-foreground" style={{ flex: 1, fontSize: 11, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                            {formatMetricValue(Number.isFinite(b) ? b : undefined, metric.unit)}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ flex: 1, fontSize: 11, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {Number.isFinite(delta)
                              ? `${delta >= 0 ? "+" : ""}${formatMetricValue(delta, metric.unit)}${
                                  Number.isFinite(relative) ? ` (${relative >= 0 ? "+" : ""}${relative.toFixed(3)}%)` : ""
                                }`
                              : "—"}
                          </Text>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </View>
          </Scroll>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
              {t("report.export")}
            </Text>
            {exportButton("json", "report.exportJson", !view().ready || view().loading)}
            {exportButton("csv", "report.exportCsv", !view().ready || view().loading)}
            {exportButton("png", "report.exportPng", !view().ready || view().loading)}
            {exportButton("wave", "report.exportWave", false)}
          </View>
          <View style={chipRow}>
            <Chip id="session-save" title={t("session.save")} run={() => void props.session.run("save")} />
            <Chip id="session-restore" title={t("session.restore")} run={() => void props.session.run("restore")} />
            <If when={props.session.canRevert()}>
              <Chip id="session-revert" title={t("session.revert")} run={() => void props.session.run("revert")} />
            </If>
          </View>
          <If when={!!props.session.status()}>
            <Text testID="session-status" style={small}>{props.session.status()}</Text>
          </If>
          <If when={status() !== null}>
            <Text
              testID="report-status"
              style={{
                fontSize: 11,
                color: status()?.kind === "error" ? "#dc2626" : token("muted-foreground"),
              }}
            >
              {status()?.text ?? ""}
            </Text>
          </If>
        </View>
      )}
    />
  );
}
