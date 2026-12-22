import { signal, Storage } from "nsh";
import { t } from "nsh/i18n";
import { meta, totalChannelCount, type MathConfig, type MeasurementSettings, type ReferenceState } from "../scopeData";
import { parseGuides, type GuideState } from "./guides";
import { readAnnotations, type Annotation } from "./annotations";
import { parseManualRanges, type ManualRanges } from "./rangeSettings";

export interface AnalysisState {
  range: [number, number] | null;
  visible: boolean[];
  groups: number[][];
  heights: number[];
  fit: number;
  auto: boolean;
  smooth: boolean;
  manual: ManualRanges;
  guides: GuideState;
  annotations: Annotation[];
  gate: number | null;
  settings: MeasurementSettings;
  slots: MathConfig[];
  reference: ReferenceState;
}

function readState(raw: string, signature: string): AnalysisState | null {
  try {
    const saved = JSON.parse(raw);
    const state: AnalysisState = saved.state;
    const m = meta();
    if (!m || saved.signature !== signature || !state) return null;
    const count = totalChannelCount(m.channels);
    const { range, visible, groups, heights, fit, settings, slots, reference } = state;
    if (range && (!range.every(Number.isFinite) || range.length !== 2 || range[0] < 0 ||
        range[1] > m.span || range[1] <= range[0])) return null;
    if (visible.length !== count || !visible.every(flag => typeof flag === "boolean") ||
        groups.length !== heights.length || !groups.length || !heights.every(h => Number.isFinite(h) && h > 0) ||
        !Number.isFinite(fit) || fit < 0 || !groups.every(g => g.length > 0 && g.every(id =>
          Number.isInteger(id) && id >= 0 && id < count)) || new Set(groups.flat()).size !== groups.flat().length) return null;
    if (settings.levels.length !== 3 || !settings.levels.every(Number.isFinite) ||
        !Number.isFinite(settings.hysteresis) || !Array.isArray(slots) || slots.length !== 2 ||
        !slots.every(slot => [slot.op,slot.a,slot.b].every(Number.isInteger)) ||
        typeof reference.enabled !== "boolean" || typeof reference.path !== "string") return null;
    const guides = parseGuides(JSON.stringify(state.guides));
    const annotations = readAnnotations(JSON.stringify(state.annotations));
    if (guides.lines.length !== state.guides.lines.length || guides.dimensions.length !== state.guides.dimensions.length ||
        guides.frames.length !== state.guides.frames.length || annotations.length !== state.annotations.length) return null;
    return { ...state, guides, annotations, manual: parseManualRanges(JSON.stringify(state.manual)) };
  } catch {
    return null;
  }
}

// One explicitly saved checkpoint per file, separate from live autosaved
// guides and annotations. Keep the pre-restore state available for rollback.
export function createSession(path: string, capture: () => AnalysisState, apply: (s: AnalysisState) => boolean,
  ready: () => boolean) {
  const key = "waveform-session:" + path;
  const signature = () => JSON.stringify([meta()?.rows, meta()?.channels, meta()?.span, meta()?.step]);
  const rollback = signal<AnalysisState | null>(null);
  const status = signal("");
  const busy = signal(false);
  let disposed = false;
  const run = async (action: "save" | "restore" | "revert") => {
    if (busy() || disposed) return;
    if (!ready()) { status.set(t("session.busy")); return; }
    busy.set(true);
    try {
      if (action === "save") {
        await Storage.setItem(key, JSON.stringify({ signature: signature(), state: capture() }));
        status.set(t("session.saved"));
        return;
      }
      const target = action === "restore" ? readState(await Storage.getItem(key) ?? "", signature()) : rollback();
      if (disposed) return;
      if (!ready()) { status.set(t("session.busy")); return; }
      if (!target) { status.set(t("session.missing")); return; }
      const before = capture();
      if (!apply(target)) { status.set(t("session.missing")); return; }
      rollback.set(action === "restore" ? before : null);
      status.set(t("session.restored"));
    } catch {
      status.set(t("session.failed"));
    } finally {
      busy.set(false);
    }
  };
  return { status, run, canRevert: () => !!rollback(), dispose: () => { disposed = true; } };
}

export type AnalysisSession = ReturnType<typeof createSession>;
