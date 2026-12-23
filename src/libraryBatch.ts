import { loadEdit, saveEdit } from "./browserEdits";
import { t } from "nsh/i18n";
import { guideStorageKey } from "./scope/guides";
import type { Notice, WaveFileMeta } from "./Library";

interface DeleteOptions {
  remove: (name: string) => Promise<void>;
  editPaths: (name: string) => string[];
  metadata: () => Record<string, WaveFileMeta>;
  persist: (metadata: Record<string, WaveFileMeta>) => void | Promise<boolean>;
  refresh: (removed: string[]) => Promise<void>;
  notify: (notice: Notice) => void;
}

/** Limit concurrent file operations and refresh the list once. A failed
 * capture keeps its annotations and stays selected for another attempt. */
export async function deleteCaptures(names: string[], options: DeleteOptions): Promise<string[]> {
  const removed: string[] = [];
  const failed: string[] = [];
  let firstError = "";
  for (const name of names) {
    try {
      await options.remove(name);
      removed.push(name);
      for (const path of options.editPaths(name)) {
        for (const key of [guideStorageKey(path), "waveform-markup:" + path]) {
          try {
            const base = await loadEdit(key);
            if (base !== null) await saveEdit(key, base, null, name);
          } catch {
            // The capture has already been removed. Local cleanup is best effort.
          }
        }
      }
    } catch (error) {
      failed.push(name);
      if (!firstError) firstError = error instanceof Error ? error.message : String(error);
    }
  }
  if (removed.length) {
    const next = { ...options.metadata() };
    for (const name of removed) delete next[name];
    await options.persist(next);
  }
  await options.refresh(removed);
  if (failed.length) {
    options.notify({
      kind: "error",
      text: names.length === 1
        ? t("app.file.deleteFailed", { error: firstError })
        : t("library.partialDelete", { count: removed.length, failed: failed.length, name: failed[0], error: firstError }),
    });
  } else {
    options.notify({
      kind: "info",
      text: names.length === 1 ? t("app.file.deleted", { name: names[0] }) : t("library.deletedCount", { count: removed.length }),
    });
  }
  return failed;
}
