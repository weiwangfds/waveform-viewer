import type {
  AnnotationAnchor,
  AnnotationBox,
  AnnotationPoint,
  AnnotationShape,
  AnnotationShapeDraft,
  WaveAnnotation,
} from "../scopeData";
import { ANNOTATION_SHAPE_META, annotationShapeNeedsEnd } from "../scope/annotations";

export interface AnnotationDraft {
  id: number | null;
  shape: AnnotationShape;
  text: string;
  timeText: string;
  endText: string;
  labelFy: number | null;
  labelAnchor: AnnotationAnchor | null;
  color: string;
  box: AnnotationBox | null;
  points: AnnotationPoint[] | null;
}

export interface AnnotationDraftData {
  shape: AnnotationShape;
  text: string;
  time: number;
  endTime: number | null;
  labelFy: number | null;
  labelAnchor: AnnotationAnchor | null;
  color: string;
  box: AnnotationBox | null;
  points: AnnotationPoint[] | null;
}

const VALIDATION_ERRORS = {
  textRequired: "ann.error.textRequired",
  timeRequired: "ann.error.timeRequired",
  timeInvalid: "ann.error.timeInvalid",
  startOutOfRange: "ann.error.startOutOfRange",
  endRequired: "ann.error.endRequired",
  endInvalid: "ann.error.endInvalid",
  endAfterStart: "ann.error.endAfterStart",
  endOutOfRange: "ann.error.endOutOfRange",
} as const;

export type AnnotationValidationError = (typeof VALIDATION_ERRORS)[keyof typeof VALIDATION_ERRORS];

export type AnnotationValidation =
  | { ok: true; data: AnnotationDraftData }
  | { ok: false; error: AnnotationValidationError };

export function formatAnnotationTimeInput(us: number): string {
  return Number.isFinite(us) ? String(Math.round(us * 1e4) / 1e4) : "0";
}

export function createPointDraft(
  time: number,
  endTime: number | null,
  labelFy: number | null,
  labelAnchor: AnnotationAnchor | null,
  color: string,
): AnnotationDraft {
  return {
    id: null,
    shape: "text",
    text: "",
    timeText: formatAnnotationTimeInput(time),
    endText: endTime !== null ? formatAnnotationTimeInput(endTime) : "",
    labelFy,
    labelAnchor,
    color,
    box: null,
    points: null,
  };
}

export function createShapeDraft(source: AnnotationShapeDraft, color: string): AnnotationDraft {
  return {
    id: null,
    shape: source.shape,
    text: "",
    timeText: formatAnnotationTimeInput(source.time),
    endText: source.endTime !== null ? formatAnnotationTimeInput(source.endTime) : "",
    labelFy: null,
    labelAnchor: null,
    color,
    box: source.box,
    points: source.points,
  };
}

export function draftFromAnnotation(item: WaveAnnotation): AnnotationDraft {
  return {
    id: item.id,
    shape: item.shape,
    text: item.text,
    timeText: formatAnnotationTimeInput(item.time),
    endText: item.endTime !== null ? formatAnnotationTimeInput(item.endTime) : "",
    labelFy: item.labelFy,
    labelAnchor: item.labelAnchor ?? null,
    color: item.color,
    box: item.box,
    points: item.points,
  };
}

export function validateAnnotationDraft(draft: AnnotationDraft, span: number | null): AnnotationValidation {
  const text = draft.text.trim();
  if (draft.shape === "text" && !text) {
    return { ok: false, error: VALIDATION_ERRORS.textRequired };
  }
  const startText = draft.timeText.trim();
  if (!startText) {
    return { ok: false, error: VALIDATION_ERRORS.timeRequired };
  }
  const time = Number(startText);
  if (!Number.isFinite(time) || time < 0) {
    return { ok: false, error: VALIDATION_ERRORS.timeInvalid };
  }
  if (span !== null && time > span) {
    return { ok: false, error: VALIDATION_ERRORS.startOutOfRange };
  }

  const endText = draft.endText.trim();
  if (annotationShapeNeedsEnd(draft.shape) && !endText) {
    return { ok: false, error: VALIDATION_ERRORS.endRequired };
  }

  let endTime: number | null = null;
  if (endText) {
    const end = Number(endText);
    if (!Number.isFinite(end)) {
      return { ok: false, error: VALIDATION_ERRORS.endInvalid };
    }
    if (end <= time) {
      if (draft.shape !== "arrow" && draft.shape !== "pen") {
        return { ok: false, error: VALIDATION_ERRORS.endAfterStart };
      }
    } else {
      if (span !== null && end > span) {
        return { ok: false, error: VALIDATION_ERRORS.endOutOfRange };
      }
      endTime = end;
    }
  }

  const meta = ANNOTATION_SHAPE_META[draft.shape];
  return {
    ok: true,
    data: {
      shape: draft.shape,
      text,
      time,
      endTime,
      labelFy: draft.shape === "text" ? draft.labelFy : null,
      labelAnchor: draft.shape === "text" ? draft.labelAnchor : null,
      color: draft.color,
      box: meta.hasBox ? draft.box : null,
      points: meta.hasPoints ? draft.points : null,
    },
  };
}
