import { Canvas, computed, effect, pixelRatio, Scroll, signal, Text, token, View, type Accessor, type GestureResponderEvent, type Signal, type ViewRef, type WheelEvent } from "nsh";
import { Window, type MenuItem } from "nsh/desktop";
import { isDark, resolveTheme } from "nsh-o11y";
import {
  channelColor,
  channelIds,
  channelLabel,
  clampView,
  computeChannelStats,
  emptyMeasureState,
  formatTimeAdaptive,
  formatTimeValue,
  mathRevision,
  meta,
  prefetchView,
  sampleChannel,
  store,
  totalChannelCount,
  zoomRange,
  type AnnotationAnchor,
  type AnnotationDrawTool,
  type AnnotationShapeDraft,
  type AnnotationState,
  type WaveAnnotation,
  type CursorLine,
  type MathConfig,
  type MeasureState,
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
  buildAnnotationLabel,
  buildCursorLabel,
  buildHoverInfo,
  buildMarkerLabel,
  hitTestMeasurement,
  hitsWaveformEnvelope,
} from "./scope/labels";
import {
  ANNOTATION_SHAPE_META,
  DRAW_TOOL_SHAPES,
  annotationDrawHint,
  annotationShapeLabel,
  hitTestAnnotation,
} from "./scope/annotations";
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
import type { AnnotationPreview, HoverInfo, LaneEntry, PlotHit, PlotRange, TriggerMarker } from "./scope/types";
import { t } from "nsh/i18n";
import { AutoMeasurePanel, AUTO_MEASURE_WINDOW_ID } from "./AutoMeasurePanel";
import { SpectrumPanel } from "./SpectrumPanel";
import { ReportPanel } from "./ReportPanel";
import { TriggerPanel } from "./TriggerPanel";
import { HistogramPanel } from "./HistogramPanel";
import { MathPanel, type ReferenceFile } from "./MathPanel";
import { defaultChannelName } from "./i18n";
import { AnnotationPanel } from "./AnnotationPanel";
import { openContextMenu } from "./ui/ContextMenu";

const FILL = { position: "absolute" as const, left: 0, top: 0, right: 0, bottom: 0 };

export interface ScopeChartProps {
  groups: Signal<number[][]>;
  heights: Signal<number[]>;
  visibleChannels: Accessor<boolean[]>;
  fitUnits: Signal<number>;
  channelNames: Accessor<string[]>;
  view: Signal<[number, number] | null>;
  measurement: Signal<MeasureState>;
  annotations: Signal<AnnotationState>;
  annotationsOpen: Signal<boolean>;
  onAddAnnotation: (
    time: number,
    endTime?: number | null,
    labelFy?: number | null,
    labelAnchor?: AnnotationAnchor | null,
  ) => void;
  onAddShapeAnnotation: (draft: AnnotationShapeDraft) => void;
  onEditAnnotation: (id: number) => void;
  onDeleteAnnotation: (id: number) => void;
  onClearAnnotations: () => void;
  autoRange: Accessor<boolean>;
  smooth: Accessor<boolean>;
  annotationTool: Signal<AnnotationDrawTool | null>;
  boxZoom: Signal<boolean>;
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
}

type PlotGesture = "pan" | "box" | "shape" | "xLine" | "yLine" | "xArrow" | "yArrow";

/** Offline oscilloscope: stacked lanes (or merged overlay), labels on the left, one shared time axis, wheel/pinch zoom, drag pan and per-channel hover readout. */
export function ScopeChart(props: ScopeChartProps) {
  const theme = computed(() => resolveTheme(undefined, "system-ui", 11));
  const channelCount = computed(() => meta()?.channels ?? 0);
  const cursorFrac = signal<{ fx: number; fy: number } | null>(null);
  const boxSelection = signal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const shapePreview = signal<AnnotationPreview | null>(null);
  let plotWidth = 0;
  let plotHeight = 0;
  let drag:
    | { kind: "pan"; startX: number; range: [number, number]; lastX: number; lastY: number }
    | { kind: "box"; startX: number; startY: number }
    | { kind: "shape"; tool: AnnotationDrawTool; startX: number; startY: number; points: { x: number; y: number }[] }
    | { kind: "xLine" | "yLine"; lineId: number; startX: number; range: [number, number] }
    | { kind: "xArrow" | "yArrow"; startX: number; range: [number, number] }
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

  const jumpToAnnotation = (annotation: WaveAnnotation) => {
    const m = meta();
    if (!m || !(m.span > 0)) return;
    cancelViewAnimation();
    let start = annotation.time;
    let end = annotation.endTime ?? annotation.time;
    if (annotation.points) {
      for (const point of annotation.points) {
        if (point.time < start) start = point.time;
        if (point.time > end) end = point.time;
      }
    }
    if (!(end > start)) end = start;
    const current = currentRange();
    const currentSpan = current[1] - current[0];
    const baseSpan = Math.min(m.span, Math.max(m.step * 10, m.span * 0.1));
    const rangeSpan = end - start;
    const span = Math.min(
      m.span,
      Math.max(
        m.step * 2,
        rangeSpan > 0 ? Math.max(baseSpan, rangeSpan * 1.4) : Math.min(baseSpan, currentSpan),
      ),
    );
    const center = (start + end) / 2;
    markInteractive();
    props.view.set(clampView(center - span / 2, center + span / 2, m.span, m.step));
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
    return computeLaneRanges(m, lanes(), props.autoRange(), currentRange());
  });

  const channelLanes = computed<number[]>(() =>
    buildChannelLanes(totalChannelCount(channelCount()), lanes()),
  );

  const channelArea = (
    channel: number,
  ): { top: number; height: number; padY: number; traceHeight: number; y0: number; y1: number } | null => {
    const ls = lanes();
    const lane = channelLanes()[channel];
    if (lane < 0 || lane >= ls.length) return null;
    const range = laneRanges()[lane];
    if (!range) return null;
    const bounds = lanePixelBounds(lane);
    if (!(bounds.height > 0)) return null;
    const padY = Math.min(7, bounds.height * 0.08);
    const traceHeight = Math.max(1, bounds.height - padY * 2);
    return { top: bounds.top, height: bounds.height, padY, traceHeight, y0: range.y0, y1: range.y1 };
  };

  const anchorAtY = (y: number): AnnotationAnchor | null => {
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
    const v = which === "min" ? r.min : r.max;
    return Number.isFinite(v) ? v.toFixed(3) : "–";
  };

  const updateCursor = (x: number, y: number) => {
    if (!(plotWidth > 0) || !(plotHeight > 0)) return;
    if (props.boxZoom() || displayRange() !== null) {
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

  const addCursorLine = (mode: "x" | "y", x: number, y: number) => {
    if (!(plotWidth > 0) || !(plotHeight > 0)) return;
    const m = meta();
    if (!m) return;
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    if (!(span > 0)) return;
    const fx = Math.min(1, Math.max(0, x / plotWidth));
    const fy = Math.min(1, Math.max(0, y / plotHeight));
    const time = x0 + fx * span;
    const prev = props.measurement();
    let maxSeq = 0;
    for (const existing of prev.lines) {
      if (existing.mode !== mode) continue;
      const seq = Number(existing.label.slice(1));
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
    const label = `${mode.toUpperCase()}${maxSeq + 1}`;
    let line: CursorLine;
    if (mode === "x") {
      line = { id: prev.nextId, label, mode, time, channel: -1, value: 0 };
    } else {
      const lane = laneAtY(y);
      const laneChannels = lane >= 0 ? lanes()[lane] : undefined;
      if (!laneChannels || !laneChannels.length) return;
      const channel = laneChannels[0];
      const value = yToVolt(channel, y, plotHeight);
      if (!Number.isFinite(value)) return;
      line = { id: prev.nextId, label, mode, time, channel, value };
    }
    const hasMode = prev.lines.some((l) => l.mode === mode);
    const clampPos = (v: number) => Math.min(0.9, Math.max(0.1, v));
    props.measurement.set({
      lines: [...prev.lines, line],
      nextId: prev.nextId + 1,
      arrowX: mode === "y" && !hasMode ? clampPos(fx) : prev.arrowX,
      arrowY: mode === "x" && !hasMode ? clampPos(fy) : prev.arrowY,
      arrowTime: mode === "y" && !hasMode ? time : prev.arrowTime,
      arrowAnchor: mode === "x" && !hasMode ? anchorAtY(y) : prev.arrowAnchor,
    });
  };

  const removeCursorLine = (id: number) => {
    const state = props.measurement();
    props.measurement.set({ ...state, lines: state.lines.filter((line) => line.id !== id) });
  };

  const openMeasureMenu = (x: number, y: number, at: { x: number; y: number }) => {
    const state = props.measurement();
    const [x0, x1] = currentRange();
    const span = x1 - x0;
    const time = span > 0 && plotWidth > 0 ? xToTime(x, plotWidth) : 0;
    const labelFy = plotHeight > 0 ? Math.max(0, Math.min(1, y / plotHeight)) : null;
    const annotationHit = hitTestAnnotation({
      x,
      y,
      plotWidth,
      plotHeight,
      state: props.annotations(),
      x0,
      x1,
      voltToY: (channel, value) => {
        const lane = channelLanes()[channel] ?? -1;
        return lane >= 0 ? voltToY(channel, value, plotHeight) : NaN;
      },
    });
    const items: MenuItem[] = [
      { label: t("scope.menu.addX"), onSelect: () => addCursorLine("x", x, y) },
      { label: t("scope.menu.addY"), onSelect: () => addCursorLine("y", x, y) },
      { type: "separator" },
      {
        label: t(ANNOTATION_SHAPE_META.text.menuKey),
        onSelect: () => props.onAddAnnotation(time, null, labelFy, anchorAtY(y)),
      },
      ...DRAW_TOOL_SHAPES.map((shape) => ({
        label: t(ANNOTATION_SHAPE_META[shape].menuKey),
        onSelect: () => props.annotationTool.set(shape),
      })),
      { type: "separator" },
    ];
    if (annotationHit) {
      const name = annotationHit.text || annotationShapeLabel(annotationHit.shape);
      items.push(
        { label: t("scope.menu.editAnnotation", { name }), onSelect: () => props.onEditAnnotation(annotationHit.id) },
        { label: t("scope.menu.deleteAnnotation", { name }), onSelect: () => props.onDeleteAnnotation(annotationHit.id) },
        { type: "separator" },
      );
    }
    const annotationItems = props.annotations().items;
    items.push({
      label: t("scope.menu.annotationList", { count: annotationItems.length }),
      onSelect: () => props.annotationsOpen.set(!props.annotationsOpen()),
    });
    if (annotationItems.length > 0) {
      const latest = annotationItems.reduce((a, b) => (b.id > a.id ? b : a));
      items.push(
        { label: t("scope.menu.undoAnnotation"), onSelect: () => props.onDeleteAnnotation(latest.id) },
        { label: t("scope.menu.clearAnnotations"), onSelect: () => props.onClearAnnotations() },
      );
    }
    if (state.lines.length > 0) {
      items.push({ type: "separator" });
      for (const line of state.lines) {
        items.push({ label: t("scope.menu.deleteCursor", { label: line.label }), onSelect: () => removeCursorLine(line.id) });
      }
    }
    items.push(
      { type: "separator" },
      { label: t("scope.menu.clearMarkers"), onSelect: () => props.measurement.set(emptyMeasureState()) },
    );
    openContextMenu(items, at);
  };

  const hitTestAt = (x: number, y: number): PlotHit | null => {
    if (!meta()) return null;
    return hitTestMeasurement({
      x,
      y,
      plotWidth,
      plotHeight,
      state: props.measurement(),
      laneOf: channelLanes(),
      timeToX,
      voltToY,
    });
  };

  const onGrant = (e: GestureResponderEvent) => {
    cancelViewAnimation();
    const tool = props.annotationTool();
    if (tool) {
      if (!(plotWidth > 0) || !(plotHeight > 0)) return false;
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      const point = { x, y };
      drag = { kind: "shape", tool, startX: x, startY: y, points: [point] };
      plotGesture.set("shape");
      shapePreview.set({ tool, x0: x, y0: y, x1: x, y1: y, points: [point] });
      cursorFrac.set(null);
      hoverHit.set(null);
      return true;
    }
    if (props.boxZoom() || e.modifiers?.shift === true) {
      if (!(plotWidth > 0) || !(plotHeight > 0)) return false;
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      drag = { kind: "box", startX: x, startY: y };
      plotGesture.set("box");
      boxSelection.set({ x0: x, y0: y, x1: x, y1: y });
      cursorFrac.set(null);
      hoverHit.set(null);
      return true;
    }
    const hit = hitTestAt(e.locationX, e.locationY);
    if (hit) {
      drag = { ...hit, startX: e.locationX, range: currentRange() };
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
    const d = drag;
    if (!d || !(plotWidth > 0)) return;
    if (d.kind === "shape") {
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      if (d.tool === "pen") {
        const last = d.points[d.points.length - 1];
        if ((!last || Math.hypot(x - last.x, y - last.y) >= 2) && d.points.length < 500) {
          d.points.push({ x, y });
        }
        shapePreview.set({ tool: d.tool, x0: d.startX, y0: d.startY, x1: x, y1: y, points: d.points.slice() });
      } else {
        shapePreview.set({ tool: d.tool, x0: d.startX, y0: d.startY, x1: x, y1: y, points: [] });
      }
      return;
    }
    if (d.kind === "box") {
      const x = Math.min(plotWidth, Math.max(0, e.locationX));
      const y = Math.min(plotHeight, Math.max(0, e.locationY));
      boxSelection.set({ x0: d.startX, y0: d.startY, x1: x, y1: y });
      return;
    }
    if (d.kind === "pan") {
      d.lastX = e.locationX;
      d.lastY = e.locationY;
      const dx = e.locationX - d.startX;
      if (Math.abs(dx) > 3) {
        const span = d.range[1] - d.range[0];
        const delta = -(dx / plotWidth) * span;
        setViewRange(d.range[0] + delta, d.range[1] + delta);
      }
      return;
    }
    const meas = props.measurement();
    if (d.kind === "xArrow") {
      props.measurement.set({
        ...meas,
        arrowY: Math.min(0.98, Math.max(0.02, e.locationY / plotHeight)),
        arrowAnchor: anchorAtY(e.locationY),
      });
      return;
    }
    if (d.kind === "yArrow") {
      props.measurement.set({
        ...meas,
        arrowX: Math.min(0.98, Math.max(0.02, e.locationX / plotWidth)),
        arrowTime: xToTime(e.locationX, plotWidth),
      });
      return;
    }
    if (!("lineId" in d)) return;
    const index = meas.lines.findIndex((line) => line.id === d.lineId);
    if (index < 0) return;
    const line = meas.lines[index];
    let updated: CursorLine;
    if (d.kind === "xLine") {
      updated = { ...line, time: xToTime(e.locationX, plotWidth) };
    } else {
      const value = yToVolt(line.channel, e.locationY, plotHeight);
      if (!Number.isFinite(value)) return;
      updated = { ...line, value };
    }
    const lines = meas.lines.slice();
    lines[index] = updated;
    props.measurement.set({ ...meas, lines });
  };

  const finishDrag = (applyBox: boolean) => {
    const d = drag;
    drag = null;
    plotGesture.set(null);
    if (d?.kind === "pan") {
      updateCursor(d.lastX, d.lastY);
      return;
    }
    if (d?.kind === "shape") {
      const preview = shapePreview();
      shapePreview.set(null);
      if (!applyBox || !preview || !(plotWidth > 0) || !(plotHeight > 0)) return;
      const [x0, x1] = currentRange();
      const span = x1 - x0;
      if (!(span > 0)) return;
      const toTime = (px: number) => x0 + (Math.max(0, Math.min(plotWidth, px)) / plotWidth) * span;
      const toFy = (py: number) => Math.max(0, Math.min(1, py / plotHeight));
      const left = Math.max(0, Math.min(plotWidth, Math.min(preview.x0, preview.x1)));
      const right = Math.max(0, Math.min(plotWidth, Math.max(preview.x0, preview.x1)));
      const top = Math.max(0, Math.min(plotHeight, Math.min(preview.y0, preview.y1)));
      const bottom = Math.max(0, Math.min(plotHeight, Math.max(preview.y0, preview.y1)));
      let draft: AnnotationShapeDraft | null = null;
      if (d.tool === "range") {
        if (right - left < 6) return;
        const t1 = toTime(left);
        const t2 = toTime(right);
        draft = { shape: "range", time: Math.min(t1, t2), endTime: Math.max(t1, t2), box: null, points: null };
      } else if (d.tool === "rect" || d.tool === "ellipse") {
        if (right - left < 6 || bottom - top < 6) return;
        const t1 = toTime(left);
        const t2 = toTime(right);
        const topAnchor = anchorAtY(top);
        const bottomAnchor = anchorAtY(bottom);
        draft = {
          shape: d.tool,
          time: Math.min(t1, t2),
          endTime: Math.max(t1, t2),
          box: {
            y0: toFy(top),
            y1: toFy(bottom),
            ...(topAnchor ? { topAnchor } : {}),
            ...(bottomAnchor ? { bottomAnchor } : {}),
          },
          points: null,
        };
      } else if (d.tool === "arrow") {
        const ax = d.startX;
        const ay = d.startY;
        const bx = preview.x1;
        const by = preview.y1;
        if (Math.hypot(bx - ax, by - ay) < 8) return;
        const t1 = toTime(ax);
        const t2 = toTime(bx);
        const minT = Math.min(t1, t2);
        const maxT = Math.max(t1, t2);
        const ayAnchor = anchorAtY(ay);
        const byAnchor = anchorAtY(by);
        draft = {
          shape: "arrow",
          time: minT,
          endTime: maxT > minT ? maxT : null,
          box: null,
          points: [
            { time: t1, fy: toFy(ay), ...(ayAnchor ? { anchor: ayAnchor } : {}) },
            { time: t2, fy: toFy(by), ...(byAnchor ? { anchor: byAnchor } : {}) },
          ],
        };
      } else {
        const rawPoints = d.points.length > 1 ? d.points : d.points.concat({ x: preview.x1, y: preview.y1 });
        const mapped = rawPoints.map((point) => {
          const anchor = anchorAtY(point.y);
          return {
            time: toTime(point.x),
            fy: toFy(point.y),
            ...(anchor ? { anchor } : {}),
          };
        });
        let minT = Infinity;
        let maxT = -Infinity;
        for (const point of mapped) {
          if (point.time < minT) minT = point.time;
          if (point.time > maxT) maxT = point.time;
        }
        if (!Number.isFinite(minT) || !Number.isFinite(maxT)) return;
        draft = {
          shape: "pen",
          time: minT,
          endTime: maxT > minT ? maxT : null,
          box: null,
          points: mapped,
        };
      }
      if (!draft) return;
      props.annotationTool.set(null);
      props.onAddShapeAnnotation(draft);
      return;
    }
    if (d?.kind !== "box") return;
    const box = boxSelection();
    boxSelection.set(null);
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

  const formatReadout = (channel: number) => {
    const value = centerValues()[channel];
    return Number.isFinite(value) ? value.toFixed(3) : "–";
  };

  const statsRequest = computed(() => {
    if (!props.showStats() && Window.get(AUTO_MEASURE_WINDOW_ID) === null) return null;
    const m = meta();
    if (!m) return null;
    const [x0, x1] = currentRange();
    const channels = channelIds(m.channels).filter((index) => props.visibleChannels()[index]);
    return {
      range: [x0, x1] as [number, number],
      channels,
      key: `${x0}|${x1}|${channels.join(",")}|${mathRevision()}`,
    };
  });
  const statsData = signal<{
    key: string;
    range: [number, number];
    channels: number[];
    values: number[][];
  } | null>(null);
  let statsTimer: number | undefined;
  let statsBusy = false;
  let statsPending: { key: string; range: [number, number]; channels: number[] } | null = null;
  const runStatsQueue = async () => {
    if (statsBusy) return;
    statsBusy = true;
    try {
      while (statsPending) {
        const request = statsPending;
        statsPending = null;
        const values = await computeChannelStats(request.channels, request.range[0], request.range[1]);
        if (!statsPending) {
          statsData.set({
            key: request.key,
            range: request.range,
            channels: request.channels,
            values,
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
    if (!request) {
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
    if (!request) return null;
    const data = statsData();
    const ready = data !== null && data.key === request.key;
    const span = request.range[1] - request.range[0];
    return {
      loading: !ready,
      rangeLabel: `${formatTimeValue(request.range[0], span)} – ${formatTimeValue(request.range[1], span)}`,
      rows: ready
        ? data.channels.map((channel, index) => ({
            channel,
            values: data.values[index] ?? [],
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
        const i0 = store.lowerBound(time - halfSpan);
        const i1 = store.upperBound(time + halfSpan);
        if (!(i1 > i0)) return [NaN, NaN];
        return store.extent(channel, i0, i1);
      },
    });
  });

  const markerLabel = computed(() => {
    if (!meta()) return "";
    const [x0, x1] = currentRange();
    return buildMarkerLabel(props.measurement(), channelLanes(), x0, x1);
  });

  const annotationLabel = computed(() => {
    if (!meta()) return "";
    const [x0, x1] = currentRange();
    return buildAnnotationLabel(props.annotations(), x0, x1);
  });

  const triggerMarkerLabel = computed(() => {
    const marker = triggerMarker();
    return marker === null ? "" : t("scope.triggerMarker", { time: formatTimeAdaptive(marker.time) });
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
      annotationLabel(),
      channelCount(),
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
    if (g === "shape") return "crosshair";
    if (g === "xLine") return "col-resize";
    if (g === "yLine") return "row-resize";
    if (g === "xArrow" || g === "yArrow") return "move";
    if (props.annotationTool()) return "crosshair";
    if (props.boxZoom()) return "crosshair";
    const hit = hoverHit();
    if (hit === "xLine") return "col-resize";
    if (hit === "yLine") return "row-resize";
    if (hit === "xArrow" || hit === "yArrow") return "move";
    if (overWaveform()) return "crosshair";
    return "grab";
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
      <View
        testID="lanes-viewport"
        style={{ flex: 1, position: "relative" }}
        onLayout={(e) => {
          viewportH.set(e.bounds.size.height);
        }}
      >
        <Scroll style={{ flex: 1 }}>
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
                  <Text
                    testID={`y-max-${idx() + 1}`}
                    class="text-muted-foreground"
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}
                  >
                    {laneRangeText(idx(), "max")}
                  </Text>
                  <Text
                    testID={`y-min-${idx() + 1}`}
                    class="text-muted-foreground"
                    style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}
                  >
                    {laneRangeText(idx(), "min")}
                  </Text>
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
            style={{ ...FILL, pointerEvents: "none" }}
            draw={(cx, { width, height }) => {
              plotWidth = width;
              plotHeight = height;
              if (!(width > 0) || !(height > 0) || !meta()) return;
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
            }}
          />

          <Canvas
            testID="scope-plot"
            role="image"
            accessibilityLabel={cursorLabel()}
            style={{ ...FILL, cursor: plotCursor() }}
            onWheel={(e) => handleWheel(e)}
            onPinch={(e) => handlePinch(e.delta, e.position.x)}
            onMouseMove={(e) => {
              if (drag) return;
              updateCursor(e.position.x, e.position.y);
            }}
            onMouseLeave={() => {
              cursorFrac.set(null);
              hoverHit.set(null);
            }}
            onContextMenu={(e) => {
              if (props.annotationTool()) {
                props.annotationTool.set(null);
                shapePreview.set(null);
                drag = null;
                plotGesture.set(null);
                boxSelection.set(null);
                return;
              }
              openMeasureMenu(e.position.x, e.position.y, e.pagePosition);
            }}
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
              drawScopeOverlay(cx, {
                width,
                height,
                theme,
                meta,
                measurement: () => props.measurement(),
                annotations: () => props.annotations(),
                annotationPreview: () => shapePreview(),
                displayRange,
                currentRange,
                channelLanes,
                voltToY,
                sample: sampleChannel,
                triggerMarker,
                boxSelection,
                hoverInfo,
              });
            }}
          />
        </View>
          </View>
        </Scroll>
      </View>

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
        channelNames={props.channelNames}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onStatsOpenChange}
      />

      <SpectrumPanel
        open={props.showSpectrum}
        range={rangeView}
        visibleChannels={props.visibleChannels}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onSpectrumOpenChange}
      />

      <ReportPanel
        open={props.showReport}
        range={rangeView}
        visibleChannels={props.visibleChannels}
        channelNames={props.channelNames}
        theme={theme}
        container={chartSize}
        onOpenChange={props.onReportOpenChange}
      />

      <TriggerPanel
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

      <If when={props.annotationsOpen()}>
        <AnnotationPanel
          annotations={props.annotations}
          range={currentRange}
          onJump={jumpToAnnotation}
          onEdit={props.onEditAnnotation}
          onDelete={props.onDeleteAnnotation}
        />
      </If>

      <If when={props.annotationTool() !== null}>
        <View
          testID="annotation-tool-hint"
          style={{
            position: "absolute",
            left: 10,
            top: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 10,
            paddingRight: 7,
            paddingTop: 5,
            paddingBottom: 5,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "rgba(59,130,246,0.35)",
            backgroundColor: "rgba(59,130,246,0.14)",
            zIndex: 11,
          }}
        >
          <Text class="text-foreground" style={{ fontSize: 11, fontWeight: "600", color: token("foreground") }}>
            {t(annotationDrawHint(props.annotationTool()))}
          </Text>
          <View
            role="button"
            testID="annotation-tool-cancel"
            accessibilityLabel={t("scope.cancelToolLabel")}
            onPress={() => {
              props.annotationTool.set(null);
              shapePreview.set(null);
            }}
            style={{
              paddingLeft: 7,
              paddingRight: 7,
              paddingTop: 2,
              paddingBottom: 2,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: "rgba(127,127,127,0.2)",
              backgroundColor: "rgba(127,127,127,0.08)",
              cursor: "pointer",
            }}
            hoverStyle={{ backgroundColor: "rgba(127,127,127,0.16)" }}
            activeStyle={{ opacity: 0.72 }}
          >
            <Text class="text-foreground" style={{ fontSize: 10, fontWeight: "600", color: token("foreground") }}>
              {t("common.cancel")}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}
