import { effect, mount, Picker, signal, Storage, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { exists, mkdir, readdir, rename, stat, unlink } from "fs/promises";
import { homedir } from "os";
import { basename, isAbsolute, join } from "path";
import { WaveFiles } from "waveform-viewer-native";
import { WaveLibrary, type BuildTask, type Notice, type WaveFileMeta, type WaveformFile } from "./src/Library";
import { StorageSetup } from "./src/StorageSetup";
import { loadAppearance } from "./src/appearance";
import { t } from "nsh/i18n";
import { WaveformViewer } from "./src/WaveformViewer";
import { waveCachePath } from "./src/scopeData";
import { installNativeWaveBackend } from "./src/nativeWaveBackend";
import { guideStorageKey } from "./src/scope/guides";
import { deleteCaptures } from "./src/libraryBatch";
import { buildBatchReport } from "./src/batchReport";
import { loadLanguage } from "./src/i18n";
import { SopPage } from "./src/SopPage";
import {
  ALL_FILES_ID,
  DEFAULT_FOLDER_ID,
  EMPTY_CATALOG,
  catalogErrorText,
  parseCatalogResponse,
  type CatalogCommand,
  type CatalogState,
} from "./src/libraryFolders";

installNativeWaveBackend();

const STORAGE_DIR_KEY = "waveform-storage-dir";
const FILE_META_KEY = "waveform-file-meta";
const LIBRARY_FOLDER_KEY = "waveform-library-folder";
const WAVE_CACHE_DIR = ".waveforms";
const DEFAULT_STORAGE_DIR = (() => {
  try {
    return join(homedir(), "Waveforms");
  } catch {
    return "/tmp/Waveforms";
  }
})();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** A `file:///…` URL as dropped by a desktop file manager, as a plain path. */
const pathFromFileUri = (uri: string): string | null => {
  if (!uri.startsWith("file://")) return null;
  try {
    return decodeURIComponent(uri.slice("file://".length));
  } catch {
    return null;
  }
};
const WAVE_EXTENSIONS = [
  ".csv",
  ".tsv",
  ".txt",
  ".isf",
  ".wfm",
  ".trc",
  ".000",
  ".bin",
  ".hdr",
  ".wvf",
  ".h5",
  ".hdf5",
];
const isWaveTextName = (name: string) => WAVE_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));

function App() {
  loadAppearance();
  loadLanguage();
  const storageLoaded = signal(false);
  const storageDir = signal<string | null>(null);
  const screen = signal<"home" | "viewer" | "settings" | "sop">("home");
  const selectedPath = signal<string | null>(null);
  const files = signal<WaveformFile[]>([]);
  const filesLoading = signal(false);
  const filesError = signal<string | null>(null);
  const fileMeta = signal<Record<string, WaveFileMeta>>({});
  const builds = signal<BuildTask[]>([]);
  const notice = signal<Notice | null>(null);
  const uploading = signal(false);
  const batchExporting = signal(false);
  const storageDraft = signal(DEFAULT_STORAGE_DIR);
  const storageError = signal<string | null>(null);
  const storageSaving = signal(false);
  const catalog = signal<CatalogState>(EMPTY_CATALOG);
  const selectedFolderId = signal(ALL_FILES_ID);
  const folderSelectionLoaded = signal(false);

  const runCatalog = async (command: CatalogCommand, reportError = true): Promise<CatalogState | null> => {
    const dir = storageDir();
    if (!dir) return null;
    try {
      const next = parseCatalogResponse(
        JSON.parse(await WaveFiles.libraryFolders(dir, JSON.stringify(command))),
      );
      catalog.set(next);
      ensureFolderSelection(next);
      return next;
    } catch (error) {
      if (reportError) notice.set({ kind: "error", text: catalogErrorText(error) });
      return null;
    }
  };

  /** Keeps the selection valid once the folder set changes. */
  const ensureFolderSelection = (next: CatalogState | null) => {
    // A failed catalog command resolves null: keep the current selection.
    if (!next) return;
    const selected = selectedFolderId();
    if (selected > DEFAULT_FOLDER_ID && (!next || !next.folders.some((folder) => folder.id === selected))) {
      selectedFolderId.set(ALL_FILES_ID);
    }
  };

  // Restore the last browsed folder ("select a folder, then upload"), then
  // keep every selection change bound to it across launches.
  effect(() => {
    void Storage.getItem(LIBRARY_FOLDER_KEY)
      .then((raw) => {
        const id = Number.parseInt(raw ?? "", 10);
        if (Number.isInteger(id) && id >= DEFAULT_FOLDER_ID) selectedFolderId.set(id);
      })
      .catch(() => {})
      .finally(() => folderSelectionLoaded.set(true));
  });
  effect(() => {
    if (!folderSelectionLoaded()) return;
    void Storage.setItem(LIBRARY_FOLDER_KEY, String(selectedFolderId())).catch(() => {});
  });

  const loadFiles = async (dir: string, silent = false) => {
    if (!silent) filesLoading.set(true);
    try {
      const byName = new Map<string, WaveformFile>();
      const cacheDir = join(dir, WAVE_CACHE_DIR);
      try {
        const cached = await readdir(cacheDir, { withFileTypes: true });
        for (const entry of cached) {
          if (entry.isDirectory() || !entry.name.toLowerCase().endsWith(".wfm")) continue;
          const path = join(cacheDir, entry.name);
          try {
            const info = await stat(path);
            if (!info.isFile()) continue;
            const name = entry.name.slice(0, -4);
            byName.set(name, { name, path, size: info.size, mtimeMs: info.mtimeMs });
          } catch {
            // Ignore files removed while listing.
          }
        }
      } catch {
        // No cache directory yet.
      }
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() || !isWaveTextName(entry.name)) continue;
        const path = join(dir, entry.name);
        let size = 0;
        let mtimeMs = 0;
        try {
          const info = await stat(path);
          if (!info.isFile()) continue;
          size = info.size;
          mtimeMs = info.mtimeMs;
        } catch {
          continue;
        }
        const existing = byName.get(entry.name);
        if (existing && existing.mtimeMs >= mtimeMs) continue;
        byName.set(entry.name, { name: entry.name, path, size, mtimeMs });
      }
      const items = Array.from(byName.values());
      items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
      files.set(items);
      filesError.set(null);
      // Discover new captures into the folder catalog (assignments preserved);
      // best-effort, never blocks the list.
      void runCatalog({ op: "sync", names: items.map((item) => item.name) }, false);
    } catch (error) {
      files.set([]);
      filesError.set(errorText(error));
    } finally {
      if (!silent) filesLoading.set(false);
    }
  };

  effect(() => {
    void Storage.getItem(FILE_META_KEY)
      .then((raw) => {
        if (!raw) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        const next: Record<string, WaveFileMeta> = {};
        for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const record = value as { remark?: unknown; tags?: unknown };
          const remark = typeof record.remark === "string" ? record.remark.slice(0, 300) : "";
          const tags = Array.isArray(record.tags)
            ? record.tags
                .filter((tag): tag is string => typeof tag === "string")
                .map((tag) => tag.trim().replace(/^#+/, ""))
                .filter((tag, index, all) => tag.length > 0 && all.indexOf(tag) === index)
                .slice(0, 20)
            : [];
          if (remark || tags.length) next[name] = { remark, tags };
        }
        fileMeta.set(next);
      })
      .catch(() => {});
  });

  const persistFileMeta = (next: Record<string, WaveFileMeta>) => {
    fileMeta.set(next);
    void Storage.setItem(FILE_META_KEY, JSON.stringify(next)).catch(() => {});
  };

  effect(() => {
    void (async () => {
      let saved: string | null = null;
      try {
        saved = await Storage.getItem(STORAGE_DIR_KEY);
      } catch {
        saved = null;
      }
      const dir = saved && saved.trim() ? saved.trim() : null;
      storageDir.set(dir);
      storageDraft.set(dir ?? DEFAULT_STORAGE_DIR);
      storageLoaded.set(true);
      if (dir) {
        try {
          await mkdir(dir, { recursive: true });
        } catch {
          // loadFiles reports unreadable folders.
        }
        await loadFiles(dir);
      }
    })();
  });

  const confirmStorage = async () => {
    const raw = storageDraft().trim();
    let dir = raw;
    if (raw === "~") dir = homedir();
    else if (raw.startsWith("~/") || raw.startsWith("~\\")) dir = join(homedir(), raw.slice(2));
    if (!dir || !isAbsolute(dir)) {
      storageError.set(t("app.error.invalidPath"));
      return;
    }
    storageSaving.set(true);
    storageError.set(null);
    try {
      await mkdir(dir, { recursive: true });
      await Storage.setItem(STORAGE_DIR_KEY, dir);
      storageDir.set(dir);
      screen.set("home");
      notice.set(null);
      await loadFiles(dir);
    } catch (error) {
      storageError.set(errorText(error));
    } finally {
      storageSaving.set(false);
    }
  };

  const pickStorageFolder = async () => {
    storageError.set(null);
    try {
      const picked = await WaveFiles.pickFolder(storageDraft().trim() || null);
      if (picked) storageDraft.set(picked);
    } catch (error) {
      storageError.set(errorText(error));
    }
  };

  const patchBuild = (id: string, patch: Partial<BuildTask>) => {
    builds.update((list) => list.map((build) => (build.id === id ? { ...build, ...patch } : build)));
  };

  const removeBuild = (id: string) => {
    builds.update((list) => list.filter((build) => build.id !== id));
  };

  const enqueueBuilds = (tasks: BuildTask[]) => {
    if (!tasks.length) return;
    const ids = new Set(tasks.map((task) => task.id));
    builds.update((list) => [...list.filter((build) => !ids.has(build.id)), ...tasks]);
  };

  const runBuild = async (
    dir: string,
    task: BuildTask,
    targetFolder: number,
  ): Promise<{ ok: boolean; error?: string }> => {
    patchBuild(task.id, { status: "converting", progress: 0, error: null });
    let timer: number | undefined;
    const tick = () => {
      try {
        const progress = WaveFiles.convertProgress(task.destPath);
        if (Number.isFinite(progress)) {
          patchBuild(task.id, { progress: Math.max(0, Math.min(1, progress)) });
        }
      } catch {
        // Keep the last value if polling fails transiently.
      }
    };
    try {
      const conversion = WaveFiles.convertWave(task.sourcePath, task.destPath);
      tick();
      timer = setInterval(tick, 120);
      await conversion;
      clearInterval(timer);
      patchBuild(task.id, { progress: 1 });
      removeBuild(task.id);
      await loadFiles(dir, true);
      if (targetFolder !== DEFAULT_FOLDER_ID) {
        await runCatalog({ op: "assign", name: task.name, folder: targetFolder }, false);
      }
      return { ok: true };
    } catch (error) {
      clearInterval(timer);
      const message = errorText(error);
      patchBuild(task.id, { status: "error", error: message });
      return { ok: false, error: message };
    }
  };

  const runBuilds = async (dir: string, tasks: BuildTask[], targetFolder: number) => {
    const queue = [...tasks];
    const errors: string[] = [];
    let saved = 0;
    const worker = async () => {
      while (queue.length) {
        const task = queue.shift();
        if (!task) continue;
        const result = await runBuild(dir, task, targetFolder);
        if (result.ok) saved += 1;
        else errors.push(t("app.parse.error", { name: task.name, error: result.error ?? t("app.error.parseFailed") }));
      }
    };
    const workers = Math.max(1, Math.min(2, queue.length));
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return { saved, errors };
  };

  const importWaveformPaths = async (paths: string[]): Promise<void> => {
    const dir = storageDir();
    if (!dir || !paths.length) return;
    uploading.set(true);
    notice.set(null);
    try {
      const targetFolder = selectedFolderId() === ALL_FILES_ID ? DEFAULT_FOLDER_ID : selectedFolderId();
      const uploadedAt = Date.now();
      const pending: BuildTask[] = [];
      for (const sourcePath of paths) {
        const name = basename(sourcePath);
        const destPath = waveCachePath(join(dir, name));
        let size = 0;
        try {
          size = (await stat(sourcePath)).size;
        } catch {
          // Size is display-only.
        }
        pending.push({
          id: destPath,
          name,
          sourcePath,
          destPath,
          size,
          uploadedAt,
          status: "queued",
          progress: 0,
          error: null,
        });
      }
      const unique = Array.from(new Map(pending.map((task) => [task.id, task])).values());
      if (unique.length) enqueueBuilds(unique);
      const { saved, errors } = await runBuilds(dir, unique, targetFolder);
      await loadFiles(dir);
      if (errors.length) {
        notice.set({
          kind: saved > 0 ? "info" : "error",
          text: `${saved > 0 ? t("app.import.summary", { count: saved }) : ""}${errors.join(t("common.listSeparator"))}`,
        });
      } else if (saved > 0) {
        notice.set({ kind: "info", text: t("app.import.done", { count: saved }) });
      }
    } finally {
      uploading.set(false);
    }
  };

  /** Waveform files dropped from the OS file manager import into the current folder. */
  const dropWaveformFiles = (event: {
    uris: string[];
    files: { name: string; status: string }[];
  }): void => {
    if (uploading()) return;
    const paths = event.uris
      .map(pathFromFileUri)
      .filter((path): path is string => path !== null)
      .filter((path) => isWaveTextName(basename(path)));
    if (!paths.length) {
      if (event.uris.length || event.files.length) {
        notice.set({ kind: "error", text: t("app.drop.unsupported") });
      }
      return;
    }
    void importWaveformPaths(paths);
  };

  const uploadWaveforms = async () => {
    const dir = storageDir();
    if (!dir || uploading()) return;
    notice.set(null);
    let nativePaths: string[] | null | undefined;
    try {
      nativePaths = await WaveFiles.pickWaveFiles();
    } catch {
      // Headless/unsupported desktop dialogs fall back to the byte picker.
      nativePaths = undefined;
    }
    if (nativePaths !== undefined) {
      if (!nativePaths || nativePaths.length === 0) return;
      await importWaveformPaths(nativePaths);
      return;
    }
    uploading.set(true);
    const errors: string[] = [];
    const targetFolder = selectedFolderId() === ALL_FILES_ID ? DEFAULT_FOLDER_ID : selectedFolderId();
    try {
      const pending: BuildTask[] = [];
      const saveJobs: { task: BuildTask; file: { bytes(): Promise<Uint8Array> } }[] = [];
      const uploadedAt = Date.now();
      const picked = await Picker.pickFiles({
        multiple: true,
        limit: 20,
      });
      if (!picked.length) return;
      for (const item of picked) {
        if (item.status !== "read" || !item.file) {
          errors.push(t("app.parse.error", { name: item.name, error: t("app.error.fileTooLarge") }));
          continue;
        }
        const name = basename(item.name);
        const file = item.file;
        const csvPath = join(dir, name);
        const destPath = waveCachePath(csvPath);
        const task: BuildTask = {
          id: destPath,
          name,
          sourcePath: csvPath,
          destPath,
          size: 0,
          uploadedAt,
          status: "queued",
          progress: 0,
          error: null,
        };
        pending.push(task);
        saveJobs.push({ task, file });
      }
      const unique = Array.from(new Map(pending.map((task) => [task.id, task])).values());
      const uniqueSet = new Set(unique);
      if (unique.length) enqueueBuilds(unique);
      const toConvert: BuildTask[] = [];
      for (const job of saveJobs) {
        if (!uniqueSet.has(job.task)) continue;
        try {
          const bytes = await job.file.bytes();
          await WaveFiles.saveFile(job.task.sourcePath, bytes);
          job.task.size = bytes.length;
          toConvert.push(job.task);
        } catch (error) {
          const message = errorText(error);
          errors.push(t("app.parse.error", { name: job.task.name, error: message }));
          patchBuild(job.task.id, { status: "error", error: message });
        }
      }
      let saved = 0;
      if (toConvert.length) {
        const buildResult = await runBuilds(dir, toConvert, targetFolder);
        saved = buildResult.saved;
        errors.push(...buildResult.errors);
        await loadFiles(dir);
      }
      if (errors.length) {
        notice.set({
          kind: saved > 0 ? "info" : "error",
          text: `${saved > 0 ? t("app.import.summary", { count: saved }) : ""}${errors.join(t("common.listSeparator"))}`,
        });
      } else if (saved > 0) {
        notice.set({ kind: "info", text: t("app.import.done", { count: saved }) });
      }
    } catch (error) {
      notice.set({ kind: "error", text: errorText(error) });
    } finally {
      uploading.set(false);
    }
  };

  const retryBuild = async (task: BuildTask) => {
    const dir = storageDir();
    if (!dir || uploading()) return;
    const retry: BuildTask = { ...task, status: "queued", progress: 0, error: null };
    enqueueBuilds([retry]);
    uploading.set(true);
    try {
      const targetFolder = selectedFolderId() === ALL_FILES_ID ? DEFAULT_FOLDER_ID : selectedFolderId();
      const result = await runBuild(dir, retry, targetFolder);
      if (result.ok) {
        notice.set({ kind: "info", text: t("app.parse.done", { name: task.name }) });
      } else {
        notice.set({
          kind: "error",
          text: t("app.parse.error", { name: task.name, error: result.error ?? t("app.error.parseFailed") }),
        });
      }
    } finally {
      uploading.set(false);
    }
  };

  const changeStorage = () => {
    storageDraft.set(storageDir() ?? DEFAULT_STORAGE_DIR);
    storageError.set(null);
    screen.set("settings");
  };

  const renameWaveFile = async (file: WaveformFile, nextNameRaw: string) => {
    const dir = storageDir();
    if (!dir) return;
    let raw = nextNameRaw.trim();
    if (!raw) {
      notice.set({ kind: "error", text: t("app.file.nameRequired") });
      return;
    }
    const dot = file.name.lastIndexOf(".");
    const currentExt =
      WAVE_EXTENSIONS.find((ext) => file.name.toLowerCase().endsWith(ext)) ??
      (dot > 0 ? file.name.slice(dot) : ".csv");
    const nextName = isWaveTextName(raw) ? raw : `${raw}${currentExt}`;
    if (nextName === "." || nextName === ".." || /[\\/]/.test(nextName)) {
      notice.set({ kind: "error", text: t("app.file.nameInvalid") });
      return;
    }
    if (nextName === file.name) return;
    const oldCsv = join(dir, file.name);
    const newCsv = join(dir, nextName);
    const oldWfm = waveCachePath(oldCsv);
    const newWfm = waveCachePath(newCsv);
    try {
      if ((await exists(newCsv)) || (await exists(newWfm))) {
        throw new Error(t("app.file.targetExists", { name: nextName }));
      }
      let csvMoved = false;
      let wfmMoved = false;
      try {
        if (await exists(oldCsv)) {
          await rename(oldCsv, newCsv);
          csvMoved = true;
        }
        if (await exists(oldWfm)) {
          await rename(oldWfm, newWfm);
          wfmMoved = true;
        }
      } catch (error) {
        if (wfmMoved) await rename(newWfm, oldWfm).catch(() => {});
        if (csvMoved) await rename(newCsv, oldCsv).catch(() => {});
        throw error;
      }
      const current = fileMeta();
      if (current[file.name]) {
        const next = { ...current };
        const value = next[file.name];
        delete next[file.name];
        next[nextName] = value;
        persistFileMeta(next);
      }
      try {
        for (const [before, after] of [[oldCsv, newCsv], [oldWfm, newWfm]]) {
          for (const prefix of [guideStorageKey(""), "waveform-markup:"]) {
            const saved = await Storage.getItem(prefix + before);
            if (saved) {
              await Storage.setItem(prefix + after, saved);
              await Storage.removeItem(prefix + before);
            }
          }
        }
      } catch {
        // Guide migration is best-effort; the rename itself succeeded.
      }
      await runCatalog({ op: "renameFile", name: file.name, next: nextName }, false);
      await loadFiles(dir);
      notice.set({ kind: "info", text: t("app.file.renamed", { name: nextName }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.renameFailed", { error: errorText(error) }) });
    }
  };

  const deleteWaveFiles = async (names: string[]) => {
    const dir = storageDir();
    if (!dir) return names;
    return deleteCaptures(names, {
      remove: async (name) => {
        const source = join(dir, name);
        for (const target of [waveCachePath(source), source]) {
          if (await exists(target)) await unlink(target);
        }
      },
      editPaths: (name) => [join(dir, name), waveCachePath(join(dir, name))],
      metadata: fileMeta,
      persist: persistFileMeta,
      refresh: async (removed) => {
        if (removed.length) await runCatalog({ op: "forgetMany", names: removed }, false);
        await loadFiles(dir, true);
      },
      notify: (value) => notice.set(value),
    });
  };

  const saveFileMeta = (file: WaveformFile, nextMeta: WaveFileMeta) => {
    const next = { ...fileMeta() };
    const remark = nextMeta.remark.trim().slice(0, 300);
    const tags = nextMeta.tags.slice(0, 20);
    if (!remark && tags.length === 0) delete next[file.name];
    else next[file.name] = { remark, tags };
    persistFileMeta(next);
    notice.set({ kind: "info", text: t("app.meta.saved", { name: file.name }) });
  };

  const createFolder = (parent: number, name: string) => {
    void runCatalog({ op: "create", parent, name });
  };

  const renameFolder = (id: number, name: string) => {
    void runCatalog({ op: "rename", id, name });
  };

  const deleteFolder = (id: number) => {
    void runCatalog({ op: "remove", id }).then(ensureFolderSelection);
  };

  const moveFolder = (id: number, parent: number) => {
    void runCatalog({ op: "moveFolder", id, parent }).then(ensureFolderSelection);
  };

  const moveFileToFolder = (name: string, folder: number) => {
    void runCatalog({ op: "assign", name, folder });
  };

  const openFile = (file: WaveformFile) => {
    selectedPath.set(file.path);
    screen.set("viewer");
  };

  const backHome = () => {
    screen.set("home");
    const dir = storageDir();
    if (dir) void loadFiles(dir);
  };

  const moveSelected = async (names: string[], folder: number) => {
    const updated = await runCatalog({ op: "assignMany", names, folder });
    if (!updated) return false;
    notice.set({ kind: "info", text: t("library.movedCount", { count: names.length }) });
    return true;
  };

  const exportArchive = async (names: string[]) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const name = `waveforms-${stamp}.zip`;
    notice.set(null);
    try {
      const dir = storageDir();
      if (!dir) return;
      const path = join(dir, "exports", name);
      const cached = await WaveFiles.exportArchive(dir, path, names);
      notice.set({
        kind: "info",
        text: cached > 0
          ? t("library.zipCached", { count: names.length, cached, path })
          : t("library.zipSaved", { count: names.length, path }),
      });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.batch.failed", { error: errorText(error) }) });
    }
  };

  const batchExport = async () => {
    const dir = storageDir();
    if (!dir || batchExporting()) return;
    const list = files().filter(
      (file) => !builds().some((build) => build.name === file.name && build.status !== "error"),
    );
    if (!list.length) {
      notice.set({ kind: "error", text: t("app.batch.empty") });
      return;
    }
    batchExporting.set(true);
    notice.set(null);
    try {
      const report = await buildBatchReport(
        list.map((file) => ({
          name: file.name,
          path: waveCachePath(file.path),
        })),
      );
      if (!report.files) {
        notice.set({
          kind: "error",
          text: t("app.batch.failed", { error: report.failed[0]?.error ?? t("app.error.parseFailed") }),
        });
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const folder = join(dir, "exports", `batch_${stamp}`);
      await WaveFiles.saveFile(join(folder, "batch-metrics.json"), new TextEncoder().encode(report.json));
      await WaveFiles.saveFile(join(folder, "batch-metrics.csv"), new TextEncoder().encode(report.csv));
      notice.set({
        kind: "info",
        text:
          report.failed.length > 0
            ? t("app.batch.doneFailed", {
                count: report.files,
                failed: report.failed.length,
                path: folder,
              })
            : t("app.batch.done", { count: report.files, path: folder }),
      });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.batch.failed", { error: errorText(error) }) });
    } finally {
      batchExporting.set(false);
    }
  };

  return (
    <View style={{ flex: 1 }} class="bg-background">
      <If
        when={!storageLoaded()}
        else={
          <If
            when={storageDir() === null}
            else={
              <If
                when={screen() === "settings"}
                else={
                  <If
                    when={screen() === "sop"}
                    else={
                      <If
                        when={screen() === "viewer" && selectedPath() !== null}
                        else={
                          <View style={{ flex: 1 }} onFileDrop={dropWaveformFiles}>
                            <WaveLibrary
                        storageDir={storageDir() ?? ""}
                        files={files()
                          .filter(
                            (file) =>
                              !builds().some(
                                (build) => build.name === file.name && build.status !== "error",
                              ),
                          )
                          .map((file) => ({ ...file, meta: fileMeta()[file.name] }))}
                        loading={filesLoading()}
                        error={filesError()}
                        notice={notice()}
                        uploading={uploading()}
                        batchExporting={batchExporting()}
                        builds={builds()}
                        catalog={catalog()}
                        selectedFolderId={selectedFolderId()}
                        onSelectFolder={(id) => selectedFolderId.set(id)}
                        onCreateFolder={createFolder}
                        onRenameFolder={renameFolder}
                        onDeleteFolder={deleteFolder}
                        onMoveFolder={moveFolder}
                        onMoveFile={moveFileToFolder}
                        onUpload={() => void uploadWaveforms()}
                        onRefresh={() => {
                          const dir = storageDir();
                          if (dir) void loadFiles(dir);
                        }}
                        onBatchExport={batchExport}
                        onExportFiles={exportArchive}
                        onMoveSelected={moveSelected}
                        onChangeStorage={changeStorage}
                        onOpen={openFile}
                        onRename={(file, nextName) => void renameWaveFile(file, nextName)}
                        onDeleteFiles={deleteWaveFiles}
                        onSaveMeta={saveFileMeta}
                        onRetryBuild={(task) => void retryBuild(task)}
                        onDismissBuild={(task) => removeBuild(task.id)}
                        onOpenSop={() => screen.set("sop")}
                        onDropFiles={dropWaveformFiles}
                      />
                          </View>
                        }
                      >
                    <WaveformViewer
                      path={selectedPath() ?? ""}
                      onBack={backHome}
                      files={files().map((file) => ({
                        name: file.name,
                        path: waveCachePath(file.path),
                      }))}
                    />
                  </If>
                }
              >
                <SopPage onBack={() => screen.set("home")} />
              </If>
            }
          >
                <StorageSetup
                  editing
                  value={storageDraft()}
                  error={storageError()}
                  saving={storageSaving()}
                  onChange={(value) => storageDraft.set(value)}
                  onPickFolder={() => void pickStorageFolder()}
                  onConfirm={() => void confirmStorage()}
                  onCancel={() => {
                    storageError.set(null);
                    screen.set("home");
                  }}
                />
              </If>
            }
          >
            <StorageSetup
              editing={false}
              value={storageDraft()}
              error={storageError()}
              saving={storageSaving()}
              onChange={(value) => storageDraft.set(value)}
              onPickFolder={() => void pickStorageFolder()}
              onConfirm={() => void confirmStorage()}
              onCancel={() => {}}
            />
          </If>
        }
      >
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Text testID="app-loading" class="text-muted-foreground" style={{ fontSize: 13 }}>
            {t("app.loading")}
          </Text>
        </View>
      </If>
    </View>
  );
}

// Closing the window quits the app on every platform; macOS otherwise keeps
// the app running in the Dock after its last window closes.
Application.setQuitMode("lastWindowClosed");

mount(() => (
  <Window id="main" defaultSize={{ width: 1080, height: 820 }}>
    {App}
  </Window>
));
