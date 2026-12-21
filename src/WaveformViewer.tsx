import { colorScheme, computed, createMotion, effect, LayoutAnimation, motions, signal, Storage, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import type { MenuItem } from "nsh/desktop";
import { t } from "nsh/i18n";
import { AnnotationEditor } from "./AnnotationEditor";
import { ThemeToggle } from "./appearance";
import { ScopeChart } from "./ScopeChart";
import { ContextMenuHost, openContextMenu } from "./ui/ContextMenu";
import { LanguageToggle, defaultChannelName, localizeChannelName } from "./i18n";
import { Hint, Icon } from "./ui/Icon";
import {
  MATH_CHANNELS,
  applyMathSlot,
  applyReference,
  channelColor,
  channelIds,
  channelLabel,
  emptyMeasureState,
  ensureLoaded,
  loadError,
  mathChannelIndex,
  meta,
  refChannelIndex,
  referenceState,
  refreshVirtualRanges,
  totalChannelCount,
  type AnnotationAnchor,
  type AnnotationDrawTool,
  type AnnotationShapeDraft,
  type AnnotationState,
  type MathConfig,
  type MeasureState,
  type ReferenceState,
  type WaveAnnotation,
} from "./scopeData";
import {
  ANNOTATION_COLORS,
  annotationStorageKey,
  emptyAnnotationState,
  parseAnnotationState,
  serializeAnnotationState,
} from "./scope/annotations";
import {
  AUTO_RANGE_KEY,
  CHANNEL_NAMES_KEY,
  LANE_TRANSITION,
  SMOOTH_KEY,
  iconButtonStyle,
  iconSegmentButtonStyle,
  segmentedStyle,
} from "./viewer/config";
import {
  type AnnotationDraft,
  createPointDraft,
  createShapeDraft,
  draftFromAnnotation,
  validateAnnotationDraft,
} from "./viewer/annotationDraft";
import {
  activeWeightSum,
  countMergeGroups,
  mergeAllGroups,
  mergeChannelPair,
  mergeSelectedGroups,
  separateAllGroups,
  splitChannelGroup,
  toggleChannelVisibility,
  toggleMergeSelection as toggleMergeSelectionState,
} from "./viewer/model";

export function WaveformViewer(props: {
  path: string;
  onBack: () => void;
  files?: { name: string; path: string }[];
}) {
  const channelInk = (index: number) => channelColor(index, colorScheme() === "dark");
  const channelCount = computed(() => meta()?.channels ?? 0);
  const groups = signal<number[][]>([]);
  const heights = signal<number[]>([]);
  const fitUnits = signal<number>(0);
  const view = signal<[number, number] | null>(null);
  const measurement = signal<MeasureState>(emptyMeasureState());
  const annotations = signal<AnnotationState>(emptyAnnotationState());
  const annotationsOpen = signal(false);
  const annotationDraft = signal<AnnotationDraft | null>(null);
  const annotationError = signal<string | null>(null);
  const annotationTool = signal<AnnotationDrawTool | null>(null);
  let annotationLoadSeq = 0;
  let annotationTouched = false;
  const visibleChannels = signal<boolean[]>([]);
  const mergeMode = signal(false);
  const mergeSelection = signal<number[]>([]);
  const channelNames = signal<string[]>([]);
  const savedChannelNames = signal<string[] | null>(null);
  const displayChannelNames = computed(() => {
    const count = channelCount();
    return channelNames().map((name, index) => localizeChannelName(name, index, count));
  });
  const editingChannel = signal<number | null>(null);
  const draftName = signal("");
  const nameBeforeEdit = signal("");
  const autoRange = signal(false);
  const smooth = signal(false);
  const boxZoom = signal(false);
  const statsOpen = signal(false);
  const spectrumOpen = signal(false);
  const reportOpen = signal(false);
  const triggerOpen = signal(false);
  const histogramOpen = signal(false);
  const mathPanelOpen = signal(false);
  const mathSlots = signal<MathConfig[]>([
    { enabled: false, op: 0, a: 0, b: 1 },
    { enabled: false, op: 0, a: 0, b: 1 },
  ]);
  const activeMathSlot = signal(0);
  const mergeMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });
  const renameMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });
  const annotationMotion = createMotion({ initial: { opacity: 0, translateY: -8 } });

  void ensureLoaded(props.path);

  effect(() => {
    const key = annotationStorageKey(props.path);
    const seq = ++annotationLoadSeq;
    void Storage.getItem(key)
      .then((raw) => {
        if (seq !== annotationLoadSeq || annotationTouched) return;
        annotations.set(parseAnnotationState(raw));
      })
      .catch(() => {});
  });

  effect(() => {
    void Storage.getItem(AUTO_RANGE_KEY)
      .then((raw) => {
        if (raw === "1") autoRange.set(true);
        else if (raw === "0") autoRange.set(false);
      })
      .catch(() => {});
  });

  effect(() => {
    void Storage.getItem(SMOOTH_KEY)
      .then((raw) => {
        if (raw === "1") smooth.set(true);
        else if (raw === "0") smooth.set(false);
      })
      .catch(() => {});
  });

  effect(() => {
    void Storage.getItem(CHANNEL_NAMES_KEY)
      .then((raw) => {
        if (!raw) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (!Array.isArray(parsed)) return;
        const names = parsed.map((value) => (typeof value === "string" ? value : ""));
        savedChannelNames.set(names);
      })
      .catch(() => {});
  });

  const virtualActive = (index: number): boolean => {
    const count = channelCount();
    if (!(count > 0)) return false;
    if (index >= count && index < count + MATH_CHANNELS) {
      return mathSlots()[index - count]?.enabled === true;
    }
    if (index === refChannelIndex(count)) return referenceState().enabled;
    return false;
  };
  const legendChannelIds = computed(() => {
    const count = channelCount();
    if (!(count > 0)) return [];
    return channelIds(count).filter((index) => index < count || virtualActive(index));
  });
  const allSeparate = computed(() => groups().every((group) => group.length <= 1));
  const allMerged = computed(() => groups().length <= 1);
  const mergeGroupCount = computed(() => countMergeGroups(groups(), mergeSelection()));

  const applyLayout = (next: { groups: number[][]; heights: number[] }) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    groups.set(next.groups);
    heights.set(next.heights);
    fitUnits.set(activeWeightSum(next.groups, next.heights, visibleChannels()));
  };

  const toggleChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    const flags = toggleChannelVisibility(visibleChannels(), index);
    visibleChannels.set(flags);
    fitUnits.set(activeWeightSum(groups(), heights(), flags));
  };

  const mergeChannels = (a: number, b: number) => {
    const next = mergeChannelPair(groups(), heights(), a, b);
    if (next) applyLayout(next);
  };

  const splitChannel = (channel: number) => {
    const next = splitChannelGroup(groups(), heights(), channel);
    if (next) applyLayout(next);
  };

  const separateAll = () => {
    const next = separateAllGroups(groups(), heights());
    if (next.groups.length) applyLayout(next);
  };

  const mergeAll = () => {
    const next = mergeAllGroups(groups(), heights());
    if (next) applyLayout(next);
  };

  const persistChannelNames = (names: string[]) => {
    void Storage.setItem(CHANNEL_NAMES_KEY, JSON.stringify(names)).catch(() => {});
  };

  const setChannelName = (index: number, name: string) => {
    const count = channelCount();
    if ((displayChannelNames()[index] ?? defaultChannelName(index, count)) === name) return;
    const next = channelNames().slice();
    next[index] = name;
    channelNames.set(next);
    persistChannelNames(next);
  };

  const startRenameChannel = (index: number) => {
    const current = displayChannelNames()[index] ?? defaultChannelName(index, channelCount());
    renameMotion.reset();
    editingChannel.set(index);
    draftName.set(current);
    nameBeforeEdit.set(current);
    void renameMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const changeChannelName = (value: string) => {
    draftName.set(value);
    const index = editingChannel();
    if (index === null) return;
    const name = value.trim();
    if (name) setChannelName(index, name);
  };

  const commitRenameChannel = () => {
    const index = editingChannel();
    if (index === null) return;
    setChannelName(index, draftName().trim() || defaultChannelName(index, channelCount()));
    editingChannel.set(null);
  };

  const cancelRenameChannel = () => {
    const index = editingChannel();
    if (index !== null) setChannelName(index, nameBeforeEdit() || defaultChannelName(index, channelCount()));
    editingChannel.set(null);
  };

  const enabledVirtualChannels = (
    slots: MathConfig[] = mathSlots(),
    ref: ReferenceState = referenceState(),
  ): number[] => {
    const channels: number[] = [];
    const count = channelCount();
    slots.forEach((slot, index) => {
      if (slot.enabled) channels.push(mathChannelIndex(count, index));
    });
    if (ref.enabled && ref.path) channels.push(refChannelIndex(count));
    return channels;
  };

  const refreshVirtual = (
    slots: MathConfig[] = mathSlots(),
    ref: ReferenceState = referenceState(),
  ) => {
    void refreshVirtualRanges(enabledVirtualChannels(slots, ref));
  };

  const setVirtualLane = (channel: number, active: boolean) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    const currentGroups = groups();
    const currentHeights = heights();
    const nextGroups: number[][] = [];
    const nextHeights: number[] = [];
    for (let i = 0; i < currentGroups.length; i++) {
      const filtered = active
        ? currentGroups[i].slice()
        : currentGroups[i].filter((member) => member !== channel);
      if (filtered.length) {
        nextGroups.push(filtered);
        nextHeights.push(currentHeights[i] ?? 1);
      }
    }
    if (active && !nextGroups.some((group) => group.includes(channel))) {
      nextGroups.push([channel]);
      nextHeights.push(1);
    }
    const flags = visibleChannels().map((on, index) => (index === channel ? active : on));
    groups.set(nextGroups);
    heights.set(nextHeights);
    visibleChannels.set(flags);
    fitUnits.set(activeWeightSum(nextGroups, nextHeights, flags));
  };

  const updateMathSlot = (slot: number, patch: Partial<MathConfig>) => {
    const current = mathSlots();
    const previous = current[slot] ?? { enabled: false, op: 0, a: 0, b: 1 };
    const nextConfig: MathConfig = { ...previous, ...patch };
    const next = current.map((config, index) => (index === slot ? nextConfig : config));
    mathSlots.set(next);
    const channel = mathChannelIndex(channelCount(), slot);
    if (nextConfig.enabled !== previous.enabled) {
      setVirtualLane(channel, nextConfig.enabled);
    }
    applyMathSlot(slot, nextConfig);
    refreshVirtual(next, referenceState());
  };

  const updateReference = (next: ReferenceState) => {
    const previous = referenceState();
    referenceState.set(next);
    applyReference(next);
    if (next.enabled !== previous.enabled) {
      setVirtualLane(refChannelIndex(channelCount()), next.enabled);
    }
    refreshVirtual(mathSlots(), next);
  };

  const referenceFiles = computed(() => {
    const list = props.files ?? [];
    const seen = new Set<string>();
    const out: { name: string; path: string }[] = [];
    for (const file of list) {
      if (!file.path || seen.has(file.path)) continue;
      seen.add(file.path);
      out.push({ name: file.name, path: file.path });
    }
    const normalized = props.path.toLowerCase().endsWith(".wfm") ? props.path : `${props.path}.wfm`;
    const currentPath = seen.has(props.path) ? props.path : normalized;
    if (currentPath && !seen.has(currentPath)) {
      const parts = currentPath.split(/[\\/]/);
      out.unshift({ name: parts[parts.length - 1] || currentPath, path: currentPath });
    }
    return out;
  });

  let syncedChannelCount = -1;
  let syncedChannelsKey = "";
  effect(() => {
    const count = channelCount();
    if (!(count > 0)) return;
    const saved = savedChannelNames();
    const key = `${count}:${saved ? saved.join("\u0000") : ""}`;
    if (key === syncedChannelsKey) return;
    const countChanged = count !== syncedChannelCount;
    syncedChannelsKey = key;
    const total = totalChannelCount(count);
    const names = Array.from({ length: total }, (_, index) => {
      const persisted = saved?.[index];
      return typeof persisted === "string" && persisted.trim()
        ? persisted
        : defaultChannelName(index, count);
    });
    channelNames.set(names);
    if (!countChanged) return;
    syncedChannelCount = count;
    const nextGroups = Array.from({ length: count }, (_, index) => [index]);
    const nextHeights = Array.from({ length: count }, () => 1);
    const ref = referenceState();
    const refActive = ref.enabled && Boolean(ref.path);
    const refIndex = refChannelIndex(count);
    if (refActive) {
      nextGroups.push([refIndex]);
      nextHeights.push(1);
    }
    const flags = Array.from(
      { length: total },
      (_, index) => index < count || (refActive && index === refIndex),
    );
    groups.set(nextGroups);
    heights.set(nextHeights);
    visibleChannels.set(flags);
    fitUnits.set(activeWeightSum(nextGroups, nextHeights, flags));
    mathSlots.update((slots) =>
      slots.map((slot) => ({
        ...slot,
        a: Math.min(slot.a, count - 1),
        b: Math.min(slot.b, count - 1),
      })),
    );
  });

  const toggleAutoRange = () => {
    const next = !autoRange();
    autoRange.set(next);
    void Storage.setItem(AUTO_RANGE_KEY, next ? "1" : "0").catch(() => {});
  };

  const toggleSmooth = () => {
    const next = !smooth();
    smooth.set(next);
    void Storage.setItem(SMOOTH_KEY, next ? "1" : "0").catch(() => {});
  };

  const toggleMergeMode = () => {
    if (mergeMode()) {
      cancelMerge();
      return;
    }
    mergeMotion.reset();
    mergeMode.set(true);
    mergeSelection.set([]);
    void mergeMotion.play({ ...motions.fadeInDown, duration: 180 });
  };

  const cancelMerge = () => {
    mergeMode.set(false);
    mergeSelection.set([]);
  };

  const commitAnnotations = (next: AnnotationState) => {
    annotationTouched = true;
    annotations.set(next);
    void Storage.setItem(annotationStorageKey(props.path), serializeAnnotationState(next)).catch(() => {});
  };

  const updateAnnotationDraft = (patch: Partial<AnnotationDraft>) => {
    annotationError.set(null);
    annotationDraft.update((draft) => (draft ? { ...draft, ...patch } : draft));
  };

  const nextAnnotationColor = () =>
    ANNOTATION_COLORS[annotations().items.length % ANNOTATION_COLORS.length] ?? ANNOTATION_COLORS[0];

  const beginAnnotationDraft = (draft: AnnotationDraft) => {
    annotationError.set(null);
    annotationTool.set(null);
    annotationMotion.reset();
    annotationDraft.set(draft);
    void annotationMotion.play({ ...motions.fadeInUp, duration: 180 });
  };

  const openAnnotationEditor = (
    time: number,
    endTime: number | null = null,
    labelFy: number | null = null,
    labelAnchor: AnnotationAnchor | null = null,
  ) => {
    beginAnnotationDraft(createPointDraft(time, endTime, labelFy, labelAnchor, nextAnnotationColor()));
  };

  const openShapeAnnotationEditor = (draft: AnnotationShapeDraft) => {
    beginAnnotationDraft(createShapeDraft(draft, nextAnnotationColor()));
  };

  const editAnnotation = (id: number) => {
    const item = annotations().items.find((annotation) => annotation.id === id);
    if (!item) return;
    beginAnnotationDraft(draftFromAnnotation(item));
  };

  const deleteAnnotation = (id: number) => {
    const state = annotations();
    commitAnnotations({
      items: state.items.filter((annotation) => annotation.id !== id),
      nextId: state.nextId,
    });
    if (annotationDraft()?.id === id) {
      annotationDraft.set(null);
      annotationError.set(null);
    }
  };

  const clearAnnotations = () => {
    commitAnnotations(emptyAnnotationState());
    annotationDraft.set(null);
    annotationError.set(null);
  };

  const saveAnnotationDraft = () => {
    const draft = annotationDraft();
    if (!draft) return;
    const result = validateAnnotationDraft(draft, meta()?.span ?? null);
    if (!result.ok) {
      annotationError.set(t(result.error));
      return;
    }
    const data = result.data;
    const state = annotations();
    if (draft.id !== null) {
      commitAnnotations({
        items: state.items.map((annotation) =>
          annotation.id === draft.id ? { ...annotation, ...data } : annotation,
        ),
        nextId: state.nextId,
      });
    } else {
      const item: WaveAnnotation = { id: state.nextId, ...data };
      commitAnnotations({ items: [...state.items, item], nextId: state.nextId + 1 });
    }
    annotationDraft.set(null);
    annotationError.set(null);
  };

  const toggleMergeChannel = (index: number) => {
    LayoutAnimation.configureNext(LANE_TRANSITION);
    mergeSelection.update((selection) => toggleMergeSelectionState(groups(), selection, index));
  };

  const mergeSelected = () => {
    const next = mergeSelectedGroups(groups(), heights(), mergeSelection());
    if (!next) return;
    applyLayout(next);
    cancelMerge();
  };

  const openChannelMenu = (index: number, at: { x: number; y: number }) => {
    const current = groups();
    const group = current.find((g) => g.includes(index)) ?? [];
    const items: MenuItem[] = [];
    const count = channelCount();
    for (const j of channelIds(count)) {
      if (j === index || group.includes(j)) continue;
      if (j >= count && !virtualActive(j)) continue;
      items.push({
        label: t("viewer.mergeWith", { channel: channelLabel(j, count) }),
        onSelect: () => mergeChannels(index, j),
      });
    }
    if (group.length > 1) {
      if (items.length) items.push({ type: "separator" });
      items.push({ label: t("viewer.unmerge"), onSelect: () => splitChannel(index) });
    }
    if (items.length) openContextMenu(items, at);
  };

  return (
    <View style={{ flex: 1 }} class="bg-background">
      <View style={{ flex: 1, flexDirection: "column", padding: 16, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
            <View
              role="button"
              testID="back-home"
              accessibilityLabel={t("viewer.back")}
              tooltip={<Hint label={t("viewer.back")} />}
              onPress={props.onBack}
              style={{
                ...iconButtonStyle,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.18)",
                backgroundColor: "rgba(127,127,127,0.07)",
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="back" size={16} />
            </View>
            <View style={{ width: 4, height: 22, borderRadius: 2, backgroundColor: "#3b82f6" }} />
            <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
              {t("viewer.title")}
            </Text>
            <Text
              testID="viewer-file-name"
              class="text-muted-foreground"
              style={{
                fontSize: 13,
                fontWeight: "500",
                marginLeft: 2,
                maxWidth: 280,
                overflow: "hidden",
              }}
            >
              {(props.path.split(/[\\/]/).pop() ?? props.path).replace(/\.wfm$/i, "")}
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <View style={{ ...segmentedStyle }}>
              <View
                role="button"
                testID="mode-separate"
                accessibilityLabel={t("viewer.separateLabel")}
                accessibilityState={{ selected: allSeparate() }}
                tooltip={<Hint label={t("viewer.separate")} />}
                onPress={separateAll}
                style={{
                  ...iconSegmentButtonStyle,
                  cursor: "pointer",
                  transitionProperty: "all",
                  transitionDuration: 140,
                  transitionTimingFunction: "ease-out",
                  backgroundColor: allSeparate() ? "#3b82f6" : "transparent",
                }}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
              >
                <Icon name="separate" size={15} color={allSeparate() ? "inverse" : "foreground"} />
              </View>
              <View
                role="button"
                testID="mode-merged"
                accessibilityLabel={t("viewer.mergeAllLabel")}
                accessibilityState={{ selected: allMerged() }}
                tooltip={<Hint label={t("viewer.mergeAll")} />}
                onPress={mergeAll}
                style={{
                  ...iconSegmentButtonStyle,
                  cursor: "pointer",
                  transitionProperty: "all",
                  transitionDuration: 140,
                  transitionTimingFunction: "ease-out",
                  backgroundColor: allMerged() ? "#3b82f6" : "transparent",
                }}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
              >
                <Icon name="merge" size={15} color={allMerged() ? "inverse" : "foreground"} />
              </View>
            </View>

            <View
              role="button"
              testID="auto-range"
              accessibilityLabel={autoRange() ? t("viewer.autoRangeOff") : t("viewer.autoRangeOn")}
              accessibilityState={{ selected: autoRange() }}
              tooltip={<Hint label={autoRange() ? t("viewer.autoRangeOff") : t("viewer.autoRangeOn")} />}
              onPress={toggleAutoRange}
              style={{
                ...iconButtonStyle,
                borderWidth: 1,
                borderColor: autoRange() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: autoRange() ? "#3b82f6" : "rgba(127,127,127,0.08)",
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{
                backgroundColor: autoRange() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="auto" size={15} color={autoRange() ? "inverse" : "foreground"} />
            </View>

            <View
              role="button"
              testID="smooth-toggle"
              accessibilityLabel={smooth() ? t("viewer.smoothOff") : t("viewer.smoothOn")}
              accessibilityState={{ selected: smooth() }}
              tooltip={<Hint label={smooth() ? t("viewer.smoothOff") : t("viewer.smoothOn")} />}
              onPress={toggleSmooth}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: smooth() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: smooth() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: smooth() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="smooth" size={15} color={smooth() ? "inverse" : "foreground"} />
            </View>

            <View
              role="button"
              testID="box-zoom"
              accessibilityLabel={boxZoom() ? t("viewer.boxZoomExit") : t("viewer.boxZoomStart")}
              accessibilityState={{ selected: boxZoom() }}
              tooltip={<Hint label={boxZoom() ? t("viewer.boxZoomExit") : t("viewer.boxZoomStart")} />}
              onPress={() => boxZoom.set(!boxZoom())}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: boxZoom() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: boxZoom() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: boxZoom() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="box" size={15} color={boxZoom() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="stats-toggle"
              accessibilityLabel={statsOpen() ? t("viewer.hideStats") : t("viewer.showStats")}
              accessibilityState={{ selected: statsOpen() }}
              tooltip={<Hint label={statsOpen() ? t("viewer.hideStats") : t("viewer.autoMeasure")} />}
              onPress={() => {
                const next = !statsOpen();
                statsOpen.set(next);
                if (next) {
                  spectrumOpen.set(false);
                  reportOpen.set(false);
                  triggerOpen.set(false);
                  histogramOpen.set(false);
                  mathPanelOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: statsOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: statsOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: statsOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="measure" size={15} color={statsOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="spectrum-toggle"
              accessibilityLabel={spectrumOpen() ? t("viewer.hideSpectrum") : t("viewer.showSpectrum")}
              accessibilityState={{ selected: spectrumOpen() }}
              tooltip={<Hint label={spectrumOpen() ? t("viewer.hideSpectrum") : t("viewer.showSpectrum")} />}
              onPress={() => {
                const next = !spectrumOpen();
                spectrumOpen.set(next);
                if (next) {
                  statsOpen.set(false);
                  reportOpen.set(false);
                  triggerOpen.set(false);
                  histogramOpen.set(false);
                  mathPanelOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: spectrumOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: spectrumOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: spectrumOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="spectrum" size={15} color={spectrumOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="report-toggle"
              accessibilityLabel={reportOpen() ? t("viewer.hideReport") : t("viewer.showReport")}
              accessibilityState={{ selected: reportOpen() }}
              tooltip={<Hint label={reportOpen() ? t("viewer.hideReport") : t("viewer.showReport")} />}
              onPress={() => {
                const next = !reportOpen();
                reportOpen.set(next);
                if (next) {
                  statsOpen.set(false);
                  spectrumOpen.set(false);
                  triggerOpen.set(false);
                  histogramOpen.set(false);
                  mathPanelOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: reportOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: reportOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: reportOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="report" size={15} color={reportOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="trigger-toggle"
              accessibilityLabel={triggerOpen() ? t("viewer.hideTrigger") : t("viewer.showTrigger")}
              accessibilityState={{ selected: triggerOpen() }}
              tooltip={<Hint label={triggerOpen() ? t("viewer.hideTrigger") : t("viewer.showTrigger")} />}
              onPress={() => {
                const next = !triggerOpen();
                triggerOpen.set(next);
                if (next) {
                  statsOpen.set(false);
                  spectrumOpen.set(false);
                  reportOpen.set(false);
                  histogramOpen.set(false);
                  mathPanelOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: triggerOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: triggerOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: triggerOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="trigger" size={15} color={triggerOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="histogram-toggle"
              accessibilityLabel={histogramOpen() ? t("viewer.hideHistogram") : t("viewer.showHistogram")}
              accessibilityState={{ selected: histogramOpen() }}
              tooltip={<Hint label={histogramOpen() ? t("viewer.hideHistogram") : t("viewer.showHistogram")} />}
              onPress={() => {
                const next = !histogramOpen();
                histogramOpen.set(next);
                if (next) {
                  statsOpen.set(false);
                  spectrumOpen.set(false);
                  reportOpen.set(false);
                  triggerOpen.set(false);
                  mathPanelOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: histogramOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: histogramOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: histogramOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="histogram" size={15} color={histogramOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="math-toggle"
              accessibilityLabel={mathPanelOpen() ? t("viewer.hideMath") : t("viewer.showMath")}
              accessibilityState={{ selected: mathPanelOpen() }}
              tooltip={<Hint label={mathPanelOpen() ? t("viewer.hideMath") : t("viewer.showMath")} />}
              onPress={() => {
                const next = !mathPanelOpen();
                mathPanelOpen.set(next);
                if (next) {
                  statsOpen.set(false);
                  spectrumOpen.set(false);
                  reportOpen.set(false);
                  triggerOpen.set(false);
                  histogramOpen.set(false);
                  annotationsOpen.set(false);
                  annotationTool.set(null);
                }
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: mathPanelOpen() ? "#3b82f6" : "rgba(127,127,127,0.18)",
                backgroundColor: mathPanelOpen() ? "#3b82f6" : "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{
                backgroundColor: mathPanelOpen() ? "rgba(59,130,246,0.9)" : "rgba(127,127,127,0.16)",
              }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="math" size={15} color={mathPanelOpen() ? "inverse" : "foreground"} />
            </View>
            <View
              role="button"
              testID="view-reset"
              accessibilityLabel={t("viewer.resetView")}
              tooltip={<Hint label={t("viewer.resetView")} />}
              onPress={() => {
                view.set(null);
                measurement.set(emptyMeasureState());
                boxZoom.set(false);
                annotationTool.set(null);
              }}
              style={{
                ...iconButtonStyle,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.18)",
                backgroundColor: "rgba(127,127,127,0.08)",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.16)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="reset" size={15} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <LanguageToggle />
              <ThemeToggle />
            </View>
          </View>
        </View>

        <View
          testID="channel-legend"
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "rgba(127,127,127,0.14)",
            backgroundColor: "rgba(127,127,127,0.035)",
          }}
        >
          <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600", marginRight: 1 }}>
            {t("viewer.channels")}
          </Text>
          <Each of={legendChannelIds()}>
            {(index) => {
              const idx = index();
              const ch = { label: channelLabel(idx, channelCount()) };
              const selectedForMerge = () => mergeMode() && mergeSelection().includes(idx);
              return (
                <View
                  testID={`channel-legend-item-${idx}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 1 }}
                >
                  <View
                    role="button"
                    testID={`channel-toggle-${idx}`}
                    accessibilityLabel={
                      mergeMode()
                        ? `${ch.label} ${mergeSelection().includes(idx) ? t("viewer.deselectMerge") : t("viewer.selectMerge")}`
                        : `${ch.label} ${visibleChannels()[idx] ? t("viewer.hide") : t("viewer.show")}`
                    }
                    accessibilityState={{
                      selected: mergeMode() ? mergeSelection().includes(idx) : visibleChannels()[idx],
                    }}
                    onPress={() => {
                      if (mergeMode()) toggleMergeChannel(idx);
                      else toggleChannel(idx);
                    }}
                    onContextMenu={(e) => openChannelMenu(idx, e.pagePosition)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 4,
                      paddingBottom: 4,
                      borderRadius: 6,
                      borderWidth: 1,
                      cursor: "pointer",
                      transitionProperty: "all",
                      transitionDuration: 150,
                      transitionTimingFunction: "ease-out",
                      borderColor: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.45)",
                      backgroundColor: selectedForMerge()
                        ? "rgba(59,130,246,0.18)"
                        : visibleChannels()[idx]
                          ? "rgba(127,127,127,0.12)"
                          : "rgba(127,127,127,0.06)",
                      opacity: 1,
                    }}
                    hoverStyle={{ transform: "scale(1.03)" }}
                    activeStyle={{ transform: "scale(0.97)" }}
                  >
                    <View
                      style={{
                        width: 9,
                        height: 9,
                        borderRadius: 5,
                        backgroundColor: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.55)",
                      }}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: visibleChannels()[idx] ? channelInk(idx) : "rgba(127,127,127,0.85)",
                      }}
                    >
                      {ch.label}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`channel-name-${idx}`}
                    accessibilityLabel={t("viewer.rename", { name: displayChannelNames()[idx] ?? defaultChannelName(idx, channelCount()) })}
                    onPress={() => startRenameChannel(idx)}
                    style={{
                      paddingLeft: 7,
                      paddingRight: 8,
                      paddingTop: 5,
                      paddingBottom: 5,
                      borderRadius: 7,
                      cursor: "pointer",
                      transitionProperty: "all",
                      transitionDuration: 140,
                      transitionTimingFunction: "ease-out",
                      backgroundColor: editingChannel() === idx ? "rgba(59,130,246,0.16)" : "transparent",
                    }}
                    hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                    activeStyle={{ backgroundColor: "rgba(127,127,127,0.2)" }}
                  >
                    <Text
                      class="text-foreground"
                      style={{
                        fontSize: 12,
                        fontWeight: "500",
                        color: token("foreground"),
                        opacity: visibleChannels()[idx] ? 0.82 : 0.42,
                      }}
                    >
                      {displayChannelNames()[idx] ?? defaultChannelName(idx, channelCount())}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>
          <View
            role="button"
            testID="channel-merge"
            accessibilityLabel={mergeMode() ? t("viewer.mergeExit") : t("viewer.mergeChannels")}
            accessibilityState={{ selected: mergeMode() }}
            tooltip={<Hint label={mergeMode() ? t("viewer.mergeExit") : t("viewer.mergeChannels")} />}
            onPress={toggleMergeMode}
            style={{
              ...iconButtonStyle,
              height: 26,
              borderRadius: 8,
              borderWidth: 1,
              cursor: "pointer",
              transitionProperty: "all",
              transitionDuration: 150,
              transitionTimingFunction: "ease-out",
              borderColor: mergeMode() ? "#3b82f6" : "rgba(127,127,127,0.32)",
              backgroundColor: mergeMode() ? "rgba(59,130,246,0.14)" : "rgba(127,127,127,0.06)",
            }}
            hoverStyle={{ backgroundColor: mergeMode() ? "rgba(59,130,246,0.2)" : "rgba(127,127,127,0.14)" }}
            activeStyle={{ transform: "scale(0.97)" }}
          >
            <Icon name="merge" size={15} color={mergeMode() ? "inverse" : "foreground"} />
          </View>
          <If when={mergeMode()}>
            <View
              style={{
                ...mergeMotion.style,
                flexDirection: "row",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
            <Text testID="merge-hint" class="text-muted-foreground" style={{ fontSize: 11, marginLeft: 2 }}>
              {t("viewer.mergeHint")}
            </Text>
            <If when={mergeSelection().length > 0}>
              <View
                testID="merge-selected"
                style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}
              >
                <Text class="text-muted-foreground" style={{ fontSize: 11, fontWeight: "600" }}>
                  {t("viewer.selectedPrefix")}
                </Text>
                <Each of={mergeSelection()}>
                  {(channel) => {
                    const ci = channel();
                    const selected = { label: channelLabel(ci, channelCount()) };
                    const ink = () => channelInk(ci);
                    return (
                      <View
                        testID={`merge-selected-${ci}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 4,
                          paddingBottom: 4,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: ink(),
                          backgroundColor: "rgba(127,127,127,0.07)",
                        }}
                      >
                        <View
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 4,
                            backgroundColor: ink(),
                          }}
                        />
                        <Text style={{ fontSize: 11, fontWeight: "600", color: ink() }}>
                          {selected.label}
                        </Text>
                        <Text style={{ fontSize: 11, color: "rgba(127,127,127,0.95)" }}>
                          {displayChannelNames()[ci] ?? defaultChannelName(ci, channelCount())}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
            <View
              role="button"
              testID="merge-apply"
              accessibilityLabel={t("viewer.mergeApplyLabel")}
              accessibilityState={{ disabled: mergeGroupCount() < 2 }}
              onPress={mergeSelected}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 5,
                paddingBottom: 5,
                borderRadius: 8,
                cursor: mergeGroupCount() < 2 ? "default" : "pointer",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
                backgroundColor: mergeGroupCount() < 2 ? "rgba(127,127,127,0.16)" : "#3b82f6",
              }}
              hoverStyle={mergeGroupCount() < 2 ? undefined : { opacity: 0.88 }}
              activeStyle={mergeGroupCount() < 2 ? undefined : { transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color: mergeGroupCount() < 2 ? "rgba(127,127,127,0.75)" : "#ffffff",
                }}
              >
                {mergeGroupCount() >= 2
                  ? t("viewer.mergeApplyCount", { count: mergeSelection().length })
                  : t("viewer.mergeApply")}
              </Text>
            </View>
            </View>
          </If>
        </View>

        <If when={editingChannel() !== null}>
          <View
            testID="channel-name-editor"
            style={{
              ...renameMotion.style,
              flexDirection: "row",
              alignItems: "center",
              alignSelf: "flex-start",
              gap: 9,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: "rgba(59,130,246,0.28)",
              backgroundColor: "rgba(59,130,246,0.06)",
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: channelInk(editingChannel() ?? 0),
              }}
            />
            <Text testID="channel-name-editor-label" class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              {t("viewer.renameChannel", { channel: channelLabel(editingChannel() ?? 0, channelCount()) })}
            </Text>
            <Input
              testID="channel-name-input"
              class="text-foreground"
              value={draftName()}
              autoFocus
              selectTextOnFocus
              maxLength={24}
              onChange={(e) => changeChannelName(e.value)}
              onSubmit={() => commitRenameChannel()}
              style={{
                width: 220,
                height: 30,
                paddingLeft: 9,
                paddingRight: 9,
                fontSize: 12,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: "rgba(59,130,246,0.38)",
                backgroundColor: "rgba(127,127,127,0.06)",
              }}
            />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#10b981" }} />
              <Text testID="channel-name-autosave" class="text-muted-foreground" style={{ fontSize: 11 }}>
                {t("viewer.autosaved")}
              </Text>
            </View>
            <View
              role="button"
              testID="channel-name-save"
              accessibilityLabel={t("viewer.finishRename")}
              onPress={commitRenameChannel}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
                borderRadius: 7,
                cursor: "pointer",
                backgroundColor: "#3b82f6",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ opacity: 0.88 }}
              activeStyle={{ transform: "scale(0.97)" }}
            >
              <Text style={{ fontSize: 12, fontWeight: "600", color: "#ffffff" }}>{t("viewer.finish")}</Text>
            </View>
            <View
              role="button"
              testID="channel-name-cancel"
              accessibilityLabel={t("viewer.cancelRename")}
              onPress={cancelRenameChannel}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: "rgba(127,127,127,0.2)",
                cursor: "pointer",
                backgroundColor: "rgba(127,127,127,0.06)",
                transitionProperty: "all",
                transitionDuration: 140,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ transform: "scale(0.97)" }}
            >
              <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>{t("common.cancel")}</Text>
            </View>
          </View>
        </If>

        <AnnotationEditor
          draft={annotationDraft}
          error={annotationError}
          style={annotationMotion.style}
          onChange={updateAnnotationDraft}
          onSave={saveAnnotationDraft}
          onCancel={() => {
            annotationDraft.set(null);
            annotationError.set(null);
          }}
        />

        <If
          when={meta()}
          else={
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
              <Text testID="scope-loading" class="text-muted-foreground" style={{ fontSize: 13 }}>
                {loadError() ? t("viewer.loadFailed", { error: loadError() ?? "" }) : t("viewer.loadingOffline")}
              </Text>
            </View>
          }
        >
          <ScopeChart
            groups={groups}
            heights={heights}
            visibleChannels={visibleChannels}
            fitUnits={fitUnits}
            channelNames={displayChannelNames}
            view={view}
            measurement={measurement}
            annotations={annotations}
            annotationsOpen={annotationsOpen}
            onAddAnnotation={openAnnotationEditor}
            onAddShapeAnnotation={openShapeAnnotationEditor}
            onEditAnnotation={editAnnotation}
            onDeleteAnnotation={deleteAnnotation}
            onClearAnnotations={clearAnnotations}
            autoRange={autoRange}
            smooth={smooth}
            annotationTool={annotationTool}
            boxZoom={boxZoom}
            showStats={statsOpen}
            showSpectrum={spectrumOpen}
            showReport={reportOpen}
            showTrigger={triggerOpen}
            showHistogram={histogramOpen}
            showMath={mathPanelOpen}
            mathSlots={mathSlots}
            activeMathSlot={activeMathSlot}
            reference={referenceState}
            referenceFiles={referenceFiles}
            onStatsOpenChange={(open) => statsOpen.set(open)}
            onSpectrumOpenChange={(open) => spectrumOpen.set(open)}
            onReportOpenChange={(open) => reportOpen.set(open)}
            onTriggerOpenChange={(open) => triggerOpen.set(open)}
            onHistogramOpenChange={(open) => histogramOpen.set(open)}
            onMathOpenChange={(open) => mathPanelOpen.set(open)}
            onActiveMathSlotChange={(slot) => activeMathSlot.set(slot)}
            onMathSlotChange={updateMathSlot}
            onReferenceChange={updateReference}
          />
        </If>
        <ContextMenuHost />
      </View>
    </View>
  );
}
