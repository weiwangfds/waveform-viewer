import { appInfo, computed, createMotion, Image, locale, motions, Scroll, signal, Text, token, View } from "nsh";
import { Input, Link } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import appIcon from "../icon.svg";
import { t } from "nsh/i18n";
import { ThemeToggle } from "./appearance";
import { LanguageToggle } from "./i18n";
import { ContextMenuHost, openContextMenu } from "./ui/ContextMenu";
import { Hint, Icon } from "./ui/Icon";
import { primaryButton, secondaryButton } from "./ui/styles";
import {
  ALL_FILES_ID,
  DEFAULT_FOLDER_ID,
  EMPTY_CATALOG,
  flattenFolderTree,
  folderChildren,
  folderCounts,
  folderDepth,
  folderOf,
  isInsideFolder,
  type CatalogState,
} from "./libraryFolders";

export interface WaveformFile {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  meta?: WaveFileMeta;
}

export interface Notice {
  kind: "info" | "error";
  text: string;
}

export interface WaveFileMeta {
  remark: string;
  tags: string[];
}

export interface BuildTask {
  id: string;
  name: string;
  sourcePath: string;
  destPath: string;
  size: number;
  uploadedAt: number;
  status: "queued" | "uploading" | "converting" | "error";
  progress: number;
  error: string | null;
  /** Upload throughput in bytes per second; only set while uploading. */
  speed?: number;
}

function formatSize(bytes: number): string {
  if (!(bytes > 0)) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ms: number): string {
  if (!(ms > 0)) return "";
  return new Intl.DateTimeFormat(locale(), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!(bytesPerSecond > 0)) return "";
  const mb = bytesPerSecond / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  const kb = bytesPerSecond / 1024;
  if (kb >= 1) return `${kb.toFixed(0)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}

/** Case-insensitive search across the file name, its tags and its remark. */
function matchesSearch(file: WaveformFile, query: string): boolean {
  if (file.name.toLowerCase().includes(query)) return true;
  const meta = file.meta;
  if (!meta) return false;
  if (meta.remark.toLowerCase().includes(query)) return true;
  return meta.tags.some((tag) => tag.toLowerCase().includes(query));
}


export interface WaveLibraryProps {
  storageDir: string;
  hideStorage?: boolean;
  files: WaveformFile[];
  loading: boolean;
  error: string | null;
  notice: Notice | null;
  uploading: boolean;
  batchExporting?: boolean;
  builds: BuildTask[];
  onUpload: () => void;
  onRefresh: () => void;
  onBatchExport?: () => void;
  onChangeStorage: () => void;
  onOpen: (file: WaveformFile) => void;
  onRename: (file: WaveformFile, nextName: string) => void;
  onDelete: (file: WaveformFile) => void;
  onSaveMeta: (file: WaveformFile, next: WaveFileMeta) => void;
  onRetryBuild: (task: BuildTask) => void;
  onDismissBuild: (task: BuildTask) => void;
  onOpenSop?: () => void;
  /** Desktop download page URL; shown in the header when the host sets it (web deploys). */
  desktopDownloadUrl?: string;
  /** OS file-manager drop landing on the upload card; the host imports the files. */
  onDropFiles?: (event: { uris: string[]; files: { name: string; size: number; status: string; file: unknown }[] }) => void;
  /** Folder catalog and its mutations; absent callers keep the flat list. */
  catalog?: CatalogState;
  selectedFolderId?: number;
  onSelectFolder?: (id: number) => void;
  onCreateFolder?: (parent: number, name: string) => void;
  onRenameFolder?: (id: number, name: string) => void;
  onDeleteFolder?: (id: number) => void;
  onMoveFolder?: (id: number, parent: number) => void;
  onMoveFile?: (name: string, folder: number) => void;
}

const parseTags = (raw: string): string[] => {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，\s]+/)) {
    const tag = part.trim().replace(/^#+/, "");
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
};

const smallButton = {
  ...secondaryButton,
  minWidth: 0,
  paddingLeft: 9,
  paddingRight: 9,
  paddingTop: 5,
  paddingBottom: 5,
  borderRadius: 7,
} as const;

const dangerButton = {
  ...smallButton,
  borderColor: "rgba(220,38,38,0.35)",
  backgroundColor: "rgba(220,38,38,0.08)",
} as const;

const iconAction = {
  width: 28,
  height: 26,
  borderRadius: 7,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  cursor: "pointer",
  transitionProperty: "all",
  transitionDuration: 150,
  transitionTimingFunction: "ease-out",
} as const;

export function WaveLibrary(props: WaveLibraryProps) {
  const motion = createMotion({ enter: { ...motions.fadeInUp, duration: 220 } });
  const editingName = signal<string | null>(null);
  const nameDraft = signal("");
  const editingMeta = signal<string | null>(null);
  const remarkDraft = signal("");
  const tagsDraft = signal("");
  const confirmDelete = signal<string | null>(null);
  const searchDraft = signal("");
  // Visual feedback while an OS file drag hovers over the upload card.
  const dropZoneActive = signal(false);
  // Folder tree state; the panel only renders when the host wires a catalog.
  // props are reactive getters read once per run: derive render values with
  // `computed` so catalog and selection changes flow into the tree.
  const folderPanel = props.onSelectFolder !== undefined;
  const catalog = computed(() => props.catalog ?? EMPTY_CATALOG);
  const selectedFolder = computed(() => props.selectedFolderId ?? ALL_FILES_ID);
  const collapsedFolders = signal<Set<number>>(new Set());
  const folderEditor = signal<{ mode: "create"; parent: number } | { mode: "rename"; id: number } | null>(null);
  const folderDraft = signal("");
  const dragOverFolders = signal<Set<number>>(new Set());
  const confirmFolderDelete = signal<number | null>(null);
  const toggleFolder = (id: number) => {
    collapsedFolders.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const canAcceptDrop = (value: unknown, targetId: number): boolean => {
    if (!value || typeof value !== "object") return false;
    const payload = value as { kind?: unknown };
    if (payload.kind === "file" && typeof (value as { name?: unknown }).name === "string") return true;
    if (payload.kind === "folder" && typeof (value as { id?: unknown }).id === "number") {
      const id = (value as { id: number }).id;
      return id !== targetId && !isInsideFolder(catalog().folders, id, targetId);
    }
    return false;
  };
  const markDragOver = (id: number, over: boolean) => {
    dragOverFolders.update((prev) => {
      const next = new Set(prev);
      if (over) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const dropIntoFolder = (targetId: number) => (e: { value: unknown }) => {
    markDragOver(targetId, false);
    if (!canAcceptDrop(e.value, targetId)) return;
    const payload = e.value as { kind?: unknown };
    if (payload.kind === "file") {
      const name = (e.value as { name: string }).name;
      props.onMoveFile?.(name, targetId);
    } else if (payload.kind === "folder") {
      const id = (e.value as { id: number }).id;
      props.onMoveFolder?.(id, targetId);
    }
  };
  const submitFolderEditor = () => {
    const draft = folderDraft().trim();
    const editor = folderEditor();
    folderEditor.set(null);
    if (!draft || !editor) return;
    if (editor.mode === "create") props.onCreateFolder?.(editor.parent, draft);
    else props.onRenameFolder?.(editor.id, draft);
  };
  const openFolderMenu = (node: { id: number; name: string } | null, at: { x: number; y: number }) => {
    const items: MenuItem[] = [];
    if (node === null) {
      items.push({
        label: t("library.folderNew"),
        onSelect: () => {
          folderDraft.set("");
          folderEditor.set({ mode: "create", parent: ALL_FILES_ID });
        },
      });
    } else {
      items.push({
        label: t("library.folderNewSub"),
        onSelect: () => {
          folderDraft.set("");
          folderEditor.set({ mode: "create", parent: node.id });
        },
      });
      if (node.id > DEFAULT_FOLDER_ID) {
        items.push({ type: "separator" });
        items.push({
          label: t("common.rename"),
          onSelect: () => {
            folderDraft.set(node.name);
            folderEditor.set({ mode: "rename", id: node.id });
          },
        });
        items.push({
          label: t("common.delete"),
          onSelect: () => confirmFolderDelete.set(node.id),
        });
      }
    }
    if (items.length) openContextMenu(items, at);
  };
  const fileMenu = (item: WaveformFile, at: { x: number; y: number }) => {
    const meta = item.meta;
    const currentFolder = folderOf(catalog(), item.name);
    const items: MenuItem[] = [
      { label: t("common.open"), onSelect: () => props.onOpen(item) },
      {
        label: t("library.renameShort"),
        onSelect: () => {
          nameDraft.set(item.name);
          editingName.set(item.name);
        },
      },
      {
        label: t("library.metaShort"),
        onSelect: () => {
          remarkDraft.set(meta?.remark ?? "");
          tagsDraft.set((meta?.tags ?? []).join(", "));
          editingMeta.set(item.name);
        },
      },
    ];
    if (props.onMoveFile !== undefined) {
      const targets: { id: number; label: string }[] = [];
      if (currentFolder !== DEFAULT_FOLDER_ID) targets.push({ id: DEFAULT_FOLDER_ID, label: t("library.folderDefault") });
      for (const node of catalog().folders) {
        if (node.id === currentFolder) continue;
        const indent = "　".repeat(folderDepth(catalog().folders, node.id));
        targets.push({ id: node.id, label: `${indent}${node.name}` });
      }
      if (targets.length) {
        items.push({ type: "separator" });
        for (const target of targets.slice(0, 14)) {
          items.push({
            label: `${t("library.moveTo")} ${target.label}`,
            onSelect: () => props.onMoveFile?.(item.name, target.id),
          });
        }
      }
    }
    items.push({ type: "separator" });
    items.push({
      label: t("library.deleteShort"),
      onSelect: () => confirmDelete.set(item.name),
    });
    openContextMenu(items, at);
  };
  const searchQuery = () => searchDraft().trim().toLowerCase();
  const searching = () => searchQuery() !== "";
  // Visible rows: searching sweeps every file in the library; otherwise the
  // list shows everything under "All files" or one folder's members.
  const visibleFiles = computed(() => {
    const currentCatalog = catalog();
    const query = searchQuery();
    if (query) {
      return props.files.filter((file) => matchesSearch(file, query));
    }
    if (folderPanel && selectedFolder() !== ALL_FILES_ID) {
      return props.files.filter((file) => folderOf(currentCatalog, file.name) === selectedFolder());
    }
    // Fresh array so folder badges refresh when assignments change in "All files".
    return props.files.map((file) => file);
  });
  const folderRows = computed(() => flattenFolderTree(catalog().folders, collapsedFolders()));
  const fileCounts = computed(() => folderCounts(catalog(), props.files.map((file) => file.name)));
  const selectedFolderName = computed(() => {
    const selected = selectedFolder();
    if (selected === ALL_FILES_ID) return "";
    if (selected === DEFAULT_FOLDER_ID) return t("library.folderDefault");
    return catalog().folders.find((folder) => folder.id === selected)?.name ?? "";
  });
  // The folder uploads land in: the selected one, or the implicit default.
  const uploadTargetName = computed(() => {
    const selected = selectedFolder();
    if (selected === ALL_FILES_ID) return t("library.folderDefault");
    return catalog().folders.find((folder) => folder.id === selected)?.name ?? t("library.folderDefault");
  });
  const appVersion = appInfo().version;
  const versionLabel = appVersion ? `v${appVersion}` : "";
  return (
    <View testID="home-screen" class="bg-background" style={{ ...motion.style, flex: 1 }}>
      <View style={{ flex: 1, flexDirection: "column", padding: 16, gap: 12 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Image src={appIcon} style={{ width: 38, height: 38, borderRadius: 10 }} />
            <View style={{ flexDirection: "column", gap: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
                  {t("library.title")}
                </Text>
                <If when={versionLabel !== ""}>
                  <Text
                    testID="app-version"
                    accessibilityLabel={versionLabel}
                    class="text-muted-foreground border border-border bg-muted/60"
                    style={{
                      fontSize: 10,
                      fontWeight: "600",
                      paddingLeft: 6,
                      paddingRight: 6,
                      paddingTop: 2,
                      paddingBottom: 2,
                      borderRadius: 999,
                      overflow: "hidden",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {versionLabel}
                  </Text>
                </If>
              </View>
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                {t("library.subtitle")}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <If when={props.onOpenSop !== undefined}>
              <View
                role="button"
                testID="open-sop"
                accessibilityLabel={t("sop.openLabel")}
                tooltip={<Hint label={t("sop.openLabel")} />}
                onPress={props.onOpenSop}
                class="border border-border bg-muted/60"
                style={{
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 6,
                  paddingBottom: 6,
                  borderRadius: 10,
                  cursor: "pointer",
                }}
                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                activeStyle={{ opacity: 0.75, transform: "scale(0.97)" }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "700" }}>
                  {t("sop.openLabel")}
                </Text>
              </View>
            </If>
            <If when={props.desktopDownloadUrl !== undefined}>
              <Link
                href={props.desktopDownloadUrl}
                accessibilityLabel={t("library.downloadDesktopLabel")}
                title={t("library.downloadDesktopLabel")}
                testID="download-desktop"
                class="border border-border bg-muted/60"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingLeft: 9,
                  paddingRight: 9,
                  paddingTop: 6,
                  paddingBottom: 6,
                  borderRadius: 10,
                  cursor: "pointer",
                }}
                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                activeStyle={{ opacity: 0.75, transform: "scale(0.97)" }}
              >
                <Icon name="download" size={13} />
                <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "700" }}>
                  {t("library.downloadDesktop")}
                </Text>
              </Link>
            </If>
            <LanguageToggle />
            <ThemeToggle />
          </View>
        </View>

        <If when={!props.hideStorage}>
          <View
            class="bg-card border border-border"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 11,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: 12,
            }}
          >
            <View
              class="bg-accent border border-border"
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>
                DIR
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 10, fontWeight: "600" }}>
                {t("library.storageLocation")}
              </Text>
              <Text
                testID="storage-dir-label"
                class="text-foreground"
                style={{ fontSize: 12, fontWeight: "500", color: token("foreground") }}
              >
                {props.storageDir}
              </Text>
            </View>
            <View
              role="button"
              testID="change-storage"
              accessibilityLabel={t("library.changeStorageLabel")}
              onPress={props.onChangeStorage}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {t("library.changeLocation")}
              </Text>
            </View>
          </View>
        </If>

        <View
          testID="upload-drop-zone"
          class={dropZoneActive() ? "bg-primary/10 border border-primary" : "bg-card border border-border"}
          onFileDragEnter={() => dropZoneActive.set(true)}
          onFileDragLeave={() => dropZoneActive.set(false)}
          onFileDrop={(e) => {
            dropZoneActive.set(false);
            props.onDropFiles?.(e);
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            padding: 12,
            borderRadius: 12,
            flexWrap: "wrap",
            transitionProperty: "background-color, border-color",
            transitionDuration: 120,
            transitionTimingFunction: "ease-out",
          }}
        >
          <View
            class="bg-accent"
            style={{
              width: 42,
              height: 42,
              borderRadius: 11,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text class="text-accent-foreground" style={{ fontSize: 22, fontWeight: "500", lineHeight: 22 }}>
              +
            </Text>
          </View>
          <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
            <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
              {t("library.uploadTitle")}
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              {t("library.uploadHint")}
            </Text>
            <Text testID="upload-drop-hint" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {t("library.dropHint")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              testID="upload-target-hint"
              class="text-muted-foreground"
              style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}
            >
              {t("library.uploadTarget", { folder: uploadTargetName() })}
            </Text>
            <View
              role="button"
              testID="upload-wave"
              accessibilityLabel={t("library.uploadLabel")}
              onPress={props.onUpload}
              class="bg-primary"
              style={{
                ...primaryButton,
                cursor: props.uploading ? "default" : "pointer",
                opacity: props.uploading ? 0.6 : 1,
              }}
              hoverStyle={props.uploading ? undefined : { opacity: 0.9 }}
              activeStyle={props.uploading ? undefined : { transform: "scale(0.97)" }}
            >
              <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {props.uploading ? t("library.precomputing") : t("library.uploadLabel")}
              </Text>
            </View>
            <If when={props.onBatchExport !== undefined}>
              <View
                role="button"
                testID="batch-export"
                accessibilityLabel={t("library.batchExport")}
                tooltip={<Hint label={t("library.batchExportHint")} />}
                accessibilityState={{ disabled: props.batchExporting || props.files.length === 0 }}
                onPress={() => {
                  if (!props.batchExporting && props.files.length > 0) props.onBatchExport?.();
                }}
                class="bg-secondary border border-border"
                style={{
                  ...secondaryButton,
                  cursor: props.batchExporting || props.files.length === 0 ? "default" : "pointer",
                  opacity: props.batchExporting || props.files.length === 0 ? 0.6 : 1,
                }}
                hoverStyle={
                  props.batchExporting || props.files.length === 0
                    ? undefined
                    : { backgroundColor: "rgba(127,127,127,0.14)" }
                }
                activeStyle={
                  props.batchExporting || props.files.length === 0
                    ? undefined
                    : { opacity: 0.72, transform: "scale(0.97)" }
                }
              >
                <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                  {props.batchExporting ? t("library.batchExporting") : t("library.batchExport")}
                </Text>
              </View>
            </If>
            <View
              role="button"
              testID="refresh-files"
              accessibilityLabel={t("library.refreshLabel")}
              tooltip={<Hint label={t("library.refreshLabel")} />}
              onPress={props.onRefresh}
              class="bg-secondary border border-border"
              style={{ ...iconAction, minWidth: 0, borderWidth: 1 }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="refresh" size={15} />
            </View>
          </View>
        </View>

        {props.notice ? (
          <View
            class={
              props.notice.kind === "error"
                ? "bg-destructive/10 border border-destructive/30"
                : "bg-primary/10 border border-border"
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
              paddingLeft: 11,
              paddingRight: 11,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 9,
            }}
          >
            <View
              class={props.notice.kind === "error" ? "bg-destructive" : "bg-primary"}
              style={{ width: 6, height: 6, borderRadius: 3 }}
            />
            <Text
              testID="home-notice"
              class={props.notice.kind === "error" ? "text-destructive" : "text-foreground"}
              style={{ fontSize: 12, color: props.notice.kind === "error" ? token("destructive") : token("foreground") }}
            >
              {props.notice.text}
            </Text>
          </View>
        ) : null}

        <View
          testID="wave-file-list"
          class="bg-card border border-border"
          style={{
            flex: 1,
            flexDirection: "row",
            borderRadius: 12,
            overflow: "hidden",
          }}
        >
          {folderPanel ? (
            <View
              testID="library-folder-panel"
              style={{
                width: 226,
                flexShrink: 0,
                flexDirection: "column",
                borderRightWidth: 1,
                borderRightColor: "rgba(127,127,127,0.14)",
                backgroundColor: "rgba(127,127,127,0.04)",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingLeft: 12,
                  paddingRight: 8,
                  paddingTop: 10,
                  paddingBottom: 6,
                }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "700" }}>
                  {t("library.foldersTitle")}
                </Text>
                <View
                  role="button"
                  testID="folder-new"
                  accessibilityLabel={t("library.folderNew")}
                  tooltip={<Hint label={t("library.folderNew")} />}
                  onPress={() => {
                    folderDraft.set("");
                    folderEditor.set({
                      mode: "create",
                      parent: selectedFolder() > DEFAULT_FOLDER_ID ? selectedFolder() : ALL_FILES_ID,
                    });
                  }}
                  class="bg-secondary border border-border"
                  style={iconAction}
                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Icon name="plus" size={14} />
                </View>
              </View>
              <Scroll style={{ flex: 1 }}>
                <View style={{ flexDirection: "column", padding: 6, gap: 2 }}>
                  <View
                    role="button"
                    testID="library-folder-all"
                    accessibilityLabel={t("library.folderAll")}
                    onPress={() => props.onSelectFolder?.(ALL_FILES_ID)}
                    onContextMenu={(e) => openFolderMenu(null, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 6,
                      paddingBottom: 6,
                      borderRadius: 8,
                      cursor: "pointer",
                      backgroundColor: selectedFolder() === ALL_FILES_ID ? "rgba(59,130,246,0.12)" : undefined,
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                    activeStyle={{ opacity: 0.78 }}
                  >
                    <Icon name="folder" size={14} />
                    <Text
                      class="text-card-foreground"
                      style={{
                        fontSize: 12,
                        fontWeight: selectedFolder() === ALL_FILES_ID ? "600" : "500",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {t("library.folderAll")}
                    </Text>
                    <Text class="text-muted-foreground" style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}>
                      {props.files.length}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="library-folder-default"
                    accessibilityLabel={t("library.folderDefault")}
                    onPress={() => props.onSelectFolder?.(DEFAULT_FOLDER_ID)}
                    onDrop={dropIntoFolder(DEFAULT_FOLDER_ID)}
                    onDragEnter={() => markDragOver(DEFAULT_FOLDER_ID, true)}
                    onDragLeave={() => markDragOver(DEFAULT_FOLDER_ID, false)}
                    canDrop={(value: unknown) => canAcceptDrop(value, DEFAULT_FOLDER_ID)}
                    onContextMenu={(e) => openFolderMenu(null, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 6,
                      paddingBottom: 6,
                      borderRadius: 8,
                      cursor: "pointer",
                      backgroundColor: dragOverFolders().has(DEFAULT_FOLDER_ID)
                        ? "rgba(59,130,246,0.16)"
                        : selectedFolder() === DEFAULT_FOLDER_ID
                          ? "rgba(59,130,246,0.12)"
                          : undefined,
                    }}
                    hoverStyle={{
                      backgroundColor: dragOverFolders().has(DEFAULT_FOLDER_ID)
                        ? "rgba(59,130,246,0.16)"
                        : "rgba(127,127,127,0.1)",
                    }}
                    activeStyle={{ opacity: 0.78 }}
                  >
                    <Icon name="folder" size={14} />
                    <Text
                      class="text-card-foreground"
                      style={{
                        fontSize: 12,
                        fontWeight: selectedFolder() === DEFAULT_FOLDER_ID ? "600" : "500",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {t("library.folderDefault")}
                    </Text>
                    <Text class="text-muted-foreground" style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}>
                      {fileCounts().get(DEFAULT_FOLDER_ID) ?? 0}
                    </Text>
                  </View>
                  <Each of={folderRows()} key={(row) => `${row.node.id}:${row.node.parent}:${row.node.name}:${row.depth}`}>
                    {(row) => {
                      const node = row().node;
                      const depth = row().depth;
                      const hasChildren = folderChildren(catalog().folders, node.id).length > 0;
                      const collapsed = collapsedFolders().has(node.id);
                      const selected = selectedFolder() === node.id;
                      const dragOver = dragOverFolders().has(node.id);
                      return (
                        <View style={{ flexDirection: "column", gap: 2 }}>
                          <View
                            role="button"
                            testID={`library-folder-${node.name}`}
                            accessibilityLabel={node.name}
                            onPress={() => props.onSelectFolder?.(node.id)}
                            dragValue={{ kind: "folder", id: node.id }}
                            canDrop={(value: unknown) => canAcceptDrop(value, node.id)}
                            onDragEnter={() => markDragOver(node.id, true)}
                            onDragLeave={() => markDragOver(node.id, false)}
                            onDrop={dropIntoFolder(node.id)}
                            onContextMenu={(e) => openFolderMenu(node, e.pagePosition)}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 5,
                              paddingLeft: 4 + depth * 13,
                              paddingRight: 8,
                              paddingTop: 6,
                              paddingBottom: 6,
                              borderRadius: 8,
                              cursor: "pointer",
                              backgroundColor: dragOver
                                ? "rgba(59,130,246,0.16)"
                                : selected
                                  ? "rgba(59,130,246,0.12)"
                                  : undefined,
                            }}
                            hoverStyle={{
                              backgroundColor: dragOver
                                ? "rgba(59,130,246,0.16)"
                                : "rgba(127,127,127,0.1)",
                            }}
                            activeStyle={{ opacity: 0.78 }}
                          >
                            <If when={hasChildren}>
                              <View
                                role="button"
                                testID={`folder-toggle-${node.name}`}
                                accessibilityLabel={node.name}
                                onPress={() => toggleFolder(node.id)}
                                style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                              >
                                <Icon name={collapsed ? "chevronRight" : "chevronDown"} size={12} color="muted" />
                              </View>
                            </If>
                            <If when={!hasChildren}>
                              <View style={{ width: 16, height: 16 }} />
                            </If>
                            <Icon name={selected && !collapsed ? "folderOpen" : "folder"} size={14} />
                            <Text
                              class="text-card-foreground"
                              style={{
                                fontSize: 12,
                                fontWeight: selected ? "600" : "500",
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {node.name}
                            </Text>
                            <Text class="text-muted-foreground" style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}>
                              {fileCounts().get(node.id) ?? 0}
                            </Text>
                          </View>
                          <If when={confirmFolderDelete() === node.id}>
                            <View
                              testID={`folder-delete-confirm-${node.name}`}
                              class="border border-destructive/30 bg-destructive/10"
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 8,
                                paddingLeft: 8,
                                paddingRight: 8,
                                paddingTop: 6,
                                paddingBottom: 6,
                                borderRadius: 8,
                              }}
                            >
                              <Text class="text-destructive" style={{ fontSize: 11, flex: 1, minWidth: 0 }}>
                                {t("library.folderDeleteConfirm", { name: node.name })}
                              </Text>
                              <View
                                role="button"
                                testID={`folder-delete-confirm-button-${node.name}`}
                                accessibilityLabel={t("library.folderDeleteButton")}
                                onPress={() => {
                                  props.onDeleteFolder?.(node.id);
                                  confirmFolderDelete.set(null);
                                }}
                                class="bg-destructive"
                                style={{ ...smallButton, borderWidth: 0, cursor: "pointer" }}
                                hoverStyle={{ opacity: 0.88 }}
                                activeStyle={{ transform: "scale(0.97)" }}
                              >
                                <Text class="text-primary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("library.folderDeleteButton")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`folder-delete-cancel-${node.name}`}
                                accessibilityLabel={t("library.cancelFolderDelete")}
                                onPress={() => confirmFolderDelete.set(null)}
                                class="bg-secondary border border-border"
                                style={{ ...smallButton, cursor: "pointer" }}
                                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                              >
                                <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("common.cancel")}
                                </Text>
                              </View>
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
              <If when={folderEditor() !== null}>
                <View
                  testID="folder-editor"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    padding: 8,
                    borderTopWidth: 1,
                    borderTopColor: "rgba(127,127,127,0.14)",
                  }}
                >
                  <Input
                    testID="folder-name-input"
                    class="text-foreground border border-border bg-background"
                    value={folderDraft()}
                    autoFocus
                    selectTextOnFocus
                    maxLength={80}
                    placeholder={t("library.folderNamePlaceholder")}
                    onChange={(e) => folderDraft.set(e.value)}
                    onSubmit={submitFolderEditor}
                    style={{
                      flex: 1,
                      height: 28,
                      paddingLeft: 8,
                      paddingRight: 8,
                      fontSize: 12,
                      borderRadius: 7,
                    }}
                  />
                  <View
                    role="button"
                    testID="folder-editor-save"
                    accessibilityLabel={t("library.saveFolderName")}
                    onPress={submitFolderEditor}
                    class="bg-primary"
                    style={{ ...smallButton, borderWidth: 0, cursor: "pointer" }}
                    hoverStyle={{ opacity: 0.88 }}
                    activeStyle={{ transform: "scale(0.97)" }}
                  >
                    <Text class="text-primary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                      {t("common.save")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="folder-editor-cancel"
                    accessibilityLabel={t("library.cancelFolderEditor")}
                    onPress={() => folderEditor.set(null)}
                    class="bg-secondary border border-border"
                    style={{ ...smallButton, cursor: "pointer" }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                    activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                  >
                    <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                      {t("common.cancel")}
                    </Text>
                  </View>
                </View>
              </If>
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0, flexDirection: "column" }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 11,
              paddingBottom: 11,
              borderBottomWidth: 1,
              borderBottomColor: "rgba(127,127,127,0.14)",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, minWidth: 0 }}>
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                {t("library.filesTitle")}
              </Text>
              <If when={!searching() && selectedFolderName() !== ""}>
                <Text
                  testID="library-folder-breadcrumb"
                  class="text-muted-foreground"
                  style={{ fontSize: 12, fontWeight: "500" }}
                >
                  {selectedFolderName()}
                </Text>
              </If>
              <View
                class="bg-muted"
                style={{
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderRadius: 999,
                }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 10, fontWeight: "600" }}>
                  {visibleFiles().length}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <Icon name="search" size={13} color="muted" />
              <Input
                testID="library-search-input"
                accessibilityLabel={t("library.searchPlaceholder")}
                class="text-foreground border border-border bg-background"
                value={searchDraft()}
                maxLength={120}
                placeholder={t("library.searchPlaceholder")}
                onChange={(e) => searchDraft.set(e.value)}
                style={{
                  width: 190,
                  height: 28,
                  paddingLeft: 9,
                  paddingRight: 9,
                  fontSize: 12,
                  borderRadius: 8,
                }}
              />
              <If when={searching()}>
                <View
                  role="button"
                  testID="library-search-clear"
                  accessibilityLabel={t("library.searchClear")}
                  tooltip={<Hint label={t("library.searchClear")} />}
                  onPress={() => searchDraft.set("")}
                  class="bg-secondary border border-border"
                  style={{ ...iconAction, width: 24, height: 24 }}
                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Icon name="close" size={12} color="muted" />
                </View>
              </If>
            </View>
          </View>

          {props.loading ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {t("library.reading")}
              </Text>
            </View>
          ) : props.error ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 6 }}>
              <View
                class="bg-destructive/10 border border-destructive/30"
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 12,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text class="text-destructive" style={{ fontSize: 18, fontWeight: "700" }}>
                  !
                </Text>
              </View>
              <Text class="text-destructive" style={{ fontSize: 13, fontWeight: "600" }}>
                {t("library.cannotRead")}
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {props.error}
              </Text>
            </View>
          ) : props.files.length === 0 ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 7 }}>
              <Image src={appIcon} style={{ width: 64, height: 64, opacity: 0.4 }} />
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                {t("library.empty")}
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {t("library.emptyHint")}
              </Text>
            </View>
          ) : visibleFiles().length === 0 ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 7 }}>
              <Icon name={searching() ? "search" : "folder"} size={40} color="muted" />
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                {searching() ? t("library.searchEmpty") : t("library.folderEmpty")}
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {searching() ? t("library.searchEmptyHint") : t("library.folderEmptyHint")}
              </Text>
            </View>
          ) : (
            <Scroll style={{ flex: 1 }}>
              <View style={{ flexDirection: "column", gap: 8, padding: 8 }}>
                <Each of={props.builds} key={(task) => task.id}>
                  {(build) => {
                    const task = build();
                    const percent =
                      task.status === "error" ? 100 : Math.round(Math.max(0, Math.min(1, task.progress)) * 100);
                    const statusText =
                      task.status === "error"
                        ? t("library.parseFailed", { error: task.error ?? t("library.unknownError") })
                        : task.status === "queued"
                          ? t("library.waiting")
                          : task.status === "uploading"
                            ? task.speed !== undefined && task.speed > 0
                              ? t("library.uploadingSpeed", {
                                  percent,
                                  speed: formatSpeed(task.speed),
                                })
                              : t("library.uploading", { percent })
                            : t("library.building", { percent });
                    return (
                      <View
                        testID={`wave-building-${task.name}`}
                        class="bg-background border border-border"
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 12,
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 10,
                          paddingBottom: 10,
                          borderRadius: 10,
                          opacity: task.status === "error" ? 0.95 : 0.88,
                        }}
                      >
                        <View
                          class="bg-accent border border-border"
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 10,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>
                            CSV
                          </Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600", color: token("card-foreground") }}>
                              {task.name}
                            </Text>
                            <Text
                              testID={`wave-building-percent-${task.name}`}
                              class={task.status === "error" ? "text-destructive" : "text-primary"}
                              style={{
                                fontSize: 11,
                                fontWeight: "700",
                                fontVariant: ["tabular-nums"],
                                color: task.status === "error" ? token("destructive") : token("primary"),
                              }}
                            >
                              {task.status === "error"
                                ? t("library.failed")
                                : task.status === "queued"
                                  ? t("library.queued")
                                  : task.status === "uploading"
                                    ? t("library.uploadingShort", { percent })
                                    : `${percent}%`}
                            </Text>
                          </View>
                          <Text
                            testID={`wave-building-status-${task.name}`}
                            class={task.status === "error" ? "text-destructive" : "text-muted-foreground"}
                            style={{
                              fontSize: 11,
                              color: task.status === "error" ? token("destructive") : token("muted-foreground"),
                            }}
                          >
                            {statusText}
                          </Text>
                          {task.status === "error" ? null : (
                            <View
                              style={{
                                height: 5,
                                borderRadius: 3,
                                backgroundColor: "rgba(127,127,127,0.16)",
                                overflow: "hidden",
                              }}
                            >
                              <View
                                style={{
                                  width: `${task.status === "queued" ? 0 : percent}%`,
                                  height: 5,
                                  borderRadius: 3,
                                  backgroundColor: "#3b82f6",
                                  transitionProperty: "width",
                                  transitionDuration: 120,
                                  transitionTimingFunction: "linear",
                                }}
                              />
                            </View>
                          )}
                        </View>
                        {task.status === "error" ? (
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                            <View
                              role="button"
                              testID={`wave-build-retry-${task.name}`}
                              accessibilityLabel={t("library.retryBuild", { name: task.name })}
                              onPress={() => props.onRetryBuild(task)}
                              class="bg-secondary border border-border"
                              style={{ ...smallButton, cursor: "pointer" }}
                              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                {t("common.retry")}
                              </Text>
                            </View>
                            <View
                              role="button"
                              testID={`wave-build-dismiss-${task.name}`}
                              accessibilityLabel={t("library.removeFailed", { name: task.name })}
                              onPress={() => props.onDismissBuild(task)}
                              style={{ ...dangerButton, cursor: "pointer" }}
                              hoverStyle={{ backgroundColor: "rgba(220,38,38,0.16)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Text class="text-destructive" style={{ fontSize: 11, fontWeight: "600" }}>
                                {t("common.remove")}
                              </Text>
                            </View>
                          </View>
                        ) : (
                          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                            {t("library.buildingNotOpenable")}
                          </Text>
                        )}
                      </View>
                    );
                  }}
                </Each>
                <Each
                  of={visibleFiles()}
                  key={(file) =>
                    [
                      file.path,
                      folderOf(catalog(), file.name),
                      file.size,
                      file.meta?.remark ?? "",
                      (file.meta?.tags ?? []).join("\u0001"),
                      selectedFolder(),
                      searching() ? "1" : "0",
                    ].join("\u0002")
                  }
                >
                  {(file) => {
                    const item = file();
                    const meta = item.meta;
                    const tags = meta?.tags ?? [];
                    const remark = meta?.remark ?? "";
                    const fileFolderId = folderOf(catalog(), item.name);
                    const fileFolderName =
                      fileFolderId === DEFAULT_FOLDER_ID
                        ? t("library.folderDefault")
                        : (catalog().folders.find((folder) => folder.id === fileFolderId)?.name ?? "");
                    const showFolderChip =
                      folderPanel && fileFolderName !== "" && (searching() || selectedFolder() === ALL_FILES_ID);
                    const closeEditors = () => {
                      editingName.set(null);
                      editingMeta.set(null);
                      confirmDelete.set(null);
                    };
                    const submitRename = () => {
                      const next = nameDraft().trim();
                      if (next && next !== item.name) props.onRename(item, next);
                      editingName.set(null);
                    };
                    const submitMeta = () => {
                      props.onSaveMeta(item, {
                        remark: remarkDraft().trim(),
                        tags: parseTags(tagsDraft()),
                      });
                      editingMeta.set(null);
                    };
                    return (
                      <View
                        testID={`wave-file-card-${item.name}`}
                        class="bg-background border border-border"
                        dragValue={props.onMoveFile !== undefined ? { kind: "file", name: item.name } : undefined}
                        onContextMenu={(e) => fileMenu(item, e.pagePosition)}
                        style={{
                          flexDirection: "column",
                          gap: 8,
                          paddingLeft: 12,
                          paddingRight: 12,
                          paddingTop: 10,
                          paddingBottom: 10,
                          borderRadius: 10,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                          <View
                            testID={`wave-file-${item.name}`}
                            role="button"
                            accessibilityLabel={item.name}
                            onPress={() => props.onOpen(item)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 12,
                              borderRadius: 8,
                              cursor: "pointer",
                              transitionProperty: "opacity, transform",
                              transitionDuration: 150,
                              transitionTimingFunction: "ease-out",
                            }}
                            hoverStyle={{ backgroundColor: "rgba(59,130,246,0.06)" }}
                            activeStyle={{ opacity: 0.78, transform: "scale(0.995)" }}
                          >
                            <View
                              class="bg-accent border border-border"
                              style={{
                                width: 38,
                                height: 38,
                                borderRadius: 10,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <Text class="text-accent-foreground" style={{ fontSize: 9, fontWeight: "700" }}>
                                CSV
                              </Text>
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600", color: token("card-foreground") }}>
                                {item.name}
                              </Text>
                              <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
                                {`${formatSize(item.size)}${item.mtimeMs > 0 ? ` · ${t("library.uploadedAt", { time: formatTime(item.mtimeMs) })}` : ""}`}
                              </Text>
                            </View>
                            <Text class="text-primary" style={{ fontSize: 12, fontWeight: "600" }}>
                              {t("common.open")}
                            </Text>
                          </View>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 5,
                              flexWrap: "wrap",
                              justifyContent: "flex-end",
                            }}
                          >
                            <If when={showFolderChip}>
                              <View
                                role="button"
                                testID={`wave-file-folder-${item.name}`}
                                accessibilityLabel={fileFolderName}
                                tooltip={<Hint label={fileFolderName} />}
                                onPress={() => {
                                  searchDraft.set("");
                                  props.onSelectFolder?.(fileFolderId);
                                }}
                                class="bg-secondary border border-border"
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 4,
                                  paddingLeft: 7,
                                  paddingRight: 8,
                                  paddingTop: 4,
                                  paddingBottom: 4,
                                  borderRadius: 999,
                                  cursor: "pointer",
                                }}
                                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                              >
                                <Icon name="folder" size={11} color="muted" />
                                <Text class="text-secondary-foreground" style={{ fontSize: 10, fontWeight: "600" }}>
                                  {fileFolderName}
                                </Text>
                              </View>
                            </If>
                            <View
                              role="button"
                              testID={`wave-rename-${item.name}`}
                              accessibilityLabel={t("library.rename", { name: item.name })}
                              tooltip={<Hint label={t("library.renameShort")} />}
                              onPress={() => {
                                closeEditors();
                                nameDraft.set(item.name);
                                editingName.set(item.name);
                              }}
                              class="bg-secondary border border-border"
                              style={iconAction}
                              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Icon name="rename" size={14} />
                            </View>
                            <View
                              role="button"
                              testID={`wave-meta-${item.name}`}
                              accessibilityLabel={t("library.metaLabel", { name: item.name })}
                              tooltip={<Hint label={t("library.metaShort")} />}
                              onPress={() => {
                                closeEditors();
                                remarkDraft.set(remark);
                                tagsDraft.set(tags.join(", "));
                                editingMeta.set(item.name);
                              }}
                              class="bg-secondary border border-border"
                              style={iconAction}
                              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Icon name="tag" size={14} />
                            </View>
                            <View
                              role="button"
                              testID={`wave-delete-${item.name}`}
                              accessibilityLabel={t("library.deleteLabel", { name: item.name })}
                              tooltip={<Hint label={t("library.deleteShort")} />}
                              onPress={() => {
                                closeEditors();
                                confirmDelete.set(item.name);
                              }}
                              style={{ ...iconAction, ...dangerButton, width: 28, height: 26, paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, minWidth: 0 }}
                              hoverStyle={{ backgroundColor: "rgba(220,38,38,0.16)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Icon name="trash" size={14} color="foreground" />
                            </View>
                          </View>
                        </View>

                        {tags.length > 0 || remark ? (
                          <View style={{ flexDirection: "column", gap: 4, paddingLeft: 50 }}>
                            {tags.length > 0 ? (
                              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                                <Each of={tags} key={(tag) => tag}>
                                  {(tag) => (
                                    <View
                                      class="bg-accent border border-border"
                                      style={{
                                        paddingLeft: 7,
                                        paddingRight: 7,
                                        paddingTop: 1,
                                        paddingBottom: 1,
                                        borderRadius: 999,
                                      }}
                                    >
                                      <Text class="text-accent-foreground" style={{ fontSize: 10, fontWeight: "600", color: token("accent-foreground") }}>
                                        {`#${tag()}`}
                                      </Text>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            ) : null}
                            {remark ? (
                              <Text class="text-muted-foreground" style={{ fontSize: 11, color: token("muted-foreground") }}>
                                {t("library.remarkPrefix", { remark })}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}

                        <If when={editingName() === item.name}>
                          <View
                            testID={`wave-rename-editor-${item.name}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 8,
                              paddingTop: 8,
                              borderTopWidth: 1,
                              borderTopColor: "rgba(127,127,127,0.14)",
                            }}
                          >
                            <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                              {t("library.newFileName")}
                            </Text>
                            <Input
                              testID={`wave-rename-input-${item.name}`}
                              class="text-foreground border border-border bg-background"
                              value={nameDraft()}
                              autoFocus
                              selectTextOnFocus
                              maxLength={120}
                              onChange={(e) => nameDraft.set(e.value)}
                              onSubmit={submitRename}
                              style={{
                                flex: 1,
                                height: 30,
                                paddingLeft: 9,
                                paddingRight: 9,
                                fontSize: 12,
                                borderRadius: 7,
                              }}
                            />
                            <View
                              role="button"
                              testID={`wave-rename-save-${item.name}`}
                              accessibilityLabel={t("library.saveFileName")}
                              onPress={submitRename}
                              class="bg-primary"
                              style={{
                                ...smallButton,
                                borderWidth: 0,
                                cursor: "pointer",
                              }}
                              hoverStyle={{ opacity: 0.88 }}
                              activeStyle={{ transform: "scale(0.97)" }}
                            >
                              <Text class="text-primary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                {t("common.save")}
                              </Text>
                            </View>
                            <View
                              role="button"
                              testID={`wave-rename-cancel-${item.name}`}
                              accessibilityLabel={t("library.cancelRename")}
                              onPress={() => editingName.set(null)}
                              class="bg-secondary border border-border"
                              style={{ ...smallButton, cursor: "pointer" }}
                              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                            >
                              <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                {t("common.cancel")}
                              </Text>
                            </View>
                          </View>
                        </If>

                        <If when={editingMeta() === item.name}>
                          <View
                            testID={`wave-meta-editor-${item.name}`}
                            style={{
                              flexDirection: "column",
                              gap: 7,
                              paddingTop: 8,
                              borderTopWidth: 1,
                              borderTopColor: "rgba(127,127,127,0.14)",
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600", width: 52 }}>
                                {t("common.tags")}
                              </Text>
                              <Input
                                testID={`wave-tags-input-${item.name}`}
                                class="text-foreground border border-border bg-background"
                                value={tagsDraft()}
                                placeholder={t("library.tagsPlaceholder")}
                                onChange={(e) => tagsDraft.set(e.value)}
                                onSubmit={submitMeta}
                                style={{
                                  flex: 1,
                                  height: 30,
                                  paddingLeft: 9,
                                  paddingRight: 9,
                                  fontSize: 12,
                                  borderRadius: 7,
                                }}
                              />
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600", width: 52 }}>
                                {t("common.remark")}
                              </Text>
                              <Input
                                testID={`wave-remark-input-${item.name}`}
                                class="text-foreground border border-border bg-background"
                                value={remarkDraft()}
                                placeholder={t("library.remarkPlaceholder")}
                                maxLength={300}
                                onChange={(e) => remarkDraft.set(e.value)}
                                onSubmit={submitMeta}
                                style={{
                                  flex: 1,
                                  height: 30,
                                  paddingLeft: 9,
                                  paddingRight: 9,
                                  fontSize: 12,
                                  borderRadius: 7,
                                }}
                              />
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <View
                                role="button"
                                testID={`wave-meta-save-${item.name}`}
                                accessibilityLabel={t("library.saveMetaLabel")}
                                onPress={submitMeta}
                                class="bg-primary"
                                style={{
                                  ...smallButton,
                                  borderWidth: 0,
                                  cursor: "pointer",
                                }}
                                hoverStyle={{ opacity: 0.88 }}
                                activeStyle={{ transform: "scale(0.97)" }}
                              >
                                <Text class="text-primary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("library.saveMetaButton")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`wave-meta-cancel-${item.name}`}
                                accessibilityLabel={t("library.cancelMeta")}
                                onPress={() => editingMeta.set(null)}
                                class="bg-secondary border border-border"
                                style={{ ...smallButton, cursor: "pointer" }}
                                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                              >
                                <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("common.cancel")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        </If>

                        <If when={confirmDelete() === item.name}>
                          <View
                            testID={`wave-delete-confirm-${item.name}`}
                            class="border border-destructive/30 bg-destructive/10"
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              paddingLeft: 10,
                              paddingRight: 10,
                              paddingTop: 7,
                              paddingBottom: 7,
                              borderRadius: 8,
                            }}
                          >
                            <Text class="text-destructive" style={{ fontSize: 11, fontWeight: "600" }}>
                              {t("library.confirmDelete", { name: item.name })}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <View
                                role="button"
                                testID={`wave-delete-confirm-button-${item.name}`}
                                accessibilityLabel={t("library.confirmDeleteLabel")}
                                onPress={() => {
                                  props.onDelete(item);
                                  confirmDelete.set(null);
                                }}
                                class="bg-destructive"
                                style={{ ...smallButton, borderWidth: 0, cursor: "pointer" }}
                                hoverStyle={{ opacity: 0.88 }}
                                activeStyle={{ transform: "scale(0.97)" }}
                              >
                                <Text class="text-primary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("library.confirmDeleteButton")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`wave-delete-cancel-${item.name}`}
                                accessibilityLabel={t("library.cancelDeleteLabel")}
                                onPress={() => confirmDelete.set(null)}
                                class="bg-secondary border border-border"
                                style={{ ...smallButton, cursor: "pointer" }}
                                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                              >
                                <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("common.cancel")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          )}
          </View>
        </View>
      </View>
      <ContextMenuHost />
    </View>
  );
}
