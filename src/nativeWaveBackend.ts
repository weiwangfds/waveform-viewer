import { WaveFile, WaveFiles } from "waveform-viewer-native";
import {
  installWaveBackend,
  waveCachePath,
  waveDisplayPath,
  waveSourcePath,
  type OpenedWave,
  type WaveBackend,
  type WaveEngine,
} from "./waveEngine";

function wrap(wave: WaveFile): WaveEngine {
  return {
    length: () => wave.length(),
    lowerBound: (x) => wave.lowerBound(x),
    upperBound: (x) => wave.upperBound(x),
    nearest: (x) => wave.nearest(x),
    extent: (channel, i0, i1) => wave.extent(channel, i0, i1),
    y: (channel, index) => wave.y(channel, index),
    valuesAt: (time) => wave.valuesAt(time),
    snapGuide: (time, left, right, targets) => wave.snapGuide(time, left, right, targets),
    sample: (channel, time) => wave.sample(channel, time),
    trace: (channel, opts) => wave.trace(channel, opts),
    stats: (channels, x0, x1, options = []) => wave.stats(channels, x0, x1, options),
    spectrum: (channel, x0, x1, window) => wave.spectrum(channel, x0, x1, window),
    triggerSearch: (conditions, logic, x0, x1, page) =>
      wave.triggerSearch(conditions, logic, x0, x1, page),
    histogram: (channel, x0, x1, bins) => wave.histogram(channel, x0, x1, bins),
    prefetch: (opts) => wave.prefetch(opts),
    setMathChannel: (slot, enabled, op, a, b) =>
      wave.setMathChannel(slot, enabled, op, a, b),
    setReference: (enabled, path, channel) => wave.setReference(enabled, path, channel),
    setSkews: (skews) => wave.setSkews(skews),
    dispose: () => wave.dispose(),
  };
}

const nativeBackend: WaveBackend = {
  async open(path: string): Promise<OpenedWave> {
    // Only files inside `.waveforms` are already-converted caches. A source
    // capture named `*.wfm` still needs conversion into `.waveforms/*.wfm.wfm`.
    const cachedSource = waveSourcePath(path);
    let dataPath = path;
    if (cachedSource === null) {
      dataPath = waveCachePath(path);
      await WaveFiles.convertWave(path, dataPath);
    }
    let wave = new WaveFile(dataPath);
    let values: number[] = [];
    try {
      values = await wave.open();
    } catch (openError) {
      let recovered: WaveFile | null = null;
      const source = waveSourcePath(dataPath);
      if (source) {
        try {
          await WaveFiles.convertWave(source, dataPath);
          recovered = new WaveFile(dataPath);
          values = await recovered.open();
        } catch {
          recovered = null;
        }
      }
      if (!recovered) throw openError;
      wave = recovered;
    }
    const span = values[2] ?? 0;
    if (span > 0) {
      try {
        await wave.prefetch([0, span, 1600, 2, span / 2]);
      } catch {
        // The first draw falls back to synchronous reads if prefetch fails.
      }
    }
    return {
      engine: wrap(wave),
      values,
      displayPath: cachedSource === null ? path : waveDisplayPath(path),
    };
  },
};

export function installNativeWaveBackend(): void {
  installWaveBackend(nativeBackend);
}
