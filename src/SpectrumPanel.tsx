import { GateSwitch, type GateBinding } from "./MeasurementControls";
import { Canvas, computed, effect, signal, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { Input } from "nsh/base";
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

const SCALES = [
  { id: "vpk" as const, labelKey: "scope.spectrumVpk" as const },
  { id: "db" as const, labelKey: "scope.spectrumDb" as const },
  { id: "psd" as const, labelKey: "scope.spectrumPsd" as const },
];

type SpectrumScale = "vpk" | "db" | "psd";

const WARN_NEAR_DC = 1;
const WARN_NEAR_NYQUIST = 2;
const WARN_CLIPPED = 4;
const WARN_SHORT = 8;

const WINDOW_ID = "spectrum-popout";

export interface SpectrumPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  gate: GateBinding;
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

function formatAmplitude(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  const power = magnitude > 0 ? Math.max(-12, Math.min(9, 3 * Math.floor(Math.log10(magnitude) / 3))) : 0;
  const prefixes: Record<number, string> = { "-12": "p", "-9": "n", "-6": "µ", "-3": "m", "0": "", "3": "k", "6": "M", "9": "G" };
  const scaled = value / 10 ** power;
  const digits = Math.abs(scaled) >= 100 ? 3 : Math.abs(scaled) >= 10 ? 4 : 5;
  return `${Number(scaled.toPrecision(digits))} ${prefixes[power] ?? ""}${unit}`;
}

export function SpectrumPanel(props: SpectrumPanelProps) {
  const channel = signal(0);
  const channelCount = computed(() => meta()?.channels ?? 0);
  const channels = computed(() =>
    channelIds(channelCount()).filter((index) => props.visibleChannels()[index]),
  );
  const windowId = signal(1);
  const scale = signal<SpectrumScale>("db");
  const bandLoInput = signal("");
  const bandHiInput = signal("");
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
    const [x0, x1] = props.gate.follow() ? props.gate.range() ?? [0, 0] : props.range();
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
    if (!current || current.key !== job.key || current.values.length < 8) {
      return {
        loading: true,
        job,
        binHz: 0,
        thd: NaN,
        peakHz: NaN,
        peakAmp: NaN,
        peaks: [] as { hz: number; amp: number }[],
        warningMask: 0,
        amp: [] as number[],
        db: [] as number[],
        psd: [] as number[],
        bandRms: NaN,
      };
    }
    const values = current.values;
    const binHz = values[0];
    const thd = values[1];
    const peakHz = values[2];
    const peakAmp = values[3];
    const peakCount = Math.max(0, Math.min(5, Math.round(values[4] ?? 0)));
    const peaks: { hz: number; amp: number }[] = [];
    for (let i = 0; i < peakCount; i++) {
      peaks.push({ hz: values[5 + i * 2], amp: values[6 + i * 2] });
    }
    const headerEnd = 5 + peakCount * 2;
    const warningMask = Math.round(values[headerEnd] ?? 0);
    const psdFactor = values[headerEnd + 1];
    const amp = values.slice(headerEnd + 2);
    const db: number[] = new Array(amp.length);
    const psd: number[] = new Array(amp.length);
    const last = amp.length - 1;
    for (let k = 0; k < amp.length; k++) {
      const value = amp[k];
      db[k] = Math.max(-200, 20 * Math.log10(Math.max(Number.isFinite(value) ? value : 0, 1e-10)));
      const edge = k === 0 || k === last;
      psd[k] = Number.isFinite(psdFactor) ? value * value * psdFactor * (edge ? 2 : 1) : NaN;
    }
    let bandRms = NaN;
    const lo = Number(bandLoInput());
    const hi = Number(bandHiInput());
    if (
      bandLoInput().trim() !== "" &&
      bandHiInput().trim() !== "" &&
      Number.isFinite(lo) &&
      Number.isFinite(hi) &&
      lo >= 0 &&
      hi > lo &&
      binHz > 0 &&
      amp.length > 1
    ) {
      const nyquist = binHz * last;
      if (hi <= nyquist * (1 + 1e-9)) {
        const from = Math.max(0, Math.ceil(lo / binHz - 1e-8));
        const to = Math.min(last, Math.floor(hi / binHz + 1e-8));
        if (from <= to) {
          let sum = 0;
          for (let k = from; k <= to; k++) {
            if (Number.isFinite(psd[k])) sum += psd[k] * binHz;
          }
          bandRms = Math.sqrt(sum);
        }
      }
    }
    return {
      loading: false,
      job,
      binHz,
      thd,
      peakHz,
      peakAmp,
      peaks,
      warningMask,
      amp,
      db,
      psd,
      bandRms,
    };
  });

  const summary = computed(() => {
    const v = view();
    if (!v) return "—";
    if (v.loading) return data()?.key === v.job.key ? t("measure.shortRange") : t("scope.calculating");
    return `${t("scope.spectrumPeak")} ${formatFrequencyHz(v.peakHz)} · ${
      Number.isFinite(v.peakAmp) ? formatAmplitude(v.peakAmp, "Vpk") : "—"
    } · THD ${Number.isFinite(v.thd) ? `${v.thd.toFixed(2)}%` : "—"}`;
  });

  const warnings = computed(() => {
    const v = view();
    if (!v || v.loading) return [] as string[];
    const out: string[] = [];
    if (v.warningMask & WARN_NEAR_DC) out.push(t("scope.warnNearDc"));
    if (v.warningMask & WARN_NEAR_NYQUIST) out.push(t("scope.warnNearNyquist"));
    if (v.warningMask & WARN_CLIPPED) out.push(t("scope.warnClipped"));
    if (v.warningMask & WARN_SHORT) out.push(t("scope.warnShort"));
    return out;
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <SpectrumPanel
            open={props.open}
            mode="window"
            range={props.range}
            gate={props.gate}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.spectrum"),
          defaultSize: { width: 460, height: 440 },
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
      defaultWidth={440}
      defaultHeight={430}
      minWidth={300}
      minHeight={280}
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
          <GateSwitch binding={props.gate} id="spectrum-follow" />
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
            <Text
              class="text-muted-foreground"
              style={{ fontSize: 10, color: token("muted-foreground"), marginLeft: 4 }}
            >
              {t("scope.spectrumScale")}
            </Text>
            <Each of={SCALES}>
              {(item) => {
                const option = item();
                const active = () => scale() === option.id;
                return (
                  <View
                    role="button"
                    testID={`spectrum-scale-${option.id}`}
                    accessibilityLabel={t(option.labelKey)}
                    accessibilityState={{ selected: active() }}
                    onPress={() => scale.set(option.id)}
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
                      {t(option.labelKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <Text
              testID="spectrum-peaks"
              class="text-muted-foreground"
              style={{ fontSize: 10, color: token("muted-foreground") }}
            >
              {(() => {
                const v = view();
                if (!v || v.loading || !v.peaks.length) return `${t("scope.peakCandidates")} —`;
                return `${t("scope.peakCandidates")} ${v.peaks
                  .slice(0, 3)
                  .map((peak, index) => `${index + 1}. ${formatFrequencyHz(peak.hz)} / ${formatAmplitude(peak.amp, "Vpk")}`)
                  .join(" · ")}`;
              })()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.bandRms")}
            </Text>
            <Input
              testID="spectrum-band-lo"
              class="text-foreground"
              value={bandLoInput()}
              placeholder={t("scope.bandLow")}
              onChange={(e) => bandLoInput.set(e.value)}
              style={{
                width: 74,
                height: 24,
                paddingLeft: 6,
                paddingRight: 6,
                fontSize: 10,
                borderRadius: 5,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.24)",
                backgroundColor: "rgba(127,127,127,0.06)",
              }}
            />
            <Text class="text-muted-foreground" style={{ fontSize: 10 }}>
              –
            </Text>
            <Input
              testID="spectrum-band-hi"
              class="text-foreground"
              value={bandHiInput()}
              placeholder={t("scope.bandHigh")}
              onChange={(e) => bandHiInput.set(e.value)}
              style={{
                width: 74,
                height: 24,
                paddingLeft: 6,
                paddingRight: 6,
                fontSize: 10,
                borderRadius: 5,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.24)",
                backgroundColor: "rgba(127,127,127,0.06)",
              }}
            />
            <Text
              testID="spectrum-band-rms"
              class="text-foreground"
              style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}
            >
              {Number.isFinite(view()?.bandRms ?? NaN)
                ? formatAmplitude(view()!.bandRms, "Vrms")
                : ""}
            </Text>
          </View>

          <If when={warnings().length > 0}>
            <Text
              testID="spectrum-warnings"
              style={{ fontSize: 10, color: "#d97706" }}
            >
              {`${t("scope.spectrumWarnings")} ${warnings().join(t("common.listSeparator"))}`}
            </Text>
          </If>

          <Canvas
            testID="spectrum-canvas"
            role="image"
            accessibilityLabel={t("scope.spectrum")}
            style={{ flex: 1, width: "100%", minHeight: 120 }}
            draw={(cx, { width, height }) => {
              const v = view();
              const currentScale = scale();
              const theme = props.theme();
              if (!v || v.loading || !v.amp.length) return;
              const dark = isDark(theme);
              const padLeft = 46;
              const padRight = 12;
              const padTop = 10;
              const padBottom = 18;
              const plotW = width - padLeft - padRight;
              const plotH = height - padTop - padBottom;
              if (!(plotW > 0) || !(plotH > 0)) return;
              const font = `${theme.fontSize}px ${theme.fontFamily}`;
              const series = currentScale === "vpk" ? v.amp : currentScale === "db" ? v.db : v.psd;
              let maxY = -Infinity;
              for (const value of series) {
                if (Number.isFinite(value) && value > maxY) maxY = value;
              }
              if (!Number.isFinite(maxY)) maxY = currentScale === "db" ? 0 : 1;
              let minY = 0;
              if (currentScale === "db") {
                minY = Math.max(-200, maxY - 80);
                if (maxY <= minY) maxY = minY + 1;
              } else if (maxY <= 0) {
                maxY = 1;
              } else {
                maxY *= 1.08;
              }
              const yOf = (value: number) => {
                const clamped = Math.max(minY, Math.min(maxY, value));
                return padTop + ((maxY - clamped) / (maxY - minY || 1)) * plotH;
              };
              cx.font = font;
              cx.lineWidth = 1;
              cx.strokeStyle = theme.grid;
              cx.fillStyle = theme.muted;
              cx.textAlign = "right";
              cx.textBaseline = "middle";
              for (let i = 0; i <= 4; i++) {
                const value = maxY - (i * (maxY - minY)) / 4;
                const y = Math.round(yOf(value)) + 0.5;
                cx.beginPath();
                cx.moveTo(padLeft, y);
                cx.lineTo(padLeft + plotW, y);
                cx.stroke();
                let label = "";
                if (currentScale === "db") label = `${value.toFixed(0)} dB`;
                else if (currentScale === "vpk") label = formatAmplitude(value, "V");
                else label = formatAmplitude(value, "V²/Hz");
                cx.fillText(label, padLeft - 5, y);
              }
              const nyquist = v.binHz * (series.length - 1);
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
              const bins = series;
              const cols = Math.max(1, Math.min(Math.round(plotW * 2), bins.length));
              const span = bins.length / cols;
              cx.beginPath();
              for (let c = 0; c < cols; c++) {
                const from = Math.floor(c * span);
                const to = Math.max(from + 1, Math.floor((c + 1) * span));
                let peak = -Infinity;
                for (let i = from; i < to && i < bins.length; i++) {
                  if (Number.isFinite(bins[i]) && bins[i] > peak) peak = bins[i];
                }
                if (!Number.isFinite(peak)) peak = minY;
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
