import { effect, host, mount, Picker, signal, Storage, View } from "nsh";
import { Head } from "nsh/web";
import { t } from "nsh/i18n";
import { WaveLibrary, type BuildTask, type Notice, type WaveFileMeta, type WaveformFile } from "./src/Library";
import { SopPage } from "./src/SopPage";
import { WaveformViewer } from "./src/WaveformViewer";
import { loadAppearance } from "./src/appearance";
import { loadLanguage } from "./src/i18n";
import { annotationStorageKey } from "./src/scope/annotations";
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
  uploadWebFileChunked,
} from "./src/webWaveBackend";

const API_BASE = "/api";
const FILE_META_KEY = "waveform-file-meta";

installWebWaveBackend({ apiBase: API_BASE });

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
  const screen = signal<"home" | "viewer" | "sop">("home");
  const selectedName = signal<string | null>(null);
  const files = signal<WaveformFile[]>([]);
  const filesLoading = signal(false);
  const filesError = signal<string | null>(null);
  const fileMeta = signal<Record<string, WaveFileMeta>>({});
  const builds = signal<BuildTask[]>([]);
  const notice = signal<Notice | null>(null);
  const uploading = signal(false);
  const batchExporting = signal(false);
  const pendingHostUploads = new Map<string, PendingHostUpload>();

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
    void loadFiles();
  });

  const persistFileMeta = (next: Record<string, WaveFileMeta>) => {
    fileMeta.set(next);
    void Storage.setItem(FILE_META_KEY, JSON.stringify(next)).catch(() => {});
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

  const uploadLegacyWaveforms = async () => {
    const picked = await Picker.pickFiles({
      multiple: true,
      limit: 20,
    });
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
        if (ok) saved += 1;
        else {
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
        persistFileMeta(next);
      }
      try {
        const oldKey = annotationStorageKey(file.name);
        const newKey = annotationStorageKey(nextName);
        const savedAnnotations = await Storage.getItem(oldKey);
        if (savedAnnotations) {
          await Storage.setItem(newKey, savedAnnotations);
          await Storage.removeItem(oldKey);
        }
      } catch {
        // Annotation migration is best-effort.
      }
      await loadFiles(true);
      notice.set({ kind: "info", text: t("app.file.renamed", { name: nextName }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.renameFailed", { error: errorText(error) }) });
    }
  };

  const deleteWaveFile = async (file: WaveformFile) => {
    try {
      await deleteWebFile(API_BASE, file.name);
      const current = fileMeta();
      if (current[file.name]) {
        const next = { ...current };
        delete next[file.name];
        persistFileMeta(next);
      }
      await Storage.removeItem(annotationStorageKey(file.name)).catch(() => {});
      await loadFiles(true);
      notice.set({ kind: "info", text: t("app.file.deleted", { name: file.name }) });
    } catch (error) {
      notice.set({ kind: "error", text: t("app.file.deleteFailed", { error: errorText(error) }) });
    }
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

  const openFile = (file: WaveformFile) => {
    selectedName.set(file.name);
    screen.set("viewer");
  };

  const backHome = () => {
    screen.set("home");
    void loadFiles();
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
      <Head title="Waveform Viewer Web" lang="zh-CN" />
      <If
        when={screen() === "viewer" && selectedName() !== null}
        else={
          <If
            when={screen() === "sop"}
            else={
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
            onUpload={() => void uploadWaveforms()}
            onRefresh={() => void loadFiles()}
            onBatchExport={() => void batchExport()}
            onChangeStorage={() => {}}
            onOpen={openFile}
            onRename={(file, nextName) => void renameWaveFile(file, nextName)}
            onDelete={(file) => void deleteWaveFile(file)}
            onSaveMeta={saveFileMeta}
            onRetryBuild={(task) => void retryBuild(task)}
            onDismissBuild={(task) => dismissBuild(task)}
            onOpenSop={() => screen.set("sop")}
          />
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
    </View>
  );
}

mount(AppWeb);
