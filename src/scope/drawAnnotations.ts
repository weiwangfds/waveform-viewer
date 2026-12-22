import type { CanvasRenderingContext2D } from "nsh";
import { isDark, type ChartTheme } from "nsh-o11y";
import { inkOf } from "./guides";
import { annotationColors, distanceToSegment, handles, isArea, timeBounds, type Annotation, type Part, type Point, type XY } from "./annotations";
import type { BoxRect } from "./types";
import { contains } from "./guideFrames";

export interface AnnotationPlot {
  width: number;
  height: number;
  range: [number, number];
  theme: ChartTheme;
  y: (p: Point) => number | null;
  readout: (a: Annotation) => string;
}

export interface Geometry {
  item: Annotation;
  points: XY[];
  label?: BoxRect;
  selected: boolean;
}

export function annotationHit(shapes: Geometry[], p: XY): { item: Annotation; part: Part } | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const { item, points, selected, label } = shapes[i];
    const [a, b] = points;
    if (selected && !item.locked) {
      for (const h of handles(item)) {
        if (Math.hypot(points[h.xIndex].x - p.x, points[h.yIndex].y - p.y) < 8) return { item, part: h };
      }
    }
    if (label && contains(label, p.x, p.y)) return { item, part: "label" };
    let hit = false;
    if (item.kind === "bookmark") hit = Math.hypot(a.x - p.x, a.y - p.y) < 8;
    else if (isArea(item.kind)) {
      const rx = Math.abs(b.x - a.x) / 2;
      const ry = Math.abs(b.y - a.y) / 2;
      const dx = Math.abs(p.x - (a.x + b.x) / 2);
      const dy = Math.abs(p.y - (a.y + b.y) / 2);
      // Keep interiors available for panning and measuring.
      hit = item.kind === "rect"
        ? dx <= rx + 6 && dy <= ry + 6 && (dx >= rx - 6 || dy >= ry - 6)
        : Math.hypot(dx / (rx + 6), dy / (ry + 6)) <= 1 &&
          (rx <= 6 || ry <= 6 || Math.hypot(dx / (rx - 6), dy / (ry - 6)) >= 1);
    } else {
      hit = points.some((point, j) => j > 0 && distanceToSegment(p, points[j - 1], point) <= 6);
    }
    if (hit) return { item, part: "body" };
  }
  return null;
}

function wrap(cx: CanvasRenderingContext2D, text: string, width: number) {
  const result: string[] = [];
  for (const line of text.split("\n")) {
    let row = "";
    for (const char of line) {
      if (row && cx.measureText(row + char).width > width) {
        result.push(row);
        row = "";
      }
      row += char;
    }
    result.push(row);
  }
  return result;
}

function caption(cx: CanvasRenderingContext2D, plot: AnnotationPlot, g: Geometry, ink: string) {
  const { item, points } = g;
  const [a, b] = points;
  const text = [item.text, item.kind === "bookmark" ? plot.readout(item) : ""].filter(Boolean).join("\n");
  if (!text) return;
  const { width, height, theme } = plot;
  cx.font = `600 ${item.size}px ${theme.fontFamily}`;
  cx.textAlign = "left";
  cx.textBaseline = "middle";
  const row = item.size + 5;
  const lines = wrap(cx, text, Math.min(320, width - 24));
  const limit = Math.max(1, Math.floor((height - 14) / row));
  if (lines.length > limit) {
    lines.length = limit;
    lines[limit - 1] += "…";
  }
  const w = Math.min(width - 4, Math.max(...lines.map(s => cx.measureText(s).width)) + 18);
  const h = row * lines.length + 9;
  let x = a.x;
  let y = a.y;
  if (isArea(item.kind)) {
    x = Math.min(a.x, b.x);
    y = Math.min(a.y, b.y) - h - 5;
  } else if (item.kind === "bookmark" || item.kind === "arrow") {
    const right = item.kind === "bookmark" ? a.x + w + 36 < width : b.x <= a.x;
    const gap = item.kind === "bookmark" ? 32 : 6;
    x += right ? gap : -w - gap;
    y -= item.kind === "bookmark" ? h + 24 : h / 2;
  } else if (item.kind !== "text") y -= h + 4;
  x = Math.max(2, Math.min(width - w - 2, x + (item.offset?.x ?? 0)));
  y = Math.max(2, Math.min(height - h - 2, y + (item.offset?.y ?? 0)));
  g.label = { x0: x, y0: y, x1: x + w, y1: y + h };
  if (item.kind === "bookmark" || item.kind === "arrow") {
    cx.beginPath();
    cx.moveTo(a.x, a.y);
    cx.lineTo(Math.max(x, Math.min(x + w, a.x)), Math.max(y, Math.min(y + h, a.y)));
    cx.lineWidth = 1.4;
    cx.strokeStyle = ink;
    cx.stroke();
  }
  // Only the glyphs get a fine contrast edge. The padded rectangle above is
  // exclusively a hit target, so underlying waveforms stay visible.
  cx.strokeStyle = theme.surface;
  cx.lineWidth = 2;
  cx.fillStyle = ink;
  lines.forEach((s, i) => {
    const baseline = y + 4.5 + (i + 0.5) * row;
    const maxWidth = Math.max(1, w - 16);
    cx.strokeText(s, x + 9, baseline, maxWidth);
    cx.fillText(s, x + 9, baseline, maxWidth);
  });
  if (g.selected && !item.locked) {
    cx.strokeStyle = ink;
    cx.lineWidth = 1;
    cx.setLineDash([3, 3]);
    cx.beginPath();
    cx.moveTo(x + 8, y + h - 1);
    cx.lineTo(x + w - 8, y + h - 1);
    cx.stroke();
    cx.setLineDash([]);
  }
}

export function drawAnnotations(cx: CanvasRenderingContext2D, plot: AnnotationPlot,
                                items: Annotation[], selected?: number): Geometry[] {
  const { width, height, range, theme } = plot;
  const result: Geometry[] = [];
  if (width < 32 || height < 32 || range[1] <= range[0]) return result;
  for (const item of items) {
    if (item.hidden) continue;
    const { start, end } = timeBounds(item);
    if (end < range[0] || start > range[1]) continue;
    const points: XY[] = [];
    for (const p of item.points) {
      const y = plot.y(p);
      if (y === null) break;
      points.push({ x: (p.time - range[0]) / (range[1] - range[0]) * width, y });
    }
    if (points.length !== item.points.length) continue;
    const g: Geometry = { item, points, selected: item.id === selected };
    result.push(g);
    const [a, b] = points;
    const ink = inkOf(annotationColors[item.color], isDark(theme));
    cx.save();
    cx.lineJoin = "round";
    cx.lineCap = "round";
    cx.strokeStyle = ink;
    cx.fillStyle = ink;
    cx.lineWidth = item.weight + (g.selected ? 0.6 : 0);
    cx.beginPath();
    if (isArea(item.kind)) {
      const w = Math.abs(a.x - b.x);
      const h = Math.abs(a.y - b.y);
      if (item.kind === "rect") cx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), w, h);
      else cx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
      cx.stroke();
    } else if (item.kind === "bookmark") {
      cx.arc(a.x, a.y, 5, 0, 2 * Math.PI);
      cx.fill();
      cx.strokeStyle = theme.surface;
      cx.lineWidth = 1.5;
      cx.stroke();
    } else if (item.kind !== "text") {
      cx.moveTo(a.x, a.y);
      for (const point of points.slice(1)) cx.lineTo(point.x, point.y);
      cx.stroke();
      if (item.kind === "arrow") {
        const angle = Math.atan2(b.y - a.y, b.x - a.x);
        const length = Math.min(9 + item.weight * 1.6, Math.hypot(b.y - a.y, b.x - a.x));
        cx.beginPath();
        cx.moveTo(b.x, b.y);
        for (const d of [-0.42, 0.42]) cx.lineTo(b.x - length * Math.cos(angle + d), b.y - length * Math.sin(angle + d));
        cx.closePath();
        cx.fill();
      }
    }
    caption(cx, plot, g, ink);
    if (g.selected && !item.locked) {
      cx.lineWidth = 1.5;
      cx.strokeStyle = ink;
      cx.fillStyle = theme.surface;
      for (const { xIndex, yIndex } of handles(item)) {
        const x = points[xIndex].x;
        const y = points[yIndex].y;
        cx.beginPath();
        cx.arc(x, y, 4, 0, 2 * Math.PI);
        cx.fill();
        cx.stroke();
      }
    }
    cx.restore();
  }
  return result;
}
