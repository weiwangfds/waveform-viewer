import { Canvas, computed, effect, signal, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { channelColor, channelIds, channelLabel, computeChannelSpectrum, formatFrequencyHz, mathRevision, meta } from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOWS = [
  { id: 0, label: "Rect" },
  { id: 1, label: "Hann" },
  { id: 2, label: "Hamming" },
  { id: 3, label: "B-H" },
  { id: 4, label: "Flat" },
];

const WINDOW_ID = "spectrum-popout";

export interface SpectrumPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  range: Accessor<[number, number]>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onOpenChange?: (open: boolean) => void;
}

interface SpectrumRequest {
  channel: number;
  window: number;
  range: [number, number];
  key: string;
}

export function SpectrumPanel(props: SpectrumPanelProps) {
  const channel = signal(0);
  const channelCount = computed(() => meta()?.channels ?? 0);
  const channels = computed(() =>
    channelIds(channelCount()).filter((index) => props.visibleChannels()[index]),
  );
  const windowId = signal(1);
  const data = signal<{ key: string; values: number[] } | null>(null);
  const activeChannel = computed(() => {
    const visible = props.visibleChannels();
    const current = channel();
    if (visible[current]) return current;
    const first = visible.findIndex(Boolean);
    return first >= 0 ? first : current;
  });
  const request = computed<SpectrumRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    const [x0, x1] = props.range();
    if (!(x1 > x0)) return null;
    const ch = activeChannel();
    const win = windowId();
    const revision = mathRevision();
    return { channel: ch, window: win, range: [x0, x1], key: `${x0}|${x1}|${ch}|${win}|${revision}` };
  });

  let timer: number | undefined;
  let busy = false;
  let pending: SpectrumRequest | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const values = await computeChannelSpectrum(job.channel, job.range[0], job.range[1], job.window);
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
    if (!current || current.key !== job.key || current.values.length < 5) {
      return { loading: true, job, binHz: 0, thd: NaN, peakHz: NaN, peakDbv: NaN, dbv: [] as number[], maxDb: 0, minDb: -80 };
    }
    const [binHz, thd, peakHz, peakDbv, ...dbv] = current.values;
    let maxDb = -Infinity;
    for (const value of dbv) {
      if (Number.isFinite(value) && value > maxDb) maxDb = value;
    }
    if (!Number.isFinite(maxDb)) maxDb = 0;
    return {
      loading: false,
      job,
      binHz,
      thd,
      peakHz,
      peakDbv,
      dbv,
      maxDb,
      minDb: Math.max(-200, maxDb - 80),
    };
  });

  const summary = computed(() => {
    const v = view();
    if (!v || v.loading) return t("scope.calculating");
    return `${t("scope.spectrumPeak")} ${formatFrequencyHz(v.peakHz)} · ${
      Number.isFinite(v.peakDbv) ? `${v.peakDbv.toFixed(2)} dBV` : "—"
    } · THD ${Number.isFinite(v.thd) ? `${v.thd.toFixed(2)}%` : "—"}`;
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <SpectrumPanel
            open={props.open}
            mode="window"
            range={props.range}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.spectrum"),
          defaultSize: { width: 460, height: 420 },
          minSize: { width: 300, height: 260 },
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
      title={t("scope.spectrum")}
      testID={props.mode === "window" ? "spectrum-window" : "spectrum-panel"}
      container={props.container}
      defaultWidth={420}
      defaultHeight={380}
      minWidth={300}
      minHeight={260}
      headerExtra={() => (
        <Text
          testID="spectrum-summary"
          class="text-muted-foreground"
          style={{ fontSize: 10, color: token("muted-foreground") }}
        >
          {summary()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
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
                    testID={`spectrum-channel-${idx}`}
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

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.spectrumWindow")}
            </Text>
            <Each of={WINDOWS}>
              {(item) => {
                const win = item();
                const active = () => windowId() === win.id;
                return (
                  <View
                    role="button"
                    testID={`spectrum-window-${win.id}`}
                    accessibilityLabel={`${win.label} ${t("scope.spectrumWindow")}`}
                    accessibilityState={{ selected: active() }}
                    onPress={() => windowId.set(win.id)}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 7,
                      paddingTop: 3,
                      paddingBottom: 3,
                      borderRadius: 5,
                      cursor: "pointer",
                      borderWidth: 1,
                      borderColor: active() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                      backgroundColor: active() ? "#3b82f6" : "rgba(127,127,127,0.06)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: active() ? "700" : "500",
                        color: active() ? "#ffffff" : token("muted-foreground"),
                      }}
                    >
                      {win.label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <Canvas
            testID="spectrum-canvas"
            role="image"
            accessibilityLabel={t("scope.spectrum")}
            style={{ flex: 1, width: "100%", minHeight: 120 }}
            draw={(cx, { width, height }) => {
              const v = view();
              const theme = props.theme();
              if (!v || v.loading || !v.dbv.length) return;
              const dark = isDark(theme);
              const padLeft = 36;
              const padRight = 12;
              const padTop = 8;
              const padBottom = 18;
              const plotW = width - padLeft - padRight;
              const plotH = height - padTop - padBottom;
              if (!(plotW > 0) || !(plotH > 0)) return;
              const font = `${theme.fontSize}px ${theme.fontFamily}`;
              const yOf = (db: number) => {
                const clamped = Math.max(v.minDb, Math.min(v.maxDb, db));
                return padTop + ((v.maxDb - clamped) / (v.maxDb - v.minDb || 1)) * plotH;
              };
              cx.font = font;
              cx.lineWidth = 1;
              cx.strokeStyle = theme.grid;
              cx.fillStyle = theme.muted;
              cx.textAlign = "right";
              cx.textBaseline = "middle";
              for (let i = 0; i <= 4; i++) {
                const db = v.maxDb - i * 20;
                if (db < v.minDb - 1e-6) break;
                const y = Math.round(yOf(db)) + 0.5;
                cx.beginPath();
                cx.moveTo(padLeft, y);
                cx.lineTo(padLeft + plotW, y);
                cx.stroke();
                cx.fillText(`${db.toFixed(0)} dB`, padLeft - 6, y);
              }
              const nyquist = v.binHz * (v.dbv.length - 1);
              cx.textAlign = "center";
              cx.textBaseline = "top";
              for (let i = 0; i <= 2; i++) {
                const fraction = i / 2;
                const x = padLeft + fraction * plotW;
                cx.beginPath();
                cx.moveTo(Math.round(x) + 0.5, padTop);
                cx.lineTo(Math.round(x) + 0.5, padTop + plotH);
                cx.stroke();
                cx.fillText(formatFrequencyHz(nyquist * fraction), x, padTop + plotH + 4);
              }
              const bins = v.dbv;
              const cols = Math.max(1, Math.min(Math.round(plotW * 2), bins.length));
              const span = bins.length / cols;
              cx.beginPath();
              for (let c = 0; c < cols; c++) {
                const from = Math.floor(c * span);
                const to = Math.max(from + 1, Math.floor((c + 1) * span));
                let peak = -Infinity;
                for (let i = from; i < to && i < bins.length; i++) {
                  if (bins[i] > peak) peak = bins[i];
                }
                if (!Number.isFinite(peak)) peak = v.minDb;
                const x = padLeft + (cols > 1 ? (c / (cols - 1)) * plotW : plotW / 2);
                const y = yOf(peak);
                if (c === 0) cx.moveTo(x, y);
                else cx.lineTo(x, y);
              }
              cx.strokeStyle = channelColor(v.job.channel, dark);
              cx.lineWidth = 1.4;
              cx.stroke();
            }}
          />
        </View>
      )}
    />
  );
}
