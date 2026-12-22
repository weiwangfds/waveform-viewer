import { Scroll, Text, token, View, type Accessor } from "nsh";
import { Input } from "nsh/base";
import { t } from "nsh/i18n";
import { isDark, type ChartTheme } from "nsh-o11y";
import { FloatingPanel, type FloatingPanelBounds } from "./FloatingPanel";
import { inkOf } from "./scope/guides";
import { annotationColors, isPoint, tools, toolTitle, type AnnotationTool } from "./scope/annotations";
import type { AnnotationController } from "./scope/annotationController";
import { Hint } from "./ui/Icon";

interface Props {
  notes: AnnotationController;
  theme: Accessor<ChartTheme>;
  container: Accessor<FloatingPanelBounds>;
}

const glyphs: Record<AnnotationTool, string> = {
  select: "↖", text: "T", bookmark: "◎", arrow: "↗", line: "╱", rect: "▭", ellipse: "◯", pen: "✎",
};
const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 5, flexWrap: "wrap" as const };
const muted = { fontSize: 11, color: token("muted-foreground"), lineHeight: 17 };

function Button(p: { id: string; title: string; icon?: string; active?: boolean; disabled?: boolean; run: () => void }) {
  return (
    <View testID={`note-${p.id}`} role="button" accessibilityLabel={p.title}
      accessibilityState={{ selected: !!p.active, disabled: !!p.disabled }}
      tooltip={p.icon ? <Hint label={p.title} /> : undefined} onPress={() => { if (!p.disabled) p.run(); }}
      style={{ height: 26, minWidth: 27, paddingLeft: 7, paddingRight: 7, borderRadius: 5,
        alignItems: "center", justifyContent: "center", cursor: "pointer", opacity: p.disabled ? 0.4 : 1,
        backgroundColor: p.active ? "#2563eb" : "rgba(127,127,127,0.09)" }}
      hoverStyle={{ backgroundColor: p.active ? "#1d4ed8" : "rgba(127,127,127,0.2)" }}>
      <Text style={{ color: p.active ? "#ffffff" : token("foreground"), fontSize: p.icon ? 16 : 12, fontWeight: "600" }}>
        {p.icon ?? p.title}
      </Text>
    </View>
  );
}

function Colors(p: { selected: number; dark: boolean; onPick: (i: number) => void; prefix: string }) {
  return (
    <View style={row}>
      {annotationColors.map((ink, i) => (
        <View testID={`note-${p.prefix}-color-${i}`} role="button" accessibilityLabel={t("note.color") + " " + (i + 1)}
          accessibilityState={{ selected: p.selected === i }} onPress={() => p.onPick(i)}
          style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: inkOf(ink, p.dark),
            borderColor: p.selected === i ? token("foreground") : "rgba(127,127,127,0.25)",
            borderWidth: p.selected === i ? 2 : 1, cursor: "pointer" }} />
      ))}
    </View>
  );
}

export function AnnotationBar(props: Props) {
  const n = props.notes;
  const dark = () => isDark(props.theme());
  const pick = (color: number) => {
    if (n.draft() || n.current()?.locked) return;
    n.setColor(color);
    const a = n.current();
    if (a && !a.locked && !n.draft()) n.put({ ...a, color });
  };
  return (
    <If when={n.enabled()}>
      <View testID="note-toolbar" style={{ padding: 7, gap: 5, borderBottomWidth: 1, borderBottomColor: "rgba(127,127,127,0.2)" }}>
        <View style={row}>
          {tools.map(kind => (
            <Button id={kind} title={toolTitle(kind)} icon={glyphs[kind]} active={n.tool() === kind}
              disabled={!!n.draft() || n.busy()} run={() => n.choose(kind)} />
          ))}
          <View style={{ width: 1, height: 18, marginLeft: 4, marginRight: 4, backgroundColor: "rgba(127,127,127,0.3)" }} />
          <Colors prefix="bar" selected={n.current()?.color ?? n.color()} dark={dark()} onPick={pick} />
          <Button id="undo" title={t("note.undo")} icon="↶" disabled={!n.undoStack().length || !!n.draft()} run={() => n.history(false)} />
          <Button id="redo" title={t("note.redo")} icon="↷" disabled={!n.redoStack().length || !!n.draft()} run={() => n.history(true)} />
          <Button id="edit" title={t("note.edit")} disabled={!n.current() || n.current()?.locked || !!n.draft()}
            run={() => { const a = n.current(); if (a) n.edit(a); }} />
          <Button id="list" title={t("note.list") + " " + n.items().length} active={n.list()} disabled={!!n.draft()}
            run={() => n.list() ? n.list.set(false) : n.showList()} />
          <View style={{ flex: 1 }} />
          <Button id="exit" title={t("note.exit")} icon="×" run={() => n.enabled.set(false)} />
        </View>
        <Text style={muted}>{n.error() || (!n.ready() || n.busy() ? t("note.loading")
          : n.tool() === "select" ? t("note.tip") : toolTitle(n.tool()) + "  ·  " +
            (isPoint(n.tool()) ? t("note.click") : t("note.draw")))}</Text>
      </View>
    </If>
  );
}

export function AnnotationPanel(props: Props) {
  const n = props.notes;
  const dark = () => isDark(props.theme());
  const patch = (change: Partial<{ text: string; color: number; weight: number; size: number }>) =>
    n.draft.update(a => a ? { ...a, ...change } : a);
  return (
    <FloatingPanel open={() => n.enabled() && (n.list() || !!n.draft())} testID="note-panel"
      title={n.draft() ? t("note.edit") : t("note.list")} container={props.container}
      defaultWidth={360} defaultHeight={335} minWidth={300} minHeight={175}
      headerExtra={() => <Button id="close" title={t("guide.close")} icon="×" run={n.cancel} />}
      content={() => (
        <Scroll style={{ flex: 1 }}>
          <If when={!!n.draft()}>
            <View style={{ gap: 9, paddingRight: 4 }}>
              <Text style={muted}>{n.draft() ? toolTitle(n.draft()!.kind) + "  ·  " + n.readout(n.draft()!) : ""}</Text>
              <Input testID="note-input" value={n.draft()?.text ?? ""} autoFocus multiline maxLength={500}
                placeholder={n.draft()?.kind === "text" ? t("note.content") : t("note.optional")}
                onChange={e => patch({ text: e.value })}
                style={{ height: 68, fontSize: 14, padding: 7, borderRadius: 6, color: token("foreground"),
                  borderWidth: 1, borderColor: "rgba(127,127,127,0.4)", backgroundColor: token("background") }} />
              <View style={row}>
                <Text style={muted}>{t("note.color")}</Text>
                <Colors prefix="editor" selected={n.draft()?.color ?? 0} dark={dark()} onPick={color => patch({ color })} />
              </View>
              <View style={row}>
                <Text style={muted}>{t("note.size")}</Text>
                {[11, 14, 18, 24].map(size => <Button id={`size-${size}`} title={String(size)}
                  active={n.draft()?.size === size} run={() => patch({ size })} />)}
              </View>
              <If when={n.draft()?.kind !== "text" && n.draft()?.kind !== "bookmark"}>
                <View style={row}>
                  <Text style={muted}>{t("note.weight")}</Text>
                  {[1, 2, 3, 4].map(weight => <Button id={`weight-${weight}`} title={String(weight)}
                    active={n.draft()?.weight === weight} run={() => patch({ weight })} />)}
                </View>
              </If>
              <View style={{ ...row, justifyContent: "flex-end" }}>
                <Button id="cancel" title={t("common.cancel")} run={n.cancel} />
                <Button id="save" title={t("common.save")} active disabled={n.draft()?.kind === "text" && !n.draft()?.text.trim()} run={n.save} />
              </View>
            </View>
          </If>
          <If when={n.list()}>
            <If when={!n.items().length}><Text style={muted}>{t("note.tip")}</Text></If>
            <Each of={n.items()} key={a => a.id}>
              {a => (
                <View style={{ gap: 6, paddingTop: 7, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "rgba(127,127,127,0.2)" }}>
                  <View role="button" testID={`note-jump-${a().id}`} onPress={() => n.jump(a())} style={{ cursor: "pointer" }}>
                    <Text style={{ numberOfLines: 1, fontSize: 13, fontWeight: "600", color: inkOf(annotationColors[a().color], dark()) }}>
                      {glyphs[a().kind] + "  " + n.title(a())}
                    </Text>
                    <Text style={muted}>{n.readout(a())}</Text>
                  </View>
                  <View style={row}>
                    <Button id={`edit-${a().id}`} title={t("note.edit")} disabled={a().locked} run={() => n.edit(a())} />
                    <Button id={`lock-${a().id}`} title={a().locked ? t("note.unlock") : t("note.lock")}
                      run={() => n.put({ ...a(), locked: !a().locked })} />
                    <Button id={`hide-${a().id}`} title={a().hidden ? t("note.show") : t("note.hide")}
                      run={() => n.put({ ...a(), hidden: !a().hidden })} />
                    <Button id={`delete-${a().id}`} title={t("common.delete")} disabled={a().locked} run={() => n.remove(a())} />
                  </View>
                </View>
              )}
            </Each>
          </If>
        </Scroll>
      )} />
  );
}
