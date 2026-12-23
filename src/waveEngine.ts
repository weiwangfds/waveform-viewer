import { signal } from "nsh";

/** Incremented whenever asynchronous trace/readout data arrives so canvases redraw. */
export const dataRevision = signal(0);

export interface WaveEngine {
  length(): number;
  lowerBound(x: number): number;
  upperBound(x: number): number;
  nearest(x: number): number;
  extent(channel: number, i0: number, i1: number): number[];
  y(channel: number, index: number): number;
  valuesAt(time: number): number[];
  snapGuide(time: number, left: number, right: number, targets: number[]): Promise<number[]>;
  sample(channel: number, time: number): number;
  /** A persisted bookmark must never use the previous hover readout. */
  sampleAt?(channel: number, time: number): Promise<number>;
  trace(channel: number, options: number[], requireCurrent?: boolean): string;
  stats(channels: number[], x0: number, x1: number, options?: number[]): Promise<number[]>;
  spectrum(channel: number, x0: number, x1: number, window: number): Promise<number[]>;
  triggerSearch(conditions: number[], logic: number, x0: number, x1: number, page: number): Promise<number[]>;
  histogram(channel: number, x0: number, x1: number, bins: number): Promise<number[]>;
  prefetch(options: number[]): Promise<void>;
  setMathChannel(slot: number, enabled: number, op: number, a: number, b: number): void;
  setReference(enabled: number, path: string, channel: number): void;
  setSkews(skews: number[]): void;
  dispose(): void;
}

export interface OpenedWave {
  engine: WaveEngine;
  values: number[];
  displayPath: string;
}

export interface WaveBackend {
  open(path: string): Promise<OpenedWave>;
}

let backend: WaveBackend | null = null;

export function installWaveBackend(next: WaveBackend): void {
  backend = next;
}

export function activeBackend(): WaveBackend | null {
  return backend;
}

const WAVE_CACHE_DIR = ".waveforms";

function pathSeparator(path: string): string {
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

function pathParts(path: string): { dir: string; base: string; sep: string } {
  const sep = pathSeparator(path);
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? { dir: path.slice(0, index), base: path.slice(index + 1), sep } : { dir: "", base: path, sep };
}

export function waveCachePath(sourcePath: string): string {
  // Idempotent for an existing cache path, but a source file that itself ends
  // in `.wfm` (Tektronix/Yokogawa) still gets a distinct cache name, e.g.
  // `scope.wfm` -> `.waveforms/scope.wfm.wfm`.
  if (waveSourcePath(sourcePath) !== null) return sourcePath;
  const { dir, base, sep } = pathParts(sourcePath);
  return `${dir ? `${dir}${sep}` : ""}${WAVE_CACHE_DIR}${sep}${base}.wfm`;
}

export function waveDisplayPath(path: string): string {
  return path.toLowerCase().endsWith(".wfm") && waveSourcePath(path) !== null
    ? path.slice(0, -4)
    : path;
}

export function waveSourcePath(path: string): string | null {
  if (!path.toLowerCase().endsWith(".wfm")) return null;
  const { dir, base, sep } = pathParts(path);
  const parent = pathParts(dir);
  if (parent.base !== WAVE_CACHE_DIR) return null;
  return `${parent.dir ? `${parent.dir}${sep}` : ""}${base.slice(0, -4)}`;
}
