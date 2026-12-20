import { effect, Scroll, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { channelColor, channelLabel, formatFrequencyHz, formatTimeValue, meta } from "./scopeData";
import { defaultChannelName } from "./i18n";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

export interface AutoMeasureRow {
  channel: number;
  values: number[];
}

export interface AutoMeasureView {
  loading: boolean;
  rangeLabel: string;
  rows: AutoMeasureRow[];
}

const formatVoltage = (value: number | undefined) =>
  Number.isFinite(value) ? (value as number).toFixed(3) : "—";

const formatDuration = (value: number | undefined) =>
  Number.isFinite(value) ? formatTimeValue(value as number, value as number) : "—";

export const AUTO_MEASURE_WINDOW_ID = "auto-measure-popout";
const WINDOW_ID = AUTO_MEASURE_WINDOW_ID;

export interface AutoMeasurePanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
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

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <AutoMeasurePanel
            open={() => true}
            mode="window"
            stats={props.stats}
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
      headerExtra={() => (
        <Text
          testID="auto-measure-range"
          class="text-muted-foreground"
          style={{ fontSize: 10, color: token("muted-foreground") }}
        >
          {props.stats()?.rangeLabel ?? ""}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() =>
        props.stats() === null || props.stats()?.loading ? (
          <Text testID="auto-measure-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
            {t("scope.calculating")}
          </Text>
        ) : (
          <Scroll style={{ flex: 1 }}>
            <View style={{ flexDirection: "column", gap: 6 }}>
              <Each of={props.stats()?.rows ?? []} key={(row) => row.channel}>
                {(row) => {
                  const r = row();
                  const values = r.values;
                  const ink = () => channelColor(r.channel, isDark(props.theme()));
                  const channelCount = meta()?.channels ?? 0;
                  const name = props.channelNames()[r.channel] ?? defaultChannelName(r.channel, channelCount);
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
                          {name}
                        </Text>
                      </View>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Vpp ${formatVoltage(values[2])} · Vmax ${formatVoltage(values[1])} · Vmin ${formatVoltage(values[0])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Freq ${formatFrequencyHz(values[5] ?? NaN)} · Duty ${
                          Number.isFinite(values[6]) ? `${(values[6] as number).toFixed(1)}%` : "—"
                        }`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Mean ${formatVoltage(values[3])} · RMS ${formatVoltage(values[4])} · AC RMS ${formatVoltage(values[7])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Period ${formatDuration(values[11])} · Rise ${formatDuration(values[12])} · Fall ${formatDuration(values[13])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Pulse+ ${formatDuration(values[14])} · Pulse− ${formatDuration(values[15])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Top ${formatVoltage(values[8])} · Base ${formatVoltage(values[9])} · Vamp ${formatVoltage(values[10])}`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Overshoot ${
                          Number.isFinite(values[16]) ? `${(values[16] as number).toFixed(2)}%` : "—"
                        } · Preshoot ${
                          Number.isFinite(values[17]) ? `${(values[17] as number).toFixed(2)}%` : "—"
                        }`}
                      </Text>
                      <Text
                        class="text-foreground"
                        style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}
                      >
                        {`Edges ↑ ${
                          Number.isFinite(values[18]) ? Math.round(values[18] as number) : "—"
                        } · ↓ ${Number.isFinite(values[19]) ? Math.round(values[19] as number) : "—"}`}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        )
      }
    />
  );
}
