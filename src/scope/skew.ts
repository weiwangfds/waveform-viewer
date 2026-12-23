/** Per-channel time skew ("deskew"): shifts one channel's waveform left or
 * right on the time axis without touching the capture itself. Values are
 * microseconds: positive moves the channel right (later in time), negative
 * moves it left (earlier). Skews live only in the current viewer window; they
 * are not persisted and reset when the viewer closes or another file opens. */

/** Channel index -> skew in microseconds; zero/absent channels have no skew. */
export type ChannelSkews = Record<number, number>;

/** Longest skew accepted: 1000 s in microseconds, far beyond any capture. */
const MAX_SKEW_US = 1e9;

/** Channel-indexed skew list for the query layer (`applyChannelSkews`);
 * dense zeros up to the highest skewed channel so the bridge serializes it
 * as a plain number array. */
export function skewList(skews: ChannelSkews): number[] {
  let length = 0;
  for (const [key, value] of Object.entries(skews)) {
    const channel = Number(key);
    if (Number.isInteger(channel) && channel >= 0 && Number.isFinite(value)) {
      length = Math.max(length, channel + 1);
    }
  }
  const list = new Array<number>(length).fill(0);
  for (const [key, value] of Object.entries(skews)) {
    const channel = Number(key);
    if (Number.isInteger(channel) && channel >= 0 && Number.isFinite(value)) list[channel] = value;
  }
  return list;
}

/** Parses a signed time with an optional unit (ps, ns, µs/us, ms, s); bare numbers are µs. */
export function parseSkewText(text: string): number | null {
  const match = text
    .trim()
    .match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(ps|ns|[uµμ]s|ms|s)?$/i);
  if (!match) return null;
  const powers: Record<string, number> = { ps: -6, ns: -3, us: 0, ms: 3, s: 6 };
  const power = powers[(match[2] ?? "us").toLowerCase().replace(/[µμ]/, "u")];
  const time = Number(match[1]) * 10 ** power;
  return Number.isFinite(time) && Math.abs(time) <= MAX_SKEW_US ? time : null;
}

/** Signed display text for a skew, fixed to three decimal places: "+5.000 ns",
 * "-1.500 µs"; empty for zero. */
export function formatSkew(skewUs: number): string {
  if (!Number.isFinite(skewUs) || skewUs === 0) return "";
  const sign = skewUs > 0 ? "+" : "-";
  const abs = Math.abs(skewUs);
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(3)} s`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(3)} ms`;
  if (abs >= 1) return `${sign}${abs.toFixed(3)} µs`;
  if (abs >= 1e-3) return `${sign}${(abs * 1e3).toFixed(3)} ns`;
  return `${sign}${(abs * 1e6).toFixed(3)} ps`;
}

/** Full-precision text for the skew editor's input (bare microseconds), so
 * opening and saving an unchanged value never rounds the stored skew. */
export function skewInputText(skewUs: number): string {
  return Number.isFinite(skewUs) && skewUs !== 0 ? String(Number(skewUs.toPrecision(12))) : "";
}
