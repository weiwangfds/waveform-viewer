/** Library folder catalog shared by the desktop app (SQLite via the Rust
 * native module) and the web app (the server's SQLite catalog). Folders are
 * logical only: source captures and `.wfm` caches keep their paths, and a
 * file's folder is looked up by its display name. The default folder (id 1)
 * is implicit on the wire: it never appears in `folders`, and every file
 * without an assignment lives there. */
import { t } from "nsh/i18n";

/** The implicit default folder every unassigned file lives in. */
export const DEFAULT_FOLDER_ID = 1;
/** Virtual root view ("All files"): not a folder, never a drop target. */
export const ALL_FILES_ID = 0;

export interface FolderNode {
  id: number;
  parent: number;
  name: string;
}

export interface CatalogState {
  folders: FolderNode[];
  assignments: Record<string, number>;
}

export type CatalogCommand =
  | { op: "sync"; names: string[] }
  | { op: "create"; parent: number; name: string }
  | { op: "rename"; id: number; name: string }
  | { op: "moveFolder"; id: number; parent: number }
  | { op: "remove"; id: number }
  | { op: "assignMany"; names: string[]; folder: number }
  | { op: "forgetMany"; names: string[] }
  | { op: "assign"; name: string; folder: number }
  | { op: "renameFile"; name: string; next: string }
  | { op: "forget"; name: string };

export const EMPTY_CATALOG: CatalogState = { folders: [], assignments: {} };

/** Error strings the Rust catalog returns verbatim; the apps localize them. */
const CATALOG_ERROR_CODES = new Set([
  "folder_conflict",
  "folder_name",
  "folder_missing",
  "folder_cycle",
  "folder_not_empty",
]);

export function catalogErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return CATALOG_ERROR_CODES.has(message) ? message : "";
}

/** Localizes a catalog error, falling back to the raw message. */
export function catalogErrorText(error: unknown): string {
  switch (catalogErrorCode(error)) {
    case "folder_conflict":
      return t("library.folderExists");
    case "folder_name":
      return t("library.folderNameInvalid");
    case "folder_missing":
      return t("library.folderMissing");
    case "folder_cycle":
      return t("library.folderCycle");
    case "folder_not_empty":
      return t("library.folderNotEmpty");
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

export function parseCatalogResponse(payload: unknown): CatalogState {
  if (!payload || typeof payload !== "object") return EMPTY_CATALOG;
  const source = payload as { folders?: unknown; assignments?: unknown };
  const folders: FolderNode[] = [];
  if (Array.isArray(source.folders)) {
    for (const item of source.folders) {
      if (!item || typeof item !== "object") continue;
      const node = item as { id?: unknown; parent?: unknown; name?: unknown };
      if (
        typeof node.id === "number" &&
        typeof node.parent === "number" &&
        typeof node.name === "string" &&
        Number.isInteger(node.id) &&
        node.id > DEFAULT_FOLDER_ID
      ) {
        folders.push({ id: node.id, parent: node.parent, name: node.name });
      }
    }
  }
  const assignments: Record<string, number> = {};
  if (Array.isArray(source.assignments)) {
    for (const pair of source.assignments) {
      if (
        Array.isArray(pair) &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "number" &&
        Number.isInteger(pair[1])
      ) {
        assignments[pair[0]] = pair[1];
      }
    }
  }
  return { folders, assignments };
}

/** The folder a file lives in; unassigned files are in the default folder. */
export function folderOf(catalog: CatalogState, name: string): number {
  const folder = catalog.assignments[name];
  return typeof folder === "number" && folder !== DEFAULT_FOLDER_ID ? folder : DEFAULT_FOLDER_ID;
}

export function folderChildren(folders: FolderNode[], parent: number): FolderNode[] {
  return folders
    .filter((folder) => folder.parent === parent)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Whether `id` sits anywhere inside `ancestor`'s subtree. */
export function isInsideFolder(folders: FolderNode[], id: number, ancestor: number): boolean {
  let current = folders.find((folder) => folder.id === id);
  const seen = new Set<number>();
  while (current && current.id !== ancestor) {
    if (seen.has(current.id)) return false;
    seen.add(current.id);
    current = folders.find((folder) => folder.id === current?.parent);
  }
  return current?.id === ancestor;
}

/** Depth of a folder in the tree (top-level folders are 0); orphaned nodes read as 0. */
export function folderDepth(folders: FolderNode[], id: number): number {
  let depth = 0;
  let current = folders.find((folder) => folder.id === id);
  const seen = new Set<number>();
  while (current && current.parent !== ALL_FILES_ID) {
    if (seen.has(current.id)) return 0;
    seen.add(current.id);
    depth += 1;
    current = folders.find((folder) => folder.id === current?.parent);
  }
  return depth;
}

export interface FlatFolderRow {
  node: FolderNode;
  depth: number;
}

/** Visible rows of the folder tree in display order, skipping collapsed
 * subtrees. Folders whose parent vanished (or sits under the implicit default
 * folder, which holds no subfolders) still render at the top level so their
 * files stay reachable. */
export function flattenFolderTree(
  folders: FolderNode[],
  collapsed: ReadonlySet<number>,
): FlatFolderRow[] {
  const rows: FlatFolderRow[] = [];
  const placed = new Set<number>();
  const children = new Map<number, FolderNode[]>();
  const ids = new Set(folders.map((node) => node.id));
  for (const node of [...folders].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)) {
    const parent = ids.has(node.parent) ? node.parent : ALL_FILES_ID;
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }
  const walk = (parent: number, depth: number, visible: boolean) => {
    for (const node of children.get(parent) ?? []) {
      if (placed.has(node.id)) continue;
      placed.add(node.id);
      if (visible) rows.push({ node, depth });
      // Mark hidden descendants as placed too, so they cannot reappear as roots.
      walk(node.id, depth + 1, visible && !collapsed.has(node.id));
    }
  };
  walk(ALL_FILES_ID, 0, true);
  // Keep malformed cycles reachable without descending into them again.
  for (const node of folders) {
    if (!placed.has(node.id)) rows.push({ node, depth: 0 });
  }
  return rows;
}

/** Direct file count per folder id, counting unassigned files in the default one. */
export function folderCounts(
  catalog: CatalogState,
  names: readonly string[],
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const name of names) {
    const folder = folderOf(catalog, name);
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return counts;
}
