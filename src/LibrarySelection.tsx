import { Canvas, platform, Scroll, Text, token, View } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Hint, Icon, type IconName } from "./ui/Icon";
import { primaryButton, secondaryButton } from "./ui/styles";

export function FileCheck(props: {
  id: string;
  label: string;
  checked: boolean | "mixed";
  toggle: (shift: boolean) => void;
}) {
  return (
    <View testID={props.id} role="checkbox" accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked }} tooltip={<Hint label={props.label} />}
      onPress={(e) => props.toggle(e.modifiers.shift)}
      style={{ width: 24, height: 32, cursor: "pointer", alignItems: "center", justifyContent: "center", borderRadius: 6 }}
      hoverStyle={{ backgroundColor: "rgba(59,130,246,0.14)" }}>
      <View class={props.checked ? "bg-primary" : "bg-card border border-border"}
        style={{ width: 17, height: 17, borderRadius: 5, alignItems: "center", justifyContent: "center",
          borderWidth: props.checked ? 0 : 1, borderColor: token("muted-foreground") }}>
        <If when={!!props.checked}>
          <Canvas style={{ width: 14, height: 14, pointerEvents: "none" }} draw={(cx) => {
            cx.lineCap = "round";
            cx.lineJoin = "round";
            cx.lineWidth = 1.9;
            cx.strokeStyle = token("primary-foreground");
            cx.beginPath();
            if (props.checked === "mixed") {
              cx.moveTo(3, 7); cx.lineTo(11, 7);
            } else {
              cx.moveTo(2.5, 7); cx.lineTo(5.5, 10); cx.lineTo(11.5, 4);
            }
            cx.stroke();
          }} />
        </If>
      </View>
    </View>
  );
}

function SelectionAction(props: {
  id: string;
  icon: IconName;
  label: string;
  hint: string;
  compact?: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <View testID={props.id} role="button" accessibilityLabel={props.hint} tooltip={<Hint label={props.hint} />}
      onPress={props.onPress} class="bg-card border border-border"
      style={{ height: 32, flexDirection: "row", gap: 5, alignItems: "center", justifyContent: "center",
        borderRadius: 8, paddingLeft: 9, paddingRight: 9, cursor: "pointer" }}
      hoverStyle={{ opacity: 0.77 }}>
      <Icon name={props.icon} size={15} color={props.danger ? "danger" : "muted"} />
      <If when={!props.compact}>
        <Text class={props.danger ? "text-destructive" : "text-foreground"} style={{ fontSize: 12, fontWeight: "600" }}>
          {props.label}
        </Text>
      </If>
    </View>
  );
}

export function SelectionBar(props: {
  count: number;
  total: number;
  compact: boolean;
  canMove: boolean;
  selectAll: () => void;
  clear: () => void;
  move: () => void;
  remove: () => void;
  exportFiles: () => void;
}) {
  return (
    <View role="toolbar" testID="selection-bar" class="bg-accent"
      style={{ flexDirection: "row", flexWrap: "wrap", gap: 7, alignItems: "center", padding: 9, paddingLeft: 14, paddingRight: 14 }}>
      <View role="button" testID="selection-clear" accessibilityLabel={t("library.clearSelection")}
        tooltip={<Hint label={t("library.clearSelection")} />} onPress={props.clear}
        style={{ width: 30, height: 30, alignItems: "center", justifyContent: "center", cursor: "pointer", borderRadius: 7 }}
        hoverStyle={{ backgroundColor: token("card") }}>
        <Icon name="close" color="accent" />
      </View>
      <Text testID="selection-count" class="text-accent-foreground" style={{ fontSize: 13, fontWeight: "700" }}>
        {t("library.selected", { count: props.count, total: props.total })}
      </Text>
      <If when={!props.compact && props.count < props.total}>
        <View role="button" testID="selection-all" onPress={props.selectAll}
          accessibilityLabel={t("library.selectAll", { count: props.total })} style={{ padding: 5, cursor: "pointer" }}>
          <Text class="text-accent-foreground" style={{ fontSize: 12, textDecorationLine: "underline" }}>
            {t("library.selectRemaining", { count: props.total })}
          </Text>
        </View>
      </If>
      <View style={{ flex: 1 }} />
      <If when={props.canMove}>
        <SelectionAction id="selection-move" hint={t("library.moveSelection")} label={t("library.moveTo")}
          icon="folderOpen" compact={props.compact} onPress={props.move} />
      </If>
      <SelectionAction id="selection-export" hint={t("library.exportZipHint")} label={t("library.exportZip")}
        icon="download" compact={props.compact} onPress={props.exportFiles} />
      <SelectionAction id="selection-delete" hint={t("library.deleteSelection")} label={t("common.delete")}
        icon="trash" compact={props.compact} danger onPress={props.remove} />
    </View>
  );
}

export function DeleteSelectionDialog(props: { names: string[]; cancel: () => void; confirm: () => void }) {
  const title = () => t("library.deleteQuestion", { count: props.names.length });
  const warning = () => platform.name === "web" ? t("library.deleteWarningWeb") : t("library.deleteWarning");
  return (
    <Dialog testID="selection-delete-dialog" role="alertdialog" animation="fade" accessibilityLabel={title()}
      accessibilityDescription={warning()} onCancel={props.cancel}
      backdropStyle={{ backgroundColor: "rgba(8,18,42,0.38)" }}
      class="bg-card border border-border shadow-lg"
      style={{ margin: "auto", width: 448, maxWidth: "92%", maxHeight: "90%", padding: 20, borderRadius: 14, gap: 14 }}>
      <Text class="text-foreground" style={{ fontSize: 17, fontWeight: "700" }}>{title()}</Text>
      <Text class="text-muted-foreground" style={{ fontSize: 13 }}>{warning()}</Text>
      <Scroll class="bg-background" style={{ height: Math.min(198, props.names.length * 33), flexShrink: 1, borderRadius: 8 }}>
        <Each of={props.names} key={(name) => name}>
          {(name) => (
            <View style={{ height: 33, paddingLeft: 10, paddingRight: 10, justifyContent: "center" }}>
              <Text class="text-foreground" tooltip={<Hint label={name()} />} style={{ fontSize: 12, numberOfLines: 1 }}>
                {name()}
              </Text>
            </View>
          )}
        </Each>
      </Scroll>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 9 }}>
        <View testID="selection-delete-cancel" role="button" accessibilityLabel={t("common.cancel")}
          onPress={props.cancel} class="bg-card border border-border" style={{ ...secondaryButton, cursor: "pointer" }}>
          <Text class="text-foreground" style={{ fontSize: 13 }}>{t("common.cancel")}</Text>
        </View>
        <View testID="selection-delete-confirm" role="button" accessibilityLabel={t("library.confirmDeleteLabel")}
          onPress={props.confirm} class="bg-destructive" style={{ ...primaryButton, cursor: "pointer" }}>
          <Text class="text-primary-foreground" style={{ fontSize: 13, fontWeight: "600" }}>{t("library.confirmDeleteButton")}</Text>
        </View>
      </View>
    </Dialog>
  );
}
