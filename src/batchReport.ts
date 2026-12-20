import { activeBackend, type OpenedWave } from "./waveEngine";
import { METRICS } from "./metrics";

export interface BatchInput {
  name: string;
  path: string;
}

export interface BatchReportResult {
  json: string;
  csv: string;
  files: number;
  failed: { name: string; error: string }[];
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

interface BatchChannel {
  index: number;
  label: string;
  values: Record<string, number | null>;
}

interface BatchEntry {
  file: string;
  rows: number;
  channelCount: number;
  sampleRateHz: number | null;
  rangeUs: [number, number];
  channels: BatchChannel[];
}

export async function buildBatchReport(files: BatchInput[]): Promise<BatchReportResult> {
  const backend = activeBackend();
  if (!backend) throw new Error("No waveform backend installed");
  const entries: BatchEntry[] = [];
  const failed: { name: string; error: string }[] = [];
  for (const file of files) {
    let opened: OpenedWave | null = null;
    try {
      opened = await backend.open(file.path);
      const values = opened.values;
      const rows = Math.max(0, Math.floor(values[0] ?? 0));
      const channels = Math.max(1, Math.floor(values[1] ?? 1));
      const span = Number.isFinite(values[2]) ? values[2] : 0;
      const step = Number.isFinite(values[3]) && (values[3] ?? 0) > 0 ? values[3] : 0;
      const fs = step > 0 ? 1_000_000 / step : 0;
      const sampleRateHz = fs > 0 ? fs : null;
      const ids = Array.from({ length: channels }, (_, index) => index);
      const flat = await opened.engine.stats(ids, 0, span);
      const channelEntries: BatchChannel[] = ids.map((index) => {
        const slice = flat.slice(index * 20, index * 20 + 20);
        const metricValues: Record<string, number | null> = {};
        for (const metric of METRICS) {
          const value = slice[metric.index];
          metricValues[metric.name] = Number.isFinite(value) ? value : null;
        }
        return { index, label: `CH${index}`, values: metricValues };
      });
      entries.push({
        file: file.name,
        rows,
        channelCount: channels,
        sampleRateHz,
        rangeUs: [0, span],
        channels: channelEntries,
      });
    } catch (error) {
      failed.push({
        name: file.name,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      try {
        opened?.engine.dispose();
      } catch {
        // Already disposed.
      }
    }
  }
  const json = JSON.stringify(
    {
      version: "1.0",
      generatedAt: new Date().toISOString(),
      files: entries,
      failed,
    },
    null,
    2,
  );
  const header = ["File", "Channel", ...METRICS.map((metric) => metric.name)].map(csvCell).join(",");
  const lines = [header];
  for (const entry of entries) {
    for (const channel of entry.channels) {
      const row = [
        entry.file,
        channel.label,
        ...METRICS.map((metric) => {
          const value = channel.values[metric.name];
          return value === null ? "" : String(value);
        }),
      ];
      lines.push(row.map(csvCell).join(","));
    }
  }
  const csv = `\uFEFF${lines.join("\r\n")}\r\n`;
  return { json, csv, files: entries.length, failed };
}
