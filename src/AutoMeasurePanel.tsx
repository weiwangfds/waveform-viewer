import { computed, signal, type Signal, effect, Scroll, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { channelColor, channelLabel, formatFrequencyHz, formatTimeAdaptive, formatTimeValue, meta } from "./scopeData";
import type { MeasurementGate } from "./scope/guides";
import { formatVoltage as scaledVoltage, voltageUnitFor } from "./scope/rangeSettings";
import { Chip, chipRow, small, settingsText, ThresholdEditor, TimingRows } from "./MeasurementControls";
import type { MeasurementSettings } from "./scopeData";
import { defaultChannelName } from "./i18n";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

export interface AutoMeasureRow {
  channel: number;
  values: number[];
}

export interface AutoMeasureView {
  loading: boolean;
  message?: string;
  interval?: number;
  total?: number;
  used?: number;
  pair?: MeasurementGate;
  rangeLabel: string;
  rows: AutoMeasureRow[];
}

const formatVoltage = (value: number | undefined) => {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return value !== 0 && Math.abs(value) < 0.01
    ? scaledVoltage(value, voltageUnitFor(value, value)) : value.toFixed(3) + " V";
};

const formatDuration = (value: number | undefined) =>
  Number.isFinite(value) ? formatTimeValue(value as number, value as number) : "—";

export const AUTO_MEASURE_WINDOW_ID = "auto-measure-popout";
const WINDOW_ID = AUTO_MEASURE_WINDOW_ID;

export interface AutoMeasurePanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  gates: Accessor<MeasurementGate[]>;
  gate: Signal<number | null>;
  settings: Signal<MeasurementSettings>;
  highlight: Signal<number | null>;
  onJump: (time: number, channel: number, duration: number) => void;
  stats: Accessor<AutoMeasureView | null>;
  channelNames: Accessor<string[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onOpenChange?: (open: boolean) => void;
}

export function AutoMeasurePanel(props: AutoMeasurePanelProps) {
  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const choosing = signal(false);
  const editing = signal(false);
  const timing = signal(false);
  const endpoint = (row: AutoMeasureRow, first: boolean) => row.values[first !== !!props.stats()?.pair?.reversed ? 20 : 21];
  const emphasize = (ch: number) => props.highlight.set(props.highlight() === ch ? null : ch);
  const voltage = (v: number) => v === 0 ? "0.000 V" : Number.isFinite(v) ? scaledVoltage(v, voltageUnitFor(v, v)) : "—";
  const column = { flex: 1, fontSize: 11, color: token("foreground") };
  const options = computed(() => [
    { id: null, label: t("scope.gateView") },
    { id: 0, label: t("scope.gateAll") },
    ...props.gates(),
  ]);
  const selected = () => options().find(option => option.id === props.gate())?.label ?? "Δt —";
  const intervalLabel = () => {
    const dt = props.stats()?.interval;
    return dt ? "Δt  " + formatTimeAdaptive(dt, 6) + "    ·    1/|Δt|  " + formatFrequencyHz(1e6 / dt) : "";
  };
  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <AutoMeasurePanel
            open={() => true}
            mode="window"
            stats={props.stats}
            gate={props.gate}
            settings={props.settings}
            onJump={props.onJump}
            highlight={props.highlight}
            gates={props.gates}
            channelNames={props.channelNames}
            theme={props.theme}
            container={props.container}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.autoMeasure"),
          defaultSize: { width: 380, height: 520 },
          minSize: { width: 260, height: 220 },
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
      title={t("scope.autoMeasure")}
      testID={props.mode === "window" ? "auto-measure-window" : "auto-measure-panel"}
      container={props.container}
      defaultWidth={342}
      defaultHeight={500}
      minWidth={250}
      minHeight={200}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, gap: 6 }}>
          <View role="button" testID="auto-range-select" accessibilityLabel={selected()}
            onPress={() => { editing.set(false); choosing.set(!choosing()); }}
            style={{ flexDirection: "row", gap: 6, alignItems: "center", cursor: "pointer",
              padding: 6, borderRadius: 5, backgroundColor: "rgba(127,127,127,0.10)" }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}>{selected()}</Text>
              <If when={!!intervalLabel()}>
                <Text style={{ fontSize: 11, fontWeight: "600", color: token("foreground") }}>{intervalLabel()}</Text>
              </If>
              <If when={!!props.stats()?.rangeLabel}>
                <Text testID="auto-measure-range" style={{ fontSize: 11, color: token("muted-foreground") }}>
                  {props.stats()?.rangeLabel ?? ""}
                </Text>
              </If>
            </View>
            <Text style={{ fontSize: 11, color: token("foreground") }}>{choosing() ? "▴" : "▾"}</Text>
          </View>
          <View style={chipRow}>
            <Chip id="measure-quick" title={t("measure.quick")} selected={!props.settings().exact}
              run={() => props.settings.set({ ...props.settings(), exact: false })} />
            <Chip id="measure-exact" title={t("measure.exact")} selected={props.settings().exact}
              run={() => props.settings.set({ ...props.settings(), exact: true })} />
            <Chip id="measure-levels" title={t("measure.levels")} selected={editing()}
              run={() => { choosing.set(false); editing.set(!editing()); }} />
            <Chip id="measure-timing" title={t("measure.stats")} selected={timing()}
              run={() => { choosing.set(false); editing.set(false); timing.set(!timing()); }} />
          </View>
          {editing() ? (
            <ThresholdEditor settings={props.settings} close={() => editing.set(false)} />
          ) : choosing() ? (
            <Scroll style={{ flex: 1 }}>
              <Each of={options()} key={option => option.id ?? "view"}>
                {option => (
                  <View role="button" testID={`auto-range-${option().id ?? "view"}`}
                    onPress={() => { props.gate.set(option().id); choosing.set(false); }}
                    style={{ padding: 8, cursor: "pointer", borderRadius: 4 }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}>
                    <Text style={{ fontSize: 12, color: token("foreground") }}>
                      {(props.gate() === option().id ? "✓  " : "    ") + option().label}
                    </Text>
                  </View>
                )}
              </Each>
            </Scroll>
          ) : !props.stats() || props.stats()?.loading || props.stats()?.message ? (
            <Text testID={props.stats()?.message ? "auto-measure-message" : "auto-measure-loading"}
              style={{ fontSize: 11, color: token("muted-foreground") }}>
              {props.stats()?.message || t("scope.calculating")}
            </Text>
          ) : (
            <Scroll style={{ flex: 1 }}>
              <View style={{ flexDirection: "column", gap: 6 }}>
                <Text style={small}>{t("measure.points", { used: props.stats()?.used ?? 0, total: props.stats()?.total ?? 0 }) + " · " + settingsText(props.settings())}</Text>
                <If when={props.stats()?.used !== props.stats()?.total}>
                  <Text style={small}>{t("measure.estimate")}</Text>
                </If>
                <If when={!!props.stats()?.pair}>
                  <View style={{ gap: 4, paddingBottom: 5, borderBottomWidth: 1, borderBottomColor: "rgba(127,127,127,0.16)" }}>
                    <View style={chipRow}>
                      <Text style={{ ...small, width: 42 }}>CH</Text>
                      <Text style={column}>{props.stats()?.pair?.first ?? ""}</Text>
                      <Text style={column}>{props.stats()?.pair?.second ?? ""}</Text>
                      <Text style={column}>ΔV (2−1)</Text>
                    </View>
                    <Each of={props.stats()?.rows ?? []} key={row => row.channel}>
                      {row => (
                        <View testID={`endpoints-${row().channel}`} role="button"
                          accessibilityState={{ selected: props.highlight() === row().channel }}
                          onPress={() => emphasize(row().channel)}
                          style={{ ...chipRow, cursor: "pointer", paddingVertical: 2,
                            backgroundColor: props.highlight() === row().channel ? "rgba(59,130,246,0.12)" : "transparent" }}
                          hoverStyle={{ backgroundColor: "rgba(59,130,246,0.08)" }}>
                          <Text style={{ width: 42, fontSize: 11, fontWeight: "700", color: channelColor(row().channel, isDark(props.theme())) }}>
                            {channelLabel(row().channel, meta()?.channels ?? 0)}
                          </Text>
                          <Text style={column}>{voltage(endpoint(row(), true))}</Text>
                          <Text style={column}>{voltage(endpoint(row(), false))}</Text>
                          <Text style={column}>{voltage(endpoint(row(), false) - endpoint(row(), true))}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
                <Each of={props.stats()?.rows ?? []} key={(row) => row.channel}>
                  {(row) => {
                    const r = row();
                    const values = () => row().values;
                    const ink = () => channelColor(r.channel, isDark(props.theme()));
                    const channelCount = meta()?.channels ?? 0;
                    const name = () => props.channelNames()[r.channel] ?? defaultChannelName(r.channel, channelCount);
                    return (
                      <View
                        testID={`auto-measure-${r.channel}`}
                        style={{
                          flexDirection: "column",
                          gap: 1,
                          paddingBottom: 5,
                          borderBottomWidth: 1,
                          borderBottomColor: "rgba(127,127,127,0.14)",
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ink() }} />
                          <Text style={{ fontSize: 11, fontWeight: "700", color: ink() }}>
                            {channelLabel(r.channel, channelCount)}
                          </Text>
                          <Text
                            class="text-muted-foreground"
                            style={{ fontSize: 10, color: token("muted-foreground") }}
                          >
                            {name()}
                          </Text>
                        </View>
                        <If when={timing()}>
                          <TimingRows channel={r.channel} values={values} jump={props.onJump} />
                        </If>
                        <If when={!timing()}>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Vpp ${formatVoltage(values()[2])} · Vmax ${formatVoltage(values()[1])} · Vmin ${formatVoltage(values()[0])}`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Freq ${formatFrequencyHz(values()[5] ?? NaN)} · Duty ${
                              Number.isFinite(values()[6]) ? `${(values()[6] as number).toFixed(3)}%` : "—"
                            }`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Mean ${formatVoltage(values()[3])} · RMS ${formatVoltage(values()[4])} · AC RMS ${formatVoltage(values()[7])}`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Period ${formatDuration(values()[11])} · Rise ${formatDuration(values()[12])} · Fall ${formatDuration(values()[13])}`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Pulse+ ${formatDuration(values()[14])} · Pulse− ${formatDuration(values()[15])}`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Top ${formatVoltage(values()[8])} · Base ${formatVoltage(values()[9])} · Vamp ${formatVoltage(values()[10])}`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Overshoot ${
                              Number.isFinite(values()[16]) ? `${(values()[16] as number).toFixed(3)}%` : "—"
                            } · Preshoot ${
                              Number.isFinite(values()[17]) ? `${(values()[17] as number).toFixed(3)}%` : "—"
                            }`}
                          </Text>
                          <Text
                            class="text-foreground"
                            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                          >
                            {`Edges ↑ ${
                              Number.isFinite(values()[18]) ? Math.round(values()[18] as number) : "—"
                            } · ↓ ${Number.isFinite(values()[19]) ? Math.round(values()[19] as number) : "—"}`}
                          </Text>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          )}
        </View>
      )}
    />
  );
}
