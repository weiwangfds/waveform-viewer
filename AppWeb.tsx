import { effect, host, mount, Picker, signal, Storage, UrlScheme, View } from "nsh";
import type { PickedFile } from "nsh";
import { Head } from "nsh/web";
import { t } from "nsh/i18n";
import { WaveLibrary, type BuildTask, type Notice, type WaveFileMeta, type WaveformFile } from "./src/Library";
import { SopPage } from "./src/SopPage";
import { WaveformViewer } from "./src/WaveformViewer";
import { loadAppearance } from "./src/appearance";
import { loadLanguage } from "./src/i18n";
import { guideStorageKey } from "./src/scope/guides";
import { EditConflicts, loadEdit, saveEdit } from "./src/browserEdits";
import { deleteCaptures } from "./src/libraryBatch";
import { buildBatchReport } from "./src/batchReport";
import { saveExportFile } from "./src/exportFile";
import {
  completeWebUpload,
  deleteWebFile,
  fetchWebConfig,
  fetchWebFiles,
  fetchWebProgress,
  initWebUpload,
  installWebWaveBackend,
  renameWebFile,
  runWebLibraryCommand,
  uploadWebFileChunked,
} from "./src/webWaveBackend";
import {
  ALL_FILES_ID,
  DEFAULT_FOLDER_ID,
  EMPTY_CATALOG,
  catalogErrorText,
  type CatalogCommand,
  type CatalogState,
} from "./src/libraryFolders";
import { sharedFileFromUrl, urlWithSharedFile } from "./src/webShare";
import { webApiBase } from "./src/webApi";

const FILE_META_KEY = "waveform-file-meta";
const LIBRARY_FOLDER_KEY = "waveform-library-folder";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Smoothed upload throughput tracker: feed it byte totals, read back an
 * exponentially averaged bytes-per-second estimate (0 until the first window). */
const createSpeedTracker = () => {
  let lastBytes = 0;
  let lastTime = 0;
  let speed = 0;
  return (bytes: number): number => {
    const now = Date.now();
    if (lastTime === 0) {
      lastBytes = bytes;
      lastTime = now;
      return speed;
    }
    const seconds = (now - lastTime) / 1000;
    if (seconds < 0.25) return speed;
    const instant = Math.max(0, (bytes - lastBytes) / seconds);
    speed = speed > 0 ? speed * 0.7 + instant * 0.3 : instant;
    lastBytes = bytes;
    lastTime = now;
    return speed;
  };
};

type WebPickedFile = {
  id: string;
  name: string;
  size: number;
  lastModified?: number;
  type?: string;
};

type PendingHostUpload = {
  fileId: string;
  size: number;
  lastModified: number;
};

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function AppWeb() {
  loadAppearance();
  loadLanguage();
  const pageUrl = UrlScheme.url();
  // The page may be mounted under a reverse-proxy subpath (`/waveform-viewer/`);
  // keep API requests under the same prefix.
  const API_BASE = webApiBase(pageUrl);
  installWebWaveBackend({ apiBase: API_BASE });
  // A shared address (`/?file=<name>`) opens that waveform straight away.
  const initialSharedFile = sharedFileFromUrl(pageUrl);
  const screen = signal<"home" | "viewer" | "sop">(initialSharedFile ? "viewer" : "home");
  const selectedName = signal<string | null>(initialSharedFile);
  const files = signal<WaveformFile[]>([]);
  const filesLoading = signal(false);
  const filesError = signal<string | null>(null);
  const fileMeta = signal<Record<string, WaveFileMeta>>({});
  const builds = signal<BuildTask[]>([]);
  const notice = signal<Notice | null>(null);
  const uploading = signal(false);
  const batchExporting = signal(false);
  const catalog = signal<CatalogState>(EMPTY_CATALOG);
  const selectedFolderId = signal(ALL_FILES_ID);
  const folderSelectionLoaded = signal(false);
  const desktopDownloadUrl = signal<string | undefined>(undefined);
  const pendingHostUploads = new Map<string, PendingHostUpload>();

  // The deployer points this at the desktop download page; unset means the
  // header keeps no download entry.
  effect(() => {
    void fetchWebConfig(API_BASE)
      .then((config) => desktopDownloadUrl.set(config.desktopDownloadUrl))
      .catch(() => {});
  });

  const runCatalog = async (command: CatalogCommand, reportError = true): Promise<CatalogState | null> => {
    try {
      const next = await runWebLibraryCommand(API_BASE, command);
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
  // keep every selection change bound to it across reloads.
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

  /** The folder uploads land in: the selected one, or the implicit default. */
  const uploadTargetFolder = () =>
    selectedFolderId() === ALL_FILES_ID ? DEFAULT_FOLDER_ID : selectedFolderId();

  /** Points the page address at `file` (null: the library) so it can be shared. */
  const syncShareUrl = (file: string | null, history: "push" | "replace" = "push") => {
    const current = UrlScheme.url();
    if (!current || sharedFileFromUrl(current) === file) return;
    const next = urlWithSharedFile(current, file);
    if (next) UrlScheme.setUrl(next, { history });
  };

  /** A shared link naming a waveform that no longer exists lands on the library. */
  const validateSharedFile = () => {
    if (screen() !== "viewer" || filesError()) return;
    const name = selectedName();
    if (!name) return;
    if (files().some((file) => file.name === name)) return;
    selectedName.set(null);
    screen.set("home");
    syncShareUrl(null, "replace");
    notice.set({ kind: "error", text: t("app.file.missing", { name }) });
  };

  const loadFiles = async (silent = false) => {
    if (!silent) filesLoading.set(true);
    try {
      const remote = await fetchWebFiles(API_BASE);
      files.set(
        remote.map((file) => ({
          name: file.name,
          path: file.name,
          size: file.size,
          mtimeMs: file.mtimeMs,
        })),
      );
      filesError.set(null);
      validateSharedFile();
      // Discover new captures into the folder catalog (assignments preserved).
      void runCatalog({ op: "sync", names: remote.map((file) => file.name) }, false);
    } catch (error) {
      files.set([]);
      filesError.set(errorText(error));
    } finally {
      if (!silent) filesLoading.set(false);
    }
  };

  let metaVersion: string | null = null;
  const parseMeta = (raw: string | null): Record<string, WaveFileMeta> => {
    const next: Record<string, WaveFileMeta> = {};
    if (!raw) return next;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return next;
    for (const [name, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const record = value as { remark?: unknown; tags?: unknown };
      const remark = typeof record.remark === "string" ? record.remark.slice(0, 300) : "";
      const tags = Array.isArray(record.tags)
        ? record.tags.filter((tag): tag is string => typeof tag === "string")
            .map((tag) => tag.trim().replace(/^#+/, ""))
            .filter((tag, index, all) => tag && all.indexOf(tag) === index).slice(0, 20)
        : [];
      if (remark || tags.length) next[name] = { remark, tags };
    }
    return next;
  };
  const loadMetadata = async () => {
    try {
      const raw = await loadEdit(FILE_META_KEY);
      fileMeta.set(parseMeta(raw));
      metaVersion = raw;
    } catch {
      notice.set({ kind: "error", text: t("browser.storageError") });
    }
  };
  effect(() => {
    void loadMetadata();
    void loadFiles();
  });

  // Browser back/forward or an edited address moves between the library and
  // the waveform named by `?file=`.
  effect(() => {
    return UrlScheme.on("change", (change) => {
      const name = sharedFileFromUrl(change.url);
      if (name) {
        if (selectedName() !== name || screen() !== "viewer") {
          selectedName.set(name);
          screen.set("viewer");
        }
        void loadFiles(true);
      } else if (screen() !== "home") {
        screen.set("home");
        selectedName.set(null);
        void loadFiles(true);
      }
    });
  });

  const persistFileMeta = async (next: Record<string, WaveFileMeta>) => {
    // A change to a different file in another tab merges without a prompt.
    const base = fileMeta();
    const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
    const changed = [...keys].filter((key) => JSON.stringify(base[key]) !== JSON.stringify(next[key]));
    try {
      const saved = await saveEdit(FILE_META_KEY, metaVersion, JSON.stringify(next), t("browser.meta"), (raw) => {
        const current = parseMeta(raw);
        let conflict = false;
        for (const key of changed) {
          const latest = JSON.stringify(current[key]);
          if (latest !== JSON.stringify(base[key]) && latest !== JSON.stringify(next[key])) conflict = true;
          if (next[key]) current[key] = next[key];
          else delete current[key];
        }
        return { value: JSON.stringify(current), conflict };
      });
      metaVersion = saved.value;
      fileMeta.set(parseMeta(saved.value));
      return saved.applied;
    } catch {
      notice.set({ kind: "error", text: t("browser.storageError") });
      return false;
    }
  };

  const patchBuild = (id: string, patch: Partial<BuildTask>) => {
    builds.update((list) => list.map((build) => (build.id === id ? { ...build, ...patch } : build)));
  };

  const removeBuild = (id: string) => {
    builds.update((list) => list.filter((build) => build.id !== id));
  };

  const finishBuild = async (name: string): Promise<boolean> => {
    for (;;) {
      await delay(250);
      let progress: { status: string; progress: number; error: string | null };
      try {
        progress = await fetchWebProgress(API_BASE, name);
      } catch (error) {
        patchBuild(name, { status: "error", error: errorText(error) });
        return false;
      }
      if (progress.status === "ready") {
        patchBuild(name, { progress: 1 });
        removeBuild(name);
        return true;
      }
      if (progress.status === "error" || progress.status === "missing") {
        patchBuild(name, {
          status: "error",
          error: progress.error ?? t("app.error.parseFailed"),
        });
        return false;
      }
      patchBuild(name, {
        progress: Number.isFinite(progress.progress) ? Math.max(0, Math.min(1, progress.progress)) : 0,
      });
    }
  };

  const runHostUpload = async (
    name: string,
    fileId: string,
    size: number,
    lastModified: number,
  ): Promise<{ ok: boolean; error?: string }> => {
    const execute = async (): Promise<boolean> => {
      const session = await initWebUpload(API_BASE, name, size, lastModified);
      const chunkSize = session.chunkSize > 0 ? session.chunkSize : 8 * 1024 * 1024;
      const totalChunks = session.totalChunks;
      const uploaded = new Set<number>(
        session.uploaded.filter((index) => Number.isInteger(index) && index >= 0 && index < totalChunks),
      );
      const chunkLength = (index: number) =>
        Math.max(0, Math.min(chunkSize, size - index * chunkSize));
      let uploadedBytes = 0;
      for (const index of uploaded) uploadedBytes += chunkLength(index);
      const trackSpeed = createSpeedTracker();
      const publishProgress = () =>
        patchBuild(name, {
          status: "uploading",
          progress: size > 0 ? Math.min(1, uploadedBytes / size) : 0,
          speed: trackSpeed(uploadedBytes),
          error: null,
        });
      publishProgress();
      const queue: number[] = [];
      for (let index = 0; index < totalChunks; index += 1) {
        if (!uploaded.has(index)) queue.push(index);
      }
      let failure: unknown = null;
      const worker = async () => {
        while (!failure && queue.length > 0) {
          const index = queue.shift();
          if (index === undefined) break;
          const start = index * chunkSize;
          const end = start + chunkLength(index);
          let attempt = 0;
          for (;;) {
            try {
              await host.call(
                "waveform.uploadChunk",
                {
                  fileId,
                  url: `${API_BASE}/uploads/${encodeURIComponent(session.uploadId)}/chunks/${index}`,
                  start,
                  end,
                },
                { timeout: 0 },
              );
              if (!uploaded.has(index)) {
                uploaded.add(index);
                uploadedBytes += chunkLength(index);
                publishProgress();
              }
              break;
            } catch (error) {
              attempt += 1;
              if (attempt >= 4) {
                failure = error;
                break;
              }
              await delay(400 * attempt);
            }
          }
        }
      };
      const workerCount = Math.min(4, queue.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (failure) throw failure;
      patchBuild(name, { status: "converting", progress: 0, speed: undefined, error: null });
      await completeWebUpload(API_BASE, session.uploadId);
      return await finishBuild(name);
    };
    try {
      return { ok: await execute() };
    } catch (error) {
      const message = errorText(error);
      patchBuild(name, { status: "error", error: message });
      return { ok: false, error: message };
    }
  };

  const uploadHostWaveforms = async () => {
    const picked = await host.call<WebPickedFile[]>("waveform.pickFiles", {}, { timeout: 0 });
    if (!picked || picked.length === 0) return;
    const config = await fetchWebConfig(API_BASE).catch(() => ({
      chunkSize: 8 * 1024 * 1024,
      maxUploadBytes: 0,
    }));
    const errors: string[] = [];
    let saved = 0;
    // Enter every picked file into the queue list right away; the upload
    // loop then works through them one by one with live progress.
    const queue: { fileId: string; name: string; size: number; lastModified: number }[] = [];
    for (const item of picked) {
      const name = item.name.split(/[\\/]/).pop() ?? item.name;
      if (config.maxUploadBytes > 0 && item.size > config.maxUploadBytes) {
        void host.call("waveform.releaseFile", { fileId: item.id }, { timeout: 1000 }).catch(() => {});
        errors.push(t("app.parse.error", { name, error: t("app.error.fileTooLarge") }));
        continue;
      }
      const lastModified = item.lastModified ?? 0;
      const task: BuildTask = {
        id: name,
        name,
        sourcePath: name,
        destPath: name,
        size: item.size,
        uploadedAt: Date.now(),
        status: "queued",
        progress: 0,
        error: null,
      };
      builds.update((list) => [...list.filter((build) => build.id !== name), task]);
      queue.push({ fileId: item.id, name, size: item.size, lastModified });
    }
    for (const job of queue) {
      pendingHostUploads.set(job.name, {
        fileId: job.fileId,
        size: job.size,
        lastModified: job.lastModified,
      });
      const result = await runHostUpload(job.name, job.fileId, job.size, job.lastModified);
      if (result.ok) {
        saved += 1;
        const target = uploadTargetFolder();
        if (target !== DEFAULT_FOLDER_ID) {
          await runCatalog({ op: "assign", name: job.name, folder: target }, false);
        }
        pendingHostUploads.delete(job.name);
        void host.call("waveform.releaseFile", { fileId: job.fileId }, { timeout: 1000 }).catch(() => {});
      } else {
        errors.push(
          t("app.parse.error", { name: job.name, error: result.error ?? t("app.error.parseFailed") }),
        );
      }
    }
    await loadFiles(true);
    if (errors.length) {
      notice.set({
        kind: saved > 0 ? "info" : "error",
        text: `${saved > 0 ? t("app.import.summary", { count: saved }) : ""}${errors.join(t("common.listSeparator"))}`,
      });
    } else if (saved > 0) {
      notice.set({ kind: "info", text: t("app.import.done", { count: saved }) });
    }
  };

  const uploadLegacyWaveforms = async (dropped?: PickedFile[]) => {
    const picked = dropped ?? (await Picker.pickFiles({ multiple: true, limit: 20 }));
    if (!picked.length) return;
    const errors: string[] = [];
    let saved = 0;
    const uploadedAt = Date.now();
    // Enter every picked file into the queue list at once, then upload two at
    // a time with live percent/speed; conversion progress follows in place.
    const queue: { name: string; item: (typeof picked)[number] }[] = [];
    for (const item of picked) {
      const name = item.name.split(/[\\/]/).pop() ?? item.name;
      if (item.status !== "read" || !item.file) {
        errors.push(t("app.parse.error", { name: item.name, error: t("app.error.fileTooLarge") }));
        continue;
      }
      const task: BuildTask = {
        id: name,
        name,
        sourcePath: name,
        destPath: name,
        size: item.size,
        uploadedAt,
        status: "queued",
        progress: 0,
        error: null,
      };
      builds.update((list) => [...list.filter((build) => build.id !== name), task]);
      queue.push({ name, item });
    }
    const runJob = async (job: { name: string; item: (typeof picked)[number] }) => {
      const name = job.name;
      const trackSpeed = createSpeedTracker();
      try {
        patchBuild(name, { status: "uploading", progress: 0, error: null });
        await uploadWebFileChunked(API_BASE, job.item.file!, name, (bytes, total) => {
          patchBuild(name, {
            progress: total > 0 ? Math.min(1, bytes / total) : 0,
            speed: trackSpeed(bytes),
          });
        });
        patchBuild(name, { status: "converting", progress: 0, speed: undefined, error: null });
        const ok = await finishBuild(name);
        if (ok) {
          saved += 1;
          const target = uploadTargetFolder();
          if (target !== DEFAULT_FOLDER_ID) {
            await runCatalog({ op: "assign", name, folder: target }, false);
          }
        } else {
          const failed = builds().find((build) => build.id === name);
          errors.push(
            t("app.parse.error", {
              name,
              error: failed?.error ?? t("app.error.parseFailed"),
            }),
          );
        }
      } catch (error) {
        const message = errorText(error);
        patchBuild(name, { status: "error", error: message });
        errors.push(t("app.parse.error", { name, error: message }));
      }
    };
    const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (queue.length > 0) {
        const job = queue.shift();
        if (!job) break;
        await runJob(job);
      }
    });
    await Promise.all(workers);
    await loadFiles(true);
    if (errors.length) {
      notice.set({
        kind: saved > 0 ? "info" : "error",
        text: `${saved > 0 ? t("app.import.summary", { count: saved }) : ""}${errors.join(t("common.listSeparator"))}`,
      });
    } else if (saved > 0) {
      notice.set({ kind: "info", text: t("app.import.done", { count: saved }) });
    }
  };

  const uploadWaveforms = async () => {
    if (uploading()) return;
    uploading.set(true);
    notice.set(null);
    try {
      if (host.available()) await uploadHostWaveforms();
      else await uploadLegacyWaveforms();
    } catch (error) {
      notice.set({ kind: "error", text: errorText(error) });
    } finally {
      uploading.set(false);
    }
  };

  /** Waveform files dropped from the file manager or another browser window
   * upload into the current folder through the chunked/resumable API. */
  const dropWaveformFiles = (event: {
    uris: string[];
    files: { file: unknown; name: string; size: number; status: string }[];
  }): void => {
    if (uploading()) return;
    const items: PickedFile[] = [];
    for (const item of event.files) {
      if (!item.file || item.status !== "read") continue;
      items.push({
        file: item.file as File,
        name: item.name,
        relativePath: "",
        type: "",
        size: item.size,
        status: "read",
      });
    }
    if (!items.length) {
      if (event.uris.length || event.files.length) {
        notice.set({ kind: "error", text: t("app.drop.unsupported") });
      }
      return;
    }
    uploading.set(true);
    notice.set(null);
    uploadLegacyWaveforms(items)
      .catch((error: unknown) => {
        notice.set({ kind: "error", text: errorText(error) });
      })
      .finally(() => {
        uploading.set(false);
      });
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

  const retryBuild = async (task: BuildTask) => {
    if (uploading()) return;
    const pending = pendingHostUploads.get(task.name);
    if (!pending) {
      removeBuild(task.id);
      return;
    }
    uploading.set(true);
    notice.set(null);
    try {
      patchBuild(task.name, { status: "uploading", progress: 0, error: null });
      const result = await runHostUpload(
        task.name,
        pending.fileId,
        pending.size,
        pending.lastModified,
      );
      if (result.ok) {
        pendingHostUploads.delete(task.name);
        void host.call("waveform.releaseFile", { fileId: pending.fileId }, { timeout: 1000 }).catch(() => {});
        const target = uploadTargetFolder();
        if (target !== DEFAULT_FOLDER_ID) {
          await runCatalog({ op: "assign", name: task.name, folder: target }, false);
        }
        await loadFiles(true);
        notice.set({ kind: "info", text: t("app.import.done", { count: 1 }) });
      } else {
        notice.set({
          kind: "error",
          text: t("app.parse.error", {
            name: task.name,
            error: result.error ?? t("app.error.parseFailed"),
          }),
        });
      }
    } catch (error) {
      notice.set({ kind: "error", text: errorText(error) });
    } finally {
      uploading.set(false);
    }
  };

  const dismissBuild = (task: BuildTask) => {
    const pending = pendingHostUploads.get(task.name);
    if (pending) {
      pendingHostUploads.delete(task.name);
      if (host.available()) {
        void host.call("waveform.releaseFile", { fileId: pending.fileId }, { timeout: 1000 }).catch(() => {});
      }
    }
    removeBuild(task.id);
  };

  const renameWaveFile = async (file: WaveformFile, nextNameRaw: string) => {
    let raw = nextNameRaw.trim();
    if (!raw) {
      notice.set({ kind: "error", text: t("app.file.nameRequired") });
      return;
    }
    const nextName = raw.toLowerCase().endsWith(".csv") ? raw : `${raw}.csv`;
    if (nextName === "." || nextName === ".." || /[\\/]/.test(nextName)) {
      notice.set({ kind: "error", text: t("app.file.nameInvalid") });
      return;
    }
    if (nextName === file.name) return;
    try {
      await renameWebFile(API_BASE, file.name, nextName);
      const current = fileMeta();
      if (current[file.name]) {
        const next = { ...current };
        next[nextName] = next[file.name];
        delete next[file.name];
        await persistFileMeta(next);
      }
      try {
        for (const prefix of ["waveform-markup:", guideStorageKey("")]) {
          const oldKey = prefix + file.name;
          const raw = await loadEdit(oldKey);
          if (raw !== null) {
            const saved = await saveEdit(prefix + nextName, null, raw, nextName);
            if (saved.applied) await saveEdit(oldKey, raw, null, file.name);
          }
        }
      } catch {
        // Local edits are migrated independently of the server rename.
      }
      await loadFiles(true);
      notice.set({ kind: "info", text: t("app.file.renamed", { name: nextName }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.renameFailed", { error: errorText(error) }) });
    }
  };

  const deleteWaveFiles = (names: string[]) => deleteCaptures(names, {
    remove: (name) => deleteWebFile(API_BASE, name),
    editPaths: (name) => [name],
    metadata: fileMeta,
    persist: persistFileMeta,
    refresh: () => loadFiles(true),
    notify: (value) => notice.set(value),
  });

  const saveFileMeta = async (file: WaveformFile, nextMeta: WaveFileMeta) => {
    const next = { ...fileMeta() };
    const remark = nextMeta.remark.trim().slice(0, 300);
    const tags = nextMeta.tags.slice(0, 20);
    if (!remark && tags.length === 0) delete next[file.name];
    else next[file.name] = { remark, tags };
    if (await persistFileMeta(next)) {
      notice.set({ kind: "info", text: t("app.meta.saved", { name: file.name }) });
    }
  };

  const openFile = (file: WaveformFile) => {
    selectedName.set(file.name);
    screen.set("viewer");
    syncShareUrl(file.name, "push");
  };

  const backHome = () => {
    screen.set("home");
    selectedName.set(null);
    syncShareUrl(null, "push");
    void loadFiles();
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
      const saved = await host.call<boolean>("waveform.downloadArchive", {
        names, name,
      }, { timeout: 0 });
      if (saved) notice.set({ kind: "info", text: t("library.zipWeb", { count: names.length }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.batch.failed", { error: errorText(error) }) });
    }
  };

  const batchExport = async () => {
    if (batchExporting()) return;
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
      const report = await buildBatchReport(list.map((file) => ({ name: file.name, path: file.path })));
      if (!report.files) {
        notice.set({
          kind: "error",
          text: t("app.batch.failed", { error: report.failed[0]?.error ?? t("app.error.parseFailed") }),
        });
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      await saveExportFile("", `waveform-batch-${stamp}.json`, report.json, "application/json");
      await saveExportFile("", `waveform-batch-${stamp}.csv`, report.csv, "text/csv");
      notice.set({
        kind: "info",
        text:
          report.failed.length > 0
            ? t("app.batch.doneFailedWeb", { count: report.files, failed: report.failed.length })
            : t("app.batch.doneWeb", { count: report.files }),
      });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.batch.failed", { error: errorText(error) }) });
    } finally {
      batchExporting.set(false);
    }
  };

  return (
    <View style={{ flex: 1, height: "100%" }} class="bg-background">
      <Head
        title={selectedName() ? `${selectedName()} · Waveform Viewer Web` : "Waveform Viewer Web"}
        lang="zh-CN"
      />
      <If
        when={screen() === "viewer" && selectedName() !== null}
        else={
          <If
            when={screen() === "sop"}
            else={
          <View style={{ flex: 1 }} onFileDrop={dropWaveformFiles}>
          <WaveLibrary
            hideStorage
            storageDir="server"
            files={files()
              .filter(
                (file) => !builds().some((build) => build.name === file.name && build.status !== "error"),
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
            onRefresh={() => { void loadMetadata(); void loadFiles(); }}
            onBatchExport={batchExport}
            onExportFiles={exportArchive}
            onMoveSelected={moveSelected}
            onChangeStorage={() => {}}
            onOpen={openFile}
            onRename={(file, nextName) => void renameWaveFile(file, nextName)}
            onDeleteFiles={deleteWaveFiles}
            onSaveMeta={saveFileMeta}
            onRetryBuild={(task) => void retryBuild(task)}
            onDismissBuild={(task) => dismissBuild(task)}
            onOpenSop={() => screen.set("sop")}
            desktopDownloadUrl={desktopDownloadUrl()}
            onDropFiles={dropWaveformFiles}
          />
          </View>
            }
          >
            <SopPage onBack={() => screen.set("home")} />
          </If>
        }
      >
        <WaveformViewer
          path={selectedName() ?? ""}
          onBack={backHome}
          files={files().map((file) => ({ name: file.name, path: file.name }))}
        />
      </If>
      <EditConflicts />
    </View>
  );
}

mount(AppWeb);
