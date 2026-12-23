import { computed, Scroll, signal, Text, token, View, type Accessor, type Signal } from "nsh";
import { Input } from "nsh/base";
import { isDark, type ChartTheme } from "nsh-o11y";
import { t } from "nsh/i18n";
import { channelLabel, meta } from "./scopeData";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";
import {
  COLOR_CHOICES,
  linkLabel,
  deleteGuideLabel,
  parseGuideTime,
  dimensionInk,
  dimensionText,
  guideInk,
  guideValue,
  inkOf,
  type Dimension,
  type Guide,
  type GuideState,
  type GuideFrame,
} from "./scope/guides";
import { inFrame } from "./scope/guideFrames";
import { parseRangeValue, type VoltageUnit } from "./scope/rangeSettings";
import { Hint, Icon } from "./ui/Icon";

export type GuidePanelMode =
  | { kind: "list" }
  | { kind: "edit"; id: number }
  | { kind: "pair"; id: number; quick?: boolean; at?: { x: number; y: number } }
  | { kind: "dimColor"; id: number };

interface GuidePanelProps {
  mode: Signal<GuidePanelMode | null>;
  state: Accessor<GuideState>;
  allGuides: Accessor<GuideState>;
  renameFrame: Signal<number | null>;
  onUpdateFrame: (id: number, patch: Partial<GuideFrame>) => void;
  onReleaseFrame: (id: number) => void;
  onJumpFrame: (frame: GuideFrame) => void;
  container: Accessor<FloatingPanelBounds>;
  channels: Accessor<number>;
  theme: Accessor<ChartTheme>;
  unit: (channel: number) => VoltageUnit;
  voltage: (channel: number, value: number) => string;
  onLink: (id: number) => void;
  onEdit: (line: Guide) => boolean;
  onPair: (a: Guide, b: Guide) => void;
  onHistory: (redo: boolean) => void;
  canUndo: Accessor<boolean>;
  canRedo: Accessor<boolean>;
  onRemove: (id: number) => void;
  onOrder: (id: number, order: "auto" | "reverse") => void;
  /** Clicking a name jumps the view: X lines navigate and zoom, Y lines highlight. */
  onJump: (line: Guide) => void;
  /** Clicking a measurement zooms so both of its guides stay in view. */
  onJumpDimension: (d: Dimension) => void;
  /** A color pick in the guide editor; undefined returns the line to auto. */
  onColor: (line: Guide) => void;
  /** A color pick for a measurement: its arrow and guides follow. */
  onDimensionColor: (d: Dimension, color: number | undefined) => void;
}

const swatchStyle = (ink: string, selected: boolean) => ({
  width: 20,
  height: 20,
  borderRadius: 10,
  backgroundColor: ink,
  borderWidth: selected ? 2 : 1,
  borderColor: selected ? token("foreground") : "rgba(127,127,127,0.35)",
  cursor: "pointer" as const,
});

const rowStyle = {
  flexDirection: "row" as const, alignItems: "center" as const, gap: 5, paddingTop: 6, paddingBottom: 6,
  borderBottomWidth: 1, borderBottomColor: "rgba(127,127,127,0.15)",
};

const mutedStyle = { fontSize: 11, color: token("muted-foreground"), lineHeight: 17 };

const groupHeader = { ...mutedStyle, fontWeight: "700" as const, marginTop: 5 };

/** One guide row: jump name, pair/edit/delete actions. */
function GuideRow(props: { line: Guide; panel: GuidePanelProps; dark: () => boolean }) {
  const line = props.line;
  const pairing = () => props.panel.mode()?.kind === "pair";
  const selected = () => {
    const mode = props.panel.mode();
    return mode && mode.kind !== "list" ? props.panel.state().lines.find(l => l.id === mode.id) : undefined;
  };
  const canPair = () => props.panel.state().lines.some(other => other.id !== line.id && other.axis === line.axis);
  return (
    <View style={rowStyle}>
      <View style={{
        width: 3, height: 22, borderRadius: 2,
        backgroundColor: guideInk(line, props.panel.allGuides(), props.dark()),
      }} />
      <View
        role="button"
        testID={`guide-jump-${line.id}`}
        accessibilityLabel={t("guide.jump", { name: line.label })}
        tooltip={<Hint label={t("guide.jump", { name: line.label })} />}
        onPress={() => props.panel.onJump(line)}
        style={{
          flex: 1, minWidth: 0, flexDirection: "column", gap: 1,
          paddingLeft: 5, paddingRight: 5, borderRadius: 5, cursor: "pointer",
        }}
        hoverStyle={{ backgroundColor: "rgba(59,130,246,0.08)" }}
        activeStyle={{ opacity: 0.75 }}
      >
        <Text style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}>{line.label}</Text>
        <Text style={mutedStyle}>
          {line.axis === "x" ? "X" : channelLabel(line.channel, props.panel.channels())}
          {"  ·  "}{guideValue(line, props.panel.voltage)}
        </Text>
      </View>
      <If when={pairing()}>
        <Action id={`pair-with-${line.id}`} title={t("guide.connect")} primary
          onPress={() => { const first = selected(); if (first) props.panel.onPair(first, line); }} />
      </If>
      <If when={!pairing()}>
        <If when={canPair()}>
          <Action id={`guide-pair-${line.id}`} title={line.axis === "x" ? "↔  Δt" : "↕  ΔV"}
            onPress={() => props.panel.mode.set({ kind: "pair", id: line.id })} />
        </If>
        <Action id={`guide-edit-${line.id}`} icon="rename" title={t("guide.edit", { name: line.label })}
          onPress={() => props.panel.mode.set({ kind: "edit", id: line.id })} />
        <Action id={`guide-delete-${line.id}`} icon="trash" title={deleteGuideLabel(props.panel.state(), line)}
          onPress={() => props.panel.onRemove(line.id)} />
      </If>
    </View>
  );
}

/** One measurement row: fit-jump text, color dot, order and delete actions. */
function DimensionRow(props: { d: Dimension; panel: GuidePanelProps; dark: () => boolean }) {
  const d = props.d;
  return (
    <View style={rowStyle}>
      <View style={{
        width: 3, height: 22, borderRadius: 2,
        backgroundColor: dimensionInk(d, props.panel.allGuides(), props.dark()),
      }} />
      <View
        role="button"
        testID={`dimension-jump-${d.id}`}
        accessibilityLabel={t("guide.jump", { name: dimensionText(props.panel.state().lines, d) })}
        tooltip={<Hint label={t("guide.jumpFit")} />}
        onPress={() => props.panel.onJumpDimension(d)}
        style={{ flex: 1, minWidth: 0, paddingLeft: 5, paddingRight: 5, borderRadius: 5, cursor: "pointer" }}
        hoverStyle={{ backgroundColor: "rgba(59,130,246,0.08)" }}
        activeStyle={{ opacity: 0.75 }}
      >
        <Text style={{ fontSize: 11, fontWeight: "600", color: token("foreground") }}>
          {dimensionText(props.panel.state().lines, d, true)}
        </Text>
      </View>
      <View
        role="button"
        testID={`dimension-color-${d.id}`}
        accessibilityLabel={t("guide.color")}
        tooltip={<Hint label={t("guide.color")} />}
        onPress={() => props.panel.mode.set({ kind: "dimColor", id: d.id })}
        style={{
          width: 22, height: 22, borderRadius: 11, cursor: "pointer",
          backgroundColor: dimensionInk(d, props.panel.allGuides(), props.dark()),
          borderWidth: 1, borderColor: "rgba(127,127,127,0.35)",
        }}
        hoverStyle={{ opacity: 0.85 }}
        activeStyle={{ opacity: 0.7 }}
      />
      <If when={d.anchor.channel >= 0}>
        <Action id={`dimension-link-${d.id}`} title={linkLabel(props.panel.state(), d)} symbol="⇆"
          primary={d.linked} onPress={() => props.panel.onLink(d.id)} />
      </If>
      <If when={!d.auto}>
        <Action id={`dimension-auto-${d.id}`} title={t("guide.auto")} onPress={() => props.panel.onOrder(d.id, "auto")} />
      </If>
      <Action id={`dimension-reverse-${d.id}`} title={t("guide.reverse")} onPress={() => props.panel.onOrder(d.id, "reverse")} />
      <Action id={`dimension-delete-${d.id}`} title={t("common.delete")} icon="trash" onPress={() => props.panel.onRemove(d.id)} />
    </View>
  );
}

function ColorRow(props: {
  testPrefix: string;
  value: number | undefined;
  autoInk: string;
  dark: boolean;
  onPick: (color: number | undefined) => void;
}) {
  const auto = () => props.value === undefined;
  return (
    <View style={{ flexDirection: "row", alignItems: "center" as const, gap: 6, flexWrap: "wrap" }}>
      <View
        role="button"
        testID={`${props.testPrefix}-auto`}
        accessibilityLabel={t("guide.colorAuto")}
        tooltip={<Hint label={t("guide.colorAuto")} />}
        onPress={() => props.onPick(undefined)}
        style={{
          height: 20,
          paddingLeft: 8,
          paddingRight: 8,
          borderRadius: 10,
          alignItems: "center" as const,
          justifyContent: "center" as const,
          cursor: "pointer",
          backgroundColor: auto() ? props.autoInk : "rgba(127,127,127,0.12)",
          borderWidth: auto() ? 2 : 1,
          borderColor: auto() ? token("foreground") : "rgba(127,127,127,0.35)",
        }}
        hoverStyle={{ opacity: 0.85 }}
        activeStyle={{ opacity: 0.7 }}
      >
        <Text
          style={{
            fontSize: 10,
            fontWeight: "600",
            color: auto() ? (props.dark ? token("background") : "#ffffff") : token("foreground"),
          }}
        >
          {t("guide.colorAuto")}
        </Text>
      </View>
      {COLOR_CHOICES.map((choice, index) => (
        <View
          role="button"
          testID={`${props.testPrefix}-${index}`}
          accessibilityLabel={`${t("guide.color")} ${index + 1}`}
          tooltip={<Hint label={`${t("guide.color")} ${index + 1}`}/>}
          onPress={() => props.onPick(props.value === index ? undefined : index)}
          style={swatchStyle(inkOf(choice, props.dark), props.value === index)}
          hoverStyle={{ opacity: 0.85 }}
          activeStyle={{ opacity: 0.7 }}
        />
      ))}
    </View>
  );
}

function Action(props: { id: string; title: string; onPress: () => void; primary?: boolean; symbol?: string; icon?: "trash" | "rename" }) {
  return (
    <View role="button" testID={props.id} accessibilityLabel={props.title} onPress={props.onPress}
      tooltip={<Hint label={props.title} />}
      style={{
        height: 26, paddingLeft: 8, paddingRight: 8, borderRadius: 5, cursor: "pointer",
        alignItems: "center", justifyContent: "center",
        backgroundColor: props.primary ? "#2563eb" : "rgba(127,127,127,0.1)",
      }}
      hoverStyle={{ backgroundColor: props.primary ? "#1d4ed8" : "rgba(127,127,127,0.22)" }}
    >
      {props.icon ? <Icon name={props.icon} size={13} /> :
        <Text style={{ fontSize: 11, fontWeight: "600", color: props.primary ? "#fff" : token("foreground") }}>
          {props.symbol ?? props.title}
        </Text>}
    </View>
  );
}

function GuideEditor(props: { line: Guide; panel: GuidePanelProps; dark: () => boolean }) {
  const line = props.line;
  const name = signal(line.label);
  const unit = props.panel.unit(line.channel);
  const initial = line.axis === "x" ? String(line.value) : String(Number((line.value / unit.scale).toPrecision(12)));
  const draft = signal(initial);
  const error = signal("");
  const save = () => {
    const label = name().trim();
    if (!label || label.length > 24 || props.panel.state().lines.some(l => l.id !== line.id && l.label === label)) {
      error.set(t("guide.invalidName"));
      return;
    }
    const current = props.panel.state().lines.find(l => l.id === line.id);
    if (!current) return;
    const value = draft() === initial ? current.value : line.axis === "x"
      ? parseGuideTime(draft(), meta()?.span ?? 0) : parseRangeValue(draft(), unit);
    if (value === null || !Number.isFinite(value)) {
      error.set(t(line.axis === "x" ? "guide.invalidTime" : "guide.invalidVoltage"));
      return;
    }
    if (!props.panel.onEdit({ ...current, label, value, crossing: value === current.value ? current.crossing : undefined })) {
      error.set(t("guide.linkBounds"));
    }
  };
  const field = {
    height: 30, fontSize: 13, paddingLeft: 8, paddingRight: 8, borderRadius: 5,
    borderWidth: 1, borderColor: "rgba(127,127,127,0.35)", color: token("foreground"),
    backgroundColor: token("background"),
  };
  return (
    <View style={{ gap: 7 }}>
      <Text style={{ fontSize: 11, color: token("muted-foreground") }}>{t("guide.name")}</Text>
      <Input testID="guide-name" value={name()} autoFocus selectTextOnFocus onChange={e => name.set(e.value)}
        onSubmit={save} style={field} />
      <If when={line.axis === "x"}>
        <Text style={mutedStyle}>{t("guide.time", { span: (meta()?.span ?? 0).toFixed(3) })}</Text>
        <Input testID="guide-time" value={draft()} selectTextOnFocus onChange={e => draft.set(e.value)}
          onSubmit={save} style={field} />
      </If>
      <If when={line.axis === "y"}>
        <Text style={{ fontSize: 11, color: token("muted-foreground") }}>
          {t("guide.voltage", { unit: unit.suffix, channel: channelLabel(line.channel, props.panel.channels()) })}
        </Text>
        <Input testID="guide-voltage" value={draft()} selectTextOnFocus onChange={e => draft.set(e.value)}
          onSubmit={save} style={field} />
      </If>
      <Text style={{ fontSize: 11, color: token("muted-foreground") }}>{t("guide.color")}</Text>
      <ColorRow
        testPrefix="guide-color"
        value={line.color}
        autoInk={guideInk(line, props.panel.allGuides(), props.dark())}
        dark={props.dark()}
        onPick={color => props.panel.onColor({ ...line, color })}
      />
      <If when={!!error()}>
        <Text testID="guide-error" style={{ fontSize: 11, color: "#ef4444" }}>{error()}</Text>
      </If>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <Action id="guide-cancel" title={t("common.cancel")} onPress={() => props.panel.mode.set({ kind: "list" })} />
        <Action id="guide-save" title={t("common.save")} primary onPress={save} />
      </View>
    </View>
  );
}

function FrameRow(props: { frame: Accessor<GuideFrame>; panel: GuidePanelProps }) {
  const { frame, panel } = props;
  const id = frame().id;
  const draft = signal(frame().name);
  const save = () => {
    const name = draft().trim();
    if (name) panel.onUpdateFrame(id, { name: name.slice(0, 40) });
    panel.renameFrame.set(null);
  };
  const readings = computed(() => {
    const items = inFrame(panel.allGuides(), id);
    return [
      ...items.dimensions.map(d => dimensionText(items.lines, d, true)),
      ...items.lines.filter(l => !items.dimensions.some(d => d.a === l.id || d.b === l.id))
        .map(l => l.label + "  " + guideValue(l, panel.voltage)),
    ].join("\n");
  });
  return (
    <View style={{ gap: 3 }}>
      <If when={panel.renameFrame() === id}>
        <View style={rowStyle}>
          <Input testID={`frame-name-${id}`} autoFocus selectTextOnFocus value={draft()}
            onChange={e => draft.set(e.value)} onSubmit={save}
            style={{ flex: 1, height: 28, fontSize: 12, color: token("foreground") }} />
          <Action id={`frame-save-${id}`} title={t("common.save")} primary onPress={save} />
          <Action id={`frame-cancel-${id}`} title={t("common.cancel")} onPress={() => panel.renameFrame.set(null)} />
        </View>
      </If>
      <If when={panel.renameFrame() !== id}>
        <View style={rowStyle}>
          <View role="button" testID={`frame-jump-${id}`} onPress={() => panel.onJumpFrame(frame())}
            style={{ flex: 1, minWidth: 0, cursor: "pointer" }}>
            <Text style={{ fontWeight: "600", color: token("foreground"), fontSize: 12 }}>{frame().name}</Text>
          </View>
          <Action id={`frame-rename-${id}`} icon="rename" title={t("frame.rename")}
            onPress={() => { draft.set(frame().name); panel.renameFrame.set(id); }} />
          <Action id={`frame-visibility-${id}`} title={frame().hidden ? t("frame.show") : t("frame.hide")}
            onPress={() => panel.onUpdateFrame(id, { hidden: !frame().hidden })} />
          <Action id={`frame-release-${id}`} title={t("frame.release")} onPress={() => panel.onReleaseFrame(id)} />
        </View>
      </If>
      <Text style={mutedStyle}>{readings()}</Text>
    </View>
  );
}

export function GuidePanel(props: GuidePanelProps) {
  const selected = computed(() => {
    const mode = props.mode();
    return mode && mode.kind !== "list" ? props.state().lines.find(line => line.id === mode.id) : undefined;
  });
  const pairing = () => props.mode()?.kind === "pair";
  const open = () => {
    const mode = props.mode();
    return !!mode && !(mode.kind === "pair" && mode.quick);
  };
  const candidates = computed(() => {
    const source = selected();
    return props.state().lines.filter(line =>
      !pairing()
      || (source !== undefined && line.axis === source.axis && line.id !== source.id));
  });
  const xCandidates = computed(() => candidates().filter(line => line.axis === "x"));
  const yCandidates = computed(() => candidates().filter(line => line.axis === "y"));
  const dimensionAxis = (d: Dimension) =>
    props.state().lines.find(line => line.id === d.a)?.axis === "y" ? "y" : "x";
  const dtDims = computed(() => props.state().dimensions.filter(d => dimensionAxis(d) === "x"));
  const dvDims = computed(() => props.state().dimensions.filter(d => dimensionAxis(d) === "y"));
  const canPair = (line: Guide) => props.state().lines.some(other => other.id !== line.id && other.axis === line.axis);
  const dark = () => isDark(props.theme());
  const row = {
    flexDirection: "row" as const, alignItems: "center" as const, gap: 5, paddingTop: 6, paddingBottom: 6,
    borderBottomWidth: 1, borderBottomColor: "rgba(127,127,127,0.15)",
  };
  const muted = { fontSize: 11, color: token("muted-foreground"), lineHeight: 17 };
  return (
    <FloatingPanel open={open} testID="guide-panel" title={t("guide.title")}
      container={props.container} defaultWidth={365} defaultHeight={452} minWidth={310} minHeight={190}
      headerExtra={() => (
        <View style={{ flexDirection: "row", gap: 4 }}>
          <If when={props.mode()?.kind === "list" && props.canUndo()}>
            <Action id="guide-undo" title={t("guide.undo")} symbol="↶" onPress={() => props.onHistory(false)} />
          </If>
          <If when={props.mode()?.kind === "list" && props.canRedo()}>
            <Action id="guide-redo" title={t("guide.redo")} symbol="↷" onPress={() => props.onHistory(true)} />
          </If>
          <Action id="guide-close" title={t("guide.close")} onPress={() => props.mode.set(null)} />
        </View>
      )}
      content={() => (
        <Scroll style={{ flex: 1 }}>
          <View style={{ gap: 5, paddingRight: 3 }}>
            <If when={props.mode()?.kind === "edit"}>
              <Each of={props.state().lines.filter(line => line.id === selected()?.id)} key={line => line.id}>
                {line => <GuideEditor line={line()} panel={props} dark={dark} />}
              </Each>
            </If>
            <If when={props.mode()?.kind === "dimColor"}>
              <Each
                of={props.state().dimensions.filter(item => item.id === (props.mode() as { id?: number })?.id)}
                key={item => item.id}
              >
                {d => (
                  <View style={{ gap: 7, paddingTop: 2, paddingBottom: 4 }}>
                    <Text style={{ fontSize: 11, color: token("muted-foreground") }}>{t("guide.measurementColor")}</Text>
                    <Text style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}>
                      {dimensionText(props.state().lines, d())}
                    </Text>
                    <ColorRow
                      testPrefix="dimension-color"
                      value={d().color}
                      autoInk={dimensionInk(d(), props.state(), dark())}
                      dark={dark()}
                      onPick={color => props.onDimensionColor(d(), color)}
                    />
                    <View style={{ flexDirection: "row" as const, justifyContent: "flex-end" }}>
                      <Action id="dimension-color-done" title={t("common.save")} primary
                        onPress={() => props.mode.set({ kind: "list" })} />
                    </View>
                  </View>
                )}
              </Each>
            </If>
            <If when={props.mode()?.kind !== "edit"}>
              <If when={pairing()}>
                <View style={row}>
                  <Text style={{ ...muted, flex: 1 }}>{t("guide.pick", { name: selected()?.label ?? "" })}</Text>
                  <Action id="pair-cancel" title={t("common.cancel")} onPress={() => props.mode.set({ kind: "list" })} />
                </View>
              </If>
              <If when={!pairing()}>
                <If when={props.state().frames.length > 0}>
                  <Text style={groupHeader}>{t("frame.list")}</Text>
                  <Each of={props.state().frames} key={f => f.id}>
                    {frame => <FrameRow frame={frame} panel={props} />}
                  </Each>
                </If>
                <Text style={muted}>{t("guide.hint")}</Text>
              </If>
              <If when={!pairing() && xCandidates().length > 0}>
                <Text style={groupHeader}>{t("guide.groupX")}</Text>
              </If>
              <Each of={pairing() ? candidates() : xCandidates()} key={line => line.id}>
                {line => <GuideRow line={line()} panel={props} dark={dark} />}
              </Each>
              <If when={!pairing() && yCandidates().length > 0}>
                <Text style={groupHeader}>{t("guide.groupY")}</Text>
                <Each of={yCandidates()} key={line => line.id}>
                  {line => <GuideRow line={line()} panel={props} dark={dark} />}
                </Each>
              </If>
              <If when={!pairing() && props.state().dimensions.length > 0}>
                <Text style={{ ...mutedStyle, marginTop: 6 }}>{t("guide.measurements")}</Text>
                <If when={dtDims().length > 0}>
                  <Text style={groupHeader}>{t("guide.groupDt")}</Text>
                  <Each of={dtDims()} key={d => d.id}>
                    {d => <DimensionRow d={d()} panel={props} dark={dark} />}
                  </Each>
                </If>
                <If when={dvDims().length > 0}>
                  <Text style={groupHeader}>{t("guide.groupDv")}</Text>
                  <Each of={dvDims()} key={d => d.id}>
                    {d => <DimensionRow d={d()} panel={props} dark={dark} />}
                  </Each>
                </If>
              </If>
            </If>
          </View>
        </Scroll>
      )}
    />
  );
}
