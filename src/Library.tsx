import { appInfo, computed, createMotion, effect, Image, keymap, linkedSignal, locale, motions, Scroll, signal, Text, token, View, type InputRef, type ScrollRef } from "nsh";
import { Dialog, Input, Link } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import appIcon from "../icon.svg";
import { t } from "nsh/i18n";
import { columns, fileLine, FileBadge, LibraryEmpty, MoveFileDialog, SortHeading, type FileSort } from "./LibraryControls";
import { DeleteSelectionDialog, FileCheck, SelectionBar } from "./LibrarySelection";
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
  folderCounts,
  folderOf,
  isInsideFolder,
  type CatalogState,
} from "./libraryFolders";
import { clampLibraryPage, libraryPageCount, libraryPageItems } from "./libraryPaging";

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
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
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
  if (query.startsWith("#") && query.length > 1) {
    return file.meta?.tags.some((tag) => tag.toLowerCase() === query.slice(1)) ?? false;
  }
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
  onBatchExport?: () => Promise<void>;
  onExportFiles: (names: string[]) => Promise<void>;
  onMoveSelected: (names: string[], folder: number) => Promise<boolean>;
  onChangeStorage: () => void;
  onOpen: (file: WaveformFile) => void;
  onRename: (file: WaveformFile, nextName: string) => void;
  onDeleteFiles: (names: string[]) => Promise<string[]>;
  onSaveMeta: (file: WaveformFile, next: WaveFileMeta) => void;
  onRetryBuild: (task: BuildTask) => void;
  onDismissBuild: (task: BuildTask) => void;
  onOpenSop?: () => void;
  /** Desktop download page URL; shown in the header when the host sets it (web deploys). */
  desktopDownloadUrl?: string;
  /** OS file-manager drop landing on the file pane; the host imports the files. */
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
  const movingFiles = signal<string[] | null>(null);
  const deletingFiles = signal<string[] | null>(null);
  const busyCount = signal(0);
  const confirmDelete = signal<string | null>(null);
  const searchDraft = signal("");
  const filePage = signal<{ key: string; page: number }>({ key: "", page: 1 });
  const folderPanel = props.onSelectFolder !== undefined;
  const sort = signal<FileSort>({ key: "mtimeMs", ascending: false });
  const width = signal(1200);
  const narrow = computed(() => width() < 800);
  const sidebarHidden = signal(false);
  const narrowFoldersOpen = signal(false);
  const foldersVisible = computed(() => folderPanel && (narrow() ? narrowFoldersOpen() : !sidebarHidden()));
  const toggleSidebar = () => narrow() ? narrowFoldersOpen.update((v) => !v) : sidebarHidden.update((v) => !v);
  const listWidth = signal(920);
  const stackedToolbar = computed(() => listWidth() < 630);
  const compact = computed(() => listWidth() < 720);
  const tiny = computed(() => listWidth() < 490);
  const searchFocused = signal(false);
  let searchInput: InputRef | null = null;
  let fileScroll: ScrollRef | null = null;
  const closeEditors = () => {
    editingName.set(null);
    editingMeta.set(null);
    confirmDelete.set(null);
  };
  const changeSearch = (value: string) => {
    closeEditors();
    clearSelection();
    searchDraft.set(value);
    filePage.set({ key: "", page: 1 });
    fileScroll?.scrollTo({ y: 0, animated: false });
  };
  const browseFolder = (id: number) => {
    changeSearch("");
    narrowFoldersOpen.set(false);
    props.onSelectFolder?.(id);
  };
  const dropZoneActive = signal(false);
  // Folder tree state; the panel only renders when the host wires a catalog.
  // props are reactive getters read once per run: derive render values with
  // `computed` so catalog and selection changes flow into the tree.
  const catalog = computed(() => props.catalog ?? EMPTY_CATALOG);
  const selectedFolder = computed(() => props.selectedFolderId ?? ALL_FILES_ID);
  const collapsedFolders = signal<Set<number>>(new Set());
  const folderEditor = signal<{ mode: "create"; parent: number } | { mode: "rename"; id: number } | null>(null);
  const folderDraft = signal("");
  const dragOverFolders = signal<Set<number>>(new Set());
  const confirmFolderDelete = signal<number | null>(null);
  effect(() => keymap.bind("mod+f", () => {
    narrowFoldersOpen.set(false);
    searchInput?.focus();
    searchInput?.setSelection(0, searchDraft().length);
  }));
  effect(() => keymap.bind("escape", () => {
    if (busyCount()) return;
    if (movingFiles()) movingFiles.set(null);
    else if (deletingFiles()) deletingFiles.set(null);
    else if (folderEditor() || confirmFolderDelete() !== null) {
      folderEditor.set(null);
      confirmFolderDelete.set(null);
    } else if (editingName() || editingMeta() || confirmDelete()) closeEditors();
    else if (narrowFoldersOpen()) narrowFoldersOpen.set(false);
    else if (selectedFiles().length) clearSelection();
    else if (searchDraft()) changeSearch("");
  }, { when: "always" }));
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
      return id !== targetId && !isInsideFolder(catalog().folders, targetId, id);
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
    if (!draft || !editor) return;
    folderEditor.set(null);
    if (editor.mode === "create" && collapsedFolders().has(editor.parent)) toggleFolder(editor.parent);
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
  const canMoveFile = computed(() => props.onMoveFile !== undefined && catalog().folders.length > 0);
  const actionsWidth = computed(() => columns.actions + (canMoveFile() ? 34 : 0));
  const startMove = (name: string) => {
    closeEditors();
    movingFiles.set([name]);
  };
  const fileMenu = (item: WaveformFile, at: { x: number; y: number }) => {
    const meta = item.meta;
    const items: MenuItem[] = [
      { label: t("common.open"), onSelect: () => props.onOpen(item) },
      {
        label: t("library.renameShort"),
        onSelect: () => {
          closeEditors();
          nameDraft.set(item.name);
          editingName.set(item.name);
        },
      },
      {
        label: t("library.metaShort"),
        onSelect: () => {
          closeEditors();
          remarkDraft.set(meta?.remark ?? "");
          tagsDraft.set((meta?.tags ?? []).join(", "));
          editingMeta.set(item.name);
        },
      },
    ];
    if (canMoveFile()) {
      items.push({ label: t("library.moveTo"), onSelect: () => startMove(item.name) });
    }
    items.push({ type: "separator" });
    items.push({
      label: t("library.deleteShort"),
      onSelect: () => { closeEditors(); confirmDelete.set(item.name); },
    });
    openContextMenu(items, at);
  };
  const searchQuery = () => searchDraft().trim().toLowerCase();
  const searching = () => searchQuery() !== "";
  // Search covers all folders. Sort a fresh array before slicing into pages.
  const visibleFiles = computed(() => {
    const currentCatalog = catalog();
    const query = searchQuery();
    const selected = selectedFolder();
    const filtered = props.files.filter((file) => query
      ? matchesSearch(file, query)
      : !folderPanel || selected === ALL_FILES_ID || folderOf(currentCatalog, file.name) === selected);
    const { key, ascending } = sort();
    return filtered.sort((a, b) => {
      const diff = key === "name" ? a.name.localeCompare(b.name) : a[key] - b[key];
      return (ascending ? diff : -diff) || a.name.localeCompare(b.name);
    });
  });
  const fileFilterKey = computed(() => `${searchQuery()}\u0001${selectedFolder()}`);
  const filePageCount = computed(() => libraryPageCount(visibleFiles().length));
  const currentFilePage = computed(() => {
    const state = filePage();
    const requested = state.key === fileFilterKey() ? state.page : 1;
    return clampLibraryPage(requested, visibleFiles().length);
  });
  const pagedFiles = computed(() => libraryPageItems(visibleFiles(), currentFilePage()));
  // The scope follows the folder and query, not the sort order or page.
  const checked = linkedSignal(() => {
    fileFilterKey();
    return new Set<string>();
  });
  const selectedFiles = computed(() => visibleFiles().filter((file) => checked().has(file.name)));
  const selectedNames = () => selectedFiles().map((file) => file.name);
  const allSelected = computed(() => selectedFiles().length > 0 && selectedFiles().length === visibleFiles().length);
  const pageSelected = computed(() => pagedFiles().every((file) => checked().has(file.name)));
  let anchor: string | null = null;
  const clearSelection = () => {
    checked.set(new Set());
    anchor = null;
  };
  const selectAll = () => {
    closeEditors();
    checked.set(new Set(visibleFiles().map((file) => file.name)));
    anchor = null;
  };
  const togglePage = () => {
    closeEditors();
    const remove = pageSelected();
    const next = new Set(checked());
    for (const { name } of pagedFiles()) {
      if (remove) next.delete(name);
      else next.add(name);
    }
    checked.set(next);
    anchor = null;
  };
  const toggleFile = (name: string, shift: boolean) => {
    closeEditors();
    const next = new Set(checked());
    const list = visibleFiles();
    const start = shift && anchor ? list.findIndex((file) => file.name === anchor) : -1;
    const end = list.findIndex((file) => file.name === name);
    if (start >= 0 && end >= 0) {
      for (let i = Math.min(start, end); i <= Math.max(start, end); i++) next.add(list[i].name);
    } else {
      if (next.has(name)) next.delete(name);
      else next.add(name);
      anchor = name;
    }
    checked.set(next);
  };
  effect(() => keymap.bind("mod+a", () => {
    if (!busyCount() && !movingFiles() && !deletingFiles() && !narrowFoldersOpen() && visibleFiles().length) selectAll();
  }, { when: "notEditing" }));

  const runSelected = async (names: string[], operation: () => Promise<void>) => {
    if (!names.length || busyCount() || props.batchExporting) return;
    busyCount.set(names.length);
    try {
      await operation();
    } finally {
      busyCount.set(0);
    }
  };
  const deleteSelection = () => {
    const names = deletingFiles();
    deletingFiles.set(null);
    if (!names) return;
    void runSelected(names, async () => {
      const failed = await props.onDeleteFiles(names);
      anchor = null;
      checked.set(new Set(failed));
    });
  };
  const moveSelection = (folder: number) => {
    const names = movingFiles();
    movingFiles.set(null);
    if (!names) return;
    void runSelected(names, async () => {
      if (await props.onMoveSelected(names, folder)) clearSelection();
    });
  };
  const goToFilePage = (page: number) => {
    closeEditors();
    fileScroll?.scrollTo({ y: 0, animated: false });
    filePage.set({ key: fileFilterKey(), page: clampLibraryPage(page, visibleFiles().length) });
  };
  const changeSort = (next: FileSort) => {
    sort.set(next);
    goToFilePage(1);
  };
  const showLocation = computed(() => folderPanel && (searching() || selectedFolder() === ALL_FILES_ID));
  const folderParents = computed(() => new Set(catalog().folders.map((node) => node.parent)));
  const folderRows = computed(() => flattenFolderTree(catalog().folders, collapsedFolders()));
  const fileCounts = computed(() => folderCounts(catalog(), props.files.map((file) => file.name)));
  const selectedFolderName = computed(() => {
    const selected = selectedFolder();
    if (selected === ALL_FILES_ID) return "";
    if (selected === DEFAULT_FOLDER_ID) return t("library.folderDefault");
    return catalog().folders.find((folder) => folder.id === selected)?.name ?? "";
  });
  // The folder uploads land in: the selected one, or the implicit default.
  const uploadTargetName = computed(() => selectedFolderName() || t("library.folderDefault"));
  const listTitle = computed(() => searching() ? t("library.searchResults")
    : selectedFolderName() || (folderPanel ? t("library.folderAll") : t("library.filesTitle")));
  const appVersion = appInfo().version;
  const versionLabel = appVersion ? `v${appVersion}` : "";
  return (
    <View testID="home-screen" onLayout={(e) => width.set(e.bounds.size.width)} class="bg-background" style={{ ...motion.style, flex: 1 }}>
      <View style={{ flex: 1, flexDirection: "column", padding: narrow() ? 10 : 20, gap: 16 }}>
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
                {props.hideStorage ? t("browser.private") : t("library.subtitle")}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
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
              style={{ flex: 1, minWidth: 0, fontSize: 12, color: props.notice.kind === "error" ? token("destructive") : token("foreground") }}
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
                display: foldersVisible() ? "flex" : "none",
                width: narrow() ? "100%" : 238,
                flexShrink: 0,
                flexDirection: "column",
                borderRightWidth: 1,
                borderRightColor: token("border"),
                backgroundColor: token("background"),
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8, paddingLeft: 18, paddingRight: 12, height: 64,
                }}
              >
                <Text class="text-muted-foreground" style={{ flex: 1, fontSize: 13, fontWeight: "600" }}>
                  {t("library.foldersTitle")}
                </Text>
                <If when={narrow()}>
                  <View role="button" onPress={toggleSidebar} accessibilityLabel={t("library.hideFolders")}
                    testID="folder-close" style={iconAction} hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}>
                    <Icon name="close" />
                  </View>
                </If>
                <View
                  role="button"
                  testID="folder-new"
                  accessibilityLabel={t("library.folderNew")}
                  tooltip={<Hint label={selectedFolder() > DEFAULT_FOLDER_ID ? t("library.folderNewSub") : t("library.folderNew")} />}
                  onPress={() => {
                    folderDraft.set("");
                    folderEditor.set({
                      mode: "create",
                      parent: selectedFolder() > DEFAULT_FOLDER_ID ? selectedFolder() : ALL_FILES_ID,
                    });
                  }}
                  class="bg-card border border-border"
                  style={{ ...iconAction, width: 30, height: 30 }}
                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                >
                  <Icon name="plus" size={14} />
                </View>
              </View>
              <Scroll style={{ flex: 1 }}>
                <View style={{ flexDirection: "column", paddingLeft: 10, paddingRight: 10, gap: 4 }}>
                  <View
                    role="button"
                    testID="library-folder-all"
                    accessibilityLabel={t("library.folderAll")}
                    accessibilityState={{ selected: !searching() && selectedFolder() === ALL_FILES_ID }}
                    onPress={() => browseFolder(ALL_FILES_ID)}
                    onContextMenu={(e) => openFolderMenu(null, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingLeft: 12,
                      paddingRight: 12,
                      height: 38,
                      borderRadius: 8,
                      cursor: "pointer",
                      backgroundColor: !searching() && selectedFolder() === ALL_FILES_ID ? token("accent") : undefined,
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                    activeStyle={{ opacity: 0.78 }}
                  >
                    <Icon name="grid" size={16} color={!searching() && selectedFolder() === ALL_FILES_ID ? "accent" : "muted"} />
                    <Text
                      class={!searching() && selectedFolder() === ALL_FILES_ID ? "text-accent-foreground" : "text-card-foreground"}
                      style={{
                        fontSize: 13, numberOfLines: 1,
                        fontWeight: !searching() && selectedFolder() === ALL_FILES_ID ? "600" : "500",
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
                    accessibilityState={{ selected: !searching() && selectedFolder() === DEFAULT_FOLDER_ID }}
                    onPress={() => browseFolder(DEFAULT_FOLDER_ID)}
                    onDrop={dropIntoFolder(DEFAULT_FOLDER_ID)}
                    onDragEnter={() => markDragOver(DEFAULT_FOLDER_ID, true)}
                    onDragLeave={() => markDragOver(DEFAULT_FOLDER_ID, false)}
                    canDrop={(value: unknown) => canAcceptDrop(value, DEFAULT_FOLDER_ID)}
                    onContextMenu={(e) => openFolderMenu(null, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingLeft: 12,
                      paddingRight: 12,
                      height: 38,
                      borderRadius: 8,
                      cursor: "pointer",
                      backgroundColor: dragOverFolders().has(DEFAULT_FOLDER_ID)
                        ? "rgba(59,130,246,0.16)"
                        : !searching() && selectedFolder() === DEFAULT_FOLDER_ID
                          ? token("accent")
                          : undefined,
                    }}
                    hoverStyle={{
                      backgroundColor: dragOverFolders().has(DEFAULT_FOLDER_ID)
                        ? "rgba(59,130,246,0.16)"
                        : "rgba(127,127,127,0.1)",
                    }}
                    activeStyle={{ opacity: 0.78 }}
                  >
                    <Icon name="folder" size={16} color={!searching() && selectedFolder() === DEFAULT_FOLDER_ID ? "accent" : "muted"} />
                    <Text
                      class={!searching() && selectedFolder() === DEFAULT_FOLDER_ID ? "text-accent-foreground" : "text-card-foreground"}
                      style={{
                        fontSize: 13, numberOfLines: 1,
                        fontWeight: !searching() && selectedFolder() === DEFAULT_FOLDER_ID ? "600" : "500",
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
                      const hasChildren = () => folderParents().has(node.id);
                      const collapsed = () => collapsedFolders().has(node.id);
                      const selected = () => !searching() && selectedFolder() === node.id;
                      const dragOver = () => dragOverFolders().has(node.id);
                      return (
                        <View style={{ flexDirection: "column", gap: 2 }}>
                          <View
                            role="button"
                            testID={`library-folder-${node.name}`}
                            accessibilityLabel={node.name}
                            accessibilityState={{ selected: !searching() && selectedFolder() === node.id }}
                            onPress={() => browseFolder(node.id)}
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
                              paddingLeft: 4 + Math.min(depth, 5) * 13,
                              paddingRight: 6,
                              height: 38,
                              borderRadius: 8,
                              cursor: "pointer",
                              backgroundColor: dragOver()
                                ? "rgba(59,130,246,0.16)"
                                : selected()
                                  ? token("accent")
                                  : undefined,
                            }}
                            hoverStyle={{
                              backgroundColor: dragOver()
                                ? "rgba(59,130,246,0.16)"
                                : "rgba(127,127,127,0.1)",
                            }}
                            activeStyle={{ opacity: 0.78 }}
                          >
                            <If when={hasChildren()}>
                              <View
                                role="button"
                                testID={`folder-toggle-${node.name}`}
                                accessibilityLabel={node.name}
                                onPress={() => toggleFolder(node.id)}
                                style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                              >
                                <Icon name={collapsed() ? "chevronRight" : "chevronDown"} size={12} color="muted" />
                              </View>
                            </If>
                            <If when={!hasChildren()}>
                              <View style={{ width: 16, height: 16 }} />
                            </If>
                            <Icon name={selected() && !collapsed() ? "folderOpen" : "folder"} size={16} color={selected() ? "accent" : "muted"} />
                            <Text
                              class={selected() ? "text-accent-foreground" : "text-card-foreground"}
                              style={{
                                fontSize: 13, numberOfLines: 1,
                                fontWeight: selected() ? "600" : "500",
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {node.name}
                            </Text>
                            <Text class="text-muted-foreground" style={{ fontSize: 11, fontVariant: ["tabular-nums"] }}>
                              {fileCounts().get(node.id) ?? 0}
                            </Text>
                            <View
                              role="button"
                              testID={`folder-actions-${node.name}`}
                              accessibilityLabel={t("library.folderActions", { name: node.name })}
                              onPress={(e) => openFolderMenu(node, e.pagePosition)}
                              style={iconAction}
                              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.12)" }}
                            >
                              <Icon name="more" color="muted" />
                            </View>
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
              <If when={!props.hideStorage}>
                <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: token("border"), gap: 7 }}>
                  <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <Icon name="folderOpen" size={15} color="muted" />
                    <Text class="text-muted-foreground" style={{ flex: 1, fontSize: 12, fontWeight: "600" }}>
                      {t("library.storageLocation")}
                    </Text>
                    <View role="button" testID="change-storage" accessibilityLabel={t("library.changeStorageLabel")}
                      onPress={props.onChangeStorage} style={{ cursor: "pointer", padding: 4 }} hoverStyle={{ opacity: 0.75 }}>
                      <Text class="text-accent-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                        {t("library.changeLocation")}
                      </Text>
                    </View>
                  </View>
                  <Text testID="storage-dir-label" class="text-foreground" tooltip={<Hint label={props.storageDir} />}
                    style={{ fontSize: 12, numberOfLines: 2 }}>
                    {props.storageDir}
                  </Text>
                </View>
              </If>
            </View>
          ) : null}
          <View
            testID="upload-drop-zone"
            onLayout={(e) => { if (e.bounds.size.width > 0) listWidth.set(e.bounds.size.width); }}
            onFileDragEnter={() => dropZoneActive.set(true)}
            onFileDragLeave={() => dropZoneActive.set(false)}
            onFileDrop={(e) => {
              dropZoneActive.set(false);
              props.onDropFiles?.(e);
            }}
            style={{
              display: narrow() && foldersVisible() ? "none" : "flex",
              flex: 1, minWidth: 0, flexDirection: "column",
            }}
          >
            <View
              style={{
                flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center",
                paddingLeft: 14, paddingRight: 16, paddingTop: 15, paddingBottom: stackedToolbar() ? 58 : 15,
                borderBottomWidth: 1, borderBottomColor: token("border"),
              }}
            >
              <View style={{ flexDirection: "row", flex: 1, minWidth: 144, alignItems: "center", gap: 8 }}>
                <If when={folderPanel}>
                  <View
                    role="button"
                    testID="toggle-folders"
                    accessibilityLabel={foldersVisible() ? t("library.hideFolders") : t("library.showFolders")}
                    tooltip={<Hint label={foldersVisible() ? t("library.hideFolders") : t("library.showFolders")} />}
                    onPress={toggleSidebar}
                    style={{ ...iconAction, width: 30, height: 32 }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                  >
                    <Icon name="sidebar" size={18} color="muted" />
                  </View>
                </If>
                <Text
                  testID="library-folder-breadcrumb"
                  tooltip={<Hint label={listTitle()} />}
                  class="text-card-foreground"
                  style={{ fontSize: 16, fontWeight: "700", numberOfLines: 1, flexShrink: 1, minWidth: 0 }}
                >
                  {listTitle()}
                </Text>
                <View class="bg-muted" style={{ borderRadius: 7, paddingLeft: 7, paddingRight: 7, paddingTop: 3, paddingBottom: 3 }}>
                  <Text class="text-muted-foreground" style={{ fontWeight: "600", fontSize: 11, fontVariant: ["tabular-nums"] }}>
                    {visibleFiles().length}
                  </Text>
                </View>
              </View>
              <View
                class={searchFocused() ? "bg-card border border-primary" : "bg-background border border-border"}
                style={{
                  flexDirection: "row", alignItems: "center", gap: 6, height: 34,
                  position: stackedToolbar() ? "absolute" : "relative",
                  left: stackedToolbar() ? 14 : undefined, right: stackedToolbar() ? 16 : undefined,
                  bottom: stackedToolbar() ? 13 : undefined,
                  width: stackedToolbar() ? undefined : compact() ? 190 : listWidth() < 850 ? 220 : 270,
                  paddingLeft: 10, paddingRight: 5, borderRadius: 9,
                }}
              >
                <Icon name="search" size={16} color="muted" />
                <Input
                  ref={(node) => { searchInput = node; }}
                  testID="library-search-input"
                  accessibilityLabel={t("library.searchPlaceholder")}
                  class="text-foreground bg-transparent"
                  value={searchDraft()}
                  maxLength={120}
                  autoCorrect={false}
                  placeholder={t("library.searchPlaceholder")}
                  onFocus={() => searchFocused.set(true)}
                  onBlur={() => searchFocused.set(false)}
                  onChange={(e) => changeSearch(e.value)}
                  style={{ flex: 1, minWidth: 0, height: 30, fontSize: 12 }}
                />
                <If when={searchDraft().length > 0}>
                  <View
                    role="button"
                    testID="library-search-clear"
                    accessibilityLabel={t("library.searchClear")}
                    tooltip={<Hint label={t("library.searchClear")} />}
                    onPress={() => changeSearch("")}
                    style={{ ...iconAction, width: 24, height: 24 }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                  >
                    <Icon name="close" size={13} color="muted" />
                  </View>
                </If>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View
                  role="button" testID="refresh-files"
                  accessibilityLabel={t("library.refreshLabel")}
                  tooltip={<Hint label={t("library.refreshLabel")} />}
                  onPress={props.onRefresh}
                  style={{ ...iconAction, width: 32, height: 34 }}
                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.12)" }}
                  activeStyle={{ opacity: 0.7 }}
                >
                  <Icon name="refresh" size={17} color="muted" />
                </View>
                <If when={props.onBatchExport !== undefined && selectedFiles().length === 0}>
                  <View
                    role="button" testID="batch-export"
                    accessibilityLabel={t("library.batchExport")}
                    tooltip={<Hint label={t("library.batchExportHint")} />}
                    accessibilityState={{ disabled: props.batchExporting || props.files.length === 0 }}
                    onPress={() => {
                      if (props.batchExporting || !props.files.length) return;
                      void props.onBatchExport?.();
                    }}
                    class="bg-card border border-border"
                    style={{
                      ...secondaryButton, flexDirection: "row", gap: 6, height: 34, minWidth: 34,
                      paddingLeft: compact() ? 8 : 12, paddingRight: compact() ? 8 : 12,
                      cursor: props.batchExporting || props.files.length === 0 ? "default" : "pointer",
                      opacity: props.batchExporting || props.files.length === 0 ? 0.5 : 1,
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.08)" }}
                  >
                    <Icon name="download" size={15} color="muted" />
                    <If when={!compact()}>
                      <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                        {props.batchExporting ? t("library.batchExporting") : t("library.batchExport")}
                      </Text>
                    </If>
                  </View>
                </If>
                <View
                  role="button" testID="upload-wave"
                  accessibilityLabel={t("library.uploadLabel")}
                  accessibilityState={{ disabled: props.uploading }}
                  tooltip={<Hint label={t("library.uploadTarget", { folder: uploadTargetName() })} />}
                  onPress={() => { if (!props.uploading) props.onUpload(); }}
                  class="bg-primary"
                  style={{
                    ...primaryButton, flexDirection: "row", gap: 6, height: 34,
                    minWidth: 34, paddingLeft: tiny() ? 9 : 14, paddingRight: tiny() ? 9 : 14,
                    cursor: props.uploading ? "default" : "pointer", opacity: props.uploading ? 0.6 : 1,
                  }}
                  hoverStyle={props.uploading ? undefined : { opacity: 0.9 }}
                  activeStyle={props.uploading ? undefined : { transform: "scale(0.97)" }}
                >
                  <Icon name="upload" size={15} color="inverse" />
                  <If when={!tiny()}>
                    <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                      {props.uploading ? t("library.precomputing") : t("library.uploadLabel")}
                    </Text>
                  </If>
                </View>
              </View>
            </View>
            <If when={props.builds.length > 0}>
              <Scroll style={{ maxHeight: visibleFiles().length ? 168 : "100%", flexShrink: 1 }}>
                <View style={{ flexDirection: "column", gap: 8, padding: 10 }}>
                  <Each of={props.builds} key={(task) => task.id}>
                    {(build) => {
                      const percent = () =>
                        build().status === "error" ? 100 : Math.round(Math.max(0, Math.min(1, build().progress)) * 100);
                      const statusText = () => {
                        const task = build();
                        return task.status === "error"
                          ? t("library.parseFailed", { error: task.error ?? t("library.unknownError") })
                          : task.status === "queued"
                            ? t("library.waiting")
                            : task.status === "uploading"
                              ? task.speed !== undefined && task.speed > 0
                                ? t("library.uploadingSpeed", {
                                    percent: percent(),
                                    speed: formatSpeed(task.speed),
                                  })
                                : t("library.uploading", { percent: percent() })
                              : t("library.building", { percent: percent() });
                      };
                      return (
                        <View
                          testID={`wave-building-${build().name}`}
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
                            opacity: build().status === "error" ? 0.95 : 0.88,
                          }}
                        >
                          <FileBadge name={build().name} />
                          <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <Text class="text-card-foreground" style={{ fontSize: 13, flexShrink: 1, numberOfLines: 1, fontWeight: "600", color: token("card-foreground") }}>
                                {build().name}
                              </Text>
                              <Text
                                testID={`wave-building-percent-${build().name}`}
                                class={build().status === "error" ? "text-destructive" : "text-primary"}
                                style={{
                                  fontSize: 11,
                                  fontWeight: "700",
                                  fontVariant: ["tabular-nums"],
                                  color: build().status === "error" ? token("destructive") : token("primary"),
                                }}
                              >
                                {build().status === "error"
                                  ? t("library.failed")
                                  : build().status === "queued"
                                    ? t("library.queued")
                                    : build().status === "uploading"
                                      ? t("library.uploadingShort", { percent: percent() })
                                      : `${percent()}%`}
                              </Text>
                            </View>
                            <Text
                              testID={`wave-building-status-${build().name}`}
                              class={build().status === "error" ? "text-destructive" : "text-muted-foreground"}
                              style={{
                                fontSize: 11,
                                color: build().status === "error" ? token("destructive") : token("muted-foreground"),
                              }}
                            >
                              {statusText()}
                            </Text>
                            {build().status === "error" ? null : (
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
                                    width: `${build().status === "queued" ? 0 : percent()}%`,
                                    height: 5,
                                    borderRadius: 3,
                                    backgroundColor: token("primary"),
                                  }}
                                />
                              </View>
                            )}
                          </View>
                          {build().status === "error" ? (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                              <View
                                role="button"
                                testID={`wave-build-retry-${build().name}`}
                                accessibilityLabel={t("library.retryBuild", { name: build().name })}
                                onPress={() => props.onRetryBuild(build())}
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
                                testID={`wave-build-dismiss-${build().name}`}
                                accessibilityLabel={t("library.removeFailed", { name: build().name })}
                                onPress={() => props.onDismissBuild(build())}
                                style={{ ...dangerButton, cursor: "pointer" }}
                                hoverStyle={{ backgroundColor: "rgba(220,38,38,0.16)" }}
                                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                              >
                                <Text class="text-destructive" style={{ fontSize: 11, fontWeight: "600" }}>
                                  {t("common.remove")}
                                </Text>
                              </View>
                            </View>
                          ) : null}
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            </If>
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
                <View role="button" testID="library-retry" onPress={props.onRefresh}
                  accessibilityLabel={t("common.retry")} class="bg-secondary border border-border" style={{ ...smallButton, cursor: "pointer" }}>
                  <Text class="text-foreground" style={{ fontSize: 12 }}>{t("common.retry")}</Text>
                </View>
              </View>
            ) : visibleFiles().length === 0 ? (
              <If when={props.builds.length === 0} else={<View style={{ flex: 1 }} />}>
                <LibraryEmpty searching={searching()} inFolder={selectedFolder() !== ALL_FILES_ID}
                  uploading={props.uploading} onUpload={props.onUpload} onClear={() => changeSearch("")} />
              </If>
            ) : (
              <View style={{ flex: 1, minHeight: 0 }}>
                <If when={selectedFiles().length > 0}>
                  <SelectionBar count={selectedFiles().length} total={visibleFiles().length}
                    canMove={canMoveFile()} compact={listWidth() < 560} selectAll={selectAll} clear={clearSelection}
                    move={() => movingFiles.set(selectedNames())} remove={() => deletingFiles.set(selectedNames())}
                    exportFiles={() => {
                      const names = selectedNames();
                      void runSelected(names, () => props.onExportFiles(names));
                    }} />
                </If>
                <View class="bg-background" style={{ ...fileLine, height: 38, borderBottomWidth: 1, borderBottomColor: token("border") }}>
                  <FileCheck id="library-select-all"
                    label={allSelected() ? t("library.clearSelection") : t("library.selectAll", { count: visibleFiles().length })}
                    checked={allSelected() ? true : selectedFiles().length ? "mixed" : false}
                    toggle={() => allSelected() ? clearSelection() : selectAll()} />
                  <SortHeading field="name" label={t("library.fileName")} sort={sort()} onSort={changeSort} />
                  <SortHeading field="size" label={t("library.fileSize")} width={compact() ? 64 : columns.size} sort={sort()} onSort={changeSort} />
                  <SortHeading field="mtimeMs" label={t("library.fileTime")} width={compact() ? 98 : columns.time} sort={sort()} onSort={changeSort} />
                  <If when={showLocation() && !compact()}>
                    <Text class="text-muted-foreground" style={{ width: columns.folder, fontSize: 12, fontWeight: "600" }}>
                      {t("library.foldersTitle")}
                    </Text>
                  </If>
                  <If when={!compact()}>
                    <Text class="text-muted-foreground" style={{ width: actionsWidth(), fontSize: 12, fontWeight: "600", textAlign: "center" }}>
                      {t("library.actions")}
                    </Text>
                  </If>
                </View>
                <Scroll ref={(node) => { fileScroll = node; }} style={{ flex: 1 }}>
                  <Each
                    of={pagedFiles()}
                    key={(file) =>
                      [
                        file.path,
                        folderOf(catalog(), file.name),
                        file.size,
                        file.mtimeMs,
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
                      const fileFolderName = () =>
                        fileFolderId === DEFAULT_FOLDER_ID
                          ? t("library.folderDefault")
                          : (catalog().folders.find((folder) => folder.id === fileFolderId)?.name ?? "");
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
                          class={checked().has(item.name) ? "bg-accent" : "bg-card"}
                          dragValue={props.onMoveFile !== undefined ? { kind: "file", name: item.name } : undefined}
                          onContextMenu={(e) => fileMenu(item, e.pagePosition)}
                          style={{
                            flexDirection: "column", gap: 8, paddingTop: 11, paddingBottom: 11,
                            paddingLeft: fileLine.paddingLeft, paddingRight: fileLine.paddingRight,
                            borderBottomWidth: 1, borderBottomColor: token("border"),
                          }}
                          hoverStyle={{ backgroundColor: checked().has(item.name) ? token("accent") : token("background") }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: fileLine.gap }}>
                            <FileCheck id={`wave-select-${item.name}`} label={t("library.selectFile", { name: item.name })}
                              checked={checked().has(item.name)} toggle={(shift) => toggleFile(item.name, shift)} />
                            <View
                              testID={`wave-file-${item.name}`}
                              role="button"
                              accessibilityLabel={item.name}
                              tooltip={<Hint label={`${t("common.open")}  ${item.name}`} />}
                              onPress={(e) => {
                                if (e.modifiers.platform || e.modifiers.control || e.modifiers.shift || selectedFiles().length) {
                                  toggleFile(item.name, e.modifiers.shift);
                                } else props.onOpen(item);
                              }}
                              style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12, cursor: "pointer" }}
                              activeStyle={{ opacity: 0.72 }}
                            >
                              <FileBadge name={item.name} />
                              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600", numberOfLines: 1 }}>
                                  {item.name}
                                </Text>
                                <If when={tiny() && showLocation()}>
                                  <View role="button" testID={`wave-file-folder-${item.name}`}
                                    accessibilityLabel={fileFolderName()} onPress={() => browseFolder(fileFolderId)}
                                    style={{ flexDirection: "row", gap: 4, alignItems: "center", cursor: "pointer" }}>
                                    <Icon name="folder" size={12} color="muted" />
                                    <Text class="text-muted-foreground" style={{ fontSize: 11, numberOfLines: 1, flex: 1 }}>
                                      {fileFolderName()}
                                    </Text>
                                  </View>
                                </If>
                                <If when={compact()}>
                                  <Text class="text-muted-foreground" style={{ fontSize: 11, numberOfLines: 1 }}>
                                    {`${formatSize(item.size)}${item.mtimeMs > 0 ? "  ·  " + formatTime(item.mtimeMs) : ""}`}
                                  </Text>
                                </If>
                              </View>
                            </View>
                            <If when={!compact()}>
                              <Text class="text-muted-foreground" style={{ width: columns.size, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                                {formatSize(item.size)}
                              </Text>
                              <Text class="text-muted-foreground" style={{ width: columns.time, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                                {formatTime(item.mtimeMs) || "—"}
                              </Text>
                            </If>
                            <If when={showLocation() && !tiny()}>
                              <View
                                role="button"
                                testID={`wave-file-folder-${item.name}`}
                                accessibilityLabel={fileFolderName()}
                                tooltip={<Hint label={fileFolderName()} />}
                                onPress={() => browseFolder(fileFolderId)}
                                style={{
                                  width: columns.folder, flexDirection: "row", alignItems: "center", gap: 6,
                                  height: 30, borderRadius: 6, cursor: "pointer",
                                }}
                                hoverStyle={{ backgroundColor: "rgba(127,127,127,0.1)" }}
                              >
                                <Icon name="folder" size={14} color="muted" />
                                <Text class="text-muted-foreground" style={{ flex: 1, minWidth: 0, fontSize: 12, numberOfLines: 1 }}>
                                  {fileFolderName()}
                                </Text>
                              </View>
                            </If>
                            <If when={tiny()} else={
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, width: actionsWidth() }}>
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
                                  style={{ ...iconAction, width: 30, height: 30 }}
                                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                                >
                                  <Icon name="rename" size={16} color="muted" />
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
                                  style={{ ...iconAction, width: 30, height: 30 }}
                                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                                >
                                  <Icon name="tag" size={16} color="muted" />
                                </View>
                                <If when={canMoveFile()}>
                                  <View role="button" testID={`wave-move-${item.name}`}
                                    accessibilityLabel={t("library.moveFile", { name: item.name })}
                                    tooltip={<Hint label={t("library.moveTo")} />}
                                    onPress={() => startMove(item.name)}
                                    style={{ ...iconAction, width: 30, height: 30 }}
                                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}>
                                    <Icon name="folderOpen" size={16} color="muted" />
                                  </View>
                                </If>
                                <View
                                  role="button"
                                  testID={`wave-delete-${item.name}`}
                                  accessibilityLabel={t("library.deleteLabel", { name: item.name })}
                                  tooltip={<Hint label={t("library.deleteShort")} />}
                                  onPress={() => {
                                    closeEditors();
                                    confirmDelete.set(item.name);
                                  }}
                                  style={{ ...iconAction, width: 30, height: 30 }}
                                  hoverStyle={{ backgroundColor: "rgba(220,38,38,0.16)" }}
                                  activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                                >
                                  <Icon name="trash" size={16} color="muted" />
                                </View>
                              </View>
                            }>
                              <View role="button" testID={`wave-actions-${item.name}`}
                                accessibilityLabel={t("library.fileActions", { name: item.name })}
                                onPress={(e) => fileMenu(item, e.pagePosition)}
                                style={{ ...iconAction, width: 36, height: 36 }}
                                hoverStyle={{ backgroundColor: token("muted") }}>
                                <Icon name="more" color="muted" size={18} />
                              </View>
                            </If>
                          </View>

                          {tags.length > 0 || remark ? (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingLeft: 86 }}>
                              {tags.length > 0 ? (
                                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                                  <Each of={tags} key={(tag) => tag}>
                                    {(tag) => (
                                      <View
                                        role="button"
                                        testID={`wave-tag-${item.name}-${tag()}`}
                                        accessibilityLabel={`#${tag()}`}
                                        onPress={() => changeSearch(`#${tag()}`)}
                                        class="bg-accent"
                                        hoverStyle={{ opacity: 0.75 }}
                                        style={{
                                          cursor: "pointer",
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
                              <Text class="text-destructive" style={{ fontSize: 11, fontWeight: "600", flex: 1, minWidth: 0 }}>
                                {props.hideStorage ? t("library.confirmDeleteWeb", { name: item.name }) : t("library.confirmDelete", { name: item.name })}
                              </Text>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <View
                                  role="button"
                                  testID={`wave-delete-confirm-button-${item.name}`}
                                  accessibilityLabel={t("library.confirmDeleteLabel")}
                                  onPress={() => {
                                    void runSelected([item.name], async () => {
                                      const failed = await props.onDeleteFiles([item.name]);
                                      if (!failed.length) {
                                        const next = new Set(checked());
                                        next.delete(item.name);
                                        checked.set(next);
                                      }
                                    });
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
                </Scroll>
              </View>
            )}
            <View
              class={dropZoneActive() ? "bg-accent" : "bg-card"}
              style={{ ...fileLine, flexWrap: "wrap", paddingTop: 10, paddingBottom: 10, borderTopWidth: 1, borderTopColor: token("border") }}
            >
              <View style={{ flex: 1, minWidth: 130, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="folderOpen" size={15} color="muted" />
                <Text testID="upload-target-hint" class="text-muted-foreground" tooltip={<Hint label={uploadTargetName()} />}
                  style={{ fontSize: 12, numberOfLines: 1, flexShrink: 1 }}>
                  {t("library.uploadTarget", { folder: uploadTargetName() })}
                </Text>
              </View>
              <If when={filePageCount() <= 1 && !tiny()}>
                <Icon name="upload" size={14} color="muted" />
                <Text testID="upload-drop-hint" class="text-muted-foreground" style={{ fontSize: 12 }}>
                  {t("library.dropHint")}
                </Text>
              </If>
              <If when={filePageCount() > 1 && !props.loading && !props.error}>
                <If when={!tiny()}>
                  <View role="button" testID="library-select-page"
                    accessibilityLabel={pageSelected() ? t("library.clearPage") : t("library.selectPage")}
                    onPress={togglePage} style={{ padding: 6, cursor: "pointer" }}>
                    <Text class="text-accent-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                      {pageSelected() ? t("library.clearPage") : t("library.selectPage")}
                    </Text>
                  </View>
                </If>
                <View
                  testID="library-pagination"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                  }}
                >
                  <View
                    role="button"
                    testID="library-page-prev"
                    accessibilityLabel={t("library.prevPage")}
                    accessibilityState={{ disabled: currentFilePage() <= 1 }}
                    onPress={() => {
                      if (currentFilePage() > 1) goToFilePage(currentFilePage() - 1);
                    }}
                    class="bg-secondary border border-border"
                    style={{
                      ...smallButton,
                      cursor: currentFilePage() <= 1 ? "default" : "pointer",
                      opacity: currentFilePage() <= 1 ? 0.45 : 1,
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                    activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                  >
                    <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                      {t("library.prevPage")}
                    </Text>
                  </View>
                  <Text
                    testID="library-page-info"
                    accessibilityLabel={t("library.pageLabel", {
                      page: currentFilePage(),
                      pages: filePageCount(),
                    })}
                    class="text-muted-foreground"
                    style={{ fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}
                  >
                    {`${currentFilePage()} / ${filePageCount()}`}
                  </Text>
                  <View
                    role="button"
                    testID="library-page-next"
                    accessibilityLabel={t("library.nextPage")}
                    accessibilityState={{ disabled: currentFilePage() >= filePageCount() }}
                    onPress={() => {
                      if (currentFilePage() < filePageCount()) goToFilePage(currentFilePage() + 1);
                    }}
                    class="bg-secondary border border-border"
                    style={{
                      ...smallButton,
                      cursor: currentFilePage() >= filePageCount() ? "default" : "pointer",
                      opacity: currentFilePage() >= filePageCount() ? 0.45 : 1,
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                    activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                  >
                    <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                      {t("library.nextPage")}
                    </Text>
                  </View>
                </View>
              </If>
            </View>
            <If when={dropZoneActive()}>
              <View class="bg-accent border border-primary" style={{
                position: "absolute", left: 8, top: 8, right: 8, bottom: 8, pointerEvents: "none",
                borderWidth: 2, borderRadius: 10, alignItems: "center", justifyContent: "center", gap: 10,
              }}>
                <Icon name="upload" size={36} color="accent" />
                <Text class="text-accent-foreground" style={{ fontSize: 18, fontWeight: "700" }}>{t("library.dropActive")}</Text>
                <Text class="text-foreground" style={{ fontSize: 13 }}>{t("library.uploadTarget", { folder: uploadTargetName() })}</Text>
              </View>
            </If>
          </View>
        </View>
      </View>
      <If when={movingFiles() !== null}>
        <MoveFileDialog names={movingFiles() ?? []} catalog={catalog()}
          onCancel={() => movingFiles.set(null)} onMove={moveSelection} />
      </If>
      <If when={deletingFiles() !== null}>
        <DeleteSelectionDialog names={deletingFiles() ?? []}
          cancel={() => deletingFiles.set(null)} confirm={deleteSelection} />
      </If>
      <If when={busyCount() > 0}>
        <Dialog animation="none" closeOnEscape={false} closeOnBackdropPress={false}
          backdropStyle={{ backgroundColor: "rgba(8,18,42,0.25)" }} class="bg-card shadow-lg"
          style={{ margin: "auto", padding: 20, borderRadius: 12 }}>
          <Text class="text-foreground" style={{ fontSize: 14 }}>{t("library.working", { count: busyCount() })}</Text>
        </Dialog>
      </If>
      <ContextMenuHost />
    </View>
  );
}
