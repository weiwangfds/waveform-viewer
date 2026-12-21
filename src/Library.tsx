import { createMotion, effect, Image, locale, motions, Scroll, signal, Storage, Text, token, View } from "nsh";
import { Input, Link } from "nsh/base";
import appIcon from "../icon.svg";
import { t } from "nsh/i18n";
import { ThemeToggle } from "./appearance";
import { LanguageToggle } from "./i18n";
import { Hint, Icon } from "./ui/Icon";
import { primaryButton, secondaryButton } from "./ui/styles";

const REPO_URL = "https://github.com/weiwangfds/waveform-viewer";
const STAR_PROMPT_KEY = "star-prompt-dismissed";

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
  const starPromptDismissed = signal(true);
  effect(() => {
    void Storage.getItem(STAR_PROMPT_KEY)
      .then((raw) => {
        starPromptDismissed.set(raw === "1");
      })
      .catch(() => {});
  });
  const dismissStarPrompt = () => {
    starPromptDismissed.set(true);
    void Storage.setItem(STAR_PROMPT_KEY, "1").catch(() => {});
  };
  const showStarPrompt = () => !starPromptDismissed() && props.files.length > 0;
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
              <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
                {t("library.title")}
              </Text>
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
            <Link
              href={REPO_URL}
              accessibilityLabel={t("library.githubLabel")}
              title={t("library.githubLabel")}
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
              <Icon name="star" size={13} />
              <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "700" }}>
                GitHub
              </Text>
            </Link>
            <LanguageToggle />
            <ThemeToggle />
          </View>
        </View>

        <If when={showStarPrompt()}>
          <View
            testID="star-prompt"
            class="bg-card border border-border"
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: 12,
              flexWrap: "wrap",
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
              <Icon name="star" size={17} />
            </View>
            <Text class="text-foreground" style={{ fontSize: 12, flex: 1, minWidth: 200 }}>
              {t("library.starPrompt")}
            </Text>
            <Link
              href={REPO_URL}
              onPress={() => dismissStarPrompt()}
              class="bg-primary"
              style={{
                ...primaryButton,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
              }}
              hoverStyle={{ opacity: 0.9 }}
              activeStyle={{ opacity: 0.8, transform: "scale(0.97)" }}
            >
              <Icon name="star" size={13} color="inverse" />
              <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {t("library.starAction")}
              </Text>
            </Link>
            <View
              role="button"
              accessibilityLabel={t("library.starLater")}
              tooltip={<Hint label={t("library.starLater")} />}
              onPress={dismissStarPrompt}
              class="bg-secondary border border-border"
              style={{ ...smallButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {t("library.starLater")}
              </Text>
            </View>
          </View>
        </If>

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
          class="bg-card border border-border"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            padding: 12,
            borderRadius: 12,
            flexWrap: "wrap",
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
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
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
            flexDirection: "column",
            borderRadius: 12,
            overflow: "hidden",
          }}
        >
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
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <Text class="text-card-foreground" style={{ fontSize: 13, fontWeight: "600" }}>
                {t("library.filesTitle")}
              </Text>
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
                  {props.files.length}
                </Text>
              </View>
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
                <Each of={props.files} key={(file) => file.path}>
                  {(file) => {
                    const item = file();
                    const meta = item.meta;
                    const tags = meta?.tags ?? [];
                    const remark = meta?.remark ?? "";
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
  );
}
