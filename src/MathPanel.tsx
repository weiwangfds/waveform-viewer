import { computed, effect, Text, token, View, type Accessor } from "nsh";
import { Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import {
  channelColor,
  channelLabel,
  mathChannelIndex,
  meta,
  refChannelIndex,
  type MathConfig,
  type ReferenceState,
} from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";

const WINDOW_ID = "math-popout";
const OPS = [
  { id: 0, label: "+" },
  { id: 1, label: "−" },
  { id: 2, label: "×" },
  { id: 3, label: "÷" },
  { id: 4, label: "−A" },
  { id: 5, label: "|A|" },
  { id: 6, label: "A²" },
  { id: 7, label: "A−REF" },
] as const;
const SLOTS = [0, 1] as const;

export interface ReferenceFile {
  name: string;
  path: string;
}

export interface MathPanelProps {
  open: Accessor<boolean>;
  mode?: "overlay" | "window";
  slots: Accessor<MathConfig[]>;
  activeSlot: Accessor<number>;
  reference: Accessor<ReferenceState>;
  referenceFiles: Accessor<ReferenceFile[]>;
  container: Accessor<FloatingPanelBounds>;
  theme: Accessor<ChartTheme>;
  onOpenChange?: (open: boolean) => void;
  onActiveSlotChange: (slot: number) => void;
  onSlotChange: (slot: number, patch: Partial<MathConfig>) => void;
  onReferenceChange: (next: ReferenceState) => void;
}

export function MathPanel(props: MathPanelProps) {
  const channelCount = computed(() => meta()?.channels ?? 0);
  const physicalIds = computed(() =>
    Array.from({ length: channelCount() }, (_, index) => index),
  );
  const active = computed<MathConfig>(
    () => props.slots()[props.activeSlot()] ?? { enabled: false, op: 0, a: 0, b: 1 },
  );
  const slotPrefix = computed(() => (props.activeSlot() === 1 ? "M2" : "M"));
  const expression = computed(() => {
    const op = active().op;
    const count = channelCount();
    const a = active().a < count ? channelLabel(active().a, count) : "?";
    const b = active().b < count ? channelLabel(active().b, count) : "?";
    const right =
      op === 0
        ? `${a} + ${b}`
        : op === 1
          ? `${a} − ${b}`
          : op === 2
            ? `${a} × ${b}`
            : op === 3
              ? `${a} ÷ ${b}`
              : op === 4
                ? `−${a}`
                : op === 5
                  ? `|${a}|`
                  : op === 6
                    ? `${a}²`
                    : `${a} − REF`;
    return `${slotPrefix()} = ${right}`;
  });

  effect(() => () => {
    if (props.mode !== "window") Window.get(WINDOW_ID)?.close();
  });

  const openInWindow = () => {
    try {
      Window.open(
        () => (
          <MathPanel
            open={props.open}
            mode="window"
            slots={props.slots}
            activeSlot={props.activeSlot}
            reference={props.reference}
            referenceFiles={props.referenceFiles}
            container={props.container}
            theme={props.theme}
            onActiveSlotChange={props.onActiveSlotChange}
            onSlotChange={props.onSlotChange}
            onReferenceChange={props.onReferenceChange}
          />
        ),
        {
          id: WINDOW_ID,
          title: t("scope.math"),
          defaultSize: { width: 440, height: 420 },
          minSize: { width: 340, height: 340 },
          restoreBounds: true,
        },
      );
      props.onOpenChange?.(false);
    } catch {
      // Separate windows need the desktop `windows` capability.
    }
  };

  const channelRow = (which: "a" | "b") => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
        {which === "a" ? "A" : "B"}
      </Text>
      <Each of={physicalIds()}>
        {(index) => {
          const idx = index();
          const selected = () => (which === "a" ? active().a : active().b) === idx;
          return (
            <View
              role="button"
              testID={`math-${which}-${idx}`}
              accessibilityLabel={`${which.toUpperCase()} ${channelLabel(idx, channelCount())}`}
              accessibilityState={{ selected: selected() }}
              onPress={() =>
                props.onSlotChange(props.activeSlot(), which === "a" ? { a: idx } : { b: idx })
              }
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 5,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: selected() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.18)",
                backgroundColor: selected() ? channelColor(idx, isDark(props.theme())) : "rgba(127,127,127,0.06)",
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "700",
                  color: selected() ? "#ffffff" : token("foreground"),
                }}
              >
                {channelLabel(idx, channelCount())}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );

  const refFiles = computed<ReferenceFile[]>(() => props.referenceFiles());
  const refState = computed(() => props.reference());
  const refChannelRow = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
        {t("scope.referenceChannel")}
      </Text>
      <Each of={physicalIds()}>
        {(index) => {
          const idx = index();
          const selected = () => refState().channel === idx && refState().enabled;
          return (
            <View
              role="button"
              testID={`math-ref-channel-${idx}`}
              accessibilityLabel={`REF ${channelLabel(idx, channelCount())}`}
              accessibilityState={{ selected: selected() }}
              onPress={() => {
                const current = refState();
                const fallback = refFiles()[0];
                const path = current.path || fallback?.path || "";
                if (!path) return;
                const name = current.path
                  ? current.name
                  : fallback?.name;
                props.onReferenceChange({ enabled: true, path, channel: idx, name });
              }}
              style={{
                paddingLeft: 6,
                paddingRight: 6,
                paddingTop: 2,
                paddingBottom: 2,
                borderRadius: 5,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: selected()
                  ? channelColor(refChannelIndex(channelCount()), isDark(props.theme()))
                  : "rgba(127,127,127,0.18)",
                backgroundColor: selected()
                  ? channelColor(refChannelIndex(channelCount()), isDark(props.theme()))
                  : "rgba(127,127,127,0.06)",
              }}
            >
              <Text
                style={{
                  fontSize: 10,
                  fontWeight: "700",
                  color: selected() ? "#ffffff" : token("foreground"),
                }}
              >
                {channelLabel(idx, channelCount())}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );

  return (
    <FloatingPanel
      open={props.open}
      mode={props.mode}
      title={t("scope.math")}
      testID={props.mode === "window" ? "math-window" : "math-panel"}
      container={props.container}
      defaultWidth={440}
      defaultHeight={410}
      minWidth={340}
      minHeight={320}
      headerExtra={() => (
        <Text testID="math-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {expression()}
        </Text>
      )}
      onPopout={props.mode === "window" ? undefined : openInWindow}
      content={() => (
        <View style={{ flex: 1, minHeight: 0, flexDirection: "column", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.mathChannel")}
            </Text>
            <Each of={SLOTS}>
              {(item) => {
                const slot = item();
                const selected = () => props.activeSlot() === slot;
                const cfg = () => props.slots()[slot];
                const label = slot === 0 ? "M" : "M2";
                return (
                  <View
                    role="button"
                    testID={`math-slot-${slot}`}
                    accessibilityLabel={label}
                    accessibilityState={{ selected: selected() }}
                    onPress={() => props.onActiveSlotChange(slot)}
                    style={{
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 4,
                      paddingBottom: 4,
                      borderRadius: 6,
                      cursor: "pointer",
                      borderWidth: 1,
                      borderColor: selected()
                        ? channelColor(mathChannelIndex(channelCount(), slot), isDark(props.theme()))
                        : "rgba(127,127,127,0.18)",
                      backgroundColor: selected()
                        ? "rgba(59,130,246,0.16)"
                        : "rgba(127,127,127,0.06)",
                    }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: "700", color: token("foreground") }}>
                      {`${label}${cfg()?.enabled ? " ●" : ""}`}
                    </Text>
                  </View>
                );
              }}
            </Each>
            <View
              role="button"
              testID="math-enable"
              accessibilityLabel={active().enabled ? t("scope.mathDisable") : t("scope.mathEnable")}
              accessibilityState={{ selected: active().enabled }}
              onPress={() =>
                props.onSlotChange(props.activeSlot(), { enabled: !active().enabled })
              }
              style={{
                marginLeft: "auto",
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 5,
                paddingBottom: 5,
                borderRadius: 6,
                cursor: "pointer",
                borderWidth: 1,
                borderColor: active().enabled ? "#3b82f6" : "rgba(127,127,127,0.2)",
                backgroundColor: active().enabled ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{ opacity: 0.88 }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "700",
                  color: active().enabled ? "#ffffff" : token("foreground"),
                }}
              >
                {active().enabled ? t("scope.mathDisable") : t("scope.mathEnable")}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {expression()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
            <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {t("scope.mathOperation")}
            </Text>
            <Each of={OPS}>
              {(item) => {
                const option = item();
                const selected = () => active().op === option.id;
                return (
                  <View
                    role="button"
                    testID={`math-op-${option.id}`}
                    accessibilityLabel={`${t("scope.mathOperation")} ${option.label}`}
                    accessibilityState={{ selected: selected() }}
                    onPress={() => props.onSlotChange(props.activeSlot(), { op: option.id })}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 7,
                      paddingTop: 3,
                      paddingBottom: 3,
                      borderRadius: 5,
                      cursor: "pointer",
                      borderWidth: 1,
                      borderColor: selected() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                      backgroundColor: selected() ? "#3b82f6" : "rgba(127,127,127,0.06)",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: selected() ? "700" : "500",
                        color: selected() ? "#ffffff" : token("muted-foreground"),
                      }}
                    >
                      {option.label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          {channelRow("a")}
          <If when={active().op <= 3}>{channelRow("b")}</If>

          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: "rgba(127,127,127,0.14)",
              paddingTop: 8,
              flexDirection: "column",
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600", color: token("muted-foreground") }}>
                {t("scope.reference")}
              </Text>
              <View
                role="button"
                testID="math-ref-enable"
                accessibilityLabel={refState().enabled ? t("scope.referenceDisable") : t("scope.referenceEnable")}
                accessibilityState={{ selected: refState().enabled }}
                onPress={() => {
                  const current = refState();
                  if (!current.enabled && !current.path) {
                    const first = refFiles()[0];
                    if (!first) return;
                    props.onReferenceChange({ enabled: true, path: first.path, channel: 0, name: first.name });
                  } else {
                    props.onReferenceChange({ ...current, enabled: !current.enabled });
                  }
                }}
                style={{
                  paddingLeft: 8,
                  paddingRight: 8,
                  paddingTop: 4,
                  paddingBottom: 4,
                  borderRadius: 6,
                  cursor: "pointer",
                  borderWidth: 1,
                  borderColor: refState().enabled ? "#3b82f6" : "rgba(127,127,127,0.2)",
                  backgroundColor: refState().enabled ? "#3b82f6" : "rgba(127,127,127,0.08)",
                }}
              >
                <Text
                  style={{
                    fontSize: 10,
                    fontWeight: "700",
                    color: refState().enabled ? "#ffffff" : token("foreground"),
                  }}
                >
                  {refState().enabled ? t("scope.referenceDisable") : t("scope.referenceEnable")}
                </Text>
              </View>
              <View
                role="button"
                testID="math-ref-clear"
                accessibilityLabel={t("scope.referenceClear")}
                onPress={() => props.onReferenceChange({ enabled: false, path: "", channel: 0 })}
                style={{
                  paddingLeft: 8,
                  paddingRight: 8,
                  paddingTop: 4,
                  paddingBottom: 4,
                  borderRadius: 6,
                  cursor: "pointer",
                  borderWidth: 1,
                  borderColor: "rgba(127,127,127,0.2)",
                  backgroundColor: "rgba(127,127,127,0.06)",
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: "600", color: token("muted-foreground") }}>
                  {t("scope.referenceClear")}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
              <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
                {t("scope.referenceSource")}
              </Text>
              <Each of={refFiles()}>
                {(item, index) => {
                  const file = item();
                  const idx = index();
                  const selected = () => refState().path === file.path && refState().enabled;
                  return (
                    <View
                      role="button"
                      testID={`math-ref-file-${idx}`}
                      accessibilityLabel={file.name}
                      accessibilityState={{ selected: selected() }}
                      onPress={() =>
                        props.onReferenceChange({
                          enabled: true,
                          path: file.path,
                          channel: refState().channel,
                          name: file.name,
                        })
                      }
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 3,
                        paddingBottom: 3,
                        borderRadius: 5,
                        cursor: "pointer",
                        borderWidth: 1,
                        borderColor: selected()
                          ? channelColor(refChannelIndex(channelCount()), isDark(props.theme()))
                          : "rgba(127,127,127,0.18)",
                        backgroundColor: selected()
                          ? "rgba(59,130,246,0.16)"
                          : "rgba(127,127,127,0.06)",
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}>
                        {file.name}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
            {refChannelRow}
            <Text testID="math-ref-summary" class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
              {refState().enabled && refState().path
                ? `${refState().name ?? refState().path} · CH${refState().channel}`
                : "—"}
            </Text>
          </View>
        </View>
      )}
    />
  );
}
