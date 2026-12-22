export interface LaneEntry {
  groupIndex: number;
  channels: number[];
  weight: number;
}

export interface PlotRange {
  min: number;
  max: number;
  y0: number;
  y1: number;
}

export interface HoverInfo {
  channel: number;
  time: number;
  value: number;
  fx: number;
  fy: number;
  pyFrac: number;
  x0: number;
  x1: number;
}

export type PlotHit = { kind: "xLine" | "yLine" | "xArrow" | "yArrow"; id: number };

export interface BoxRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TriggerMarker {
  statistic?: boolean;
  time: number;
  channels: number[];
}

export interface LaneAnimState {
  progress: number;
  from: Record<string, { top: number; height: number }>;
}
