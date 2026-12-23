import { Canvas, computed, Scroll, Text, token, View } from "nsh";
import { Dialog } from "nsh/base";
import { DEFAULT_FOLDER_ID, flattenFolderTree, folderOf, type CatalogState } from "./libraryFolders";
import { t } from "nsh/i18n";
import { Hint, Icon } from "./ui/Icon";
import { primaryButton } from "./ui/styles";

export type FileSortKey = "name" | "size" | "mtimeMs";
export interface FileSort {
  key: FileSortKey;
  ascending: boolean;
}

// The table header and file rows share gutters and column widths.
export const columns = { size: 92, time: 154, folder: 136, actions: 100 };
export const fileLine = {
  flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 18, paddingRight: 14,
} as const;

export function SortHeading(props: {
  field: FileSortKey;
  label: string;
  sort: FileSort;
  width?: number;
  onSort: (sort: FileSort) => void;
}) {
  const active = () => props.sort.key === props.field;
  const nextAscending = () => active() ? !props.sort.ascending : props.field === "name";
  const hint = () => nextAscending()
    ? t("library.sortAsc", { field: props.label })
    : t("library.sortDesc", { field: props.label });
  return (
    <View
      role="button"
      testID={`library-sort-${props.field}`}
      accessibilityLabel={hint()}
      accessibilityState={{ selected: active() }}
      tooltip={<Hint label={hint()} />}
      onPress={() => props.onSort({ key: props.field, ascending: nextAscending() })}
      style={{
        flexDirection: "row", alignItems: "center", height: 30, gap: 4, cursor: "pointer",
        width: props.width, flex: props.width ? undefined : 1, borderRadius: 5,
      }}
      hoverStyle={{ backgroundColor: "rgba(127,127,127,0.09)" }}
    >
      <Text class={active() ? "text-accent-foreground" : "text-muted-foreground"} style={{ fontSize: 12, fontWeight: "600" }}>
        {props.label}
      </Text>
      <If when={active()}>
        <Text class="text-accent-foreground" style={{ fontSize: 13, fontWeight: "700" }}>
          {props.sort.ascending ? "↑" : "↓"}
        </Text>
      </If>
    </View>
  );
}

export function FileBadge(props: { name: string }) {
  const extension = computed(() => /\.([a-z0-9]{1,5})$/i.exec(props.name)?.[1].toUpperCase() ?? "");
  return (
    <View
      class="bg-accent"
      style={{ width: 40, height: 40, borderRadius: 10, alignItems: "center", justifyContent: "center", gap: 1 }}
    >
      <Canvas
        style={{ width: 24, height: 14, pointerEvents: "none" }}
        draw={(cx) => {
          cx.strokeStyle = token("accent-foreground");
          cx.lineWidth = 1.65;
          cx.lineJoin = "round";
          cx.lineCap = "round";
          cx.beginPath();
          cx.moveTo(1, 8);
          cx.lineTo(5, 8);
          cx.lineTo(8, 2);
          cx.lineTo(12, 12);
          cx.lineTo(15, 5);
          cx.lineTo(18, 8);
          cx.lineTo(23, 8);
          cx.stroke();
        }}
      />
      <If when={extension() !== ""}>
        <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>{extension()}</Text>
      </If>
    </View>
  );
}

/** Empty library illustration, drawn with the same theme colors as the file badges. */
function EmptyWaveform() {
  return (
    <Canvas
      style={{ width: 200, height: 108, pointerEvents: "none" }}
      draw={(cx) => {
        cx.fillStyle = token("border");
        for (let x = 10; x <= 190; x += 12) {
          for (let y = 14; y < 100; y += 12) {
            if (Math.abs(x - 100) + Math.abs(y - 54) < 114) cx.fillRect(x, y, 2, 2);
          }
        }
        cx.fillStyle = token("accent");
        cx.beginPath();
        cx.roundRect(43, 24, 114, 78, 14);
        cx.fill();
        cx.fillStyle = token("card");
        cx.strokeStyle = token("primary");
        cx.lineWidth = 2;
        cx.beginPath();
        cx.roundRect(48, 16, 104, 78, 12);
        cx.fill();
        cx.stroke();
        cx.strokeStyle = token("border");
        cx.lineWidth = 1;
        for (let x = 64; x <= 136; x += 18) {
          cx.beginPath();
          cx.moveTo(x, 26);
          cx.lineTo(x, 84);
          cx.stroke();
        }
        for (let y = 37; y <= 73; y += 18) {
          cx.beginPath();
          cx.moveTo(57, y);
          cx.lineTo(143, y);
          cx.stroke();
        }
        cx.strokeStyle = token("primary");
        cx.lineWidth = 3;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        cx.beginPath();
        cx.moveTo(60, 56);
        cx.lineTo(73, 56);
        cx.bezierCurveTo(78, 56, 80, 42, 83, 42);
        cx.bezierCurveTo(87, 42, 89, 77, 94, 77);
        cx.bezierCurveTo(99, 77, 101, 32, 106, 32);
        cx.bezierCurveTo(111, 32, 113, 65, 117, 65);
        cx.bezierCurveTo(120, 65, 122, 56, 127, 56);
        cx.lineTo(140, 56);
        cx.stroke();
        cx.fillStyle = token("chart-2");
        cx.beginPath();
        cx.arc(140, 56, 4, 0, Math.PI * 2);
        cx.fill();
      }}
    />
  );
}

export function LibraryEmpty(props: {
  searching: boolean;
  inFolder: boolean;
  uploading: boolean;
  onUpload: () => void;
  onClear: () => void;
}) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 9, padding: 16 }}>
      <If when={props.searching || props.inFolder} else={<EmptyWaveform />}>
        <View class="bg-accent" style={{ width: 60, height: 60, borderRadius: 18, alignItems: "center", justifyContent: "center", marginBottom: 6 }}>
          <Icon name={props.searching ? "search" : "folderOpen"} size={28} color="accent" />
        </View>
      </If>
      <Text class="text-card-foreground" style={{ fontSize: 17, fontWeight: "700" }}>
        {props.searching ? t("library.searchEmpty") : props.inFolder ? t("library.folderEmpty") : t("library.empty")}
      </Text>
      <Text class="text-muted-foreground" style={{ fontSize: 13, textAlign: "center" }}>
        {props.searching ? t("library.searchEmptyHint") : props.inFolder ? t("library.folderEmptyHint") : t("library.emptyHint")}
      </Text>
      <View
        testID="library-empty-action"
        role="button"
        accessibilityLabel={props.searching ? t("library.searchClear") : t("library.pickFiles")}
        accessibilityState={{ disabled: !props.searching && props.uploading }}
        onPress={() => {
          if (props.searching) props.onClear();
          else if (!props.uploading) props.onUpload();
        }}
        class="bg-primary"
        style={{ ...primaryButton, flexDirection: "row", height: 36, gap: 6, marginTop: 9, cursor: "pointer" }}
        hoverStyle={{ opacity: 0.9 }}
        activeStyle={{ opacity: 0.75 }}
      >
        <Icon name={props.searching ? "close" : "plus"} size={16} color="inverse" />
        <Text class="text-primary-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
          {props.searching ? t("library.searchClear") : props.uploading ? t("library.precomputing") : t("library.pickFiles")}
        </Text>
      </View>
      <If when={!props.searching}>
        <Text class="text-muted-foreground" style={{ fontSize: 11, textAlign: "center", marginTop: 5 }}>
          {t("library.uploadHint")}
        </Text>
      </If>
    </View>
  );
}

export function MoveFileDialog(props: {
  names: string[];
  catalog: CatalogState;
  onCancel: () => void;
  onMove: (id: number) => void;
}) {
  const targets = computed(() => {
    const current = new Set(props.names.map((name) => folderOf(props.catalog, name)));
    const rows = flattenFolderTree(props.catalog.folders, new Set<number>());
    const paths: string[] = [];
    const destinations = [{ id: DEFAULT_FOLDER_ID, label: t("library.folderDefault") }];
    for (const { node, depth } of rows) {
      paths.length = depth;
      paths.push(node.name);
      destinations.push({ id: node.id, label: paths.join(" / ") });
    }
    return destinations.filter((entry) => current.size > 1 || !current.has(entry.id));
  });
  return (
    <Dialog
      testID="library-move-dialog"
      animation="fade"
      accessibilityLabel={t("library.moveSelection")}
      backdropStyle={{ backgroundColor: "rgba(8,18,42,0.36)" }}
      onCancel={props.onCancel}
      class="bg-card border border-border shadow-lg"
      style={{ margin: "auto", width: 380, maxWidth: "92%", maxHeight: "80%", padding: 16, borderRadius: 14, gap: 10 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Text class="text-foreground" style={{ fontSize: 16, fontWeight: "700", flex: 1 }}>
          {t("library.moveTo")}
        </Text>
        <View role="button" testID="library-move-cancel" onPress={props.onCancel} accessibilityLabel={t("common.cancel")}
          style={{ width: 30, height: 30, alignItems: "center", justifyContent: "center", cursor: "pointer", borderRadius: 6 }}
          hoverStyle={{ backgroundColor: token("muted") }}>
          <Icon name="close" color="muted" />
        </View>
      </View>
      <Text class="text-muted-foreground" style={{ fontSize: 12, numberOfLines: 2 }}>
        {props.names.length === 1 ? props.names[0] : t("library.selectedCount", { count: props.names.length })}
      </Text>
      <Scroll style={{ height: Math.min(320, targets().length * 40), flexShrink: 1 }}>
        <Each of={targets()} key={(entry) => entry.id}>
          {(entry) => (
            <View role="button" testID={`library-move-target-${entry().id}`}
              accessibilityLabel={entry().label} tooltip={<Hint label={entry().label} />}
              onPress={() => props.onMove(entry().id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 9, height: 40, paddingLeft: 10, borderRadius: 8, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: token("accent") }}>
              <Icon name="folder" color="accent" />
              <Text class="text-foreground" style={{ fontSize: 13, flex: 1, numberOfLines: 1 }}>{entry().label}</Text>
            </View>
          )}
        </Each>
      </Scroll>
    </Dialog>
  );
}
