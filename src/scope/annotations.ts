import { t } from "nsh/i18n";
import type { InkPair } from "./guides";

// Annotations use a separate palette from channel traces and measurement pairs.
// Indices are persisted. Keep the same hue when switching themes.
export const annotationColors: InkPair[] = [
  { light: "#24344e", dark: "#edf2fc" },
  { light: "#174fc5", dark: "#82b6ff" },
  { light: "#6742bb", dark: "#c5a6ff" },
  { light: "#ab2364", dark: "#ff98c6" },
  { light: "#006f70", dark: "#56ded1" },
  { light: "#24663f", dark: "#83df9f" },
  { light: "#994708", dark: "#ffbc70" },
  { light: "#bd233c", dark: "#ff8fa0" },
];

export const tools = ["select", "text", "bookmark", "arrow", "line", "rect", "ellipse", "pen"] as const;
export type AnnotationTool = typeof tools[number];
export type Shape = Exclude<AnnotationTool, "select">;
export const defaultInk: Record<Shape, number> = {
  text: 0, bookmark: 4, arrow: 1, line: 1, rect: 1, ellipse: 2, pen: 3,
};
export const toolTitle = (kind: AnnotationTool) => t(`note.${kind}`);

export interface Point {
  time: number;
  channel: number;
  value: number;
}

export interface XY { x: number; y: number }

export interface Annotation {
  id: number;
  kind: Shape;
  points: Point[];
  text: string;
  color: number;
  size: number;
  weight: number;
  offset?: XY;
  locked?: boolean;
  hidden?: boolean;
}

export function readAnnotations(raw: string | null): Annotation[] {
  if (!raw) return [];
  try {
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) return [];
    const ids = new Set<number>();
    return items.filter((a: Annotation) => {
      if (!a || !Number.isSafeInteger(a.id) || a.id < 1 || ids.has(a.id) ||
          !tools.slice(1).includes(a.kind) || !Number.isInteger(a.color) || !annotationColors[a.color] ||
          ![11, 14, 18, 24].includes(a.size) || ![1, 2, 3, 4].includes(a.weight) ||
          typeof a.text !== "string" || a.text.length > 500 || (a.kind === "text" && !a.text.trim()) ||
          (a.offset && !(Number.isFinite(a.offset.x) && Number.isFinite(a.offset.y))) ||
          !Array.isArray(a.points) || !a.points.every(p => p && Number.isFinite(p.time) && p.time >= 0 &&
            Number.isInteger(p.channel) && p.channel >= 0 && Number.isFinite(p.value))) return false;
      const count = a.points.length;
      if (a.kind === "pen" ? count < 2 || count > 2048 :
        count !== (a.kind === "text" || a.kind === "bookmark" ? 1 : 2)) return false;
      ids.add(a.id);
      return true;
    });
  } catch {
    return [];
  }
}

export function timeBounds(a: Annotation) {
  const times = a.points.map(p => p.time);
  return { start: Math.min(...times), end: Math.max(...times) };
}

// A handle can control the time of one corner and the voltage of another.
export type Handle = { xIndex: number; yIndex: number };
export type Part = Handle | "body" | "label";

export function distanceToSegment(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy);
}

export const isArea = (kind: Shape) => kind === "rect" || kind === "ellipse";
export const isPoint = (kind: AnnotationTool) => kind === "text" || kind === "bookmark";

export function handles(a: Annotation): Handle[] {
  if (a.kind === "text" || a.kind === "pen") return [];
  const result = [{ xIndex: 0, yIndex: 0 }];
  if (a.kind !== "bookmark") result.push({ xIndex: 1, yIndex: 1 });
  if (isArea(a.kind)) result.push({ xIndex: 0, yIndex: 1 }, { xIndex: 1, yIndex: 0 });
  return result;
}
