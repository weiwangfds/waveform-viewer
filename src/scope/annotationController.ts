import { computed, effect, keymap, signal, type Signal } from "nsh";
import { editRecord } from "../browserEdits";
import { t } from "nsh/i18n";
import { bookmarkSample, channelLabel, formatTimeAdaptive } from "../scopeData";
import { annotationHit, type Geometry } from "./drawAnnotations";
import { defaultInk, isArea, isPoint, readAnnotations, toolTitle, type Annotation, type AnnotationTool, type Part, type Point, type XY } from "./annotations";

interface Context {
  path: string;
  enabled: Signal<boolean>;
  activate: () => void;
  point: (p: XY) => Point | null;
  project: (p: Point) => XY | null;
  bounds: () => { width: number; height: number; timePerPixel: number };
  channels: (channel: number) => number[];
  channelCount: () => number;
  voltage: (channel: number, value: number) => string;
  jump: (a: Annotation) => void;
}
interface Gesture {
  start: XY;
  last: XY;
  original: Annotation;
  part: Part;
  creating: boolean;
  moved: boolean;
}

export function createAnnotations(ctx: Context) {
  const key = "waveform-markup:" + ctx.path;
  const items = signal<Annotation[]>([]);
  const tool = signal<AnnotationTool>("select");
  const active = signal<number | undefined>(undefined);
  const current = computed(() => items().find(a => a.id === active()));
  const preview = signal<Annotation | null>(null);
  const draft = signal<Annotation | null>(null);
  const list = signal(false);
  const colors = signal({ ...defaultInk });
  const preferred = signal<number | undefined>(undefined);
  const color = () => {
    const kind = tool();
    return kind === "select" ? preferred() ?? colors().text : colors()[kind];
  };
  const setColor = (ink: number) => {
    const kind = current()?.kind ?? tool();
    if (kind === "select") preferred.set(ink);
    else colors.update(old => ({ ...old, [kind]: ink }));
  };
  const error = signal("");
  const hovering = signal(false);
  const undoStack = signal<Annotation[][]>([]);
  const redoStack = signal<Annotation[][]>([]);
  let regions: Geometry[] = [];
  let gesture: Gesture | null = null;
  let lastClick: { id: number; at: number; pos: XY } | undefined;
  let nextId = 1;
  let disposed = false;
  let revision = 0;
  let request = 0;
  const busy = signal(false);
  const ready = signal(false);
  effect(() => () => { disposed = true; });
  const record = editRecord(key, () => t("browser.notes", { name: ctx.path }), (raw) => {
    if (disposed) return;
    cancel();
    revision++;
    const latest = readAnnotations(raw);
    items.set(latest);
    for (const item of latest) nextId = Math.max(nextId, item.id + 1);
    undoStack.set([]);
    redoStack.set([]);
  });
  void record.initial.then(raw => {
    if (disposed) return;
    const saved = readAnnotations(raw);
    items.set(saved);
    for (const a of saved) nextId = Math.max(nextId, a.id + 1);
    ready.set(true);
  }).catch(() => { error.set(t("note.loadError")); });

  const visible = computed(() => {
    const layer = items().filter(a => !a.hidden);
    const overlay = draft() ?? preview();
    if (!overlay) return layer;
    return [...layer.filter(a => a.id !== overlay.id), overlay];
  });
  const title = (a: Annotation) => a.text.trim().split("\n")[0] || toolTitle(a.kind);
  const readout = (a: Annotation) => {
    const p = a.points[0];
    return channelLabel(p.channel, ctx.channelCount()) + "  ·  " + formatTimeAdaptive(p.time, 7) +
      (a.kind === "bookmark" ? "  ·  " + ctx.voltage(p.channel, p.value) : "");
  };
  const persist = (next: Annotation[]) => {
    revision++;
    items.set(next);
    void record.save(JSON.stringify(next)).catch(() => {
      if (!disposed) error.set(t("note.saveError"));
    });
  };
  const commit = (next: Annotation[]) => {
    if (!ready()) return;
    undoStack.set([...undoStack().slice(-39), items()]);
    redoStack.set([]);
    persist(next);
  };
  const put = (a: Annotation) => {
    const exists = items().some(item => item.id === a.id);
    commit(exists ? items().map(item => item.id === a.id ? a : item) : [...items(), a]);
    active.set(a.hidden ? undefined : a.id);
  };
  const remove = (a: Annotation) => {
    if (a.locked) return;
    commit(items().filter(item => item.id !== a.id));
    active.set(undefined);
  };
  const cancel = () => {
    request++;
    busy.set(false);
    preview.set(null);
    draft.set(null);
    list.set(false);
    active.set(undefined);
    gesture = null;
    lastClick = undefined;
    tool.set("select");
    hovering.set(false);
    if (ready()) error.set("");
  };
  const choose = (kind: AnnotationTool) => {
    cancel();
    ctx.activate();
    const picked = preferred();
    if (kind !== "select" && picked !== undefined) {
      colors.update(old => ({ ...old, [kind]: picked }));
      preferred.set(undefined);
    }
    tool.set(kind);
  };
  const history = (redo: boolean) => {
    if (draft()) return;
    const from = redo ? redoStack : undoStack;
    const to = redo ? undoStack : redoStack;
    const snapshot = from()[from().length - 1];
    if (!snapshot) return;
    cancel();
    to.set([...to(), items()]);
    from.set(from().slice(0, -1));
    persist(snapshot);
  };
  const edit = (a: Annotation) => {
    if (a.locked) return;
    choose("select");
    active.set(a.id);
    draft.set({ ...a, hidden: false });
  };
  const save = () => {
    const a = draft();
    if (!a || (a.kind === "text" && !a.text.trim())) return;
    put({ ...a, text: a.text.trim() });
    setColor(a.color);
    draft.set(null);
  };
  const make = (kind: Annotation["kind"], p: Point): Annotation => ({
    id: nextId++, kind, color: preferred() ?? colors()[kind], size: 14, weight: 2, text: "",
    points: isPoint(kind) ? [p] : [p, p],
  });
  // Only commit the sampled voltage, never a transient cursor position.
  const sample = async (item: Annotation, creating: boolean) => {
    const version = revision;
    const seq = ++request;
    busy.set(true);
    const point = item.points[0];
    const channels = creating ? ctx.channels(point.channel) : [point.channel];
    const values = await Promise.all(channels.map(async channel => ({
      ...point, channel, value: await bookmarkSample(channel, point.time).catch(() => NaN),
    })));
    if (disposed || seq !== request) return;
    busy.set(false);
    if (version !== revision) return;
    const best = values.filter(p => Number.isFinite(p.value)).sort((a, b) =>
      Math.abs(a.value - point.value) - Math.abs(b.value - point.value))[0];
    if (!best) error.set(t("note.sampleError"));
    else put({ ...item, points: [best] });
  };
  const addAt = (kind: "text" | "bookmark", pos: XY) => {
    const point = ctx.point(pos);
    if (!ready() || !point || busy()) return;
    const item = make(kind, point);
    if (kind === "text") edit(item);
    else {
      choose("select");
      void sample(item, true);
    }
  };
  const hit = (p: XY) => annotationHit(regions, p);
  const begin = (p: XY) => {
    if (!ctx.enabled()) return false;
    if (!ready() || busy() || draft()) return true;
    const kind = tool();
    const point = ctx.point(p);
    if (!point) return false;
    if (kind === "text" || kind === "bookmark") {
      addAt(kind, p);
      return true;
    }
    if (kind !== "select") {
      gesture = { start: p, last: p, original: make(kind, point), part: "body", creating: true, moved: false };
      return true;
    }
    const target = hit(p);
    active.set(target?.item.id);
    if (!target || target.item.locked) return false;
    if (lastClick?.id === target.item.id && Date.now() - lastClick.at < 420 &&
        Math.hypot(p.x - lastClick.pos.x, p.y - lastClick.pos.y) <= 5) {
      edit(target.item);
      return true;
    }
    gesture = { start: p, last: p, original: target.item, part: target.part, creating: false, moved: false };
    return true;
  };
  const move = (p: XY) => {
    const g = gesture;
    if (!g) return false;
    const { original: a, part, start } = g;
    let dx = p.x - start.x;
    let dy = p.y - start.y;
    if (!g.moved && Math.hypot(dx, dy) < 3) return true;
    g.moved = true;
    lastClick = undefined;
    if (g.creating) {
      const next = ctx.point(p);
      if (!next) return true;
      let points = [a.points[0], next];
      if (a.kind === "pen") {
        if (Math.hypot(p.x - g.last.x, p.y - g.last.y) < 2) return true;
        const previous = preview()?.points ?? [a.points[0]];
        points = [...(previous.length >= 2048 ? previous.filter((_, i) => i % 2 === 0) : previous), next];
      }
      preview.set({ ...a, points });
    } else if (part === "label" && a.kind !== "text") {
      preview.set({ ...a, offset: { x: (a.offset?.x ?? 0) + dx, y: (a.offset?.y ?? 0) + dy } });
    } else {
      const origins = a.points.map(ctx.project);
      // Constrain the entire stroke once. Clamping each individual point
      // flattens shapes against the edges and collapses off-screen segments.
      const { width, height, timePerPixel } = ctx.bounds();
      if (typeof part === "string") {
        for (const origin of origins) {
          if (!origin) continue;
          dx = Math.max(Math.min(0, -origin.x), Math.min(dx, Math.max(0, width - origin.x)));
          dy = Math.max(-origin.y, Math.min(dy, height - origin.y));
        }
      }
      const points = a.points.map((point, index) => {
        const origin = origins[index];
        if (!origin) return point;
        const horizontal = typeof part === "string" || index === part.xIndex;
        const vertical = typeof part === "string" || index === part.yIndex;
        const moved = ctx.point({ x: origin.x + dx, y: origin.y + dy });
        if (!moved) return point;
        const translated = typeof part === "string" ? Math.max(0, point.time + dx * timePerPixel) : moved.time;
        return { time: horizontal && dx !== 0 ? translated : point.time,
          channel: vertical && a.kind !== "bookmark" ? moved.channel : point.channel,
          value: vertical ? moved.value : point.value };
      });
      preview.set({ ...a, points });
    }
    g.last = p;
    return true;
  };
  const finish = (apply: boolean) => {
    const g = gesture;
    if (!g) return false;
    gesture = null;
    const item = preview();
    preview.set(null);
    if (!apply) return true;
    if (!g.moved && !g.creating) lastClick = { id: g.original.id, at: Date.now(), pos: g.start };
    if (!item) return true;
    if (isArea(item.kind) || item.kind === "arrow" || item.kind === "line") {
      const a = ctx.project(item.points[0]);
      const b = ctx.project(item.points[1]);
      if (!a || !b || (isArea(item.kind) ? Math.min(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) < 4 :
        Math.hypot(b.x - a.x, b.y - a.y) < 5)) return true;
    }
    if (item.kind === "bookmark" && g.part !== "label") void sample(item, false);
    else put(item);
    if (item.kind !== "pen") tool.set("select");
    return true;
  };
  const showList = () => { choose("select"); list.set(true); };
  const jump = (a: Annotation) => {
    if (a.hidden) put({ ...a, hidden: false });
    list.set(false);
    active.set(a.id);
    ctx.jump(a);
  };
  effect(() => {
    if (!ctx.enabled()) return;
    const escape = keymap.bind("escape", () => {
      if (!gesture && !list() && !draft() && !current() && tool() === "select" && !busy()) ctx.enabled.set(false);
      cancel();
    }, { when: "always" });
    const shortcuts = keymap.bind({
      "mod+z": () => history(false), "mod+shift+z": () => history(true),
      "delete": () => { const a = current(); if (a && !draft()) remove(a); },
    }, { when: "notEditing" });
    return () => { escape(); shortcuts(); };
  });
  const restore = (saved: Annotation[]) => {
    cancel();
    for (const a of saved) nextId = Math.max(nextId, a.id + 1);
    commit(saved);
  };
  return { restore, enabled: ctx.enabled, tool, active, items, current, visible, draft, list, color, setColor, error, hovering,
    undoStack, redoStack, busy, ready, title, readout, cancel, choose, history, put, remove, edit, save,
    showList, jump, addAt, hit, begin, move, finish, setRegions: (next: Geometry[]) => { regions = next; },
    drawing: () => gesture !== null };
}

export type AnnotationController = ReturnType<typeof createAnnotations>;
