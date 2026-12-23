import { computed, signal, Text, token, View, Scroll, type Signal } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { parseRangeValue } from "./scope/rangeSettings";
import { formatTimeAdaptive, type MeasurementSettings } from "./scopeData";

export function Chip(props: { id: string; title: string; selected?: boolean; run: () => void }) {
  return (
    <View testID={props.id} role="button" accessibilityLabel={props.title}
      accessibilityState={{ selected: !!props.selected }} onPress={props.run}
      style={{ paddingHorizontal: 7, paddingVertical: 5, borderRadius: 5, cursor: "pointer",
        backgroundColor: props.selected ? "#2563eb" : "rgba(127,127,127,0.1)" }}
      hoverStyle={{ opacity: 0.78 }}>
      <Text style={{ fontSize: 11, fontWeight: "600", color: props.selected ? "#fff" : token("foreground") }}>{props.title}</Text>
    </View>
  );
}

export const chipRow = { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, flexWrap: "wrap" as const };
export const small = { fontSize: 11, color: token("muted-foreground") };
export function settingsText(s: MeasurementSettings) {
  const suffix = s.absolute ? " V" : "%";
  const fixed3 = (value: number) => (Number.isFinite(value) ? value.toFixed(3) : "—");
  return (
    s.levels.map(fixed3).join(" / ") +
    suffix +
    (s.hysteresis ? " · H " + fixed3(s.hysteresis) + suffix : "")
  );
}

export function ThresholdEditor(props: { settings: Signal<MeasurementSettings>; close: () => void }) {
  const initial = props.settings();
  const absolute = signal(initial.absolute);
  const draft = signal([...initial.levels, initial.hysteresis].map(String));
  const error = signal(false);
  const preset = (volts: boolean, low: number) => {
    absolute.set(volts);
    draft.set(volts ? ["0.3", "1.5", "2.7", "0"] : [String(low), "50", String(100 - low), "0"]);
    error.set(false);
  };
  const save = () => {
    const parsed = draft().map(raw => absolute() ? parseRangeValue(raw, { scale: 1, suffix: "V" })
      : raw.trim() ? Number(raw) : null);
    const [a,b,c,h] = parsed;
    if (a === null || b === null || c === null || h === null || !parsed.every(Number.isFinite) ||
        !(a < b && b < c) || (!absolute() && (a < 0 || c > 100)) || h < 0 || h > Math.min(b-a,c-b)) {
      error.set(true);
      return;
    }
    props.settings.set({ ...props.settings(), absolute: absolute(), levels: [a,b,c], hysteresis: h });
    props.close();
  };
  return (
    <Scroll style={{ flex: 1 }}>
      <View style={{ gap: 7 }}>
        <View style={chipRow}>
          <Chip id="levels-10" title="10–90%" run={() => preset(false, 10)} />
          <Chip id="levels-20" title="20–80%" run={() => preset(false, 20)} />
          <Chip id="levels-v" title={t("measure.absolute")} selected={absolute()} run={() => preset(true, 0)} />
        </View>
        {["low", "mid", "high", "hysteresis"].map((key, index) => (
          <View style={chipRow}>
            <Text style={{ ...small, width: 115 }}>{t((["measure.low", "measure.mid", "measure.high", "measure.hysteresis"] as const)[index]) + (absolute() ? " (V)" : " (%)")}</Text>
            <Input testID={`level-${key}`} value={draft()[index]} selectTextOnFocus onSubmit={save}
              onChange={e => { draft.set(draft().map((v,i) => i === index ? e.value : v)); error.set(false); }}
              style={{ flex: 1, height: 26, paddingLeft: 6, borderWidth: 1, borderColor: "rgba(127,127,127,0.3)",
                borderRadius: 4, color: token("foreground"), fontSize: 12 }} />
          </View>
        ))}
        <Text style={small}>{t("measure.levelHint")}</Text>
        <If when={error()}><Text style={{ ...small, color: "#dc4848" }}>{t("measure.invalid")}</Text></If>
        <View style={chipRow}>
          <Chip id="levels-cancel" title={t("common.cancel")} run={props.close} />
          <Chip id="levels-save" title={t("common.save")} selected run={save} />
        </View>
      </View>
    </Scroll>
  );
}

export function TimingRows(props: { channel: number; values: () => number[]; jump: (time: number, channel: number, duration: number) => void }) {
  return (
    <View style={{ gap: 7 }}>
      {["Period", "Rise", "Fall", "Pulse+", "Pulse−"].map((title, i) => {
        const details = computed(() => props.values().slice(22 + i * 7, 29 + i * 7));
        const label = (k: number) => formatTimeAdaptive(details()[k], 5);
        const jump = (k: number) => props.jump(details()[k + 4], props.channel, details()[k]);
        return (
          <If when={details()[0] > 0}>
            <View style={{ gap: 3 }}>
              <Text style={{ fontSize: 11, color: token("foreground") }}>{`${title}   n=${details()[0]}   μ ${label(2)}   σ ${label(4)}`}</Text>
              <View style={chipRow}>
                <Chip id={`stat-min-${props.channel}-${i}`} title={"↗ Min " + label(1)} run={() => jump(1)} />
                <Chip id={`stat-max-${props.channel}-${i}`} title={"↗ Max " + label(3)} run={() => jump(3)} />
              </View>
            </View>
          </If>
        );
      })}
      <If when={![22,29,36,43,50].some(i => props.values()[i] > 0)}>
        <Text style={small}>{t("measure.noTiming")}</Text>
      </If>
    </View>
  );
}

export interface GateBinding {
  follow: Signal<boolean>;
  name: () => string;
  range: () => [number, number] | null;
}

export function GateSwitch(props: { binding: GateBinding; id: string }) {
  const { follow, range, name } = props.binding;
  return (
    <View style={chipRow}>
      <Chip id={props.id} title={t("measure.follow")} selected={follow()} run={() => follow.set(!follow())} />
      <If when={follow()}>
        <Text style={{ ...small, flex: 1 }}>{name() + (range() && range()![1] <= range()![0] ? " · " + t("scope.gateZero") : "")}</Text>
      </If>
    </View>
  );
}
