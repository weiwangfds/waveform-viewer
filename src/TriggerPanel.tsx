import { GateSwitch, type GateBinding } from "./MeasurementControls";
import { computed, effect, Scroll, signal, Text, token, View, type Accessor } from "nsh";
import { Chip, chipRow, small } from "./MeasurementControls";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  channelColor,
  channelIds,
  channelLabel,
  computeTriggerEvents,
  formatTimeAdaptive,
  mathRevision,
  meta,
} from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "trigger-popout";
const MAX_CONDITIONS = 4;
const OPS = [
  { id: 0, label: ">" },
  { id: 1, label: "<" },
  { id: 2, label: "=" },
] as const;

type TriggerMode =
  | "level"
  | "transition"
  | "pulsewidth"
  | "glitch"
  | "runt"
  | "dropout"
  | "window"
  | "slew";

const MODES = [
  { id: "level", code: 0, labelKey: "scope.triggerLevel" },
  { id: "transition", code: 1, labelKey: "scope.triggerTransition" },
  { id: "pulsewidth", code: 2, labelKey: "scope.triggerPulseWidth" },
  { id: "glitch", code: 3, labelKey: "scope.triggerGlitch" },
  { id: "runt", code: 4, labelKey: "scope.triggerRunt" },
  { id: "dropout", code: 5, labelKey: "scope.triggerDropout" },
  { id: "window", code: 6, labelKey: "scope.triggerWindow" },
  { id: "slew", code: 7, labelKey: "scope.triggerSlew" },
] as const;

const MODE_CODES: Record<TriggerMode, number> = {
  level: 0,
  transition: 1,
  pulsewidth: 2,
  glitch: 3,
  runt: 4,
  dropout: 5,
  window: 6,
  slew: 7,
};

export interface TriggerCondition {
  id: number;
  channel: number;
  mode: TriggerMode;
  op1: number;
  op2: number;
}

interface TriggerDraft {
  value1: string;
  value2: string;
  value3: string;
}

const defaultDraft = (): TriggerDraft => ({ value1: "0", value2: "0", value3: "0" });

const conditions = signal<TriggerCondition[]>([
  { id: 1, channel: 0, mode: "level", op1: 0, op2: 0 },
]);
const drafts = signal<Record<number, TriggerDraft>>({
  1: defaultDraft(),
});
const nextConditionId = signal(2);
const triggerLogic = signal(0);

const updateCondition = (id: number, patch: Partial<TriggerCondition>) => {
  conditions.update((list) =>
    list.map((condition) => (condition.id === id ? { ...condition, ...patch } : condition)),
  );
};

const updateValue = (id: number, which: "value1" | "value2" | "value3", value: string) => {
  drafts.update((all) => ({
    ...all,
    [id]: { ...(all[id] ?? defaultDraft()), [which]: value },
  }));
};

const selectMode = (condition: TriggerCondition, mode: TriggerMode) => {
  updateCondition(condition.id, { mode });
  const current = drafts()[condition.id] ?? defaultDraft();
  const v1 = Number.parseFloat(current.value1 || "0");
  const v2 = Number.parseFloat(current.value2 || "0");
  const v3 = Number.parseFloat(current.value3 || "0");
  const next = { ...current };
  if (mode === "pulsewidth" || mode === "glitch" || mode === "dropout") {
    if (!(v2 > 0)) next.value2 = "1";
  } else if (mode === "runt" || mode === "window") {
    if (!(v2 > (Number.isFinite(v1) ? v1 : 0))) {
      next.value2 = String((Number.isFinite(v1) ? v1 : 0) + (mode === "window" ? 1 : 1));
    }
  } else if (mode === "slew") {
    if (!(v2 > (Number.isFinite(v1) ? v1 : 0))) {
      next.value2 = String((Number.isFinite(v1) ? v1 : 0) + 1);
    }
    if (!(v3 > 0)) next.value3 = "1";
  }
  drafts.update((all) => ({ ...all, [condition.id]: next }));
};

const addCondition = () => {
  if (conditions().length >= MAX_CONDITIONS) return;
  const id = nextConditionId();
  nextConditionId.set(id + 1);
  drafts.update((all) => ({ ...all, [id]: defaultDraft() }));
  conditions.update((list) => [...list, { id, channel: 0, mode: "level", op1: 0, op2: 0 }]);
};

const removeCondition = (id: number) => {
  if (conditions().length <= 1) return;
  drafts.update((all) => {
    const next = { ...all };
    delete next[id];
    return next;
  });
  conditions.update((list) => list.filter((condition) => condition.id !== id));
};

export interface TriggerPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  gate: GateBinding;
  range: Accessor<[number, number]>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
  onJump: (time: number, channels: number[]) => void;
  onOpenChange?: (open: boolean) => void;
}

const pageSize = 500;
interface TriggerRequest {
  page: number;
  query: string;
  conditions: number[];
  logic: number;
  range: [number, number];
  key: string;
}

interface TriggerView {
  loading: boolean;
  job: TriggerRequest;
  total: number;
  error?: boolean;
  events: { index: number; time: number }[];
}

function TriggerBody(props: {
  navigate: (page: number) => void;
  invalid: Accessor<boolean>;
  view: Accessor<TriggerView | null>;
  visibleChannels: Accessor<boolean[]>;
  theme: Accessor<ChartTheme>;
  onJump: (time: number, channels: number[]) => void;
}) {
  const channelCount = computed(() => meta()?.channels ?? 0);
  const channelChoices = computed(() => {
    const count = channelCount();
    return channelIds(count).filter((index) => index < count || props.visibleChannels()[index]);
  });

  const choiceButtons = (
    index: number,
    labels: [string, string],
    cond: TriggerCondition,
  ) => (
    <Each of={[0, 1]}>
      {(item) => {
        const choice = item();
        const active = () => cond.op2 === choice;
        return (
          <View
            role="button"
            testID={`trigger-choice-${index}-${choice}`}
            accessibilityLabel={labels[choice]}
            accessibilityState={{ selected: active() }}
            onPress={() => updateCondition(cond.id, { op2: choice })}
            style={{
              paddingLeft: 7,
              paddingRight: 7,
              paddingTop: 2,
              paddingBottom: 2,
              borderRadius: 5,
              cursor: "pointer",
              borderWidth: 1,
              borderColor: active() ? "#3b82f6" : "rgba(127,127,127,0.18)",
              backgroundColor: active() ? "rgba(59,130,246,0.18)" : "rgba(127,127,127,0.06)",
            }}
          >
            <Text style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}>
              {labels[choice]}
            </Text>
          </View>
        );
      }}
    </Each>
  );

  const draftInput = (index: number, which: "value1" | "value2" | "value3", cond: TriggerCondition) => (
    <Input
      testID={`trigger-${which}-${index}`}
      class="text-foreground border border-border bg-background"
      defaultValue={drafts()[cond.id]?.[which] ?? "0"}
      onChange={(e) => updateValue(cond.id, which, e.value)}
      style={{
        width: 68,
        height: 25,
        paddingLeft: 7,
        paddingRight: 7,
        fontSize: 11,
        borderRadius: 5,
      }}
    />
  );

  const paramLabel = (key: Parameters<typeof t>[0]) => (
    <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
      {t(key)}
    </Text>
  );

  const polarityLabels = (mode: TriggerMode): [string, string] => {
    if (mode === "runt") return [t("scope.triggerPositive"), t("scope.triggerNegative")];
    if (mode === "window") return [t("scope.triggerInside"), t("scope.triggerOutside")];
    if (mode === "slew") return [t("scope.triggerRising"), t("scope.triggerFalling")];
    return [t("scope.triggerHigh"), t("scope.triggerLow")];
  };

  const opButtons = (index: number, which: "op1" | "op2", cond: TriggerCondition) => (
    <Each of={OPS}>
      {(item) => {
        const op = item();
        const active = () => (which === "op1" ? cond.op1 : cond.op2) === op.id;
        return (
          <View
            role="button"
            testID={`trigger-${which}-${index}-${op.id}`}
            accessibilityLabel={op.label}
            accessibilityState={{ selected: active() }}
            onPress={() =>
              updateCondition(cond.id, which === "op1" ? { op1: op.id } : { op2: op.id })
            }
            style={{
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 5,
              cursor: "pointer",
              borderWidth: 1,
              borderColor: active() ? "#3b82f6" : "rgba(127,127,127,0.18)",
              backgroundColor: active() ? "#3b82f6" : "rgba(127,127,127,0.06)",
            }}
          >
            <Text
              style={{
                fontSize: 11,
                fontWeight: "700",
                color: active() ? "#ffffff" : token("muted-foreground"),
              }}
            >
              {op.label}
            </Text>
          </View>
        );
      }}
    </Each>
  );

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
        <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {t("scope.triggerLogic")}
        </Text>
        <View
          role="button"
          testID="trigger-logic-0"
          accessibilityLabel={t("scope.triggerAll")}
          accessibilityState={{ selected: triggerLogic() === 0 }}
          onPress={() => triggerLogic.set(0)}
          style={{
            paddingLeft: 7,
            paddingRight: 7,
            paddingTop: 3,
            paddingBottom: 3,
            borderRadius: 5,
            cursor: "pointer",
            borderWidth: 1,
            borderColor: triggerLogic() === 0 ? "#3b82f6" : "rgba(127,127,127,0.18)",
            backgroundColor: triggerLogic() === 0 ? "#3b82f6" : "rgba(127,127,127,0.06)",
          }}
        >
          <Text
            style={{
              fontSize: 10,
              fontWeight: triggerLogic() === 0 ? "700" : "500",
              color: triggerLogic() === 0 ? "#ffffff" : token("muted-foreground"),
            }}
          >
            {t("scope.triggerAll")}
          </Text>
        </View>
        <View
          role="button"
          testID="trigger-logic-1"
          accessibilityLabel={t("scope.triggerAny")}
          accessibilityState={{ selected: triggerLogic() === 1 }}
          onPress={() => triggerLogic.set(1)}
          style={{
            paddingLeft: 7,
            paddingRight: 7,
            paddingTop: 3,
            paddingBottom: 3,
            borderRadius: 5,
            cursor: "pointer",
            borderWidth: 1,
            borderColor: triggerLogic() === 1 ? "#3b82f6" : "rgba(127,127,127,0.18)",
            backgroundColor: triggerLogic() === 1 ? "#3b82f6" : "rgba(127,127,127,0.06)",
          }}
        >
          <Text
            style={{
              fontSize: 10,
              fontWeight: triggerLogic() === 1 ? "700" : "500",
              color: triggerLogic() === 1 ? "#ffffff" : token("muted-foreground"),
            }}
          >
            {t("scope.triggerAny")}
          </Text>
        </View>
        <If when={conditions().length < MAX_CONDITIONS}>
          <View
            role="button"
            testID="trigger-add"
            accessibilityLabel={t("scope.triggerAdd")}
            onPress={addCondition}
            style={{
              marginLeft: "auto",
              paddingLeft: 8,
              paddingRight: 8,
              paddingTop: 3,
              paddingBottom: 3,
              borderRadius: 5,
              cursor: "pointer",
              borderWidth: 1,
              borderColor: "rgba(59,130,246,0.45)",
              backgroundColor: "rgba(59,130,246,0.12)",
            }}
          >
            <Text style={{ fontSize: 10, fontWeight: "700", color: token("foreground") }}>
              + {t("scope.triggerAdd")}
            </Text>
          </View>
        </If>
      </View>

      <Scroll style={{ maxHeight: 260 }}>
        <View style={{ flexDirection: "column", gap: 6 }}>
          <Each
            of={conditions()}
            key={(condition) =>
              `${condition.id}:${condition.channel}:${condition.mode}:${condition.op1}:${condition.op2}`
            }
          >
            {(item, index) => {
              const cond = item();
              const i = index();
              return (
                <View
                  testID={`trigger-condition-${i}`}
                  style={{
                    flexDirection: "column",
                    gap: 4,
                    paddingLeft: 7,
                    paddingRight: 7,
                    paddingTop: 5,
                    paddingBottom: 5,
                    borderRadius: 6,
                    backgroundColor: "rgba(127,127,127,0.05)",
                    borderWidth: 1,
                    borderColor: "rgba(127,127,127,0.12)",
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                    <Text class="text-muted-foreground" style={{ fontSize: 10, width: 18, color: token("muted-foreground") }}>
                      {`#${i + 1}`}
                    </Text>
                    <Each of={channelChoices()}>
                      {(choice) => {
                        const ch = choice();
                        const active = () => cond.channel === ch;
                        return (
                          <View
                            role="button"
                            testID={`trigger-channel-${i}-${ch}`}
                            accessibilityLabel={channelLabel(ch, channelCount())}
                            accessibilityState={{ selected: active() }}
                            onPress={() => updateCondition(cond.id, { channel: ch })}
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 2,
                              paddingBottom: 2,
                              borderRadius: 5,
                              cursor: "pointer",
                              borderWidth: 1,
                              borderColor: active() ? channelColor(ch, isDark(props.theme())) : "rgba(127,127,127,0.18)",
                              backgroundColor: active() ? channelColor(ch, isDark(props.theme())) : "rgba(127,127,127,0.06)",
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: "700",
                                color: active() ? "#ffffff" : token("foreground"),
                              }}
                            >
                              {channelLabel(ch, channelCount())}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                    <If when={conditions().length > 1}>
                      <View
                        role="button"
                        testID={`trigger-remove-${i}`}
                        accessibilityLabel={t("scope.triggerRemove")}
                        onPress={() => removeCondition(cond.id)}
                        style={{
                          marginLeft: "auto",
                          width: 20,
                          height: 20,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: 5,
                          cursor: "pointer",
                          borderWidth: 1,
                          borderColor: "rgba(127,127,127,0.2)",
                          backgroundColor: "rgba(127,127,127,0.06)",
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "700", color: token("muted-foreground") }}>×</Text>
                      </View>
                    </If>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                    <Each of={MODES}>
                      {(item) => {
                        const option = item();
                        const active = () => cond.mode === option.id;
                        return (
                          <View
                            role="button"
                            testID={`trigger-mode-${option.id}-${i}`}
                            accessibilityLabel={t(option.labelKey)}
                            accessibilityState={{ selected: active() }}
                            onPress={() => selectMode(cond, option.id)}
                            style={{
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 2,
                              paddingBottom: 2,
                              borderRadius: 5,
                              cursor: "pointer",
                              borderWidth: 1,
                              borderColor: active() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                              backgroundColor: active() ? "rgba(59,130,246,0.18)" : "rgba(127,127,127,0.06)",
                            }}
                          >
                            <Text style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}>
                              {t(option.labelKey)}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
                    <If when={cond.mode === "level"}>
                      {opButtons(i, "op1", cond)}
                      {draftInput(i, "value1", cond)}
                    </If>
                    <If when={cond.mode === "transition"}>
                      {paramLabel("scope.triggerFrom")}
                      {opButtons(i, "op1", cond)}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerTo")}
                      {opButtons(i, "op2", cond)}
                      {draftInput(i, "value2", cond)}
                    </If>
                    <If when={cond.mode === "pulsewidth"}>
                      {paramLabel("scope.triggerThreshold")}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerWidth")}
                      {opButtons(i, "op1", cond)}
                      {draftInput(i, "value2", cond)}
                      {choiceButtons(i, polarityLabels(cond.mode), cond)}
                    </If>
                    <If when={cond.mode === "glitch"}>
                      {paramLabel("scope.triggerThreshold")}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerWidth")}
                      {draftInput(i, "value2", cond)}
                      {choiceButtons(i, polarityLabels(cond.mode), cond)}
                    </If>
                    <If when={cond.mode === "runt" || cond.mode === "window"}>
                      {paramLabel("scope.triggerLowLevel")}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerHighLevel")}
                      {draftInput(i, "value2", cond)}
                      {choiceButtons(i, polarityLabels(cond.mode), cond)}
                    </If>
                    <If when={cond.mode === "dropout"}>
                      {paramLabel("scope.triggerThreshold")}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerTimeout")}
                      {draftInput(i, "value2", cond)}
                    </If>
                    <If when={cond.mode === "slew"}>
                      {paramLabel("scope.triggerLowLevel")}
                      {draftInput(i, "value1", cond)}
                      {paramLabel("scope.triggerHighLevel")}
                      {draftInput(i, "value2", cond)}
                      {paramLabel("scope.triggerSlewLimit")}
                      {opButtons(i, "op1", cond)}
                      {draftInput(i, "value3", cond)}
                      {choiceButtons(i, polarityLabels(cond.mode), cond)}
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>

      {props.invalid() ? (
        <Text testID="trigger-invalid" class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
          {t("scope.triggerInvalid")}
        </Text>
      ) : (() => {
        const v = props.view();
        if (!v || v.loading) {
          return (
            <Text testID="trigger-loading" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {t("scope.calculating")}
            </Text>
          );
        }
        if (v.error) return (
          <View style={chipRow}>
            <Text style={small}>{t("scope.triggerFailed")}</Text>
            <Chip id="trigger-retry" title={t("scope.retry")} run={() => props.navigate(v.job.page)} />
          </View>
        );
        if (v.events.length === 0) {
          return (
            <Text testID="trigger-empty" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {t("scope.triggerNoMatch")}
            </Text>
          );
        }
        return (
          <Scroll style={{ flex: 1 }}>
            <View style={{ flexDirection: "column", gap: 2 }}>
              <If when={v.total > pageSize}>
                <View style={chipRow}>
                  <If when={v.job.page > 0}>
                    <Chip id="trigger-prev" title={t("scope.prevPage")} run={() => props.navigate(v.job.page - 1)} />
                  </If>
                  <Text style={small}>{(v.job.page + 1) + " / " + Math.ceil(v.total / pageSize)}</Text>
                  <If when={(v.job.page + 1) * pageSize < v.total}>
                    <Chip id="trigger-next" title={t("scope.nextPage")} run={() => props.navigate(v.job.page + 1)} />
                  </If>
                </View>
              </If>
              <Each of={v.events} key={(event) => event.index}>
                {(item) => {
                  const event = item();
                  return (
                    <View
                      role="button"
                      testID={`trigger-event-${event.index}`}
                      accessibilityLabel={`${t("scope.trigger")} ${event.index + 1} ${formatTimeAdaptive(event.time)}`}
                      onPress={() =>
                        props.onJump(
                          event.time,
                          Array.from(new Set(conditions().map((condition) => condition.channel))),
                        )
                      }
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        paddingLeft: 6,
                        paddingRight: 6,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 5,
                        cursor: "pointer",
                        backgroundColor: "rgba(127,127,127,0.04)",
                      }}
                      hoverStyle={{ backgroundColor: "rgba(127,127,127,0.12)" }}
                      activeStyle={{ opacity: 0.75 }}
                    >
                      <Text class="text-muted-foreground" style={{ fontSize: 10, width: 30, color: token("muted-foreground") }}>
                        {`#${event.index + 1}`}
                      </Text>
                      <Text class="text-foreground" style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("foreground") }}>
                        {formatTimeAdaptive(event.time)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        );
      })()}
    </View>
  );
}

export function TriggerPanel(props: TriggerPanelProps) {
  const data = signal<{ key: string; values: number[] } | null>(null);
  const invalid = computed(() => {
    const values = drafts();
    return conditions().some((condition) => {
      const draft = values[condition.id];
      const value1 = Number.parseFloat(draft?.value1 ?? "");
      if (!Number.isFinite(value1)) return true;
      if (condition.mode === "level") return false;
      const value2 = Number.parseFloat(draft?.value2 ?? "");
      if (!Number.isFinite(value2)) return true;
      if (
        (condition.mode === "pulsewidth" ||
          condition.mode === "glitch" ||
          condition.mode === "dropout") &&
        !(value2 > 0)
      ) {
        return true;
      }
      if (
        (condition.mode === "runt" || condition.mode === "window" || condition.mode === "slew") &&
        !(value2 > value1)
      ) {
        return true;
      }
      if (condition.mode === "slew") {
        const value3 = Number.parseFloat(draft?.value3 ?? "");
        if (!Number.isFinite(value3) || !(value3 > 0)) return true;
      }
      return false;
    });
  });
  const paging = signal({ query: "", page: 0, revision: 0 });
  const request = computed<TriggerRequest | null>(() => {
    if (props.mode !== "window" && !props.open()) return null;
    if (invalid()) return null;
    const [x0, x1] = props.gate.follow() ? props.gate.range() ?? [0, 0] : props.range();
    if (!(x1 > x0)) return null;
    const values = drafts();
    const flat: number[] = [];
    for (const condition of conditions()) {
      const draft = values[condition.id];
      const value1 = Number.parseFloat(draft?.value1 ?? "0");
      const value2 =
        condition.mode === "level" ? 0 : Number.parseFloat(draft?.value2 ?? "0");
      const value3 =
        condition.mode === "slew" ? Number.parseFloat(draft?.value3 ?? "0") : 0;
      const op1 = condition.mode === "glitch" ? 1 : condition.op1;
      flat.push(
        condition.channel,
        MODE_CODES[condition.mode],
        op1,
        value1,
        condition.op2,
        value2,
        value3,
        0,
        0,
        0,
      );
    }
    const logic = triggerLogic();
    const revision = mathRevision();
    const query = `${x0}|${x1}|${logic}|${flat.join(",")}|${revision}`;
    const page = paging().query === query ? paging().page : 0;
    return {
      page, query,
      conditions: flat,
      logic,
      range: [x0, x1],
      key: `${query}|${page}|${paging().revision}`,
    };
  });

  let timer: number | undefined;
  let busy = false;
  let pending: TriggerRequest | null = null;
  const runQueue = async () => {
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const job = pending;
        pending = null;
        const values = await computeTriggerEvents(
          job.conditions,
          job.logic,
          job.range[0],
          job.range[1],
          job.page,
        );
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

  const view = computed<TriggerView | null>(() => {
    const job = request();
    if (!job) return null;
    const current = data();
    if (!current || current.key !== job.key) {
      return { loading: true, job, total: 0, events: [] };
    }
    const values = current.values;
    if (!values.length || !Number.isFinite(values[0])) return { loading: false, job, total: 0, error: true, events: [] };
    const total = values[0];
    const events: { index: number; time: number }[] = [];
    for (let i = 1; i < values.length; i++) {
      events.push({ index: job.page * pageSize + i - 1, time: values[i] });
    }
    return { loading: false, job, total, events };
  });

  const summary = computed(() => {
    if (invalid()) return "—";
    const v = view();
    if (!v) return "";
    if (v.loading) return t("scope.calculating");
    return v.error ? "—" : t("scope.triggerCount", { count: String(v.total) });
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <TriggerPanel
            open={props.open}
            mode="window"
            range={props.range}
            gate={props.gate}
            visibleChannels={props.visibleChannels}
            theme={props.theme}
            container={props.container}
            onJump={props.onJump}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.trigger"),
          defaultSize: { width: 540, height: 560 },
          minSize: { width: 380, height: 300 },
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
      title={t("scope.trigger")}
      testID={props.mode === "window" ? "trigger-window" : "trigger-panel"}
      container={props.container}
      defaultWidth={520}
      defaultHeight={560}
      minWidth={380}
      minHeight={300}
      headerExtra={() => (
        <Text testID="trigger-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {summary()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, gap: 4 }}>
          <GateSwitch binding={props.gate} id="trigger-follow" />
          <If when={!props.gate.follow() || !!request() || invalid()}>
            <TriggerBody
              navigate={page => paging.set({ query: request()?.query ?? "", page, revision: paging().revision + 1 })}
              invalid={invalid}
              view={view}
              visibleChannels={props.visibleChannels}
              theme={props.theme}
              onJump={props.onJump}
            />
          </If>
        </View>
      )}
    />
  );
}
