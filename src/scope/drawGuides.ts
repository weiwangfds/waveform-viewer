import type { CanvasRenderingContext2D } from "nsh";
import { isDark, type ChartTheme } from "nsh-o11y";
import { dimensionInk, dimensionText, guideInk, guideText, type GuideFrame, type GuideState } from "./guides";
import { inFrame } from "./guideFrames";
import type { PairPreview } from "./draw";
import type { BoxRect, PlotHit } from "./types";

export interface GuideRegion extends BoxRect {
  hit: PlotHit;
  label: boolean;
  clipped?: boolean;
}

export function guideHit(regions: GuideRegion[], x: number, y: number): PlotHit | null {
  let found: PlotHit | null = null;
  let distance = 6;
  for (const r of regions) {
    const dx = Math.max(0, r.x0 - x, x - r.x1);
    const dy = Math.max(0, r.y0 - y, y - r.y1);
    if (r.label) {
      if (!dx && !dy) return r.hit;
      continue;
    }
    const d = Math.hypot(dx, dy);
    if (d < distance || (d === distance && r.hit.kind.endsWith("Line"))) {
      found = r.hit;
      distance = d;
    }
  }
  return found;
}

export interface FrameOverlay {
  frames: { frame: GuideFrame; rect: BoxRect }[];
  editing?: number;
  hovered?: number;
  selection?: Set<number>;
}

interface GuideContext {
  overlay: FrameOverlay;
  state: GuideState;
  width: number;
  height: number;
  theme: ChartTheme;
  range: [number, number];
  fullSpan: number;
  voltageText: (channel: number, value: number) => string;
  yAt: (channel: number, value: number) => number | null;
  active: number | null;
  pair: PairPreview | null;
}

export function drawGuides(cx: CanvasRenderingContext2D, ctx: GuideContext): GuideRegion[] {
  const { state, width, height, overlay, theme } = ctx;
  const global = state.frames.length ? inFrame(state) : state;
  const regions = drawLayer(cx, ctx, global);
  let editable: GuideRegion[] = [];
  for (const { frame, rect } of overlay.frames) {
    const { x0, x1, y0, y1 } = rect;
    const left = Math.max(0, x0);
    const top = Math.max(0, y0);
    const w = Math.min(width, x1) - left;
    const h = Math.min(height, y1) - top;
    if (w < 1 || h < 1) continue;
    const editing = frame.id === overlay.editing;
    const hover = frame.id === overlay.hovered;
    cx.save();
    cx.beginPath();
    cx.rect(left, top, w, h);
    cx.clip();
    cx.translate(left, top);
    const layer = drawLayer(cx, { ...ctx, width: w, height: h,
      pair: null, yAt: (channel, value) => {
        const y = ctx.yAt(channel, value);
        return y === null ? null : y - top;
      },
    }, inFrame(state, frame.id), left, width);
    cx.restore();
    if (editing) editable = layer.map(r => ({ ...r,
      x0: r.x0 + left, x1: r.x1 + left, y0: r.y0 + top, y1: r.y1 + top }));
    if (!frame.borderless || editing || hover) {
      cx.save();
      const accent = isDark(theme) ? "#60a5fa" : "#2563eb";
      cx.strokeStyle = editing || hover ? accent : isDark(theme) ? "#9badc6" : "#687b96";
      cx.globalAlpha = editing ? 1 : hover ? 0.8 : 0.46;
      cx.lineWidth = editing ? 1.6 : 1;
      cx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      cx.globalAlpha = 1;
      cx.fillStyle = accent;
      if (editing) {
        for (const x of [x0, x1]) for (const y of [y0, y1]) cx.fillRect(x - 3, y - 3, 6, 6);
      }
      if ((hover || editing) && w > 45 && h > 22) {
        const rx = left + w - 6;
        const ry = top + h - 6;
        cx.font = '600 11px ' + theme.fontFamily;
        cx.textAlign = "right";
        cx.textBaseline = "bottom";
        const tw = Math.min(w - 30, cx.measureText(frame.name).width);
        cx.strokeStyle = theme.surface;
        cx.lineWidth = 2;
        cx.strokeText(frame.name, rx - 14, ry, tw);
        cx.strokeStyle = accent;
        cx.lineWidth = 1;
        cx.fillStyle = accent;
        cx.fillText(frame.name, rx - 14, ry, tw);
        if (!editing) {
          cx.beginPath();
          cx.arc(rx - 5, ry - 8, 3, Math.PI, 2 * Math.PI);
          cx.stroke();
          cx.fillRect(rx - 10, ry - 8, 10, 7);
        }
      }
      cx.restore();
    }
  }
  return overlay.editing === undefined ? regions : editable;
}

function drawLayer(cx: CanvasRenderingContext2D, ctx: GuideContext, state: GuideState,
                   offset = 0, plotWidth = ctx.width): GuideRegion[] {
  const { width, height, theme, range, fullSpan, voltageText, yAt, active, pair } = ctx;
  const regions: GuideRegion[] = [];
  const span = range[1] - range[0];
  if (!(span > 0) || !state.lines.length) return regions;
  const xAt = (time: number) => ((time - range[0]) / span) * plotWidth - offset;
  const dark = isDark(theme);
  // Measurement-owned guides share their measurement's color; free guides
  // keep the axis hues so unmeasured lines still read as X or Y at a glance.
  const lineInk = (line: GuideState["lines"][number]) => guideInk(line, ctx.state, dark);
  // Exact data transforms for anchors, gentler scaling for arrow heads.
  const scale = Math.min(1.55, Math.max(1, Math.pow(fullSpan / span, 0.14)));
  // Label size follows the zoom: views down to a fifth of the capture read
  // at the base size, and narrowing past that shrinks the text steadily to
  // its floor so the finest views carry the smallest labels.
  const local = state.lines[0].frame !== undefined;
  const viewFraction = span / fullSpan;
  const textScale = viewFraction >= 0.2
    ? 1
    : Math.max(local ? 0.82 : 0.6, Math.pow(viewFraction / 0.2, 0.45));
  const positions = new Map<number, number>();
  const labels: { hit: PlotHit; text: string; x: number; y: number; ink: string }[] = [];
  cx.save();
  cx.font = `${Math.round(theme.fontSize * textScale)}px ${theme.fontFamily}`;
  cx.textBaseline = "middle";
  cx.textAlign = "left";
  const h = Math.round(20 * textScale);
  // Preview exactly which readings will change before a guide is moved.
  const related = new Set<number>();
  if (active !== null && !pair) {
    for (const d of state.dimensions) {
      if (d.id === active) { related.add(d.a); related.add(d.b); }
      if (d.a === active || d.b === active) related.add(d.id);
    }
  }
  const highlighted = (id: number) => active === id || related.has(id) || ctx.overlay.selection?.has(id);
  const segment = (hit: PlotHit, x0: number, y0: number, x1: number, y1: number, ink: string) => {
    regions.push({ hit, x0, y0, x1, y1, label: false });
    const weight = (highlighted(hit.id) ? 2.4 : 1.2) * scale;
    cx.beginPath();
    cx.moveTo(x0, y0);
    cx.lineTo(x1, y1);
    // A contrasting edge keeps guides legible over a dense waveform.
    cx.lineWidth = weight + 2;
    cx.globalAlpha = 0.75;
    cx.strokeStyle = theme.surface;
    cx.stroke();
    cx.lineWidth = weight;
    cx.globalAlpha = 1;
    cx.strokeStyle = ink;
    cx.stroke();
  };

  for (const line of state.lines) {
    const isX = line.axis === "x";
    const p = isX ? xAt(line.value) : yAt(line.channel, line.value);
    if (p === null) continue;
    positions.set(line.id, p);
    if (p < -1e-6 || p > (isX ? width : height) + 1e-6) continue;
    const hit: PlotHit = { id: line.id, kind: isX ? "xLine" : "yLine" };
    const ink = lineInk(line);
    cx.setLineDash([5 * scale, 4 * scale]);
    if (isX) segment(hit, p, 0, p, height, ink);
    else segment(hit, 0, p, width, p, ink);
    cx.setLineDash([]);
    const arrow = local && !isX && state.dimensions.find(d => d.a === line.id || d.b === line.id);
    const labelX = arrow && xAt(arrow.anchor.value) < width / 2 ? width : 4;
    const labelY = local ? (p > h + 7 ? p - h - 3 : p + 3) : p - h / 2;
    labels.push({ hit, text: guideText(line, voltageText), x: isX ? p : labelX, y: isX ? 4 : labelY, ink });
  }
  for (const line of state.lines) {
    const target = line.crossing;
    if (!target || !state.lines.some(l => l.id === target.guide && l.value === target.voltage)) continue;
    const x = positions.get(line.id);
    const y = positions.get(target.guide);
    if (x === undefined || y === undefined || x < 0 || x > width) continue;
    cx.beginPath();
    cx.arc(x, y, 3.5 * scale, 0, 2 * Math.PI);
    cx.fillStyle = lineInk(line);
    cx.fill();
    cx.lineWidth = 1.5;
    cx.strokeStyle = theme.surface;
    cx.stroke();
  }

  for (const d of state.dimensions) {
    const a = positions.get(d.a);
    const b = positions.get(d.b);
    if (a === undefined || b === undefined) continue;
    const ink = dimensionInk(d, ctx.state, dark);
    const horizontal = state.lines.find(line => line.id === d.a)?.axis === "x";
    const cross = horizontal ? yAt(d.anchor.channel, d.anchor.value) : xAt(d.anchor.value);
    if (cross === null || cross < -1e-6 || cross > (horizontal ? height : width) + 1e-6) continue;
    const limit = horizontal ? width : height;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const start = Math.max(0, lo);
    const end = Math.min(limit, hi);
    if (start > end) continue;
    const mid = (start + end) / 2;
    const hit: PlotHit = { id: d.id, kind: horizontal ? "xArrow" : "yArrow" };
    if (horizontal) segment(hit, start, cross, end, cross, ink);
    else segment(hit, cross, start, cross, end, ink);
    if (lo < 0 || hi > limit) regions[regions.length - 1].clipped = true;
    const head = (p: number, dir: number) => {
      if (p < 0 || p > limit) return;
      const length = Math.min(8 * scale, Math.max(2, (hi - lo) / 2));
      cx.beginPath();
      if (horizontal) {
        cx.moveTo(p, cross);
        cx.lineTo(p + dir * length, cross - length / 2);
        cx.lineTo(p + dir * length, cross + length / 2);
      } else {
        cx.moveTo(cross, p);
        cx.lineTo(cross - length / 2, p + dir * length);
        cx.lineTo(cross + length / 2, p + dir * length);
      }
      cx.closePath();
      cx.fillStyle = ink;
      cx.fill();
    };
    head(lo, 1);
    head(hi, -1);
    // Keep the reading clear of its arrow by the halo's reach, so the label
    // halo can never cut the measurement line.
    const clearance = Math.max(6, 2.6 * scale);
    labels.push({ hit, text: dimensionText(state.lines, d), ink,
      x: horizontal ? mid : cross + 7 * textScale, y: horizontal ? (cross > h + 8 ? cross - h - clearance : cross + clearance) : mid - h / 2 });
  }

  // Place labels and their hit regions together, staggering crowded guides.
  // Text is drawn bare: annotations stay fully transparent and never obscure
  // the waveforms beneath them.
  const occupied: BoxRect[] = [];
  for (const { hit, text, x, y, ink } of labels) {
    if (width < 24 || height < h + 6) continue;
    const w = Math.min(width - 6, cx.measureText(text).width + 14 * textScale);
    const vertical = hit.kind === "yLine" || hit.kind === "yArrow";
    const left = Math.max(3, Math.min(width - w - 3, vertical ? x : x - w / 2));
    let top = Math.max(3, Math.min(height - h - 3, y));
    for (let i = 0; i <= occupied.length * 2; i++) {
      const candidate = top + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (h + 3);
      if (candidate < 3 || candidate + h > height - 3) continue;
      if (occupied.some(r => r.x1 + 2 > left && r.x0 < left + w + 2 && r.y1 + 2 > candidate && r.y0 < candidate + h + 2)) continue;
      top = candidate;
      break;
    }
    const rect = { x0: left, y0: top, x1: left + w, y1: top + h };
    occupied.push(rect);
    regions.push({ ...rect, hit, label: true });
    const activeLabel = highlighted(hit.id);
    if (activeLabel) cx.font = `700 ${Math.round(theme.fontSize * textScale)}px ${theme.fontFamily}`;
    const tx = left + 7 * textScale;
    const ty = top + h / 2;
    const maxWidth = Math.max(1, w - 12 * textScale);
    if (local) {
      cx.strokeStyle = theme.surface;
      cx.lineWidth = 2;
      cx.strokeText(text, tx, ty, maxWidth);
    }
    cx.fillStyle = ink;
    cx.fillText(text, tx, ty, maxWidth);
    if (activeLabel) cx.font = `${Math.round(theme.fontSize * textScale)}px ${theme.fontFamily}`;
  }
  // Two-click pairing preview: a dashed rubber band from the source guide to
  // the cursor with a live Δ readout; the hovered target line is emphasized
  // through `active`. Drawn under the label text so it never covers readings.
  if (pair) {
    const ink = dark ? "#a78bfa" : "#7c3aed";
    const from = pair.axis === "x"
      ? { x: xAt(pair.fromValue), y: pair.y }
      : { x: pair.x, y: yAt(pair.fromChannel, pair.fromValue) ?? pair.y };
    cx.save();
    cx.setLineDash([6 * textScale, 4 * textScale]);
    cx.globalAlpha = 0.9;
    cx.lineWidth = 1.4 * scale;
    cx.strokeStyle = ink;
    cx.beginPath();
    cx.moveTo(from.x, from.y);
    cx.lineTo(pair.x, pair.y);
    cx.stroke();
    cx.setLineDash([]);
    cx.globalAlpha = 1;
    for (const [dotX, dotY] of [[from.x, from.y], [pair.x, pair.y]] as const) {
      cx.beginPath();
      cx.arc(dotX, dotY, 3 * textScale, 0, 2 * Math.PI);
      cx.fillStyle = ink;
      cx.fill();
      cx.lineWidth = 1.4;
      cx.strokeStyle = theme.surface;
      cx.stroke();
    }
    cx.font = `600 ${Math.max(10, Math.round(theme.fontSize * textScale))}px ${theme.fontFamily}`;
    const labelWidth = cx.measureText(pair.readout).width;
    const rx = Math.max(4, pair.x + 14 + labelWidth > width ? pair.x - 12 - labelWidth : pair.x + 12);
    const ry = Math.max(h, pair.y - h / 2 - 4 * textScale);
    cx.fillStyle = ink;
    cx.strokeStyle = theme.surface;
    cx.lineWidth = 2;
    cx.strokeText(pair.readout, rx, ry, Math.max(8, width - rx - 8));
    cx.fillText(pair.readout, rx, ry, Math.max(8, width - rx - 8));
    cx.restore();
  }
  cx.restore();
  return regions;
}
