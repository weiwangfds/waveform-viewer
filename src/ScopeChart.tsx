import { Canvas, OffscreenCanvas, computed, effect, keymap, pixelRatio, Scroll, signal, Text, token, View, type Accessor, type GestureResponderEvent, type ScrollRef, type Signal, type ViewRef, type WheelEvent } from "nsh";
import { editRecord } from "./browserEdits";
import { Window, type MenuItem } from "nsh/desktop";
import { isDark, resolveTheme } from "nsh-o11y";
import {
  channelColor,
  channelIds,
  channelLabel,
  clampView,
  computeChannelStats, initialMeasurementSettings, type MeasurementSettings, type MeasurementResult,
  snapGuide,
  formatTimeAdaptive,
  mathRevision,
  meta,
  prefetchView,
  sampleChannel,
  skewForChannel,
  store,
  totalChannelCount,
  zoomRange,
  type MathConfig,
  type ReferenceState,
} from "./scopeData";
import {
  AXIS_HEIGHT,
  LANE_REORDER_MS,
  MIN_CHANNEL_ROW_HEIGHT,
  MIN_LANE_HEIGHT,
  Y_AXIS,
} from "./scope/constants";
import { drawScopeOverlay, drawSharedXAxis, drawWaveLanes } from "./scope/draw";
import {
  buildCursorLabel,
  buildHoverInfo,
  hitsWaveformEnvelope,
} from "./scope/labels";
import { AnnotationBar, AnnotationPanel } from "./AnnotationPanel";
import { createAnnotations } from "./scope/annotationController";
import { drawAnnotations } from "./scope/drawAnnotations";
import { timeBounds } from "./scope/annotations";
import { createSession } from "./scope/session";
import { GuidePanel, type GuidePanelMode } from "./GuidePanel";
import { contains, frameSelection, inFrame, normalizedBox, pinGuides, releaseFrame } from "./scope/guideFrames";
import { guideHit, type GuideRegion } from "./scope/drawGuides";
import {
  linkedMove, linkedPair, togglePairLink, linkLabel, deleteGuideLabel, measurementGates, dimensionText, emptyGuides, guideStorageKey, guideText, nextLabel, operands, parseGuides, removeGuideItem,
  type Dimension, type Guide, type GuideFrame, type GuideState,
} from "./scope/guides";
import {
  buildChannelLanes,
  buildLaneEntries,
  computeLaneRanges,
  computeUnitPx,
  laneAtHeight,
  laneEntriesFor,
  laneWeightsFor,
  measureGutterWidth,
  measureLaneBounds,
  scaleLaneHeights,
  totalLaneHeight,
} from "./scope/model";
import type { BoxRect, HoverInfo, LaneEntry, PlotHit, PlotRange, TriggerMarker } from "./scope/types";
import { t } from "nsh/i18n";
import { AutoMeasurePanel, AUTO_MEASURE_WINDOW_ID } from "./AutoMeasurePanel";
import { SpectrumPanel } from "./SpectrumPanel";
import { ReportPanel } from "./ReportPanel";
import { TriggerPanel } from "./TriggerPanel";
import { HistogramPanel } from "./HistogramPanel";
import { MathPanel, type ReferenceFile } from "./MathPanel";
import { defaultChannelName } from "./i18n";
import { LaneRangeLabel } from "./LaneRangeLabel";
import { openContextMenu } from "./ui/ContextMenu";
import {
  DEFAULT_VOLTAGE_UNIT,
  applyManualBound,
  formatRangeValue,
  formatVoltage,
  laneRangeKey,
  parseRangeValue,
  voltageUnitFor,
  type ManualRange,
  type ManualRanges,
  type VoltageUnit,
} from "./scope/rangeSettings";
import { formatSkew, type ChannelSkews } from "./scope/skew";

const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 };

export interface ScopeChartProps {
  groups: Signal<number[][]>;
  heights: Signal<number[]>;
  visibleChannels: Signal<boolean[]>;
  fitUnits: Signal<number>;
  channelNames: Accessor<string[]>;
  view: Signal<[number, number] | null>;
  path: string;
  autoRange: Signal<boolean>;
  smooth: Signal<boolean>;
  boxZoom: Signal<boolean>;
  pinMode: Signal<boolean>;
  annotate: Signal<boolean>;
  showStats: Accessor<boolean>;
  showSpectrum: Accessor<boolean>;
  showReport: Accessor<boolean>;
  showTrigger: Accessor<boolean>;
  showHistogram: Accessor<boolean>;
  showMath: Accessor<boolean>;
  mathSlots: Accessor<MathConfig[]>;
  activeMathSlot: Accessor<number>;
  reference: Accessor<ReferenceState>;
  referenceFiles: Accessor<ReferenceFile[]>;
  onStatsOpenChange: (open: boolean) => void;
  onSpectrumOpenChange: (open: boolean) => void;
  onReportOpenChange: (open: boolean) => void;
  onTriggerOpenChange: (open: boolean) => void;
  onHistogramOpenChange: (open: boolean) => void;
  onMathOpenChange: (open: boolean) => void;
  onActiveMathSlotChange: (slot: number) => void;
  onMathSlotChange: (slot: number, patch: Partial<MathConfig>) => void;
  onReferenceChange: (next: ReferenceState) => void;
  manualRanges: Accessor<ManualRanges>;
  onManualRangesChange: (next: ManualRanges) => void;
  skews: Accessor<ChannelSkews>;
}

type PlotGesture = "pan" | "box" | "seal" | "xLine" | "yLine" | "xArrow" | "yArrow";

/** Offline oscilloscope: stacked lanes (or merged overlay), labels on the left, one shared time axis, wheel/pinch zoom, drag pan and per-channel hover readout. */
export function ScopeChart(props: ScopeChartProps) {
  const theme = computed(() => resolveTheme(undefined, "system-ui", 11));
  const channelCount = computed(() => meta()?.channels ?? 0);
  const cursorFrac = signal<{ fx: number; fy: number } | null>(null);
  const boxSelection = signal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  let plotWidth = 0;
  let plotHeight = 0;
  let drag:
    | { kind: "pan"; startX: number; range: [number, number]; lastX: number; lastY: number }
    | { kind: "box"; startX: number; startY: number; pin: boolean }
    | { kind: "resize"; frame: GuideFrame; left: boolean; upper: boolean }
    | (PlotHit & { dx: number; dy: number; samplesOnly: boolean })
    | null = null;
  const viewportH = signal(0);
  const plotWidthPx = signal(0);
  const draggingLane = signal<number | null>(null);
  const dropTarget = signal<number | null>(null);
  const draggingResize = signal<number | null>(null);
  const hoveredResize = signal<number | null>(null);
  const plotGesture = signal<PlotGesture | null>(null);
  const hoverHit = signal<PlotHit["kind"] | null>(null);
  const laneAnim = signal<{ progress: number; from: Record<string, { top: number; height: number }> } | null>(null);
  let laneAnimFrame: number | undefined;
  const displayRange = signal<[number, number] | null>(null);
  const triggerMarker = signal<TriggerMarker | null>(null);
  const chartSize = signal({ width: 0, height: 0 });
  const interactive = signal(false);
  let interactiveTimer: number | undefined;
  const markInteractive = () => {
    if (!interactive()) interactive.set(true);
    clearTimeout(interactiveTimer);
    interactiveTimer = setTimeout(() => {
      interactive.set(false);
      interactiveTimer = undefined;
    }, 180);
  };
  let viewAnimFrame: number | undefined;
  let viewAnimTarget: [number, number] | null = null;
  effect(() => () => clearTimeout(interactiveTimer));
  const cancelViewAnimation = () => {
    cancelAnimationFrame(viewAnimFrame);
    viewAnimFrame = undefined;
    viewAnimTarget = null;
    displayRange.set(null);
  };
  effect(() => {
    const view = props.view();
    if (viewAnimTarget && view !== viewAnimTarget) cancelViewAnimation();
  });
  let contentRef: ViewRef | null = null;
  let scrollRef: ScrollRef | null = null;
  let laneDrag: { from: number; containerTop: number; heights: number[] } | null = null;
  let resizeDrag:
    | {
        laneIndex: number;
        fromGroup: number;
        startY: number;
        startWeight: number;
        unit: number;
        minWeight: number;
      }
    | null = null;

  const gutterWidth = computed(() => measureGutterWidth(props.channelNames()));

  const laneEntries = computed<LaneEntry[]>(() =>
    buildLaneEntries(props.groups(), props.visibleChannels(), props.heights()),
  );

  const lanes = computed(() => laneEntriesFor(laneEntries()));

  const laneWeights = computed(() => laneWeightsFor(laneEntries()));

  const unitPx = computed(() => computeUnitPx(viewportH(), props.fitUnits(), laneEntries()));

  const laneHeightsPx = computed(() => scaleLaneHeights(laneWeights(), unitPx()));

  const contentHeight = computed(() => Math.max(viewportH(), totalLaneHeight(laneHeightsPx())));

  const lanePixelBounds = (lane: number): { top: number; height: number } =>
    measureLaneBounds(laneHeightsPx(), lane);

  const laneAtY = (y: number): number => laneAtHeight(laneHeightsPx(), y);

  const currentRange = (): [number, number] => {
    const m = meta();
    if (!m || !(m.span > 0)) return [0, 1];
    return props.view() ?? [0, m.span];
  };
  const rangeView = computed(() => currentRange());
  const fullRangeView = computed<[number, number]>(() => {
    const m = meta();
    return m && m.span > 0 ? [0, m.span] : [0, 1];
  });

  effect(() => {
    const m = meta();
    const width = plotWidthPx();
    if (!m || !(m.span > 0) || !(width > 0)) return;
    const current = currentRange();
    const [x0, x1] = displayRange() ?? current;
    const center = (current[0] + current[1]) / 2;
    prefetchView(x0, x1, width, pixelRatio(), center);
  });

  const jumpToEvent = (time: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    // Jumping to a trigger point always opens the same readable window,
    // independent of the current zoom, so repeated clicks do not zoom in step by step.
    const span = Math.min(m.span, Math.max(m.step * 10, m.span * 0.1));
    props.view.set(clampView(time - span / 2, time + span / 2, m.span, m.step));
  };

  const setViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    markInteractive();
    props.view.set(clampView(a, b, m.span, m.step));
  };

  const animateViewRange = (a: number, b: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    const target = clampView(a, b, m.span, m.step);
    const start = currentRange();
    if (Math.abs(target[0] - start[0]) < 1e-9 && Math.abs(target[1] - start[1]) < 1e-9) return;
    cancelAnimationFrame(viewAnimFrame);
    viewAnimTarget = target;
    markInteractive();
    props.view.set(target);
    displayRange.set(start);
    let began: number | null = null;
    const step = (time: number) => {
      if (began === null) began = time;
      const raw = Math.min(1, (time - began) / 260);
      if (raw >= 1) {
        displayRange.set(null);
        viewAnimFrame = undefined;
        viewAnimTarget = null;
        return;
      }
      markInteractive();
      const eased = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
      displayRange.set([
        start[0] + (target[0] - start[0]) * eased,
        start[1] + (target[1] - start[1]) * eased,
      ]);
      viewAnimFrame = requestAnimationFrame(step);
    };
    viewAnimFrame = requestAnimationFrame(step);
  };

  const laneRanges = computed<PlotRange[]>(() => {
    mathRevision();
    const m = meta();
    if (!m) return [];
    return computeLaneRanges(m, lanes(), props.autoRange(), currentRange(), props.manualRanges());
  });

  // Each lane reads its voltages in one unit, chosen from its range: 0.637 V shows as 637 mV.
  const laneUnits = computed<VoltageUnit[]>(() =>
    laneRanges().map((range) => voltageUnitFor(range.min, range.max)),
  );

  const channelLanes = computed<number[]>(() =>
    buildChannelLanes(totalChannelCount(channelCount()), lanes()),
  );

  // Readouts speak the unit of the lane the channel is drawn in.
  const voltageText = (channel: number, value: number): string => {
    const lane = channelLanes()[channel];
    const unit = lane >= 0 ? laneUnits()[lane] : undefined;
    return unit ? formatVoltage(value, unit) : value.toFixed(3);
  };

  const channelArea = (
    channel: number,
  ): { top: number; height: number; padY: number; traceHeight: number; y0: number; y1: number } | null => {
    const ls = lanes();
    const lane = channelLanes()[channel] ?? -1;
    if (lane < 0 || lane >= ls.length) return null;
    const range = laneRanges()[lane];
    if (!range) return null;
    const bounds = lanePixelBounds(lane);
    if (!(bounds.height > 0)) return null;
    const padY = Math.min(7, bounds.height * 0.08);
    const traceHeight = Math.max(1, bounds.height - padY * 2);
    return { top: bounds.top, height: bounds.height, padY, traceHeight, y0: range.y0, y1: range.y1 };
  };

  const anchorAtY = (y: number): Dimension["anchor"] | null => {
    const groups = lanes();
    const ranges = laneRanges();
    if (!groups.length || !ranges.length || !(plotHeight > 0)) return null;
    const clamped = Math.max(0, Math.min(plotHeight, y));
    const lane = laneAtY(clamped);
    if (lane < 0 || lane >= groups.length || lane >= ranges.length) return null;
    const channel = groups[lane][0];
    const range = ranges[lane];
    if (channel === undefined || !range) return null;
    const bounds = lanePixelBounds(lane);
    if (!(bounds.height > 0)) return null;
    const padY = Math.min(7, bounds.height * 0.08);
    const traceHeight = Math.max(1, bounds.height - padY * 2);
    const ratio = Math.max(0, Math.min(1, (clamped - bounds.top - padY) / traceHeight));
    const value = range.y1 - ratio * (range.y1 - range.y0);
    return Number.isFinite(value) ? { channel, value } : null;
  };

  const laneRangeText = (lane: number, which: "min" | "max") => {
    const r = laneRanges()[lane];
    if (!r) return "–";
    return formatVoltage(which === "min" ? r.min : r.max, laneUnits()[lane] ?? DEFAULT_VOLTAGE_UNIT);
  };

  const rangeEdit = signal<{ laneKey: string; which: "min" | "max"; initial: string; unit: VoltageUnit } | null>(
    null,
  );
  const rangeDraft = signal("");

  const laneIndexForKey = (laneKey: string) =>
    lanes().findIndex((channels) => laneRangeKey(channels) === laneKey);

  const laneRange = (laneKey: string): ManualRange | null => {
    const lane = laneIndexForKey(laneKey);
    const range = lane >= 0 ? laneRanges()[lane] : undefined;
    return range ? { min: range.min, max: range.max } : null;
  };

  const startRangeEdit = (laneKey: string, which: "min" | "max") => {
    const current = laneRange(laneKey);
    if (!current) return;
    // Typed in the lane's unit, the one its label shows.
    const lane = laneIndexForKey(laneKey);
    const unit = lane >= 0 ? laneUnits()[lane] : undefined;
    if (!unit) return;
    const initial = formatRangeValue((which === "min" ? current.min : current.max) / unit.scale);
    rangeDraft.set(initial);
    rangeEdit.set({ laneKey, which, initial, unit });
  };

  // Enter and blur both commit; the second call finds no edit left and does nothing.
  const commitRangeEdit = () => {
    const edit = rangeEdit();
    if (!edit) return;
    rangeEdit.set(null);
    keepLanesInPlace();
    const draft = rangeDraft();
    if (draft === edit.initial) return;
    const value = parseRangeValue(draft, edit.unit);
    const current = laneRange(edit.laneKey);
    if (value === null || !current) return;
    props.onManualRangesChange({
      ...props.manualRanges(),
      [edit.laneKey]: applyManualBound(current, edit.which, value),
    });
  };

  // Focusing an editor near the bottom edge makes the host scroll it into view, even
  // past the end of lanes that fit the viewport, and the shift stays: the top label
  // ends up cut. Lanes that fit belong at offset 0, so put them back.
  const keepLanesInPlace = () => {
    if (contentHeight() <= viewportH()) scrollRef?.scrollTo({ y: 0, animated: false });
  };
  // The host scrolls as the focus arrives; correct it on the next tick.
  const onRangeEditorFocus = () => setTimeout(keepLanesInPlace, 0);

  const cancelRangeEdit = () => {
    rangeEdit.set(null);
    keepLanesInPlace();
  };

  const resetRange = (laneKey: string | null) => {
    const current = props.manualRanges();
    if (laneKey === null) {
      if (Object.keys(current).length) props.onManualRangesChange({});
      return;
    }
    if (!(laneKey in current)) return;
    const next = { ...current };
    delete next[laneKey];
    props.onManualRangesChange(next);
  };

  const openRangeMenu = (laneKey: string, at: { x: number; y: number }) => {
    const manual = props.manualRanges();
    const items: MenuItem[] = [
      { label: t("scope.range.editMax"), onSelect: () => startRangeEdit(laneKey, "max") },
      { label: t("scope.range.editMin"), onSelect: () => startRangeEdit(laneKey, "min") },
    ];
    const manualCount = Object.keys(manual).length;
    if (manualCount > 0) {
      items.push({ type: "separator" });
      if (laneKey in manual) {
        items.push({ label: t("scope.range.reset"), onSelect: () => resetRange(laneKey) });
      }
      if (manualCount > 1) {
        items.push({ label: t("scope.range.resetAll"), onSelect: () => resetRange(null) });
      }
    }
    openContextMenu(items, at);
  };

  const updateCursor = (x: number, y: number) => {
    if (!(plotWidth > 0) || !(plotHeight > 0)) return;
    if (props.annotate()) {
      const hit = notes.tool() === "select" && notes.hit({ x, y });
      notes.hovering.set(!!hit && !hit.item.locked);
      if (hit || notes.tool() !== "select" || notes.draft()) {
        cursorFrac.set(null);
        hoverHit.set(null);
        activeGuide.set(null);
        return;
      }
    }
    hoveredFrame.set(frameAt(x, y)?.frame.id);
    if (props.pinMode() || props.boxZoom() || displayRange() !== null) {
      cursorFrac.set(null);
      hoverHit.set(null);
      return;
    }
    cursorFrac.set({
      fx: Math.min(1, Math.max(0, x / plotWidth)),
      fy: Math.min(1, Math.max(0, y / plotHeight)),
    });
    const hit = hitTestAt(x, y);
    hoverHit.set(hit?.kind ?? null);
    activeGuide.set(hit?.id ?? null);
    if (hit) cursorFrac.set(null);
  };

  const zoomAt = (fraction: number, factor: number) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    markInteractive();
    props.view.set(zoomRange(currentRange(), m.span, factor, fraction, m.step));
  };

  const panPixels = (dx: number) => {
    if (!(plotWidth > 0)) return;
    const [x0, x1] = currentRange();
    const delta = -(dx / plotWidth) * (x1 - x0);
    setViewRange(x0 + delta, x1 + delta);
  };

  // Wheel and pinch events can arrive faster than frames draw. Applying each
  // one synchronously redraws per event, and when a redraw over a large time
  // range misses the frame budget the queued gestures replay one by one —
  // zooming trails the hand. Fold them instead and commit once per frame.
  let gestureFrame: number | null = null;
  let pendingZoom: { fraction: number; factor: number } | null = null;
  let pendingPanX = 0;
  const flushGesture = () => {
    gestureFrame = null;
    if (pendingZoom) {
      const zoom = pendingZoom;
      pendingZoom = null;
      zoomAt(zoom.fraction, zoom.factor);
    }
    if (pendingPanX !== 0) {
      const dx = pendingPanX;
      pendingPanX = 0;
      panPixels(dx);
    }
  };
  const scheduleGesture = () => {
    if (gestureFrame === null) gestureFrame = requestAnimationFrame(flushGesture);
  };

  const handleWheel = (e: WheelEvent) => {
    if (notes.drawing()) return;
    const lines = e.deltaMode === "lines";
    const dx = lines ? e.delta.x * 24 : e.delta.x;
    const dy = lines ? e.delta.y * 24 : e.delta.y;
    if (e.modifiers.shift || Math.abs(dx) > Math.abs(dy)) {
      pendingPanX += Math.abs(dx) > Math.abs(dy) ? dx : dy;
      scheduleGesture();
    } else {
      if (!(plotWidth > 0)) return;
      const fraction = e.position.x / plotWidth;
      const factor = lines ? Math.exp(-e.delta.y * 0.15) : Math.exp(-dy * 0.004);
      if (pendingZoom) {
        pendingZoom.factor *= factor;
        pendingZoom.fraction = fraction;
      } else {
        pendingZoom = { fraction, factor };
      }
      scheduleGesture();
    }
    updateCursor(e.position.x, e.position.y);
  };

  const handlePinch = (delta: number, x: number) => {
    if (notes.drawing()) return;
    if (!(plotWidth > 0)) return;
    const factor = Math.max(0.05, 1 + delta);
    if (pendingZoom) {
      pendingZoom.factor *= factor;
      pendingZoom.fraction = x / plotWidth;
    } else {
      pendingZoom = { fraction: x / plotWidth, factor };
    }
    scheduleGesture();
  };

  const timeToX = (time: number, width: number): number => {
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    return span > 0 ? ((time - x0) / span) * width : 0;
  };

  const xToTime = (x: number, width: number): number => {
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    return x0 + Math.min(1, Math.max(0, x / width)) * span;
  };

  const voltToY = (channel: number, value: number, _height: number): number => {
    const area = channelArea(channel);
    if (!area) return 0;
    return area.top + area.padY + ((area.y1 - value) / (area.y1 - area.y0)) * area.traceHeight;
  };

  const yToVolt = (channel: number, y: number, _height: number): number => {
    const area = channelArea(channel);
    if (!area) return NaN;
    const clampTop = area.top + area.padY;
    const bottom = area.top + area.height - area.padY;
    const clamped = Math.max(clampTop, Math.min(bottom, y));
    return area.y1 - ((clamped - clampTop) / area.traceHeight) * (area.y1 - area.y0);
  };

  const guides = signal<GuideState>(emptyGuides());
  const panel = signal<GuidePanelMode | null>(null);
  const globalGuides = computed(() => inFrame(guides()));
  const editingFrame = signal<number | undefined>(undefined);
  const hoveredFrame = signal<number | undefined>(undefined);
  const selection = signal(new Set<number>());
  const missedSelection = signal(false);
  const renameFrame = signal<number | null>(null);
  const pinHint = () => {
    if (!props.pinMode()) return null;
    if (!selection().size) return missedSelection() || boxSelection() ? t("frame.empty") : t("frame.hint");
    const items = globalGuides();
    const paired = new Set(items.dimensions.flatMap(d => [d.a, d.b]));
    return t("frame.count", { count: [...selection()].filter(id => !paired.has(id)).length });
  };
  const frameRects = () => {
    const [start, end] = displayRange() ?? currentRange();
    const x = (time: number) => (time - start) * plotWidth / (end - start);
    const project = (a: Dimension["anchor"]) => {
      const area = channelArea(a.channel);
      if (!area) return null;
      return Math.min(area.top + area.height, Math.max(area.top, voltToY(a.channel, a.value, plotHeight)));
    };
    return guides().frames.flatMap(frame => {
      if (frame.hidden) return [];
      const top = project(frame.top);
      const bottom = project(frame.bottom);
      if (top === null || bottom === null) return [];
      return [{ frame, rect: normalizedBox({ x0: x(frame.start), x1: x(frame.end), y0: top, y1: bottom }) }];
    });
  };
  const frameAt = (x: number, y: number) => frameRects().reverse().find(f => contains(f.rect, x, y));
  const editBounds = () => frameRects().find(f => f.frame.id === editingFrame())?.rect;
  // Unlike a voltage guide, a frame edge can fall inside a lane's padding.
  const edgeAnchor = (y: number) => {
    const point = anchorAtY(y);
    if (!point) return null;
    const area = channelArea(point.channel);
    if (!area) return null;
    return { channel: point.channel, value: area.y1 - (y - area.top - area.padY) / area.traceHeight * (area.y1 - area.y0) };
  };
  const activeGuide = signal<number | null>(null);
  const pairCursor = signal<{ x: number; y: number; targetId: number | null; blocked: boolean } | null>(null);
  const activateNotes = () => {
    props.pinMode.set(false);
    props.boxZoom.set(false);
    props.annotate.set(true);
    panel.set(null);
    editingFrame.set(undefined);
    activeGuide.set(null);
    hoveredFrame.set(undefined);
    pairCursor.set(null);
    cursorFrac.set(null);
  };
  const notes = createAnnotations({
    path: props.path, enabled: props.annotate, activate: activateNotes,
    point: p => {
      const anchor = edgeAnchor(Math.min(plotHeight, Math.max(0, p.y)));
      return anchor && plotWidth > 0 ? { ...anchor, time: xToTime(p.x, plotWidth) } : null;
    },
    bounds: () => {
      const [lo, hi] = currentRange();
      return { width: plotWidth, height: plotHeight, timePerPixel: (hi - lo) / Math.max(1, plotWidth) };
    },
    project: p => channelArea(p.channel)
      ? { x: timeToX(p.time, plotWidth), y: voltToY(p.channel, p.value, plotHeight) } : null,
    channels: channel => lanes()[channelLanes()[channel]] ?? [],
    channelCount, voltage: voltageText,
    jump: a => {
      const m = meta();
      if (!m) return;
      const { start, end } = timeBounds(a);
      const center = (start + end) / 2;
      const span = Math.max((end - start) * 1.5, m.step * 10, m.span * 0.015);
      cancelViewAnimation();
      props.view.set(clampView(center - span / 2, center + span / 2, m.span, m.step));
      const area = channelArea(a.points[0].channel);
      if (area) scrollRef?.scrollTo({ y: area.top, animated: false });
    },
  });
  effect(() => {
    if (props.annotate()) activateNotes();
    else notes.cancel();
  });
  effect(() => keymap.bind("a", () => {
    if (!drag && !notes.drawing()) props.annotate.set(!props.annotate());
  }, { when: "notEditing" }));
  effect(() => keymap.bind("f", () => {
    if (drag || notes.drawing()) return;
    props.annotate.set(false);
    props.boxZoom.set(false);
    props.pinMode.set(!props.pinMode());
  }, { when: "notEditing" }));
  effect(() => {
    if (!props.pinMode() && editingFrame() === undefined && !plotGesture()) return;
    return keymap.bind("escape", () => {
      if (drag) finishDrag(false);
      props.pinMode.set(false);
      editingFrame.set(undefined);
    }, { when: "notEditing" });
  });
  effect(() => {
    if (props.pinMode() || props.boxZoom()) {
      props.annotate.set(false);
      editingFrame.set(undefined);
      if (props.boxZoom() && panel()?.kind === "pair") panel.set(null);
      if (props.pinMode()) {
        missedSelection.set(false);
        panel.set(null);
        pairCursor.set(null);
        cursorFrac.set(null);
        activeGuide.set(null);
      }
    }
  });
  const pairingSource = computed(() => {
    const mode = panel();
    if (mode?.kind !== "pair") return null;
    return guides().lines.find(line => line.id === mode.id) ?? null;
  });
  const endPairing = () => {
    const mode = panel();
    pairCursor.set(null);
    activeGuide.set(null);
    if (mode?.kind === "pair") panel.set(mode.quick || mode.at ? null : { kind: "list" });
  };
  effect(() => {
    if (!pairingSource()) { pairCursor.set(null); return; }
    return keymap.bind("escape", endPairing, { when: "notEditing" });
  });
  // At intersections prefer the matching axis, even if an arrow or another
  // guide was drawn on top. Only an actual empty click may create a guide.
  const pairTarget = (source: Guide, x: number, y: number) => {
    const kind = source.axis === "x" ? "xLine" : "yLine";
    const hit = guideHit(regions.filter(r => r.hit.kind === kind), x, y);
    const target = hit && globalGuides().lines.find(l => l.id === hit.id);
    return {
      x: Math.min(plotWidth, Math.max(0, x)), y: Math.min(plotHeight, Math.max(0, y)),
      targetId: target?.id ?? null, blocked: !target && !!hitTestAt(x, y),
    };
  };
  const setPairTarget = (x: number, y: number) => {
    const source = pairingSource();
    if (source && plotWidth > 0) pairCursor.set(pairTarget(source, x, y));
  };
  const finishPairingAt = (e: GestureResponderEvent): boolean => {
    const source = pairingSource();
    if (!source) return false;
    if (!(plotWidth > 0) || !(plotHeight > 0)) return true;
    const cursor = pairTarget(source, e.locationX, e.locationY);
    const { x, y, blocked, targetId } = cursor;
    if (blocked) {
      pairCursor.set(cursor);
      return true;
    }
    if (targetId === source.id) {
      endPairing();
      return true;
    }
    const state = guides();
    const target = state.lines.find(l => l.id === targetId);
    if (target) {
      addDimension(source, target, cursor);
      return true;
    }
    const point = source.axis === "x" ? { value: xToTime(x, plotWidth), channel: -1 } : anchorAtY(y);
    if (!point) return true;
    const line: Guide = { id: state.nextId, axis: source.axis, label: nextLabel(state.lines, source.axis), ...point };
    commit({ ...state, nextId: line.id + 1, lines: [...state.lines, line] }, false);
    addDimension(source, line, cursor);
    if (line.axis === "x") snapX(line.id, line.value, !!e.modifiers?.alt);
    return true;
  };
  let regions: GuideRegion[] = [];
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  const storageKey = guideStorageKey(props.path);
  let touched = false;
  let committed = guides();
  let guidesReady = false;
  const undoGuides = signal<GuideState[]>([]);
  const redoGuides = signal<GuideState[]>([]);
  const guideStorageError = signal(false);
  const guideRecord = editRecord(storageKey, () => t("browser.guides", { name: props.path }), (raw) => {
    if (disposed) return;
    invalidateSnaps();
    committed = parseGuides(raw);
    guides.set(committed);
    undoGuides.set([]);
    redoGuides.set([]);
    activeGuide.set(null);
    editingFrame.set(undefined);
    renameFrame.set(null);
    panel.set(null);
  });
  void guideRecord.initial.then(raw => {
    guidesReady = true;
    if (!touched) {
      committed = parseGuides(raw);
      guides.set(committed);
    }
  }).catch(() => { guideStorageError.set(true); });

  const persistGuides = (state: GuideState) => {
    committed = state;
    void guideRecord.save(JSON.stringify(state)).then(
      () => guideStorageError.set(false),
      () => guideStorageError.set(true),
    );
  };
  // Pointer moves and creation of a second endpoint are previews. Record one
  // undo step for the completed drag or pair, including its final snap.
  const commit = (next: GuideState, persist = true) => {
    touched = true;
    guides.set(next);
    if (!persist || next === committed) return;
    undoGuides.set([...undoGuides().slice(-39), committed]);
    redoGuides.set([]);
    persistGuides(next);
  };
  const guideHistory = (redo: boolean) => {
    const from = redo ? redoGuides : undoGuides;
    const to = redo ? undoGuides : redoGuides;
    const previous = from()[from().length - 1];
    if (drag || !previous) return;
    invalidateSnaps();
    from.set(from().slice(0, -1));
    to.set([...to(), committed]);
    // Never reuse a deleted gate's id for an unrelated future measurement.
    const restored = { ...previous, nextId: Math.max(previous.nextId, committed.nextId) };
    guideClick = lastClick = undefined;
    activeGuide.set(null);
    editingFrame.set(undefined);
    hoveredFrame.set(undefined);
    renameFrame.set(null);
    if (panel()) panel.set({ kind: "list" });
    guides.set(restored);
    persistGuides(restored);
  };
  effect(() => {
    if (props.annotate()) return;
    return keymap.bind({
      "mod+z": () => guideHistory(false), "mod+shift+z": () => guideHistory(true),
    }, { when: "notEditing" });
  });
  const updateFrame = (id: number, patch: Partial<GuideFrame>, persist = true) => {
    const state = guides();
    commit({ ...state, frames: state.frames.map(f => f.id === id ? { ...f, ...patch } : f) }, persist);
    if (patch.hidden && editingFrame() === id) editingFrame.set(undefined);
  };
  const release = (id: number, deleting = false) => {
    editingFrame.set(undefined);
    hoveredFrame.set(undefined);
    panel.set(null);
    commit(releaseFrame(guides(), id, deleting));
  };
  const jumpFrame = (frame: GuideFrame) => {
    const m = meta();
    if (!m) return;
    if (frame.hidden) updateFrame(frame.id, { hidden: false });
    cancelViewAnimation();
    const pad = (frame.end - frame.start) * 0.15;
    props.view.set(clampView(frame.start - pad, frame.end + pad, m.span, m.step));
    const area = channelArea(frame.top.channel);
    if (area) scrollRef?.scrollTo({ y: area.top, animated: false });
  };
  const fixBox = (box: BoxRect) => {
    const selected = frameSelection(guides(), regions, box);
    // A staggered free label can sit a few pixels beyond its guide.
    for (const line of guides().lines) {
      if (!selected.has(line.id)) continue;
      if (line.axis === "x") {
        const x = timeToX(line.value, plotWidth);
        box.x0 = Math.min(box.x0, x);
        box.x1 = Math.max(box.x1, x);
      } else {
        const y = voltToY(line.channel, line.value, plotHeight);
        box.y0 = Math.min(box.y0, y);
        box.y1 = Math.max(box.y1, y);
      }
    }
    const top = edgeAnchor(box.y0);
    const bottom = edgeAnchor(box.y1);
    if (!selected.size || !top || !bottom || box.x1 - box.x0 < 12 || box.y1 - box.y0 < 12) {
      missedSelection.set(true);
      return;
    }
    let index = 1;
    while (guides().frames.some(f => f.name === t("frame.name", { index }))) index++;
    commit(pinGuides(guides(), selected, {
      name: t("frame.name", { index }), top, bottom,
      start: xToTime(box.x0, plotWidth), end: xToTime(box.x1, plotWidth),
    }));
    props.pinMode.set(false);
    activeGuide.set(null);
  };
  const replaceLine = (line: Guide, persist = true) => {
    const state = guides();
    commit({ ...state, lines: state.lines.map(l => l.id === line.id ? line : l) }, persist);
  };
  const replaceDimension = (item: Dimension, persist = true) => {
    const state = guides();
    commit({ ...state, dimensions: state.dimensions.map(d => d.id === item.id ? item : d) }, persist);
  };
  const toggleLink = (id: number) => {
    invalidateSnaps();
    commit(togglePairLink(guides(), id));
  };
  const removeItem = (id: number) => {
    commit(removeGuideItem(guides(), id));
    const mode = panel();
    if (mode && mode.kind !== "list" && mode.id === id) panel.set({ kind: "list" });
  };
  const guideY = (channel: number, value: number) => {
    const area = channelArea(channel);
    if (!area) return null;
    const y = voltToY(channel, value, plotHeight);
    return y >= area.top && y <= area.top + area.height ? y : null;
  };

  // One query at a time per X guide. A slow web response must never overwrite
  // a later drag, resurrect a deleted guide, or change another line's name.
  // Guides follow the hand exactly. Snapping is magnetic only: a crossing
  // (or, with Alt, a sample) pulls the line in when it sits within reach of
  // the pointer; anywhere else the guide parks exactly where dropped.
  const SNAP_RADIUS_PX = 22;
  type SnapJob = { generation: number; line: Guide; frame?: number; time: number; range: [number, number]; samplesOnly: boolean };
  let snapGeneration = 0;
  const invalidateSnaps = () => {
    snapGeneration++;
    pending.clear();
  };
  const pending = new Map<number, SnapJob>();
  const busy = new Set<number>();
  let disposed = false;
  effect(() => () => {
    disposed = true;
    pending.clear();
    if (flashTimer !== undefined) clearTimeout(flashTimer);
  });
  const runSnaps = async (id: number) => {
    if (busy.has(id)) return;
    busy.add(id);
    try {
      while (pending.has(id)) {
        const job = pending.get(id)!;
        pending.delete(id);
        const targets: number[] = [];
        const levels: Guide[] = [];
        if (!job.samplesOnly) {
          for (const line of guides().lines) {
            if (line.frame !== job.frame || line.axis !== "y" || guideY(line.channel, line.value) === null) continue;
            for (const channel of lanes()[channelLanes()[line.channel]] ?? []) {
              targets.push(channel, line.value);
              levels.push(line);
            }
          }
        }
        const [value, index] = await snapGuide(job.time, job.range, targets).catch(() => []);
        if (disposed) return;
        const line = guides().lines.find(l => l.id === id);
        if (job.generation !== snapGeneration || !line || line !== job.line || pending.has(id) || !Number.isFinite(value)) continue;
        // Out of reach: keep the free, hand-set position.
        if (value < job.range[0] || value > job.range[1]) continue;
        if (line.frame !== undefined) {
          const f = guides().frames.find(item => item.id === line.frame);
          if (!f || editingFrame() !== f.id || value < f.start || value > f.end) continue;
        }
        const target = levels[index];
        if (target && !guides().lines.some(l => l.id === target.id && l.frame === job.frame && l.value === target.value)) {
          pending.set(id, job);
          continue;
        }
        const crossing = target ? { guide: target.id, voltage: target.value } : undefined;
        const snapped = { ...line, value, crossing };
        const patch = (state: GuideState) => ({ ...state, lines: state.lines.map(l => l === line ? snapped : l) });
        const current = guides();
        const next = patch(current);
        guides.set(next);
        if (current === committed) persistGuides(next);
        else if (committed.lines.includes(line)) persistGuides(patch(committed));
      }
    } finally {
      busy.delete(id);
    }
  };
  const snapX = (id: number, time: number, samplesOnly: boolean) => {
    const [x0, x1] = currentRange();
    const line = guides().lines.find(l => l.id === id);
    if (!line) return;
    const frame = guides().frames.find(f => f.id === line.frame);
    const radius = ((x1 - x0) * SNAP_RADIUS_PX) / Math.max(1, plotWidth);
    // A distant crossing must not suppress a sample inside the magnet radius.
    pending.set(id, {
      generation: snapGeneration, line, frame: line.frame, time, samplesOnly,
      range: [Math.max(x0, time - radius, frame?.start ?? x0), Math.min(x1, time + radius, frame?.end ?? x1)],
    });
    void runSnaps(id);
  };
  const addGuide = (axis: Guide["axis"], x: number, y: number) => {
    if (!meta() || !(plotWidth > 0) || !(plotHeight > 0)) return;
    const state = guides();
    const point = axis === "x" ? { value: xToTime(x, plotWidth), channel: -1 } : anchorAtY(y);
    if (!point) return;
    const line: Guide = { id: state.nextId, axis, label: nextLabel(state.lines, axis), ...point };
    commit({ ...state, nextId: line.id + 1, lines: [...state.lines, line] });
    if (axis === "x") snapX(line.id, line.value, false);
  };

  const addDimension = (a: Guide, b: Guide, onPlot?: { x: number; y: number }) => {
    if (a.frame !== b.frame || a.axis !== b.axis || a.id === b.id) return;
    const state = guides();
    const mode = panel();
    const pairPosition = onPlot ?? (mode?.kind === "pair" ? mode.at : undefined);
    const horizontal = a.axis === "x";
    const count = globalGuides().dimensions.filter(d => (d.anchor.channel >= 0) === horizontal).length;
    const fraction = horizontal ? 0.19 + 0.09 * (count % 8) : 0.74 - 0.09 * (count % 8);
    const anchor = horizontal
      ? anchorAtY(pairPosition?.y ?? plotHeight * fraction)
      : { channel: -1, value: xToTime(pairPosition?.x ?? plotWidth * fraction, plotWidth) };
    if (!anchor) return;
    const lines = [...state.lines];
    let nextId = state.nextId;
    const endpoint = (line: Guide) => {
      if (!linkedPair(state, line.id)) return line.id;
      const copy = { ...line, id: nextId++, label: nextLabel(lines, "x") };
      lines.push(copy);
      return copy.id;
    };
    const d: Dimension = { id: nextId++, a: endpoint(a), b: endpoint(b), auto: true, anchor };
    commit({ ...state, lines, nextId, dimensions: [...state.dimensions, d] });
    if (onPlot) endPairing();
    else {
      pairCursor.set(null);
      panel.set({ kind: "list" });
    }
  };
  const setDimensionOrder = (id: number, order: "auto" | "reverse" | "fix") => {
    const state = guides();
    const item = state.dimensions.find(d => d.id === id);
    if (!item) return;
    const [a, b] = operands(state.lines, item);
    const reverse = order === "reverse";
    replaceDimension({ ...item, auto: order === "auto", a: reverse ? b.id : a.id, b: reverse ? a.id : b.id });
  };
  // Panel name clicks: briefly highlight the target so it is easy to find,
  // and for time-axis items move the view too. The readable window matches
  // trigger jumps (10% of the capture) so repeated clicks stay put.
  const flashGuide = (id: number) => {
    activeGuide.set(id);
    if (flashTimer !== undefined) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashTimer = undefined;
      if (activeGuide() === id) activeGuide.set(null);
    }, 1400);
  };
  const jumpToGuide = (line: Guide) => {
    flashGuide(line.id);
    const m = meta();
    if (line.axis !== "x" || !m || !(m.span > 0)) return;
    cancelViewAnimation();
    const span = Math.min(m.span, Math.max(m.step * 10, m.span * 0.1));
    props.view.set(clampView(line.value - span / 2, line.value + span / 2, m.span, m.step));
  };
  const jumpToDimension = (d: Dimension) => {
    flashGuide(d.id);
    const m = meta();
    if (!m || !(m.span > 0)) return;
    const [a, b] = operands(guides().lines, d);
    if (a.axis !== "x") return;
    cancelViewAnimation();
    const lo = Math.min(a.value, b.value);
    const hi = Math.max(a.value, b.value);
    const span = Math.min(m.span, Math.max(m.step * 10, (hi - lo) * 3, m.span * 0.02));
    const center = (lo + hi) / 2;
    props.view.set(clampView(center - span / 2, center + span / 2, m.span, m.step));
  };
  const hitTestAt = (x: number, y: number) => {
    const bounds = editBounds();
    if (editingFrame() !== undefined && (!bounds || !contains(bounds, x, y))) return null;
    const hit = guideHit(regions, x, y);
    if (!hit) return null;
    const state = guides();
    const id = state.dimensions.find(d => d.id === hit.id)?.a ?? hit.id;
    return state.lines.find(l => l.id === id)?.frame === editingFrame() ? hit : null;
  };
  const openGuideMenu = (x: number, y: number, at: { x: number; y: number }) => {
    if (props.pinMode()) {
      if (drag?.kind === "box") finishDrag(false);
      props.pinMode.set(false);
      return;
    }
    if (props.annotate() && (notes.drawing() || notes.tool() !== "select" || notes.draft())) {
      notes.cancel();
      return;
    }
    // Right-click while pairing cancels the pending measurement.
    if (pairingSource()) {
      endPairing();
      return;
    }
    const state = guides();
    const hit = hitTestAt(x, y);
    const line = state.lines.find(l => l.id === hit?.id);
    const d = state.dimensions.find(item => item.id === hit?.id);
    const items: MenuItem[] = [];
    const note = notes.hit({ x, y })?.item;
    if (note) {
      if (!note.locked) items.push({ label: t("note.edit"), onSelect: () => notes.edit(note) });
      items.push(
        { label: note.locked ? t("note.unlock") : t("note.lock"), onSelect: () => notes.put({ ...note, locked: !note.locked }) },
        { label: t("note.hide"), onSelect: () => notes.put({ ...note, hidden: true }) },
      );
      if (!note.locked) items.push({ label: t("note.delete"), onSelect: () => notes.remove(note) });
      items.push({ type: "separator" });
    }
    const frame = frameAt(x, y)?.frame;
    if (frame) {
      const editing = editingFrame() === frame.id;
      items.push(
        { label: editing ? t("frame.done") : t("frame.edit"), onSelect: () => {
          props.annotate.set(false);
          panel.set(null);
          editingFrame.set(editing ? undefined : frame.id);
        } },
        { label: t("frame.rename"), onSelect: () => {
          editingFrame.set(undefined);
          renameFrame.set(frame.id);
          panel.set({ kind: "list" });
        } },
        { label: frame.borderless ? t("frame.showBorder") : t("frame.hideBorder"),
          onSelect: () => updateFrame(frame.id, { borderless: !frame.borderless }) },
        { label: t("frame.hide"), onSelect: () => updateFrame(frame.id, { hidden: true }) },
        { label: t("frame.release"), onSelect: () => release(frame.id) },
        { label: t("frame.delete"), onSelect: () => release(frame.id, true) },
        { type: "separator" },
      );
    }
    const frameItemCount = items.length;
    if (line && line.frame === undefined) {
      items.push({ label: t("guide.edit", { name: line.label }), onSelect: () => panel.set({ kind: "edit", id: line.id }) });
      // The plot completes pairing: click another guide, or click empty space
      // to create the second guide there, so a single line is enough to start.
      items.push({ label: t("guide.pair"), onSelect: () => {
        props.annotate.set(false);
        panel.set({ kind: "pair", id: line.id, at: { x, y } });
      } });
      items.push({ label: deleteGuideLabel(state, line), onSelect: () => removeItem(line.id) });
    } else if (d) {
      const [a, b] = operands(state.lines, d);
      if (a.axis === "x") items.push({ label: linkLabel(state, d), onSelect: () => toggleLink(d.id) },
        { label: t("scope.gateHere"), onSelect: () => {
        statsGate.set(d.id);
        panel.set(null);
        if (!Window.get(AUTO_MEASURE_WINDOW_ID)) props.onStatsOpenChange(true);
      } });
      if (editingFrame() === undefined) {
        if (d.auto) items.push({ label: t("guide.fix", { a: a.label, b: b.label }), onSelect: () => setDimensionOrder(d.id, "fix") });
        items.push({ label: t("guide.swap", { a: b.label, b: a.label }), onSelect: () => setDimensionOrder(d.id, "reverse") });
        if (!d.auto) items.push({ label: t("guide.restore"), onSelect: () => setDimensionOrder(d.id, "auto") });
        items.push({ label: t("guide.deleteDimension"), onSelect: () => removeItem(d.id) });
      }
    }
    if (items.length > frameItemCount) items.push({ type: "separator" });
    items.push(
      { label: t("scope.menu.addX"), onSelect: () => { editingFrame.set(undefined); addGuide("x", x, y); } },
      { label: t("scope.menu.addY"), onSelect: () => { editingFrame.set(undefined); addGuide("y", x, y); } },
      { type: "separator" },
      { label: t("frame.start"), onSelect: () => { props.boxZoom.set(false); props.pinMode.set(true); } },
      { label: t("guide.list"), onSelect: () => { editingFrame.set(undefined); panel.set({ kind: "list" }); } },
      { type: "separator" },
      { label: t("note.here"), onSelect: () => notes.addAt("text", { x, y }) },
      { label: t("note.mark"), onSelect: () => notes.addAt("bookmark", { x, y }) },
      { label: t("note.title"), onSelect: () => notes.choose("select") },
      { label: t("note.list"), onSelect: notes.showList },
    );
    if (undoGuides().length) items.push({ label: t("guide.undo"), onSelect: () => guideHistory(false) });
    if (redoGuides().length) items.push({ label: t("guide.redo"), onSelect: () => guideHistory(true) });
    if (globalGuides().lines.length) items.push({ label: state.frames.length ? t("frame.clear") : t("guide.clear"), onSelect: () => {
      panel.set(null);
      const keep = state.lines.filter(l => l.frame !== undefined);
      const ids = new Set(keep.map(l => l.id));
      commit({ ...state, lines: keep, dimensions: state.dimensions.filter(d => ids.has(d.a)) });
    } });
    openContextMenu(items, at);
  };

  let guideClick: { id: number; x: number; y: number; time: number } | undefined;
  let lastClick: { id: number; x: number; y: number; time: number } | undefined;
  const onGrant = (e: GestureResponderEvent) => {
    cancelViewAnimation();
    if (finishPairingAt(e)) return;
    if (props.pinMode() || props.boxZoom() || e.modifiers?.shift === true) {
      if (!(plotWidth > 0) || !(plotHeight > 0)) return false;
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      drag = { kind: "box", startX: x, startY: y, pin: props.pinMode() };
      plotGesture.set("box");
      boxSelection.set({ x0: x, y0: y, x1: x, y1: y });
      cursorFrac.set(null);
      hoverHit.set(null);
      return true;
    }
    const px = e.locationX;
    const py = e.locationY;
    if (notes.begin({ x: px, y: py })) {
      cursorFrac.set(null);
      return true;
    }
    const current = frameRects().find(f => f.frame.id === editingFrame());
    if (current) {
      const { frame, rect } = current;
      const left = Math.abs(px - rect.x0) <= 7;
      const upper = Math.abs(py - rect.y0) <= 7;
      if ((left || Math.abs(px - rect.x1) <= 7) && (upper || Math.abs(py - rect.y1) <= 7)) {
        drag = { kind: "resize", frame, left, upper };
        plotGesture.set("box");
        return true;
      }
    }
    if (!current || !contains(current.rect, px, py)) {
      editingFrame.set(undefined);
      const frame = frameAt(px, py)?.frame;
      if (!props.annotate() && frame && lastClick?.id === frame.id && Date.now() - lastClick.time < 420 &&
          Math.hypot(px - lastClick.x, py - lastClick.y) < 5) {
        lastClick = undefined;
        panel.set(null);
        editingFrame.set(frame.id);
        return true;
      }
      lastClick = frame ? { id: frame.id, x: px, y: py, time: Date.now() } : undefined;
    }
    const hit = hitTestAt(px, py);
    const previousClick = guideClick;
    guideClick = undefined;
    if (hit) {
      const line = guides().lines.find(l => l.id === hit.id);
      const d = guides().dimensions.find(item => item.id === hit.id);
      if (line && line.frame === undefined && !props.annotate() && !frameAt(px, py)) {
        if (previousClick?.id === line.id && Date.now() - previousClick.time < 420 &&
            Math.hypot(px - previousClick.x, py - previousClick.y) <= 5) {
          panel.set({ kind: "pair", id: line.id, quick: true });
          pairCursor.set(null);
          activeGuide.set(line.id);
          cursorFrac.set(null);
          hoverHit.set(null);
          return true;
        }
        guideClick = { id: line.id, x: px, y: py, time: Date.now() };
      }
      const point = line ?? d?.anchor;
      if (!point) return false;
      const dx = point.channel < 0 ? timeToX(point.value, plotWidth) - e.locationX : 0;
      const dy = point.channel >= 0 ? voltToY(point.channel, point.value, plotHeight) - e.locationY : 0;
      drag = { ...hit, dx, dy, samplesOnly: !!e.modifiers?.alt };
      activeGuide.set(hit.id);
      plotGesture.set(hit.kind);
    } else {
      drag = {
        kind: "pan",
        startX: e.locationX,
        range: currentRange(),
        lastX: e.locationX,
        lastY: e.locationY,
      };
      plotGesture.set("pan");
    }
    // While panning, hide the hover readout: it would otherwise trigger
    // per-pixel sample/extent requests that compete with trace refreshes.
    cursorFrac.set(null);
    hoverHit.set(null);
    return true;
  };

  const onMove = (e: GestureResponderEvent) => {
    if (notes.move({ x: e.locationX, y: e.locationY })) return;
    if (pairingSource()) {
      setPairTarget(e.locationX, e.locationY);
      return;
    }
    const d = drag;
    if (!d || !(plotWidth > 0)) return;
    if (d.kind === "box") {
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      const box = { x0: d.startX, y0: d.startY, x1: x, y1: y };
      boxSelection.set(box);
      if (d.pin) selection.set(frameSelection(guides(), regions, normalizedBox(box)));
      return;
    }
    if (d.kind === "resize") {
      const rect = editBounds();
      if (!rect) return;
      const members = inFrame(guides(), d.frame.id);
      const points = [...members.lines, ...members.dimensions.map(item => item.anchor)];
      const xs = points.filter(p => p.channel < 0).map(p => timeToX(p.value, plotWidth));
      const ys = points.filter(p => p.channel >= 0).map(p => voltToY(p.channel, p.value, plotHeight));
      const x = d.left ? Math.min(e.locationX, rect.x1 - 28, ...xs) : Math.max(e.locationX, rect.x0 + 28, ...xs);
      const y = d.upper ? Math.min(e.locationY, rect.y1 - 28, ...ys) : Math.max(e.locationY, rect.y0 + 28, ...ys);
      const anchor = edgeAnchor(Math.max(0, Math.min(plotHeight, y)));
      if (anchor) updateFrame(d.frame.id, {
        [d.left ? "start" : "end"]: xToTime(x, plotWidth),
        [d.upper ? "top" : "bottom"]: anchor,
      }, false);
      return;
    }
    if (d.kind === "pan") {
      d.lastX = e.locationX;
      d.lastY = e.locationY;
      const dx = e.locationX - d.startX;
      if (Math.abs(dx) > 3) {
        lastClick = undefined;
        const span = d.range[1] - d.range[0];
        const delta = -(dx / plotWidth) * span;
        setViewRange(d.range[0] + delta, d.range[1] + delta);
      }
      return;
    }
    guideClick = undefined;
    const state = guides();
    const bounds = editBounds();
    const x = Math.max(bounds?.x0 ?? 0, Math.min(bounds?.x1 ?? plotWidth, e.locationX + d.dx));
    const y = Math.max(bounds?.y0 ?? 0, Math.min(bounds?.y1 ?? plotHeight, e.locationY + d.dy));
    const arrow = state.dimensions.find(item => item.id === d.id);
    if (arrow) {
      const anchor = d.kind === "xArrow" ? anchorAtY(y) : { channel: -1, value: xToTime(x, plotWidth) };
      if (anchor) replaceDimension({ ...arrow, anchor }, false);
      return;
    }
    const line = state.lines.find(l => l.id === d.id);
    if (!line) return;
    const value = line.axis === "x" ? xToTime(x, plotWidth) : yToVolt(line.channel, y, plotHeight);
    if (!Number.isFinite(value)) return;
    if (line.axis === "x" && linkedPair(committed, line.id)) {
      const next = linkedMove(committed, { ...line, value }, meta()?.span ?? 0, true);
      if (next) commit(next, false);
      return;
    }
    replaceLine({ ...line, value, crossing: undefined }, false);
    if (line.axis === "x") snapX(line.id, value, d.samplesOnly);
  };

  const finishDrag = (applyBox: boolean) => {
    if (notes.finish(applyBox)) return;
    const d = drag;
    drag = null;
    plotGesture.set(null);
    if (d?.kind === "pan") {
      updateCursor(d.lastX, d.lastY);
      return;
    }
    if (d && d.kind !== "box") {
      activeGuide.set(null);
      if (applyBox) commit(guides());
      else {
        invalidateSnaps();
        guides.set(committed);
        guideClick = undefined;
      }
      return;
    }
    if (d?.kind !== "box") return;
    const box = boxSelection();
    boxSelection.set(null);
    selection.set(new Set<number>());
    if (d.pin) {
      if (props.pinMode() && applyBox && box) fixBox(normalizedBox(box));
      return;
    }
    if (!applyBox || !box || !(plotWidth > 0)) return;
    const left = Math.min(box.x0, box.x1);
    const right = Math.max(box.x0, box.x1);
    if (right - left < 6) return;
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    if (!(span > 0)) return;
    animateViewRange(x0 + (left / plotWidth) * span, x0 + (right / plotWidth) * span);
    props.boxZoom.set(false);
  };

  const readoutCenter = signal<number | null>(null);
  let readoutTimer: number | undefined;
  let readoutMeta: unknown = null;
  effect(() => {
    const m = meta();
    if (!m) {
      readoutMeta = null;
      readoutCenter.set(null);
      clearTimeout(readoutTimer);
      return;
    }
    const [x0, x1] = currentRange();
    const center = (x0 + x1) / 2;
    clearTimeout(readoutTimer);
    if (m !== readoutMeta) {
      readoutMeta = m;
      readoutCenter.set(center);
      return;
    }
    // Keep the center readout off the drag path; refresh once the view settles.
    readoutTimer = setTimeout(() => {
      readoutCenter.set(center);
    }, 140);
  });
  effect(() => () => clearTimeout(readoutTimer));
  const centerValues = computed(() => {
    mathRevision();
    if (!meta() || !store.length()) return [] as number[];
    const center = readoutCenter();
    if (center === null) {
      const [x0, x1] = currentRange();
      return store.valuesAt((x0 + x1) / 2);
    }
    return store.valuesAt(center);
  });

  const formatReadout = (channel: number) => voltageText(channel, centerValues()[channel]);

  // null follows the viewport, 0 selects the whole trace, positive ids follow a Δt.
  const endpointHighlight = signal<number | null>(null);
  const statsGate = signal<number | null>(null);
  const statsGates = computed(() => measurementGates(guides()));
  const settings = signal<MeasurementSettings>(initialMeasurementSettings);
  const gatePair = computed(() => statsGates().find(g => g.id === statsGate()));
  const gateRange = computed<[number, number] | null>(() => {
    const id = statsGate();
    if (id === null) return currentRange();
    if (id === 0) return [0, meta()?.span ?? 0];
    return gatePair()?.range ?? null;
  });
  const gateName = () => statsGate() === null ? t("scope.gateView") :
    statsGate() === 0 ? t("scope.gateAll") : gatePair()?.label ?? t("scope.gateMissing");
  const spectrumGate = { follow: signal(false), name: gateName, range: gateRange };
  const histogramGate = { follow: signal(false), name: gateName, range: gateRange };
  const triggerGate = { follow: signal(false), name: gateName, range: gateRange };
  const statsRequest = computed(() => {
    if (!props.showStats() && Window.get(AUTO_MEASURE_WINDOW_ID) === null) return null;
    const m = meta();
    const bounds = gateRange();
    if (!m || !bounds) return null;
    const [x0, x1] = bounds;
    const channels = channelIds(m.channels).filter((index) => props.visibleChannels()[index]);
    return {
      range: [x0, x1] as [number, number],
      channels,
      settings: settings(),
      key: `${x0}|${x1}|${channels.join(",")}|${mathRevision()}|${JSON.stringify(settings())}`,
    };
  });
  const statsData = signal<{
    key: string;
    range: [number, number];
    channels: number[];
    result: MeasurementResult;
  } | null>(null);
  let statsTimer: number | undefined;
  let statsBusy = false;
  let statsPending: { settings: MeasurementSettings; key: string; range: [number, number]; channels: number[] } | null = null;
  const runStatsQueue = async () => {
    if (statsBusy) return;
    statsBusy = true;
    try {
      while (statsPending) {
        const request = statsPending;
        statsPending = null;
        const result = await computeChannelStats(request.channels, request.range[0], request.range[1], request.settings);
        if (!statsPending && statsRequest()?.key === request.key) {
          statsData.set({
            key: request.key,
            range: request.range,
            channels: request.channels,
            result,
          });
        }
      }
    } finally {
      statsBusy = false;
      if (statsPending) void runStatsQueue();
    }
  };
  effect(() => {
    const request = statsRequest();
    clearTimeout(statsTimer);
    if (!request || request.range[0] >= request.range[1] || !request.channels.length ||
        statsData()?.key === request.key) {
      statsPending = null;
      return;
    }
    statsPending = request;
    statsTimer = setTimeout(() => {
      void runStatsQueue();
    }, 220);
  });
  effect(() => () => clearTimeout(statsTimer));

  const statsView = computed(() => {
    const request = statsRequest();
    if (!request) return { loading: false, message: t("scope.gateMissing"), rangeLabel: "", rows: [] };
    const data = statsData();
    const ready = data !== null && data.key === request.key;
    const span = request.range[1] - request.range[0];
    const message = !request.channels.length ? t("scope.gateChannels")
      : span <= 0 ? t("scope.gateZero")
      : ready && !data.result.rows.length ? t("scope.gateError")
      : ready && !data.result.rows.some(row => Number.isFinite(row[0])) ? t("scope.gateEmpty") : "";
    return {
      loading: !ready && !message,
      message,
      total: ready ? data.result.total : undefined,
      used: ready ? data.result.used : undefined,
      pair: gatePair(),
      interval: (statsGate() ?? 0) > 0 ? span : undefined,
      rangeLabel: `${formatTimeAdaptive(request.range[0], 12)} – ${formatTimeAdaptive(request.range[1], 12)}`,
      rows: ready
        ? data.channels.map((channel, index) => ({
            channel,
            values: data.result.rows[index] ?? [],
          }))
        : [],
    };
  });

  const hoverInfo = computed<HoverInfo | null>(() => {
    const [x0, x1] = currentRange();
    return buildHoverInfo({
      frac: cursorFrac(),
      meta: meta(),
      dataLength: store.length(),
      plotWidth,
      plotHeight,
      lanes: lanes(),
      laneAtY,
      laneRanges: laneRanges(),
      lanePixelBounds,
      x0,
      x1,
      sample: sampleChannel,
    });
  });

  const overWaveform = computed(() => {
    const [x0, x1] = currentRange();
    return hitsWaveformEnvelope({
      frac: cursorFrac(),
      meta: meta(),
      plotWidth,
      plotHeight,
      lanes: lanes(),
      laneAtY,
      laneRanges: laneRanges(),
      lanePixelBounds,
      x0,
      x1,
      sample: sampleChannel,
      extent: (channel, time, halfSpan) => {
        const skew = skewForChannel(channel);
        const i0 = store.lowerBound(time - halfSpan - skew);
        const i1 = store.upperBound(time + halfSpan - skew);
        if (!(i1 > i0)) return [NaN, NaN];
        return store.extent(channel, i0, i1);
      },
    });
  });

  const markerLabel = computed(() => {
    const state = guides();
    const visible = new Set(state.frames.filter(f => !f.hidden).map(f => f.id));
    const lines = state.lines.filter(l => l.frame === undefined || visible.has(l.frame));
    const dimensions = state.dimensions.filter(d => lines.some(l => l.id === d.a));
    return [
      ...state.frames.filter(f => !f.hidden).map(f => f.name),
      ...notes.items().filter(a => !a.hidden).map(a => notes.title(a) + " " + notes.readout(a)),
      ...lines.map(line => guideText(line, voltageText)),
      ...dimensions.map(d => dimensionText(lines, d)),
    ].join(t("common.listSeparator"));
  });

  const triggerMarkerLabel = computed(() => {
    const marker = triggerMarker();
    return marker === null ? "" : t(marker.statistic ? "measure.marker" : "scope.triggerMarker", { time: formatTimeAdaptive(marker.time) });
  });

  const cursorLabel = computed(() => {
    const [x0, x1] = currentRange();
    const base = buildCursorLabel(
      lanes(),
      meta() !== null,
      x0,
      x1,
      hoverInfo(),
      markerLabel(),
      channelCount(),
      voltageText,
    );
    const marker = triggerMarkerLabel();
    return marker ? `${base}；${marker}` : base;
  });

  const onLaneGrant = (laneIndex: number, e: GestureResponderEvent) => {
    const entries = laneEntries();
    const entriesCount = entries.length;
    if (!(viewportH() > 0) || entriesCount <= 1) return false;
    const heights = laneHeightsPx();
    let above = 0;
    for (let i = 0; i < laneIndex; i++) above += heights[i] ?? 0;
    const rowTop = e.pageY - e.locationY;
    laneDrag = {
      from: laneIndex,
      containerTop: rowTop - above,
      heights: heights.slice(),
    };
    draggingLane.set(laneIndex);
    dropTarget.set(laneIndex);
    return true;
  };

  const onLaneMove = (e: GestureResponderEvent) => {
    const d = laneDrag;
    if (!d) return;
    const y = e.pageY - d.containerTop;
    let acc = 0;
    let target = d.heights.length - 1;
    for (let i = 0; i < d.heights.length; i++) {
      acc += d.heights[i] ?? 0;
      if (y < acc) {
        target = i;
        break;
      }
    }
    dropTarget.set(Math.max(0, Math.min(d.heights.length - 1, target)));
  };

  const onLaneRelease = () => {
    const d = laneDrag;
    const target = dropTarget();
    laneDrag = null;
    draggingLane.set(null);
    dropTarget.set(null);
    if (!d || target === null || target === d.from) return;
    const entries = laneEntries();
    const fromEntry = entries[d.from];
    const toEntry = entries[target];
    if (!fromEntry || !toEntry) return;
    const gs = props.groups().map((group) => group.slice());
    const hs = props.heights().slice();
    const fromG = fromEntry.groupIndex;
    const toG = toEntry.groupIndex;
    if (fromG < 0 || toG < 0 || fromG >= gs.length || toG >= gs.length) return;
    const oldHeights = laneHeightsPx();
    const from: Record<string, { top: number; height: number }> = {};
    let oldTop = 0;
    for (let i = 0; i < entries.length; i++) {
      const height = oldHeights[i] ?? 0;
      from[entries[i].channels.join(",")] = { top: oldTop, height };
      oldTop += height;
    }
    contentRef?.animateLayout({ type: "easeInEaseOut", duration: LANE_REORDER_MS });
    const [movedG] = gs.splice(fromG, 1);
    const [movedH] = hs.splice(fromG, 1);
    gs.splice(toG, 0, movedG);
    hs.splice(toG, 0, movedH ?? 1);
    props.groups.set(gs);
    props.heights.set(hs);
    cancelAnimationFrame(laneAnimFrame);
    laneAnim.set({ progress: 0, from });
    let start: number | null = null;
    const step = (time: number) => {
      if (start === null) start = time;
      const raw = Math.min(1, (time - start) / LANE_REORDER_MS);
      if (raw >= 1) {
        laneAnim.set(null);
        laneAnimFrame = undefined;
        return;
      }
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      laneAnim.set({ progress: eased, from });
      laneAnimFrame = requestAnimationFrame(step);
    };
    laneAnimFrame = requestAnimationFrame(step);
  };

  function onResizeGrant(laneIndex: number, e: GestureResponderEvent): boolean {
    const entries = laneEntries();
    if (laneIndex < 0 || laneIndex >= entries.length) return false;
    const unit = unitPx();
    if (!(unit > 0)) return false;
    const hs = props.heights();
    const fromGroup = entries[laneIndex].groupIndex;
    const startWeight = hs[fromGroup];
    const minHeight = Math.max(
      MIN_LANE_HEIGHT,
      entries[laneIndex].channels.length * MIN_CHANNEL_ROW_HEIGHT,
    );
    resizeDrag = {
      laneIndex,
      fromGroup,
      startY: e.pageY,
      startWeight: Number.isFinite(startWeight) && startWeight > 0 ? startWeight : 1,
      unit,
      minWeight: minHeight / unit,
    };
    draggingResize.set(laneIndex);
    return true;
  }

  const onResizeMove = (e: GestureResponderEvent) => {
    const d = resizeDrag;
    if (!d) return;
    const weight = Math.max(d.minWeight, d.startWeight + (e.pageY - d.startY) / d.unit);
    const current = props.heights();
    if (Math.abs((current[d.fromGroup] ?? 1) - weight) < 1e-6) return;
    const next = current.slice();
    next[d.fromGroup] = weight;
    props.heights.set(next);
  };

  const stopResize = () => {
    resizeDrag = null;
    draggingResize.set(null);
  };

  const resizeTop = (idx: number): number => {
    const bounds = lanePixelBounds(idx);
    return bounds.top + bounds.height - 5;
  };

  const plotCursor = (): "grab" | "grabbing" | "crosshair" | "col-resize" | "row-resize" | "move" => {
    const g = plotGesture();
    if (g === "pan") return "grabbing";
    if (g === "box") return "crosshair";
    if (g === "xLine") return "col-resize";
    if (g === "yLine") return "row-resize";
    if (g === "xArrow" || g === "yArrow") return "move";
    if (pairingSource() || props.pinMode() || props.boxZoom() || (props.annotate() && notes.tool() !== "select")) return "crosshair";
    if (props.annotate() && notes.hovering()) return "move";
    const hit = hoverHit();
    if (hit === "xLine") return "col-resize";
    if (hit === "yLine") return "row-resize";
    if (hit === "xArrow" || hit === "yArrow") return "move";
    if (overWaveform()) return "crosshair";
    return "grab";
  };

  const session = createSession(props.path, () => ({
    range: props.view(), visible: props.visibleChannels(), groups: props.groups(), heights: props.heights(),
    fit: props.fitUnits(), auto: props.autoRange(), smooth: props.smooth(), manual: props.manualRanges(),
    guides: guides(), annotations: notes.items(), gate: statsGate(), settings: settings(),
    slots: props.mathSlots(), reference: props.reference(),
  }), state => {
    if (state.reference.enabled && !props.referenceFiles().some(f => f.path === state.reference.path)) return false;
    invalidateSnaps();
    cancelViewAnimation();
    panel.set(null);
    props.pinMode.set(false);
    props.boxZoom.set(false);
    props.annotate.set(false);
    activeGuide.set(null);
    editingFrame.set(undefined);
    triggerMarker.set(null);
    props.onReferenceChange(state.reference);
    state.slots.forEach((slot, i) => props.onMathSlotChange(i, slot));
    props.groups.set(state.groups);
    props.heights.set(state.heights);
    props.visibleChannels.set(state.visible);
    props.fitUnits.set(state.fit);
    props.autoRange.set(state.auto);
    props.smooth.set(state.smooth);
    props.onManualRangesChange(state.manual);
    props.view.set(state.range);
    commit({ ...state.guides, nextId: Math.max(state.guides.nextId, guides().nextId) });
    notes.restore(state.annotations);
    statsGate.set(state.gate);
    settings.set(state.settings);
    return true;
  }, () => !!meta() && guidesReady && notes.ready() && !notes.busy() && !notes.draft() && !notes.drawing() && !drag);
  effect(() => () => session.dispose());

  // Re-render the actual viewport without transient controls, hover and
  // resize handles. Never save a transformed web preview of an older view.
  const exportPlot = async () => {
    if (!plotWidth || !plotHeight || displayRange() || laneAnim() || drag) throw new Error(t("report.busyPlot"));
    const left = gutterWidth() + Y_AXIS;
    const width = left + plotWidth;
    const height = plotHeight + AXIS_HEIGHT;
    const canvas = new OffscreenCanvas(width, height);
    const cx = canvas.getContext("2d");
    if (!cx) throw new Error("canvas unavailable");
    cx.fillStyle = theme().surface;
    cx.fillRect(0, 0, width, height);
    cx.font = "12px system-ui";
    cx.textBaseline = "middle";
    lanes().forEach((lane, index) => {
      const area = lanePixelBounds(index);
      cx.fillStyle = theme().muted;
      cx.textAlign = "right";
      cx.fillText(laneRangeText(index, "max"), left - 6, area.top + 9);
      cx.fillText(laneRangeText(index, "min"), left - 6, area.top + area.height - 9);
      cx.textAlign = "left";
      const dy = Math.min(17, area.height / lane.length);
      lane.forEach((channel, i) => {
        cx.fillStyle = channelColor(channel, isDark(theme()));
        const skew = props.skews()[channel] ?? 0;
        const label =
          channelLabel(channel, channelCount()) +
          "  " +
          (props.channelNames()[channel] ?? "") +
          (skew !== 0 ? `  ${formatSkew(skew)}` : "");
        cx.fillText(label, 10, area.top + area.height/2 + (i-(lane.length-1)/2)*dy, gutterWidth()-14);
      });
    });
    cx.save();
    cx.translate(left, 0);
    cx.beginPath();
    cx.rect(0, 0, plotWidth, plotHeight);
    cx.clip();
    drawWaveLanes(cx, plotWidth, plotHeight, { theme, meta, lanes, laneRanges, laneHeightsPx,
      laneAnim, displayRange, currentRange, smooth: props.smooth, interactive: () => false, requireCurrent: true });
    drawScopeOverlay(cx, {
      width: plotWidth, height: plotHeight, theme, meta, guides, guideY, displayRange, currentRange,
      channelLanes, voltToY, voltageText, sample: sampleChannel, triggerMarker, pinHint: () => null,
      activeGuide: () => null, pair: () => null, onGuideRegions: () => {}, boxSelection: () => null,
      hoverInfo: () => null, frameOverlay: () => ({
        frames: frameRects(), editing: undefined, hovered: undefined, selection: new Set<number>(),
      }),
    });
    drawAnnotations(cx, { width: plotWidth, height: plotHeight, theme: theme(), range: currentRange(),
      y: p => guideY(p.channel, p.value), readout: notes.readout }, notes.visible());
    cx.restore();
    cx.translate(0, plotHeight);
    drawSharedXAxis(cx, { width, theme, meta, gutterWidth, displayRange, currentRange });
    const blob = await canvas.convertToBlob({ type: "image/png", scale: 2 });
    return new Uint8Array(await blob.arrayBuffer());
  };

  let overviewWidth = 0;
  let overviewOffset = 0;
  const seekOverview = (x: number, start: boolean) => {
    const span = meta()?.span ?? 0;
    if (!span || !overviewWidth) return;
    const [left, right] = currentRange();
    const time = x * span / overviewWidth;
    if (start) {
      cancelViewAnimation();
      overviewOffset = time >= left && time <= right && right-left < span ? time - (left+right)/2 : 0;
    }
    const half = (right-left >= span ? span * 0.1 : right-left) / 2;
    setViewRange(time - overviewOffset - half, time - overviewOffset + half);
  };

  return (
    <View
      testID="scope-chart"
      onLayout={(e) => {
        chartSize.set({ width: e.bounds.size.width, height: e.bounds.size.height });
      }}
      style={{
        flex: 1,
        flexDirection: "column",
        position: "relative",
        borderRadius: 12,
        borderWidth: 1,
        borderColor: "rgba(127,127,127,0.14)",
        backgroundColor: "rgba(127,127,127,0.02)",
        overflow: "hidden",
      }}
    >
      <If when={guideStorageError()}>
        <Text class="text-destructive" style={{ fontSize: 12, padding: 8 }}>{t("browser.guideError")}</Text>
      </If>
      <AnnotationBar notes={notes} container={chartSize} theme={theme} />
      <View
        testID="lanes-viewport"
        style={{ flex: 1, position: "relative" }}
        onLayout={(e) => {
          viewportH.set(e.bounds.size.height);
        }}
      >
        <Scroll
          ref={(node) => {
            scrollRef = node;
          }}
          style={{ flex: 1 }}
        >
          <View
            ref={(node) => {
              contentRef = node;
            }}
            style={{ height: contentHeight(), width: "100%", flexDirection: "row" }}
          >
        <View
          testID="channel-labels"
          style={{ width: gutterWidth(), height: contentHeight(), flexDirection: "column" }}
        >
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const info = entry();
              const channels = info.channels;
              const idx = () => laneIndex();
              const total = () => laneEntries().length;
              const many = channels.length > 1;
              return (
                <View
                  testID={`lane-label-${idx() + 1}`}
                  accessibilityLabel={channels.map((c) => channelLabel(c, channelCount())).join(" + ")}
                  style={{
                    height: laneHeightsPx()[idx()] ?? 0,
                    position: "relative",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingLeft: 8,
                    paddingRight: 8,
                    cursor: draggingLane() === idx() ? "grabbing" : "grab",
                    transitionProperty: "background-color, border-color, opacity, transform",
                    transitionDuration: 160,
                    transitionTimingFunction: "ease-out",
                    transform: draggingLane() === idx() ? "scale(1.01)" : "none",
                    backgroundColor:
                      draggingLane() !== null && dropTarget() === idx() && draggingLane() !== idx()
                        ? "rgba(59,130,246,0.14)"
                        : "transparent",
                    opacity: draggingLane() !== null && draggingLane() !== idx() ? 0.45 : 1,
                    borderBottomWidth: idx() < total() - 1 ? 1 : 0,
                    borderBottomColor: theme().grid,
                    zIndex: draggingLane() === idx() ? 2 : 1,
                  }}
                  hoverStyle={draggingLane() === null ? { backgroundColor: "rgba(127,127,127,0.08)" } : undefined}
                  onStartShouldSetResponder={() => true}
                  onResponderGrant={(e) => onLaneGrant(idx(), e)}
                  onResponderMove={(e) => onLaneMove(e)}
                  onResponderRelease={() => onLaneRelease()}
                  onResponderTerminate={() => {
                    laneDrag = null;
                    draggingLane.set(null);
                    dropTarget.set(null);
                  }}
                >
                  <View
                    style={{
                      flexDirection: "column",
                      flex: 1,
                      alignSelf: "stretch",
                      justifyContent: "center",
                      gap: many ? 6 : 0,
                      overflow: "hidden",
                    }}
                  >
                    <Each of={channels}>
                      {(channel) => {
                        const ink = () => channelColor(channel(), isDark(theme()));
                        const skewText = () => formatSkew(props.skews()[channel()] ?? 0);
                        return (
                          <View
                            testID={`channel-label-${channel()}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "stretch",
                              gap: 6,
                              flex: many ? undefined : 1,
                              minHeight: 0,
                              overflow: "hidden",
                            }}
                          >
                            <View
                              style={{
                                width: 3,
                                borderRadius: 2,
                                backgroundColor: ink(),
                                opacity: 0.9,
                                alignSelf: many ? "center" : "stretch",
                                height: many ? 20 : undefined,
                              }}
                            />
                            <View
                              style={{
                                flexDirection: "column",
                                flex: 1,
                                minWidth: 0,
                                justifyContent: "center",
                                gap: 1,
                                overflow: "hidden",
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 5 }}>
                                <Text style={{ fontSize: many ? 10 : 12, fontWeight: "700", color: ink() }}>
                                  {channelLabel(channel(), channelCount())}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: many ? 9 : 11,
                                    fontWeight: "600",
                                    color: ink(),
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {formatReadout(channel())}
                                </Text>
                              </View>
                              <Text
                                testID={`channel-name-label-${channel()}`}
                                class="text-muted-foreground"
                                style={{ fontSize: many ? 9 : 10, fontWeight: "500", color: token("muted-foreground") }}
                              >
                                {props.channelNames()[channel()] ?? defaultChannelName(channel(), channelCount())}
                              </Text>
                              <If when={skewText() !== ""}>
                                <Text
                                  testID={`lane-skew-${channel()}`}
                                  class="text-muted-foreground"
                                  style={{
                                    fontSize: many ? 9 : 10,
                                    fontWeight: "600",
                                    color: token("muted-foreground"),
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {skewText()}
                                </Text>
                              </If>
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              );
            }}
          </Each>
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const idx = () => laneIndex();
              return (
                <>
                  <View
                    testID={`lane-resize-${idx() + 1}`}
                    accessibilityLabel={t("scope.resizeLane")}
                    role="button"
                    style={{
                      position: "absolute",
                      left: 0,
                      width: gutterWidth(),
                      top: resizeTop(idx()),
                      height: 10,
                      zIndex: 4,
                      cursor: "row-resize",
                      justifyContent: "center",
                      alignItems: "center",
                      backgroundColor:
                        draggingResize() === idx()
                          ? "rgba(59,130,246,0.16)"
                          : hoveredResize() === idx()
                            ? "rgba(127,127,127,0.08)"
                            : "transparent",
                      transitionProperty: "colors",
                      transitionDuration: 140,
                      transitionTimingFunction: "ease-out",
                    }}
                    onMouseEnter={() => hoveredResize.set(idx())}
                    onMouseLeave={() => {
                      if (hoveredResize() === idx()) hoveredResize.set(null);
                    }}
                    onStartShouldSetResponder={() => true}
                    onResponderGrant={(e) => {
                      onResizeGrant(idx(), e);
                      return true;
                    }}
                    onResponderMove={(e) => onResizeMove(e)}
                    onResponderRelease={stopResize}
                    onResponderTerminate={stopResize}
                  >
                    <View
                      style={{
                        width: 34,
                        height: 3,
                        borderRadius: 2,
                        backgroundColor:
                          draggingResize() === idx()
                            ? "#3b82f6"
                            : hoveredResize() === idx()
                              ? "rgba(59,130,246,0.85)"
                              : "rgba(127,127,127,0.5)",
                        opacity: draggingResize() === idx() || hoveredResize() === idx() ? 1 : 0.78,
                        transform:
                          draggingResize() === idx()
                            ? "scale(1.55, 1.5)"
                            : hoveredResize() === idx()
                              ? "scale(1.25)"
                              : "none",
                        transitionProperty: "all",
                        transitionDuration: 140,
                        transitionTimingFunction: "ease-out",
                      }}
                    />
                  </View>
                </>
              );
            }}
          </Each>
        </View>

        <View testID="y-axis-labels" style={{ width: Y_AXIS, height: contentHeight(), flexDirection: "column" }}>
          <Each of={laneEntries()} key={(entry) => entry.channels.join(",")}>
            {(entry, laneIndex) => {
              const idx = () => laneIndex();
              // The key is the lane's channels, so a range set by hand follows the lane when reordered.
              const laneKey = entry().channels.join(",");
              const isManual = () => laneKey in props.manualRanges();
              const isEditing = (which: "min" | "max") => {
                const edit = rangeEdit();
                return edit !== null && edit.laneKey === laneKey && edit.which === which;
              };
              const labelFor = (which: "min" | "max") => {
                const text = laneRangeText(idx(), which);
                return isManual()
                  ? t(which === "max" ? "scope.range.manualMax" : "scope.range.manualMin", { value: text })
                  : t(which === "max" ? "scope.range.editMax" : "scope.range.editMin");
              };
              // While a value is being typed, the unit it is typed in stays put even if the lane's changes.
              const unitSuffix = () => {
                const edit = rangeEdit();
                if (edit && edit.laneKey === laneKey) return edit.unit.suffix;
                return (laneUnits()[idx()] ?? DEFAULT_VOLTAGE_UNIT).suffix;
              };
              return (
                <View
                  style={{
                    height: laneHeightsPx()[idx()] ?? 0,
                    alignItems: "flex-end",
                    justifyContent: "space-between",
                    paddingRight: 4,
                    paddingTop: 1,
                    paddingBottom: 1,
                  }}
                >
                  <LaneRangeLabel
                    testID={`y-max-${idx() + 1}`}
                    value={() => laneRangeText(idx(), "max")}
                    manual={isManual}
                    editing={() => isEditing("max")}
                    draft={rangeDraft}
                    unit={unitSuffix}
                    label={labelFor("max")}
                    onStart={() => startRangeEdit(laneKey, "max")}
                    onChange={(value) => rangeDraft.set(value)}
                    onCommit={commitRangeEdit}
                    onCancel={cancelRangeEdit}
                    onFocus={onRangeEditorFocus}
                    onContextMenu={(at) => openRangeMenu(laneKey, at)}
                  />
                  <LaneRangeLabel
                    testID={`y-min-${idx() + 1}`}
                    value={() => laneRangeText(idx(), "min")}
                    manual={isManual}
                    editing={() => isEditing("min")}
                    draft={rangeDraft}
                    unit={unitSuffix}
                    label={labelFor("min")}
                    onStart={() => startRangeEdit(laneKey, "min")}
                    onChange={(value) => rangeDraft.set(value)}
                    onCommit={commitRangeEdit}
                    onCancel={cancelRangeEdit}
                    onFocus={onRangeEditorFocus}
                    onContextMenu={(at) => openRangeMenu(laneKey, at)}
                  />
                </View>
              );
            }}
          </Each>
        </View>

        <View
          style={{ flex: 1, height: contentHeight(), position: "relative" }}
          onLayout={(e) => {
            plotWidthPx.set(e.bounds.size.width);
          }}
        >
          <Canvas
            testID="scope-plot"
            role="image"
            accessibilityLabel={cursorLabel()}
            style={{ ...FILL, cursor: plotCursor() }}
            onWheel={(e) => handleWheel(e)}
            onPinch={(e) => handlePinch(e.delta, e.position.x)}
            onMouseMove={(e) => {
              if (pairingSource()) {
                setPairTarget(e.position.x, e.position.y);
                return;
              }
              if (drag || notes.drawing()) return;
              updateCursor(e.position.x, e.position.y);
            }}
            onMouseLeave={() => {
              cursorFrac.set(null);
              hoverHit.set(null);
              pairCursor.set(null);
              hoveredFrame.set(undefined);
              notes.hovering.set(false);
              if (!drag) activeGuide.set(null);
            }}
            onContextMenu={(e) => openGuideMenu(e.position.x, e.position.y, e.pagePosition)}
            onStartShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onResponderGrant={(e) => onGrant(e)}
            onResponderMove={(e) => onMove(e)}
            onResponderRelease={() => finishDrag(true)}
            onResponderTerminate={() => finishDrag(false)}
            draw={(cx, { width, height }) => {
              plotWidth = width;
              plotHeight = height;
              if (!(width > 0) || !(height > 0) || !meta()) return;
              // Traces go on the same canvas as the overlay: guide label
              // halos are glyph-shaped strokes that can only erase pixels
              // drawn earlier here, so the waves must be beneath them.
              drawWaveLanes(cx, width, height, {
                theme,
                meta,
                lanes,
                laneRanges,
                laneHeightsPx,
                laneAnim,
                displayRange,
                currentRange,
                interactive,
                smooth: props.smooth,
              });
              const drawNotes = () => notes.setRegions(drawAnnotations(cx, {
                width, height, theme: theme(), range: displayRange() ?? currentRange(),
                y: p => guideY(p.channel, p.value), readout: notes.readout,
              }, notes.visible(), props.annotate() ? notes.active() : undefined));
              // In measurement mode, guides and their hit targets stay on top.
              if (!props.annotate()) drawNotes();
              drawScopeOverlay(cx, {
                width,
                height,
                theme,
                meta,
                guides,
                guideY,
                pinHint: () => {
                  const source = pairingSource();
                  if (!source) return pinHint();
                  return pairCursor()?.blocked ? t("guide.mismatch") : t("guide.quick", { name: source.label });
                },
                frameOverlay: () => ({
                  frames: frameRects(), editing: editingFrame(), hovered: hoveredFrame(), selection: selection(),
                }),
                activeGuide: () => pairingSource()
                  ? pairCursor()?.targetId ?? pairingSource()?.id ?? null : activeGuide(),
                onGuideRegions: next => { regions = next; },
                displayRange,
                currentRange,
                channelLanes,
                voltToY,
                voltageText,
                sample: sampleChannel,
                triggerMarker,
                boxSelection,
                hoverInfo,
                pair: () => {
                  const source = pairingSource();
                  const cursor = pairCursor();
                  if (!source || !cursor || !(plotWidth > 0) || !(plotHeight > 0)) return null;
                  if (cursor.blocked || cursor.targetId === source.id) return null;
                  const target = guides().lines.find(l => l.id === cursor.targetId);
                  const horizontal = source.axis === "x";
                  const point = target ?? (horizontal ? { value: xToTime(cursor.x, plotWidth), channel: -1 } : anchorAtY(cursor.y));
                  if (!point) return null;
                  const delta = Math.abs(point.value - source.value);
                  const readout = horizontal ? "Δt " + formatTimeAdaptive(delta, 6)
                    : "ΔV " + formatVoltage(delta, voltageUnitFor(delta, delta));
                  return {
                    axis: source.axis, fromValue: source.value, fromChannel: source.channel,
                    x: horizontal ? timeToX(point.value, plotWidth) : cursor.x,
                    y: horizontal ? cursor.y : voltToY(point.channel, point.value, plotHeight),
                    targetId: cursor.targetId, readout: (target?.label ?? t("guide.new")) + "   " + readout,
                  };
                },
              });
              if (props.annotate()) drawNotes();
              const marked = endpointHighlight();
              const pair = gatePair();
              if (marked !== null && pair && !displayRange()) {
                const row = statsView().rows.find(r => r.channel === marked);
                const dim = guides().dimensions.find(d => d.id === pair.id);
                const frame = guides().lines.find(l => l.id === dim?.a)?.frame;
                const box = frameRects().find(f => f.frame.id === frame)?.rect;
                if (row) pair.range.forEach((time, i) => {
                  const value = row.values[20 + i];
                  if (!Number.isFinite(value)) return;
                  const x = timeToX(time, width);
                  const y = guideY(marked, value);
                  if (y === null || x < 0 || x > width || (frame !== undefined && (!box || !contains(box, x, y)))) return;
                  cx.beginPath();
                  cx.arc(x, y, 4.5, 0, Math.PI * 2);
                  cx.fillStyle = channelColor(marked, isDark(theme()));
                  cx.fill();
                  cx.strokeStyle = theme().surface;
                  cx.lineWidth = 1.5;
                  cx.stroke();
                });
              }
            }}
          />
        </View>
          </View>
        </Scroll>
      </View>

      <Canvas
        testID="time-overview" role="image" accessibilityLabel={t("measure.overview")}
        style={{ height: 16, marginLeft: gutterWidth() + Y_AXIS, cursor: "grab" }}
        onStartShouldSetResponder={() => true}
        onResponderGrant={e => { seekOverview(e.locationX, true); return true; }}
        onResponderMove={e => seekOverview(e.locationX, false)}
        draw={(cx, { width }) => {
          overviewWidth = width;
          const span = meta()?.span ?? 0;
          if (span <= 0 || width <= 0) return;
          const x = (time: number) => width * time / span;
          const [left, right] = displayRange() ?? currentRange();
          cx.fillStyle = theme().grid;
          cx.fillRect(0, 4, width, 8);
          cx.fillStyle = "rgba(59,130,246,0.22)";
          cx.fillRect(x(left), 2, Math.max(3, x(right-left)), 12);
          cx.strokeStyle = "#4585dc";
          cx.lineWidth = 1;
          cx.strokeRect(x(left)+0.5, 2.5, Math.max(2, x(right-left)-1), 11);
          cx.fillStyle = "#8465dc";
          for (const f of guides().frames) if (!f.hidden) cx.fillRect(x(f.start), 6, Math.max(2, x(f.end-f.start)), 4);
          cx.fillStyle = "#0d9488";
          for (const n of notes.visible()) if (n.kind === "bookmark") cx.fillRect(x(n.points[0].time), 3, 2, 10);
          const marker = triggerMarker();
          if (marker) { cx.fillStyle = "#db7918"; cx.fillRect(x(marker.time), 1, 2, 14); }
        }}
      />
      <Canvas
        testID="shared-x-axis"
        style={{ height: AXIS_HEIGHT }}
        draw={(cx, { width }) => {
          drawSharedXAxis(cx, {
            width,
            theme,
            meta,
            gutterWidth,
            displayRange,
            currentRange,
          });
        }}
      />

      <AutoMeasurePanel
        open={props.showStats}
        stats={statsView}
        highlight={endpointHighlight}
        settings={settings}
        onJump={(time, channel, duration) => {
          const pad = Math.max(duration, (meta()?.step ?? 0) * 4);
          triggerMarker.set({ time, channels: [channel], statistic: true });
          setViewRange(time - pad, time + duration + pad);
        }}
        gate={statsGate}
        gates={statsGates}
        channelNames={props.channelNames}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onStatsOpenChange}
      />

      <SpectrumPanel
        gate={spectrumGate}
        open={props.showSpectrum}
        range={rangeView}
        visibleChannels={props.visibleChannels}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onSpectrumOpenChange}
      />

      <ReportPanel
        exportPlot={exportPlot}
        session={session}
        open={props.showReport}
        settings={settings}
        gateRange={gateRange}
        gateName={gateName}
        range={rangeView}
        visibleChannels={props.visibleChannels}
        channelNames={props.channelNames}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onReportOpenChange}
      />

      <TriggerPanel
        gate={triggerGate}
        open={props.showTrigger}
        range={fullRangeView}
        visibleChannels={props.visibleChannels}
        theme={theme}
        container={chartSize}
        onJump={(time, channels) => {
          triggerMarker.set({ time, channels });
          jumpToEvent(time);
        }}
        onOpenChange={props.onTriggerOpenChange}
      />

      <HistogramPanel
        gate={histogramGate}
        open={props.showHistogram}
        range={rangeView}
        fullRange={fullRangeView}
        visibleChannels={props.visibleChannels}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onHistogramOpenChange}
      />

      <MathPanel
        open={props.showMath}
        slots={props.mathSlots}
        activeSlot={props.activeMathSlot}
        reference={props.reference}
        referenceFiles={props.referenceFiles}
        container={chartSize}
        theme={theme}
        onOpenChange={props.onMathOpenChange}
        onActiveSlotChange={props.onActiveMathSlotChange}
        onSlotChange={props.onMathSlotChange}
        onReferenceChange={props.onReferenceChange}
      />

      <AnnotationPanel notes={notes} theme={theme} container={chartSize} />
      <GuidePanel
        mode={panel}
        state={globalGuides}
        allGuides={guides}
        renameFrame={renameFrame}
        onUpdateFrame={updateFrame}
        onReleaseFrame={release}
        onJumpFrame={jumpFrame}
        container={chartSize}
        channels={channelCount}
        theme={theme}
        unit={channel => laneUnits()[channelLanes()[channel]] ?? DEFAULT_VOLTAGE_UNIT}
        voltage={voltageText}
        onLink={toggleLink}
        onEdit={line => {
          const state = guides();
          if (linkedPair(state, line.id) && state.lines.find(l => l.id === line.id)?.value !== line.value) {
            const next = linkedMove(state, line, meta()?.span ?? 0, false);
            if (!next) return false;
            commit(next);
          } else replaceLine(line);
          panel.set({ kind: "list" });
          return true;
        }}
        onPair={addDimension}
        onRemove={removeItem}
        onHistory={guideHistory}
        canUndo={() => undoGuides().length > 0}
        canRedo={() => redoGuides().length > 0}
        onOrder={setDimensionOrder}
        onJump={jumpToGuide}
        onJumpDimension={jumpToDimension}
        onColor={line => replaceLine(line)}
        onDimensionColor={(d, color) => replaceDimension({ ...d, color })}
      />
    </View>
  );
}
