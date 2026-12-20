import { host, platform } from "nsh";
import { WaveFiles } from "waveform-viewer-native";

/**
 * Saves an exported file on the desktop or triggers a browser download when
 * running in the web host. Returns the path or downloaded file name.
 */
export async function saveExportFile(
  path: string,
  name: string,
  data: string | Uint8Array,
  mime: string,
): Promise<string> {
  if (platform.name === "web" && host.available()) {
    await host.call("waveform.download", {
      name,
      data: typeof data === "string" ? data : Array.from(data),
      mime,
    });
    return name;
  }
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  await WaveFiles.saveFile(path, bytes);
  return path;
}
