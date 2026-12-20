import { formatFrequencyHz, formatTimeValue } from "./scopeData";

export interface MetricDef {
  index: number;
  name: string;
  unit: string;
}

export const METRICS: MetricDef[] = [
  { index: 2, name: "Vpp", unit: "V" },
  { index: 1, name: "Vmax", unit: "V" },
  { index: 0, name: "Vmin", unit: "V" },
  { index: 3, name: "Mean", unit: "V" },
  { index: 4, name: "RMS", unit: "V" },
  { index: 7, name: "AC RMS", unit: "V" },
  { index: 8, name: "Top", unit: "V" },
  { index: 9, name: "Base", unit: "V" },
  { index: 10, name: "Vamp", unit: "V" },
  { index: 5, name: "Frequency", unit: "Hz" },
  { index: 11, name: "Period", unit: "µs" },
  { index: 6, name: "Duty", unit: "%" },
  { index: 12, name: "Rise", unit: "µs" },
  { index: 13, name: "Fall", unit: "µs" },
  { index: 14, name: "Pulse+", unit: "µs" },
  { index: 15, name: "Pulse-", unit: "µs" },
  { index: 16, name: "Overshoot", unit: "%" },
  { index: 17, name: "Preshoot", unit: "%" },
  { index: 18, name: "Edges up", unit: "" },
  { index: 19, name: "Edges down", unit: "" },
];

export function formatMetricValue(value: number | undefined, unit: string, spanUs: number): string {
  if (!Number.isFinite(value)) return "—";
  const actual = value as number;
  if (unit === "Hz") return formatFrequencyHz(actual);
  if (unit === "µs") return formatTimeValue(actual, spanUs || actual);
  if (unit === "%") return `${actual.toFixed(2)}%`;
  if (unit === "V") return `${Number(actual.toPrecision(5))} V`;
  return `${Number(actual.toPrecision(6))}`;
}
