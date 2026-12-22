import { nextLabel, type Guide, type GuideFrame, type GuideState } from "./guides";
import type { BoxRect } from "./types";
import type { GuideRegion } from "./drawGuides";

export function normalizedBox(box: BoxRect): BoxRect {
  return {
    x0: Math.min(box.x0, box.x1), x1: Math.max(box.x0, box.x1),
    y0: Math.min(box.y0, box.y1), y1: Math.max(box.y0, box.y1),
  };
}

export function contains(box: BoxRect, x: number, y: number) {
  return x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
}

// A line crossing the rectangle is not a selection. Require both real arrow
// endpoints (never a clipped shaft), or the label centre of an unpaired guide.
export function frameSelection(state: GuideState, regions: GuideRegion[], box: BoxRect): Set<number> {
  const selected = new Set<number>();
  const paired = new Set(state.dimensions.flatMap(d => [d.a, d.b]));
  const global = new Set(state.lines.filter(l => l.frame === undefined).map(l => l.id));
  for (const r of regions) {
    if (r.label) {
      if (global.has(r.hit.id) && !paired.has(r.hit.id) &&
          contains(box, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)) selected.add(r.hit.id);
      continue;
    }
    if (r.clipped || !r.hit.kind.endsWith("Arrow") ||
        !contains(box, r.x0, r.y0) || !contains(box, r.x1, r.y1)) continue;
    const d = state.dimensions.find(item => item.id === r.hit.id);
    if (d && global.has(d.a)) {
      selected.add(d.id);
      selected.add(d.a);
      selected.add(d.b);
    }
  }
  return selected;
}

export function inFrame(state: GuideState, frame?: number): GuideState {
  const lines = state.lines.filter(l => l.frame === frame);
  const ids = new Set(lines.map(l => l.id));
  return { ...state, lines, dimensions: state.dimensions.filter(d => ids.has(d.a)) };
}

export function pinGuides(state: GuideState, selected: Set<number>, bounds: Omit<GuideFrame, "id">): GuideState {
  if (!selected.size) return state;
  let nextId = state.nextId;
  const frame = { ...bounds, id: nextId++ };
  const shared = new Set(state.dimensions.filter(d => !selected.has(d.id)).flatMap(d => [d.a, d.b]));
  const local = new Map<number, number>();
  for (const l of state.lines) {
    if (selected.has(l.id)) local.set(l.id, shared.has(l.id) ? nextId++ : l.id);
  }
  if (!local.size) return state;
  const lines: Guide[] = [];
  for (const l of state.lines) {
    const id = local.get(l.id);
    const target = l.crossing;
    if (id === undefined || id !== l.id) {
      // A global intersection cannot keep a live link to a newly isolated Y.
      const moved = target && local.get(target.guide) === target.guide;
      lines.push(moved ? { ...l, crossing: undefined } : l);
    }
    if (id === undefined) continue;
    const guide = target && local.get(target.guide);
    lines.push({ ...l, frame: frame.id, id, copiedFrom: id !== l.id ? l.id : undefined,
      crossing: guide !== undefined && target ? { ...target, guide } : undefined });
  }
  const dimensions = state.dimensions.map((d, index) => selected.has(d.id)
    ? { ...d, pinnedSlot: index, a: local.get(d.a)!, b: local.get(d.b)! } : d);
  return { frames: [...state.frames, frame], lines, dimensions, nextId };
}

export function releaseFrame(state: GuideState, frame: number, deleting = false): GuideState {
  const frames = state.frames.filter(f => f.id !== frame);
  const members = state.lines.filter(l => l.frame === frame);
  const ids = new Set(members.map(l => l.id));
  const lines = state.lines.filter(l => !ids.has(l.id));
  if (deleting) return { ...state, frames, lines, dimensions: state.dimensions.filter(d => !ids.has(d.a)) };

  // Rejoin unchanged shared endpoints. If either copy was edited, preserve
  // both readings and disambiguate the released label instead.
  const rejoin = new Map<number, number>();
  for (const l of members) {
    const original = lines.find(o => o.id === l.copiedFrom && o.frame === undefined);
    const linked = state.dimensions.some(d => d.linked &&
      [d.a, d.b].some(key => key === l.id || key === original?.id));
    if (!linked && original && original.value === l.value && original.axis === l.axis &&
        original.channel === l.channel && original.label === l.label && original.color === l.color) {
      rejoin.set(l.id, original.id);
      continue;
    }
    const label = lines.some(o => o.frame === undefined && o.label === l.label) ? nextLabel([...lines, ...members], l.axis) : l.label;
    lines.push({ ...l, frame: undefined, copiedFrom: undefined, label });
  }
  const resolve = (id: number) => rejoin.get(id) ?? id;
  return { ...state, frames,
    lines: lines.map(l => l.crossing && rejoin.has(l.crossing.guide)
      ? { ...l, crossing: { ...l.crossing, guide: resolve(l.crossing.guide) } } : l),
    dimensions: state.dimensions.map(d => ids.has(d.a) ? { ...d, pinnedSlot: undefined, a: resolve(d.a), b: resolve(d.b) } : d),
  };
}
