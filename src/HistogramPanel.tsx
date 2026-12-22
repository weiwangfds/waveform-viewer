import { GateSwitch, type GateBinding } from "./MeasurementControls";
import { Canvas, computed, effect, signal, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { channelColor, channelIds, channelLabel, computeChannelHistogram, mathRevision, meta } from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "histogram-popout";
const HISTOGRAM_BINS = 64;
const histogramGlobal = signal(false);

export interface HistogramPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  gate: GateBinding;
  range: Accessor<[number, number]>;
  fullRange: Accessor<[number, number]>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onOpenChange?: (open: boolean) => void;
}

interface HistogramRequest {
  channel: number;
  range: [number, number];
  key: string;
}

export function HistogramPanel(props: HistogramPanelProps) {
  const channel = signal(0);
  const channelCount = computed(() => meta()?.channels ?? 0);
  const channels = computed(() =>
    channelIds(channelCount()).filter((index) => props.visibleChannels()[index]),
  );
  const data = signal<{ key: string; values: number[] } | null>(null);
  const activeChannel = computed(() => {
    const visible = props.visibleChannels();
    const current = channel();
    if (visible[current]) return current;
    const first = visible.findIndex(Boolean);
    return first >= 0 ? first : current;
  });
  const request = computed<HistogramRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const [x0, x1] = props.gate.follow() ? props.gate.range() ?? [0, 0] : histogramGlobal() ? props.fullRange() : props.range();
    if (!(x1 > x0)) return null;
    const ch = activeChannel();
    const revision = mathRevision();
    return {
      channel: ch,
      range: [x0, x1],
      key: `${x0}|${x1}|${ch}|${revision}|${histogramGlobal()}`,
    };
  });

  let timer: number | undefined;
  let busy = false;
  let pending: HistogramRequest | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const values = await computeChannelHistogram(job.channel, job.range[0], job.range[1], HISTOGRAM_BINS);
        if (!pending) data.set({ key: job.key, values });
      }
    } finally {
      busy = false;
      if (pending) void runQueue();
    }
  };
  effect(() => {
    const job = request();
    clearTimeout(timer);
    if (!job) {
      pending = null;
      return;
    }
    pending = job;
    timer = setTimeout(() => {
      void runQueue();
    }, 180);
  });
  effect(() => () => clearTimeout(timer));
  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const view = computed(() => {
    const job = request();
    if (!job) return null;
    const current = data();
    if (!current || current.key !== job.key || current.values.length < 2 + HISTOGRAM_BINS) {
      return { loading: true, job, vmin: NaN, vmax: NaN, bins: [] as number[], maxBin: 1 };
    }
    const [vmin, vmax, ...bins] = current.values;
    let maxBin = 0;
    for (const value of bins) {
      if (Number.isFinite(value) && value > maxBin) maxBin = value;
    }
    if (!(maxBin > 0)) maxBin = 1;
    return { loading: false, job, vmin, vmax, bins, maxBin };
  });

  const rangeLabel = computed(() => {
    const v = view();
    if (!v) return "—";
    if (data()?.key === v.job.key && (v.loading || !Number.isFinite(v.vmin) || !Number.isFinite(v.vmax))) return t("measure.shortRange");
    if (v.loading) return t("scope.calculating");
    return t("scope.histogramRange", { min: v.vmin.toFixed(3), max: v.vmax.toFixed(3) });
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <HistogramPanel
            open={props.open}
            mode="window"
            range={props.range}
            gate={props.gate}
            fullRange={props.fullRange}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.histogram"),
          defaultSize: { width: 400, height: 320 },
          minSize: { width: 280, height: 220 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.histogram")}
      testID={props.mode === "window" ? "histogram-window" : "histogram-panel"}
      container={props.container}
      defaultWidth={380}
      defaultHeight={300}
      minWidth={280}
      minHeight={220}
      headerExtra={() => (
        <Text testID="histogram-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {rangeLabel()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
          <GateSwitch binding={props.gate} id="histogram-follow" />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.histogramScope")}
            </Text>
            <View
              role="button"
              testID="histogram-scope-visible"
              accessibilityLabel={t("scope.histogramVisible")}
              accessibilityState={{ selected: (!props.gate.follow() && !histogramGlobal()) }}
              onPress={() => { props.gate.follow.set(false); histogramGlobal.set(false); }}
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 5,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: (!props.gate.follow() && !histogramGlobal()) ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: (!props.gate.follow() && !histogramGlobal()) ? "#3b82f6" : "rgba(127,127,127,0.06)",
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: (!props.gate.follow() && !histogramGlobal()) ? "700" : "500",
                  color: (!props.gate.follow() && !histogramGlobal()) ? "#ffffff" : token("muted-foreground"),
                }}
              >
                {t("scope.histogramVisible")}
              </Text>
            </View>
            <View
              role="button"
              testID="histogram-scope-global"
              accessibilityLabel={t("scope.histogramGlobal")}
              accessibilityState={{ selected: !props.gate.follow() && histogramGlobal() }}
              onPress={() => { props.gate.follow.set(false); histogramGlobal.set(true); }}
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 5,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: !props.gate.follow() && histogramGlobal() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: !props.gate.follow() && histogramGlobal() ? "#3b82f6" : "rgba(127,127,127,0.06)",
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: !props.gate.follow() && histogramGlobal() ? "700" : "500",
                  color: !props.gate.follow() && histogramGlobal() ? "#ffffff" : token("muted-foreground"),
                }}
              >
                {t("scope.histogramGlobal")}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("viewer.channels")}
            </Text>
            <Each of={channels()}>
              {(index) => {
                const idx = index();
                const active = () => activeChannel() === idx;
                return (
                  <View
                    role="button"
                    testID={`histogram-channel-${idx}`}
                    accessibilityLabel={`${channelLabel(idx, channelCount())} ${t("viewer.channels")}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => channel.set(idx)}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 7,
                      paddingTop: 3,
                      paddingBottom: 3,
                      borderRadius: 5,
                      cursor: "pointer",
                      borderWidth: 1,
                      borderColor: active() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.18)",
                      backgroundColor: active() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.06)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: "700",
                        color: active() ? "#ffffff" : token("foreground"),
                      }}
                    >
                      {channelLabel(idx, channelCount())}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <Canvas
            testID="histogram-canvas"
            role="image"
            accessibilityLabel={t("scope.histogram")}
            style={{ flex: 1, width: "100%", minHeight: 120 }}
            draw={(cx, { width, height }) => {
              const v = view();
              const theme = props.theme();
              if (!v || v.loading || !v.bins.length) return;
              const dark = isDark(theme);
              const padLeft = 12;
              const padRight = 12;
              const padTop = 8;
              const padBottom = 20;
              const plotW = width - padLeft - padRight;
              const plotH = height - padTop - padBottom;
              if (!(plotW > 0) || !(plotH > 0)) return;
              const font = `${theme.fontSize}px ${theme.fontFamily}`;
              cx.font = font;
              cx.strokeStyle = theme.grid;
              cx.fillStyle = theme.muted;
              cx.lineWidth = 1;
              cx.textAlign = "left";
              cx.textBaseline = "top";
              for (let i = 0; i <= 4; i++) {
                const y = Math.round(padTop + (i / 4) * plotH) + 0.5;
                cx.beginPath();
                cx.moveTo(padLeft, y);
                cx.lineTo(padLeft + plotW, y);
                cx.stroke();
              }
              cx.fillText(v.vmin.toFixed(3), padLeft, padTop + plotH + 4);
              cx.textAlign = "right";
              cx.fillText(v.vmax.toFixed(3), padLeft + plotW, padTop + plotH + 4);
              const count = v.bins.length;
              const barW = plotW / count;
              cx.fillStyle = channelColor(v.job.channel, dark);
              cx.globalAlpha = 0.82;
              for (let i = 0; i < count; i++) {
                const fraction = v.bins[i];
                if (!Number.isFinite(fraction) || fraction <= 0) continue;
                const barH = (fraction / v.maxBin) * plotH;
                const x = padLeft + i * barW;
                const y = padTop + plotH - barH;
                cx.fillRect(x, y, Math.max(1, barW - 1), barH);
              }
              cx.globalAlpha = 1;
            }}
          />
        </View>
      )}
    />
  );
}
