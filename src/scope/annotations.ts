import { t, type TranslationKey } from "nsh/i18n";
import {
  formatTimeValue,
  type AnnotationAnchor,
  type AnnotationBox,
  type AnnotationDrawTool,
  type AnnotationPoint,
  type AnnotationShape,
  type AnnotationState,
  type WaveAnnotation,
} from "../scopeData";

export const ANNOTATION_COLORS = ["#f59e0b", "#22d3ee", "#a78bfa", "#34d399", "#fb7185", "#60a5fa"];
const ANNOTATION_STORAGE_PREFIX = "waveform-annotations:";

const SHAPES: AnnotationShape[] = ["text", "range", "rect", "ellipse", "arrow", "pen"];

export interface AnnotationShapeMeta {
  shape: AnnotationShape;
  labelKey: TranslationKey;
  menuKey: TranslationKey;
  hintKey: TranslationKey | null;
  requiresEnd: boolean;
  hasBox: boolean;
  hasPoints: boolean;
}

export const ANNOTATION_SHAPE_META: Record<AnnotationShape, AnnotationShapeMeta> = {
  text: {
    shape: "text",
    labelKey: "ann.shape.text",
    menuKey: "scope.menu.text",
    hintKey: null,
    requiresEnd: false,
    hasBox: false,
    hasPoints: false,
  },
  range: {
    shape: "range",
    labelKey: "ann.shape.range",
    menuKey: "scope.menu.range",
    hintKey: "scope.hint.range",
    requiresEnd: true,
    hasBox: false,
    hasPoints: false,
  },
  rect: {
    shape: "rect",
    labelKey: "ann.shape.rect",
    menuKey: "scope.menu.rect",
    hintKey: "scope.hint.rect",
    requiresEnd: true,
    hasBox: true,
    hasPoints: false,
  },
  ellipse: {
    shape: "ellipse",
    labelKey: "ann.shape.ellipse",
    menuKey: "scope.menu.ellipse",
    hintKey: "scope.hint.ellipse",
    requiresEnd: true,
    hasBox: true,
    hasPoints: false,
  },
  arrow: {
    shape: "arrow",
    labelKey: "ann.shape.arrow",
    menuKey: "scope.menu.arrow",
    hintKey: "scope.hint.arrow",
    requiresEnd: false,
    hasBox: false,
    hasPoints: true,
  },
  pen: {
    shape: "pen",
    labelKey: "ann.shape.pen",
    menuKey: "scope.menu.pen",
    hintKey: "scope.hint.pen",
    requiresEnd: false,
    hasBox: false,
    hasPoints: true,
  },
};

export const DRAW_TOOL_SHAPES: AnnotationDrawTool[] = ["rect", "ellipse", "range", "arrow", "pen"];

export function emptyAnnotationState(): AnnotationState {
  return { items: [], nextId: 1 };
}

export function annotationStorageKey(path: string): string {
  return `${ANNOTATION_STORAGE_PREFIX}${path}`;
}

export function serializeAnnotationState(state: AnnotationState): string {
  return JSON.stringify({ items: state.items, nextId: state.nextId });
}

export function annotationShapeLabel(shape: AnnotationShape): string {
  return t(ANNOTATION_SHAPE_META[shape].labelKey);
}

export function annotationShapeNeedsEnd(shape: AnnotationShape): boolean {
  return ANNOTATION_SHAPE_META[shape].requiresEnd;
}

export function annotationDrawHint(tool: AnnotationDrawTool | null): TranslationKey {
  return (tool ? ANNOTATION_SHAPE_META[tool].hintKey : null) ?? "scope.hint.pen";
}

function parseAnchor(raw: unknown): AnnotationAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const channel =
    typeof value.channel === "number" && Number.isFinite(value.channel) && value.channel >= 0
      ? Math.floor(value.channel)
      : NaN;
  const voltage = typeof value.value === "number" && Number.isFinite(value.value) ? value.value : NaN;
  if (!Number.isFinite(channel) || !Number.isFinite(voltage)) return null;
  return { channel, value: voltage };
}

function parsePoints(raw: unknown): AnnotationPoint[] | null {
  if (!Array.isArray(raw)) return null;
  const points: AnnotationPoint[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const point = entry as Record<string, unknown>;
    const time = typeof point.time === "number" && Number.isFinite(point.time) && point.time >= 0 ? point.time : NaN;
    const fyRaw = typeof point.fy === "number" && Number.isFinite(point.fy) ? point.fy : NaN;
    if (!Number.isFinite(time) || !Number.isFinite(fyRaw)) continue;
    const anchor = parseAnchor(point.anchor);
    points.push({ time, fy: Math.max(0, Math.min(1, fyRaw)), ...(anchor ? { anchor } : {}) });
    if (points.length >= 600) break;
  }
  return points.length >= 2 ? points : null;
}

export function parseAnnotationState(raw: string | null): AnnotationState {
  if (!raw) return emptyAnnotationState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyAnnotationState();
  }
  if (!parsed || typeof parsed !== "object") return emptyAnnotationState();
  const source = parsed as { items?: unknown; nextId?: unknown };
  const rawItems = Array.isArray(source.items) ? source.items : [];
  const items: WaveAnnotation[] = [];
  const seen = new Set<number>();
  let maxId = 0;
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "number" && Number.isFinite(item.id) ? Math.floor(item.id) : NaN;
    const rawText = typeof item.text === "string" ? item.text.trim() : "";
    const time = typeof item.time === "number" && Number.isFinite(item.time) ? item.time : NaN;
    const endRaw = item.endTime;
    const endTime =
      typeof endRaw === "number" && Number.isFinite(endRaw) && endRaw > time ? endRaw : null;
    let box: AnnotationBox | null = null;
    if (endTime !== null && item.box && typeof item.box === "object") {
      const rawBox = item.box as Record<string, unknown>;
      const rawY0 = typeof rawBox.y0 === "number" && Number.isFinite(rawBox.y0) ? rawBox.y0 : NaN;
      const rawY1 = typeof rawBox.y1 === "number" && Number.isFinite(rawBox.y1) ? rawBox.y1 : NaN;
      if (Number.isFinite(rawY0) && Number.isFinite(rawY1)) {
        const y0 = Math.max(0, Math.min(1, Math.min(rawY0, rawY1)));
        const y1 = Math.max(0, Math.min(1, Math.max(rawY0, rawY1)));
        if (y1 > y0) {
          const topAnchor = parseAnchor(rawBox.topAnchor);
          const bottomAnchor = parseAnchor(rawBox.bottomAnchor);
          box = {
            y0,
            y1,
            ...(topAnchor ? { topAnchor } : {}),
            ...(bottomAnchor ? { bottomAnchor } : {}),
          };
        }
      }
    }
    const points = parsePoints(item.points);
    const labelAnchor = parseAnchor(item.labelAnchor);
    const labelFyRaw =
      typeof item.labelFy === "number" && Number.isFinite(item.labelFy)
        ? Math.max(0, Math.min(1, item.labelFy))
        : null;
    let shape: AnnotationShape;
    if (typeof item.shape === "string" && SHAPES.includes(item.shape as AnnotationShape)) {
      shape = item.shape as AnnotationShape;
    } else if (box) {
      shape = "rect";
    } else if (endTime !== null) {
      shape = "range";
    } else {
      shape = "text";
    }
    if ((shape === "rect" || shape === "ellipse") && !box) {
      shape = endTime !== null ? "range" : "text";
    }
    if ((shape === "arrow" || shape === "pen") && !points) continue;
    if (shape === "text" && !rawText) continue;
    const color =
      typeof item.color === "string" && /^#[0-9a-fA-F]{6}$/.test(item.color)
        ? item.color
        : ANNOTATION_COLORS[0];
    if (!(id > 0) || seen.has(id) || !Number.isFinite(time) || time < 0) continue;
    seen.add(id);
    maxId = Math.max(maxId, id);
    items.push({
      id,
      text: rawText,
      shape,
      time,
      endTime,
      labelFy: shape === "text" ? labelFyRaw : null,
      ...(shape === "text" && labelAnchor ? { labelAnchor } : {}),
      box: shape === "rect" || shape === "ellipse" ? box : null,
      points: shape === "arrow" || shape === "pen" ? points : null,
      color,
    });
  }
  items.sort((a, b) => a.time - b.time || a.id - b.id);
  const nextRaw = typeof source.nextId === "number" && Number.isFinite(source.nextId) ? Math.floor(source.nextId) : 1;
  return { items, nextId: Math.max(1, nextRaw, maxId + 1) };
}

export function annotationTimeLabel(annotation: WaveAnnotation, spanUs: number): string {
  if (annotation.endTime !== null && annotation.endTime > annotation.time) {
    return `${formatTimeValue(annotation.time, spanUs)} – ${formatTimeValue(annotation.endTime, spanUs)}`;
  }
  return formatTimeValue(annotation.time, spanUs);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (!(lengthSq > 0)) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export interface AnnotationHitInput {
  x: number;
  y: number;
  plotWidth: number;
  plotHeight: number;
  state: AnnotationState;
  x0: number;
  x1: number;
  voltToY?: (channel: number, value: number, plotHeight: number) => number;
}

export function hitTestAnnotation(input: AnnotationHitInput): WaveAnnotation | null {
  const { x, y, plotWidth, plotHeight, state, x0, x1, voltToY } = input;
  const span = x1 - x0;
  if (!(span > 0) || !(plotWidth > 0) || !(plotHeight > 0) || !state.items.length) return null;
  const xOf = (time: number) => ((time - x0) / span) * plotWidth;
  const yOfAnchor = (
    anchor: { channel: number; value: number } | null | undefined,
    fallbackY: number,
  ): number => {
    if (!anchor || !voltToY) return fallbackY;
    const mapped = voltToY(anchor.channel, anchor.value, plotHeight);
    return Number.isFinite(mapped) ? mapped : fallbackY;
  };
  let best: WaveAnnotation | null = null;
  let bestDistance = Infinity;
  for (const annotation of state.items) {
    const isRange = annotation.endTime !== null && annotation.endTime > annotation.time;
    const startX = xOf(annotation.time);
    const endX = isRange ? xOf(annotation.endTime as number) : startX;
    const left = Math.min(startX, endX);
    const right = Math.max(startX, endX);
    let distance = Infinity;

    if (annotation.shape === "arrow" || annotation.shape === "pen") {
      const points = annotation.points;
      if (!points || points.length < 2) continue;
      const px = points.map((point) => ({
        x: xOf(point.time),
        y: yOfAnchor(point.anchor, point.fy * plotHeight),
      }));
      const limit = annotation.shape === "arrow" ? 1 : px.length - 1;
      for (let i = 0; i < limit; i++) {
        const a = px[i];
        const b = annotation.shape === "arrow" ? px[px.length - 1] : px[i + 1];
        distance = Math.min(distance, distanceToSegment(x, y, a.x, a.y, b.x, b.y));
      }
    } else if (annotation.shape === "rect" && annotation.box) {
      if (right < -8 || left > plotWidth + 8) continue;
      const top = Math.min(
        yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * plotHeight),
        yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * plotHeight),
      );
      const bottom = Math.max(
        yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * plotHeight),
        yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * plotHeight),
      );
      const dx = x < left ? left - x : x > right ? x - right : 0;
      const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
      distance = Math.max(dx, dy);
    } else if (annotation.shape === "ellipse" && annotation.box) {
      if (right < -8 || left > plotWidth + 8) continue;
      const top = Math.min(
        yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * plotHeight),
        yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * plotHeight),
      );
      const bottom = Math.max(
        yOfAnchor(annotation.box.topAnchor, annotation.box.y0 * plotHeight),
        yOfAnchor(annotation.box.bottomAnchor, annotation.box.y1 * plotHeight),
      );
      const cx = (left + right) / 2;
      const cy = (top + bottom) / 2;
      const rx = Math.max(0.5, (right - left) / 2);
      const ry = Math.max(0.5, (bottom - top) / 2);
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      const radial = Math.hypot(nx, ny);
      distance = radial <= 1 ? 0 : (radial - 1) * Math.min(rx, ry);
    } else {
      if (right < -8 || left > plotWidth + 8) continue;
      if (isRange) {
        distance = x >= left && x <= right ? 0 : Math.min(Math.abs(x - left), Math.abs(x - right));
      } else {
        distance = Math.abs(x - startX);
      }
    }

    if (distance <= 8 && distance < bestDistance) {
      bestDistance = distance;
      best = annotation;
    }
  }
  return best;
}
