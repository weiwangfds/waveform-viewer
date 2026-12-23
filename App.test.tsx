import { expect, open, test, type App } from "nsh/test";
import { exists, mkdir, readFile, stat, writeFile } from "fs/promises";
import { sharedFileFromUrl, urlWithSharedFile } from "./src/webShare";
import { webApiBase } from "./src/webApi";
import { clampLibraryPage, libraryPageCount, libraryPageItems } from "./src/libraryPaging";
import { formatSkew, parseSkewText } from "./src/scope/skew";

const STORAGE_DIR_KEY = "waveform-storage-dir";
const TEST_WAVEFORM_DIR = "/Users/wangwei/Downloads";

const openScope = async (storage?: Record<string, string>, height = 800) => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: TEST_WAVEFORM_DIR, "app-language": "zh-CN", ...(storage ?? {}) },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("示波器波形"));
  await app.waitFor("id:wave-file-act.csv", { timeout: 20_000 });
  await app.press("id:wave-file-act.csv");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  return app;
};

const plotLabel = (app: App) => app.accessibility("id:scope-plot")?.label ?? "";
const viewRange = (app: App) => {
  const match = /视图 [^；]+/.exec(plotLabel(app));
  return match ? match[0] : "";
};
const VOLTAGE_TEXT = /^(-?\d+(?:\.\d+)?) (kV|V|mV|µV|nV)$/;
const UNIT_SCALE: Record<string, number> = { kV: 1e3, V: 1, mV: 1e-3, "µV": 1e-6, nV: 1e-9 };
// Every voltage shown with its unit: the live readouts and the lanes' top and bottom labels.
const readouts = (app: App) => app.texts().filter((t) => VOLTAGE_TEXT.test(t));
const toVolts = (text: string) => {
  const match = text.match(VOLTAGE_TEXT);
  return match ? Number(match[1]) * UNIT_SCALE[match[2]] : NaN;
};

const addLine = async (app: App, label: string) => {
  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem(label);
};

const onlyChannel = async (app: App, keep: number) => {
  for (let i = 0; i < 7; i++) {
    if (i !== keep) await app.press(`id:channel-toggle-${i}`);
  }
};

let uploadSeq = 0;

// CH0 is a square wave between 0 and `high` volts (exact values); the other channels rest at 0.
const makeSquareCsv = (rows: number, high = 4) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const cells = [(i * 1e-6).toExponential(12), (i % 100 < 50 ? high : 0).toExponential(7)];
    for (let c = 1; c < 7; c++) cells.push("0.0000000E+00");
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

// CH0 is a ±12.300 µV sine; the other channels rest at 0.
const makeMicrovoltCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const cells = [(i * 1e-6).toExponential(12), (12.3e-6 * Math.sin((2 * Math.PI * i) / 100)).toExponential(7)];
    for (let c = 1; c < 7; c++) cells.push("0.0000000E+00");
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeMathMultiCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const time = i * 1e-6;
    const sine = Math.sin((2 * Math.PI * i) / 100);
    const cells = [
      time.toExponential(12),
      sine.toExponential(7),
      (0.5 * sine).toExponential(7),
      (0.25 * sine).toExponential(7),
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
    ];
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeSineCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const time = i * 1e-6;
    const value = Math.sin((2 * Math.PI * i) / 100);
    const cells = [time.toExponential(12)];
    for (let c = 0; c < 7; c++) cells.push(value.toExponential(7));
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeChannelsCsv = (rows: number, channels: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const time = i * 1e-6;
    const cells = [time.toExponential(12)];
    for (let c = 0; c < channels; c++) {
      cells.push((Math.sin((2 * Math.PI * i) / 100 + c * 0.25) + c * 0.1).toExponential(7));
    }
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeHistogramGlobalCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const time = i * 1e-6;
    const wave = i < 1000 ? Math.sin((2 * Math.PI * i) / 100) : 0;
    const pulse = i >= 3500 && i < 3505 ? 1 : 0;
    const cells = [
      time.toExponential(12),
      wave.toExponential(7),
      pulse.toExponential(7),
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
    ];
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeTriggerCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const time = i * 1e-6;
    const phase = i % 100;
    const sine = Math.sin((2 * Math.PI * i) / 100);
    const square = phase < 50 ? 1 : 0;
    const shifted = phase >= 25 && phase < 75 ? 1 : 0;
    const cells = [
      time.toExponential(12),
      sine.toExponential(7),
      square.toExponential(7),
      shifted.toExponential(7),
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
      "0.0000000E+00",
    ];
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const openUploadedScopeAt = async (dir: string, name: string, csv: string) => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  const data = new Uint8Array(csv.length);
  for (let i = 0; i < csv.length; i++) data[i] = csv.charCodeAt(i);
  app.onPick(() => [{ name, type: "text/csv", data }]);
  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows(`id:wave-file-${name}`), { timeout: 20_000 });
  await app.press(`id:wave-file-${name}`);
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  await app.waitUntil(() => plotLabel(app).includes("视图"), { timeout: 20_000 });
  return app;
};

const openUploadedScope = (name: string, csv: string) =>
  openUploadedScopeAt(`/tmp/nsh-wave-analysis-${Date.now()}-${uploadSeq++}`, name, csv);

const makeTwoChannelCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const t = i * 1e-5;
    const phase = 2 * Math.PI * 1000 * t;
    const a = 0.5 + Math.sin(phase) + 0.1 * Math.sin(3 * phase + 0.5);
    const b = 0.5 * Math.sin(phase + 0.5);
    const cells = [t.toExponential(12), a.toExponential(10), b.toExponential(10)];
    for (let c = 2; c < 7; c++) cells.push("0.0000000E+00");
    lines.push(cells.join(", "));
  }
  return `${lines.join("\n")}\n`;
};

const makeMixedToneCsv = (rows: number) => {
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const t = i * 1e-5;
    const phase = 2 * Math.PI * 1000 * t;
    const value = Math.sin(phase) + 0.5 * Math.sin(10 * phase);
    lines.push(`${t.toExponential(12)}, ${value.toExponential(7)}, 0.0000000E+00`);
  }
  return `${lines.join("\n")}\n`;
};

const encodeText = (text: string) => {
  const data = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
  return data;
};

const makePreambleCsv = (rows: number) => {
  const lines = ["Model,testScope", "TIME,CH1,CH2", "(ms),(mV),(V)"];
  for (let i = 0; i < rows; i++) {
    const tMs = i * 0.01;
    const value = 1000 * Math.sin((2 * Math.PI * i) / 100);
    lines.push(`${tMs.toFixed(4)},${value.toFixed(3)},2`);
  }
  return `${lines.join("\n")}\n`;
};

test("first launch asks for storage location and allows changing it", async () => {
  const dir = `/tmp/nsh-wave-lib-${Date.now()}`;
  const nextDir = `${dir}-next`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { "app-language": "zh-CN" },
  });
  await app.waitFor("id:storage-setup", { timeout: 20_000 });
  expect(app.value("id:storage-path-input")).toContain("Waveforms");

  await app.clear("id:storage-path-input");
  await app.type("id:storage-path-input", dir);
  await app.press("id:storage-confirm");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  expect(app.storage()[STORAGE_DIR_KEY]).toBe(dir);
  expect(app.texts()).toContain(dir);

  await app.press("id:change-storage");
  expect(app.shows("id:storage-setup")).toBe(true);
  expect(app.value("id:storage-path-input")).toBe(dir);
  await app.clear("id:storage-path-input");
  await app.type("id:storage-path-input", nextDir);
  await app.press("id:storage-cancel");
  expect(app.shows("id:home-screen")).toBe(true);
  expect(app.storage()[STORAGE_DIR_KEY]).toBe(dir);

  await app.press("id:change-storage");
  await app.clear("id:storage-path-input");
  await app.type("id:storage-path-input", nextDir);
  await app.press("id:storage-confirm");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  expect(app.storage()[STORAGE_DIR_KEY]).toBe(nextDir);
  expect(app.texts()).toContain(nextDir);
});

test("closing the last window quits the desktop app", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: `/tmp/nsh-wave-quit-${Date.now()}`, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.window("main").pressClose();
  expect(app.quit()).toBe(true);
});

test("theme can follow system or switch between light and dark and persists", async () => {
  const dir = `/tmp/nsh-wave-theme-${Date.now()}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    colorScheme: "light",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  expect(app.accessibility("id:theme-system")?.selected).toBe(true);
  const lightBg = app.viewStyle("id:home-screen")?.backgroundColor;

  await app.press("id:theme-dark");
  expect(app.accessibility("id:theme-dark")?.selected).toBe(true);
  await app.waitUntil(() => app.storage()["appearance-mode"] === "dark");
  const darkBg = app.viewStyle("id:home-screen")?.backgroundColor;
  expect(darkBg).not.toBe(lightBg);

  const reopened = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    colorScheme: "light",
    storage: { ...app.storage(), "app-language": "zh-CN" },
  });
  await reopened.waitFor("id:home-screen", { timeout: 20_000 });
  await reopened.waitUntil(() => reopened.accessibility("id:theme-dark")?.selected === true);
  await reopened.press("id:theme-light");
  expect(reopened.accessibility("id:theme-light")?.selected).toBe(true);
  await reopened.waitUntil(() => reopened.storage()["appearance-mode"] === "light");
  await reopened.press("id:theme-system");
  expect(reopened.accessibility("id:theme-system")?.selected).toBe(true);
  await reopened.waitUntil(() => reopened.storage()["appearance-mode"] === "system");
});

test("uploaded waveform files are listed and open in the viewer", async () => {
  const dir = `/tmp/nsh-wave-upload-${Date.now()}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("还没有波形文件"));

  const csv =
    "0,0,0,0,0,0,0,0\n" +
    "1,1,0.5,0.2,0.1,0.4,0.3,0.2\n" +
    "2,0.5,0.8,0.3,0.2,0.5,0.4,0.3\n";
  const data = new Uint8Array(csv.length);
  for (let i = 0; i < csv.length; i++) data[i] = csv.charCodeAt(i);
  app.onPick(() => [{ name: "demo.csv", type: "text/csv", data }]);

  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-demo.csv"));
  expect(app.texts()).toContain("demo.csv");
  expect(app.picks()[0]?.kind).toBe("files");

  await app.press("id:wave-file-demo.csv");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  expect(app.shows("id:scope-plot")).toBe(true);

  await app.press("id:back-home");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  expect(app.shows("id:wave-file-demo.csv")).toBe(true);
});

// The test runtime's fs sees absolute paths only, so the HDF5 fixture is
// carried inline: bare.h5 (time/ch1/ch2, 4 rows, 1 us step), base64-encoded
// from ext/waveform-viewer-native/src/wave/formats/fixtures/bare.h5.
const H5_FIXTURE_BASE64 = [
  "iUhERg0KGgoAAAAAAAgIAAQAEAAAAAAAAAAAAAAAAAD//////////0AIAAAAAAAA//////////8AAAAAAAAAAGAAAAAAAAAAAQAA",
  "AAAAAACIAAAAAAAAAKgCAAAAAAAAAQABAAEAAAAYAAAAAAAAABEAEAAAAAAAiAAAAAAAAACoAgAAAAAAAFRSRUUAAAEA////////",
  "/////////////wAAAAAAAAAAMAQAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAABIRUFQAAAAAFgAAAAAAAAAIAAAAAAAAADIAgAAAAAAAAAAAAAAAAAAdGltZQAAAABjaDEAAAAAAGNoMgAAAAAAAQAAAAAA",
  "AAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAUAAQAAAAABAAAAAAAAAQAYAAAAAAAB",
  "AQEAAAAAAAQAAAAAAAAABAAAAAAAAAADABgAAQAAABEgPwAIAAAAAABAADQLADT/AwAAAAAAAAUACAABAAAAAgICAQAAAAAIABgA",
  "AAAAAAMBAAgAAAAAAAAgAAAAAAAAAAAAAAAAAAAAiAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAFNOT0QBAAMAEAAAAAAAAAB4BQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABgAAAAA",
  "AAAAiAYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAACADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAUAAQAAAAABAAAAAAAAAQAYAAAAAAAB",
  "AQEAAAAAAAQAAAAAAAAABAAAAAAAAAADABgAAQAAABEgHwAEAAAAAAAgABcIABd/AAAAAAAAAAUACAABAAAAAgICAQAAAAAIABgA",
  "AAAAAAMBIAgAAAAAAAAQAAAAAAAAAAAAAAAAAAAAiAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEABQABAAAAAAEAAAAAAAABABgAAAAAAAEBAQAAAAAABAAAAAAAAAAEAAAAAAAAAAMAGAAB",
  "AAAAESAfAAQAAAAAACAAFwgAF38AAAAAAAAABQAIAAEAAAACAgIBAAAAAAgAGAAAAAAAAwEwCAAAAAAAABAAAAAAAAAAAAAAAAAA",
  "AACIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD8qfHSTWJQP3fX2ZB/ZlA/8wTCTrFqUD9uMqoM425QPwAAAD8AAAC/AACAPwAAgL8AAIA/",
  "AAAAQAAAQEAAAIBA",
].join("");

function decodeBase64(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out = new Uint8Array(Math.floor((text.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of text) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, index);
}

test("share links carry the waveform name in the file query parameter", () => {
  // A shared address names the waveform and parses back unchanged, including
  // non-ASCII names and spaces.
  const shared = urlWithSharedFile("https://viewer.example/library?sort=name", "捕获 1.h5");
  expect(shared !== null).toBe(true);
  expect(sharedFileFromUrl(shared)).toBe("捕获 1.h5");
  expect((shared ?? "").includes("sort=name")).toBe(true);
  expect((shared ?? "").startsWith("https://viewer.example/library?")).toBe(true);

  // Clearing the waveform keeps the rest of the address intact.
  expect(urlWithSharedFile(shared, null)).toBe("https://viewer.example/library?sort=name");

  // Relative addresses stay relative; blank values count as absent.
  expect(sharedFileFromUrl("/?file=scope.h5")).toBe("scope.h5");
  expect(sharedFileFromUrl("https://viewer.example/?file=%20%20")).toBe(null);
  expect(sharedFileFromUrl("https://viewer.example/?file=")).toBe(null);
  expect(sharedFileFromUrl("https://viewer.example/")).toBe(null);
  expect(sharedFileFromUrl(null)).toBe(null);
  expect(urlWithSharedFile("/waveforms/?page=2", "a b.h5")).toBe("/waveforms/?page=2&file=a+b.h5");
});

test("library file list pages clamp and slice deterministically", () => {
  expect(libraryPageCount(0)).toBe(1);
  expect(libraryPageCount(10)).toBe(1);
  expect(libraryPageCount(11)).toBe(2);
  expect(libraryPageCount(25)).toBe(3);
  expect(clampLibraryPage(0, 25)).toBe(1);
  expect(clampLibraryPage(9, 25)).toBe(3);
  expect(clampLibraryPage(2, 5)).toBe(1);
  const files = Array.from({ length: 25 }, (_, i) => i);
  expect(libraryPageItems(files, 1).join(",")).toBe("0,1,2,3,4,5,6,7,8,9");
  expect(libraryPageItems(files, 2).join(",")).toBe("10,11,12,13,14,15,16,17,18,19");
  expect(libraryPageItems(files, 3).join(",")).toBe("20,21,22,23,24");
});

test("web API base follows the page mount path", () => {
  expect(webApiBase("http://viewer.example/")).toBe("/api");
  expect(webApiBase("http://viewer.example/?file=a.h5")).toBe("/api");
  expect(webApiBase("http://viewer.example/waveform-viewer/")).toBe("/waveform-viewer/api");
  expect(webApiBase("http://viewer.example/waveform-viewer/?file=a.h5")).toBe("/waveform-viewer/api");
  expect(webApiBase("http://viewer.example/waveform-viewer")).toBe("/waveform-viewer/api");
  expect(webApiBase("http://viewer.example/waveform-viewer/index.html")).toBe("/waveform-viewer/api");
  expect(webApiBase("http://viewer.example/index.html")).toBe("/api");
  expect(webApiBase("/waveform-viewer/")).toBe("/waveform-viewer/api");
  expect(webApiBase(null)).toBe("/api");
});

test("HDF5 oscilloscope captures import, list and open in the viewer", async () => {
  const dir = `/tmp/nsh-wave-h5-${Date.now()}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitFor("id:library-folder-all", { timeout: 20_000 });
  const data = decodeBase64(H5_FIXTURE_BASE64);
  app.onPick(() => [{ name: "scope.h5", type: "application/octet-stream", data }]);

  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-scope.h5"), { timeout: 30_000 });
  expect(app.texts()).toContain("scope.h5");

  await app.press("id:wave-file-scope.h5");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  expect(app.shows("id:scope-plot")).toBe(true);
});

const openLibrary = async (dir: string) => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitFor("id:library-folder-all", { timeout: 20_000 });
  return app;
};

test("library sorting applies before paging and search resets the view", async () => {
  const dir = `/tmp/nsh-wave-sort-${Date.now()}`;
  await mkdir(dir, { recursive: true });
  for (let i = 10; i <= 21; i++) {
    await writeFile(`${dir}/scope-${i}.csv`, "0,0\n1,1\n".repeat(i));
  }
  const app = await openLibrary(dir);
  await app.waitFor("id:library-pagination");
  const first = () => app.texts().find((text) => text.startsWith("scope-"));
  await app.press("id:library-sort-name");
  expect(first()).toBe("scope-10.csv");
  await app.press("id:library-page-next");
  expect(first()).toBe("scope-20.csv");
  await app.press("id:library-sort-size");
  expect(first()).toBe("scope-21.csv");
  expect(app.texts()).toContain("1 / 2");
  await app.press("id:library-sort-size");
  expect(first()).toBe("scope-10.csv");
  await app.press("id:library-page-next");
  await app.type("id:library-search-input", "scope-11");
  expect(first()).toBe("scope-11.csv");
  expect(app.shows("id:library-pagination")).toBe(false);
  await app.keyboard.press("escape");
  expect(app.value("id:library-search-input")).toBe("");
  expect(first()).toBe("scope-10.csv");
  await app.type("id:library-search-input", "no-matches");
  await app.press("id:library-folder-default");
  expect(app.value("id:library-search-input")).toBe("");
  expect(app.texts()).toContain("1 / 2");
});

test("library nested folders collapse and stay reachable on narrow screens", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-tree-${Date.now()}`);
  for (const name of ["Parent", "Child"]) {
    await app.press("id:folder-new");
    await app.type("id:folder-name-input", name);
    await app.press("id:folder-editor-save");
    await app.waitFor(`id:library-folder-${name}`);
    await app.press(`id:library-folder-${name}`);
  }
  await app.press("id:folder-toggle-Parent");
  expect(app.shows("id:library-folder-Child")).toBe(false);
  await app.press("id:folder-toggle-Parent");
  await app.waitFor("id:library-folder-Child");
  await app.setViewport(425, 760);
  await app.press("id:toggle-folders");
  await app.press("id:library-folder-Parent");
  expect(app.texts()).toContain("上传到：Parent");
  expect(app.layout("id:upload-wave")?.clipped).toBe(false);
  await app.type("id:library-search-input", "missing");
  await app.waitUntil(() => app.texts().includes("没有匹配的文件"));
  await app.press("id:library-empty-action");
  expect(app.value("id:library-search-input")).toBe("");
  expect(app.texts()).toContain("此文件夹为空");
});

test("library move picker shows nested paths and supports cancelling", async () => {
  const dir = `/tmp/nsh-wave-move-${Date.now()}`;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/input.csv`, "0,0\n1,1\n");
  const app = await openLibrary(dir);
  await app.waitFor("id:wave-file-input.csv");
  for (const name of ["Lab", "Power"]) {
    await app.press("id:folder-new");
    await app.type("id:folder-name-input", name);
    await app.press("id:folder-editor-save");
    await app.waitFor(`id:library-folder-${name}`);
    await app.press(`id:library-folder-${name}`);
  }
  await app.press("id:library-folder-all");
  await app.press("id:wave-move-input.csv");
  await app.waitFor("id:library-move-cancel");
  expect(app.texts()).toContain("Lab / Power");
  await app.press("id:library-move-cancel");
  expect(app.accessibility("id:wave-file-folder-input.csv")?.label).toBe("默认文件夹");
  await app.press("id:wave-move-input.csv");
  await app.press("Lab / Power");
  await app.waitUntil(() => app.accessibility("id:wave-file-folder-input.csv")?.label === "Power");
  await app.press("id:wave-file-folder-input.csv");
  expect(app.texts()).toContain("上传到：Power");
  expect(app.shows("id:wave-file-input.csv")).toBe(true);

  await app.setViewport(390, 760);
  await app.press("id:wave-actions-input.csv");
  await app.chooseMenuItem("重命名");
  await app.waitFor("id:wave-rename-input-input.csv");
  await app.keyboard.press("escape");
  expect(app.shows("id:wave-rename-input-input.csv")).toBe(false);
  await app.press("id:toggle-folders");
  await app.keyboard.press("mod+f");
  expect(app.layout("id:library-search-input")?.clipped).toBe(false);
});

test("the library header shows the app version", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-version-${Date.now()}`);
  await app.waitFor("id:app-version");
  expect(app.accessibility("id:app-version")?.label).toMatch(/^v\d+\.\d+\.\d+/);
});

const pickBytes = (app: App, name: string, csv: string) => {
  const data = new Uint8Array(csv.length);
  for (let i = 0; i < csv.length; i++) data[i] = csv.charCodeAt(i);
  app.onPick(() => [{ name, type: "text/csv", data }]);
};

test("library folders create, receive uploads and take dragged files", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-folders-${Date.now()}`);
  expect(app.shows("id:library-folder-default")).toBe(true);

  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "ProjA");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-ProjA", { timeout: 10_000 });

  // Uploading with the folder selected files the capture into it.
  await app.press("id:library-folder-ProjA");
  pickBytes(app, "ramp.csv", "0,0\n1,1\n2,0.5\n3,0.2\n");
  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-ramp.csv"), { timeout: 20_000 });

  // The default folder stays empty; the folder view keeps the upload.
  await app.press("id:library-folder-default");
  await app.waitUntil(() => app.texts().includes("此文件夹为空"), { timeout: 10_000 });
  await app.press("id:library-folder-ProjA");
  await app.waitFor("id:wave-file-ramp.csv");

  // Dragging the file card onto the default folder moves it there.
  await app.drag("id:wave-file-card-ramp.csv", "id:library-folder-default");
  await app.waitUntil(() => app.texts().includes("此文件夹为空"), { timeout: 10_000 });
  await app.press("id:library-folder-default");
  await app.waitFor("id:wave-file-ramp.csv");

  // The emptied folder deletes after confirmation.
  await app.rightClick("id:library-folder-ProjA");
  await app.chooseMenuItem("删除");
  await app.waitFor("id:folder-delete-confirm-ProjA");
  await app.press("id:folder-delete-confirm-button-ProjA");
  await app.waitUntil(() => !app.shows("id:library-folder-ProjA"), { timeout: 10_000 });
});

test("duplicate folder names are rejected with a localized notice", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-folders-dup-${Date.now()}`);
  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "Same");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-Same", { timeout: 10_000 });

  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "Same");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:home-notice", { timeout: 10_000 });
  expect(app.texts()).toContain("同名文件夹已存在");
});

test("folder renames refresh the tree and failed deletes keep the selection", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-folder-sync-${Date.now()}`);
  pickBytes(app, "ramp.csv", "0,0\n1,1\n2,0.5\n3,0.2\n");
  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-ramp.csv"), { timeout: 20_000 });

  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "ProjA");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-ProjA", { timeout: 10_000 });

  // Moving the capture into the folder keeps it visible under "All files".
  await app.drag("id:wave-file-card-ramp.csv", "id:library-folder-ProjA");
  await app.waitUntil(() => app.texts().includes("ProjA"), { timeout: 10_000 });

  await app.rightClick("id:library-folder-ProjA");
  await app.chooseMenuItem("重命名");
  await app.waitFor("id:folder-name-input");
  await app.clear("id:folder-name-input");
  await app.type("id:folder-name-input", "ProjB");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-ProjB", { timeout: 10_000 });
  expect(app.shows("id:library-folder-ProjA")).toBe(false);

  // A rejected delete keeps the current folder bound for uploads.
  await app.press("id:library-folder-ProjB");
  await app.waitUntil(() => app.texts().includes("上传到：ProjB"), { timeout: 10_000 });
  await app.rightClick("id:library-folder-ProjB");
  await app.chooseMenuItem("删除");
  await app.waitFor("id:folder-delete-confirm-ProjB");
  await app.press("id:folder-delete-confirm-button-ProjB");
  await app.waitUntil(() => app.texts().includes("文件夹非空，无法删除"), { timeout: 10_000 });
  expect(app.texts()).toContain("上传到：ProjB");
  expect(app.shows("id:library-folder-ProjB")).toBe(true);
});

test("files dropped from the file manager import into the selected folder", async () => {
  const dir = `/tmp/nsh-wave-drop-${Date.now()}`;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/dropped.csv`, "0,0\n1,1\n2,0.5\n");
  const app = await openLibrary(dir);
  await app.press("id:library-folder-default");
  await app.dropFiles("id:home-screen", [`file://${dir}/dropped.csv`]);
  await app.waitUntil(() => app.shows("id:wave-file-dropped.csv"), { timeout: 20_000 });

  // The whole file pane is a drop target for file-manager drags.
  await writeFile(`${dir}/zoned.csv`, "0,0\n1,1\n2,0.2\n");
  await app.dropFiles("id:upload-drop-zone", [`file://${dir}/zoned.csv`]);
  await app.waitUntil(() => app.shows("id:wave-file-zoned.csv"), { timeout: 20_000 });
});

test("library search matches names, tags and remarks across folders", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-search-${Date.now()}`);
  pickBytes(app, "alpha.csv", "0,0\n1,1\n2,0.5\n");
  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-alpha.csv"), { timeout: 20_000 });
  pickBytes(app, "beta.csv", "0,0\n1,0.5\n2,1\n");
  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-beta.csv"), { timeout: 20_000 });

  // Tag alpha so tag matching has something to find.
  await app.press("id:wave-meta-alpha.csv");
  await app.waitFor("id:wave-tags-input-alpha.csv");
  await app.type("id:wave-tags-input-alpha.csv", "spike 峰值");
  await app.press("id:wave-meta-save-alpha.csv");

  await app.waitFor("id:wave-tag-alpha.csv-spike");
  await app.press("id:wave-tag-alpha.csv-spike");
  expect(app.value("id:library-search-input")).toBe("#spike");
  expect(app.shows("id:wave-file-beta.csv")).toBe(false);
  await app.press("id:library-search-clear");

  // File alpha into its own folder.
  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "Box");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-Box", { timeout: 10_000 });
  await app.drag("id:wave-file-card-alpha.csv", "id:library-folder-Box");
  await app.press("id:library-folder-Box");
  await app.waitFor("id:wave-file-alpha.csv");
  expect(app.shows("id:wave-file-beta.csv")).toBe(false);

  // A name hit outside the selected folder still shows up while searching.
  await app.type("id:library-search-input", "beta");
  await app.waitFor("id:wave-file-beta.csv");
  expect(app.shows("id:wave-file-alpha.csv")).toBe(false);

  // Clearing returns to the selected folder's view.
  await app.press("id:library-search-clear");
  await app.waitFor("id:wave-file-alpha.csv");
  expect(app.shows("id:wave-file-beta.csv")).toBe(false);

  await app.type("id:library-search-input", "spike");
  await app.waitFor("id:wave-file-alpha.csv");
  expect(app.shows("id:wave-file-beta.csv")).toBe(false);

  await app.clear("id:library-search-input");
  await app.type("id:library-search-input", "不存在的关键词");
  await app.waitUntil(() => app.texts().includes("没有匹配的文件"));
  await app.press("id:library-search-clear");
  await app.waitFor("id:wave-file-alpha.csv");
});

test("the selected folder stays bound across relaunches and uploads target it", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-folder-remember-${Date.now()}`);
  await app.press("id:folder-new");
  await app.waitFor("id:folder-name-input");
  await app.type("id:folder-name-input", "Keep");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-Keep", { timeout: 10_000 });

  // Selecting a folder retargets the upload hint; "All files" targets the default.
  await app.press("id:library-folder-Keep");
  await app.waitUntil(() => app.texts().includes("上传到：Keep"));
  await app.press("id:library-folder-all");
  await app.waitUntil(() => app.texts().includes("上传到：默认文件夹"));
  await app.press("id:library-folder-Keep");
  await app.waitUntil(() => app.texts().includes("上传到：Keep"));
  await app.waitUntil(() => (app.storage()["waveform-library-folder"] ?? "0") !== "0");

  const reopened = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
    locale: "zh-CN",
    storage: app.storage(),
  });
  await reopened.waitFor("id:home-screen", { timeout: 20_000 });
  await reopened.waitFor("id:library-folder-all", { timeout: 20_000 });
  // The library comes back bound to the last browsed folder.
  await reopened.waitUntil(() => reopened.texts().includes("上传到：Keep"), { timeout: 10_000 });
  expect(reopened.accessibility("id:library-folder-Keep")?.label).toBe("Keep");
});

test("failed imports keep a build card with the error, retry and dismiss", async () => {
  const app = await openLibrary(`/tmp/nsh-wave-progress-${Date.now()}`);
  pickBytes(app, "broken.csv", "not a waveform at all\n\n\n");
  await app.press("id:upload-wave");
  await app.waitFor("id:wave-building-broken.csv", { timeout: 20_000 });
  await app.waitFor("id:wave-build-retry-broken.csv", { timeout: 10_000 });
  expect(app.shows("id:wave-building-percent-broken.csv")).toBe(true);
  await app.press("id:wave-build-dismiss-broken.csv");
  await app.waitUntil(() => !app.shows("id:wave-building-broken.csv"), { timeout: 10_000 });
});

const makeIsfBytes = (): Uint8Array => {
  const samples = [0, 100, 200, 300];
  const header =
    ':WFMP:BYT_N 2;BIT_N 16;BN_F RI;BYT_O MSB;NR_P 4;PT_F Y;XIN 1E-6;XZE 0;PT_O 0;YMU 0.01;YOF 0;YZE 0;:CURV ';
  const count = String(samples.length * 2);
  const headText = `${header}#${count.length}${count}`;
  const data = new Uint8Array(headText.length + samples.length * 2);
  for (let i = 0; i < headText.length; i++) data[i] = headText.charCodeAt(i);
  let at = headText.length;
  for (const sample of samples) {
    data[at++] = (sample >> 8) & 0xff;
    data[at++] = sample & 0xff;
  }
  return data;
};

test("auto-detects a misnamed Tektronix ISF export from file contents", async () => {
  const dir = `/tmp/nsh-wave-isf-${Date.now()}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  app.onPick(() => [{ name: "scope.dat", type: "application/octet-stream", data: makeIsfBytes() }]);

  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-scope.dat"), { timeout: 20_000 });
  await app.press("id:wave-file-scope.dat");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  await app.waitUntil(() => plotLabel(app).includes("视图"), { timeout: 20_000 });
  expect(app.shows("id:scope-plot")).toBe(true);
});

const makeTekWfmBytes = (): Uint8Array => {
  const bytes = new Uint8Array(1032);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  bytes[0] = 0x0f;
  bytes[1] = 0x0f;
  bytes[2] = 0x3a;
  ascii(3, "WFM#003");
  bytes[15] = 2;
  view.setInt32(16, 1024, true);
  ascii(40, "DPO7104");
  view.setInt32(122, 2, true);
  view.setFloat64(168, 0.01, true);
  view.setFloat64(176, -1.0, true);
  view.setInt32(168 + 72, 0, true);
  view.setFloat64(488, 1e-6, true);
  view.setUint32(504, 4, true);
  view.setUint32(808 + 14, 0, true);
  view.setUint32(808 + 18, 8, true);
  view.setUint32(808 + 26, 8, true);
  [100, 200, 300, 400].forEach((sample, index) => view.setInt16(1024 + index * 2, sample, true));
  return bytes;
};

test("imports a source .wfm capture without colliding with the cache extension", async () => {
  const dir = `/tmp/nsh-wave-source-wfm-${Date.now()}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  app.onPick(() => [{ name: "scope.wfm", type: "application/octet-stream", data: makeTekWfmBytes() }]);

  await app.press("id:upload-wave");
  await app.waitUntil(() => app.shows("id:wave-file-scope.wfm"), { timeout: 20_000 });
  await app.press("id:wave-file-scope.wfm");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  await app.waitUntil(() => plotLabel(app).includes("视图"), { timeout: 20_000 });
  expect(app.shows("id:scope-plot")).toBe(true);
  // The source `.wfm` stays intact; its converted cache lives under a separate name.
  expect((await stat(`${dir}/scope.wfm`)).size).toBe(1032);
  expect((await stat(`${dir}/.waveforms/scope.wfm.wfm`)).size).toBeGreaterThan(0);
});

test("loads offline act.csv waveforms in stacked lanes with labels on the left", async () => {
  const app = await openScope();
  expect(app.texts()).toContain("示波器波形");
  expect(app.texts().some((t) => t.includes("离线数据"))).toBe(false);
  expect(app.shows("id:scope-chart")).toBe(true);
  expect(app.shows("id:scope-plot")).toBe(true);
  expect(app.shows("id:shared-x-axis")).toBe(true);
  expect(app.shows("id:channel-legend")).toBe(true);
  expect(app.shows("id:channel-labels")).toBe(true);
  for (let i = 0; i < 7; i++) {
    expect(app.shows(`id:channel-toggle-${i}`)).toBe(true);
    expect(app.shows(`id:channel-label-${i}`)).toBe(true);
  }
  expect(app.texts()).toContain("CH0");
  expect(app.texts()).toContain("信号 0");
  expect(app.texts()).toContain("CH6");
  expect(app.texts()).toContain("信号 6");
  expect(readouts(app).length).toBe(21);
  expect(app.shows("id:y-axis-labels")).toBe(true);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-7")).toBe(true);
  expect(app.texts()).toContain("957.990 mV");
  expect(app.texts()).toContain("-626.408 mV");
  expect(viewRange(app)).toBe("视图 0.000 µs – 10.000 µs");
});

test("channel count follows CSV columns", async () => {
  const app = await openUploadedScope("three-channels.csv", makeChannelsCsv(256, 3));
  expect(app.shows("id:channel-toggle-0")).toBe(true);
  expect(app.shows("id:channel-toggle-1")).toBe(true);
  expect(app.shows("id:channel-toggle-2")).toBe(true);
  expect(app.shows("id:channel-label-2")).toBe(true);
  expect(app.shows("id:channel-toggle-3")).toBe(false);
  expect(app.shows("id:channel-label-3")).toBe(false);

  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  expect(app.shows("id:math-a-2")).toBe(true);
  expect(app.shows("id:math-a-3")).toBe(false);
});

test("CSV with more than seven channels shows every column", async () => {
  const app = await openUploadedScope("nine-channels.csv", makeChannelsCsv(256, 9));
  expect(app.shows("id:channel-toggle-8")).toBe(true);
  expect(app.shows("id:channel-label-8")).toBe(true);
  expect(app.texts()).toContain("CH8");
  expect(app.shows("id:channel-toggle-9")).toBe(false);
});

test("channel legend toggles channel visibility", async () => {
  const app = await openScope();
  expect(app.shows("id:channel-toggle-0")).toBe(true);
  expect(app.shows("id:channel-label-1")).toBe(true);

  await app.press("id:channel-toggle-0");
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-toggle-0")).toBe(true);
  expect(app.shows("id:channel-label-1")).toBe(true);

  await app.press("id:mode-merged");
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-label-1")).toBe(true);
  expect(app.shows("id:lane-label-2")).toBe(false);
  await app.press("id:mode-separate");
  await app.press("id:channel-toggle-0");
  expect(app.shows("id:channel-label-0")).toBe(true);

  for (let i = 0; i < 7; i++) await app.press(`id:channel-toggle-${i}`);
  expect(app.shows("id:channel-label-0")).toBe(false);
  expect(app.shows("id:channel-label-6")).toBe(false);
  await app.press("id:channel-toggle-2");
  expect(app.shows("id:channel-label-2")).toBe(true);
  expect(app.shows("id:channel-label-0")).toBe(false);
});

test("hidden channels in the legend turn gray", async () => {
  const app = await openScope();
  const shown = app.viewStyle("id:channel-toggle-0");
  expect(shown?.borderColors?.[0] ?? "").toContain("b98200");

  await app.press("id:channel-toggle-0");
  const hidden = app.viewStyle("id:channel-toggle-0");
  expect(hidden?.borderColors?.[0] ?? "").toContain("7f7f7f");
  expect(app.shows("id:channel-label-0")).toBe(false);
});

test("channel names save automatically while editing and persist", async () => {
  const app = await openScope();
  expect(app.texts()).toContain("信号 0");

  await app.press("id:channel-name-0");
  expect(app.shows("id:channel-name-editor")).toBe(true);
  expect(app.value("id:channel-name-input")).toBe("信号 0");
  await app.clear("id:channel-name-input");
  await app.type("id:channel-name-input", "母线电压");
  // No explicit save: the name is persisted as it is typed.
  await app.waitUntil(() => app.texts().includes("母线电压"));
  await app.waitUntil(() => (app.storage()["channel-names"] ?? "").includes("母线电压"));
  expect(app.shows("id:channel-name-editor")).toBe(true);
  expect(app.accessibility("id:channel-name-0")?.label).toBe("重命名 母线电压");
  expect(app.layout("id:channel-name-label-0")?.clipped).toBe(false);

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.texts().includes("母线电压"));
  expect(reopened.texts()).toContain("母线电压");

  await reopened.press("id:channel-name-0");
  expect(reopened.value("id:channel-name-input")).toBe("母线电压");
  await reopened.press("id:channel-name-save");
  expect(reopened.shows("id:channel-name-editor")).toBe(false);
});

test("cancelling a rename restores the previous saved name", async () => {
  const app = await openScope();
  await app.press("id:channel-name-1");
  await app.clear("id:channel-name-input");
  await app.type("id:channel-name-input", "临时名称");
  await app.waitUntil(() => (app.storage()["channel-names"] ?? "").includes("临时名称"));

  await app.press("id:channel-name-cancel");
  expect(app.shows("id:channel-name-editor")).toBe(false);
  expect(app.texts()).toContain("信号 1");
  expect(app.texts()).not.toContain("临时名称");
  await app.waitUntil(() => !(app.storage()["channel-names"] ?? "").includes("临时名称"));
});

test("time skew text parses signed units and formats three decimals", () => {
  expect(parseSkewText("5 ns")).toBe(0.005);
  expect(parseSkewText("-2us")).toBe(-2);
  expect(parseSkewText("1.5 ms")).toBe(1500);
  expect(parseSkewText("3")).toBe(3);
  expect(parseSkewText("")).toBeNull();
  expect(parseSkewText("abc")).toBeNull();

  expect(formatSkew(0.005)).toBe("+5.000 ns");
  expect(formatSkew(-2)).toBe("-2.000 µs");
  expect(formatSkew(1500)).toBe("+1.500 ms");
  expect(formatSkew(0)).toBe("");
});

test("channel time skew edits from the legend and resets after leaving the viewer", async () => {
  const app = await openScope();
  await app.rightClick("id:channel-toggle-1");
  const labels = (app.menu() ?? []).map((entry) => entry.label);
  expect(labels).toContain("设置时移（skew）…");
  expect(labels).toContain("与 CH0 合并");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-editor");
  expect(app.texts()).toContain("CH1 时间偏移（skew）");
  expect(app.value("id:channel-skew-input")).toBe("");

  await app.type("id:channel-skew-input", "5 ns");
  await app.submit("id:channel-skew-input");
  await app.waitFor("id:channel-skew-1");
  expect(app.texts()).toContain("+5.000 ns");
  expect(app.shows("id:lane-skew-1")).toBe(true);
  // Skews live in the current viewer window only: nothing is persisted.
  expect(Object.keys(app.storage()).some((key) => key.startsWith("waveform-skews:"))).toBe(false);

  // The skew can be cleared from the legend menu.
  await app.rightClick("id:channel-toggle-1");
  expect((app.menu() ?? []).map((entry) => entry.label)).toContain("清除时移");
  await app.chooseMenuItem("清除时移");
  await app.waitUntil(() => !app.shows("id:channel-skew-1"));
  expect(app.shows("id:lane-skew-1")).toBe(false);

  // Setting it again and leaving the viewer drops it.
  await app.rightClick("id:channel-toggle-1");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-input");
  await app.type("id:channel-skew-input", "2us");
  await app.submit("id:channel-skew-input");
  await app.waitFor("id:channel-skew-1");
  await app.press("id:back-home");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitFor("id:wave-file-act.csv", { timeout: 20_000 });
  await app.press("id:wave-file-act.csv");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  expect(app.shows("id:channel-skew-1")).toBe(false);
  expect(app.shows("id:lane-skew-1")).toBe(false);

  // Invalid text reports an error without closing; Escape cancels.
  await app.rightClick("id:channel-toggle-2");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-input");
  await app.type("id:channel-skew-input", "abc");
  await app.submit("id:channel-skew-input");
  await app.waitFor("id:channel-skew-error");
  expect(app.shows("id:channel-skew-editor")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:channel-skew-editor"));
  expect(app.shows("id:channel-skew-2")).toBe(false);
});

test("channel time skew shifts the live readout", async () => {
  const app = await openUploadedScope(
    "skew-ramp.csv",
    "0,0,0\n1e-6,1,10\n2e-6,2,20\n3e-6,3,30\n4e-6,4,40\n",
  );
  expect(readouts(app)).toContain("20.000 V");
  await app.rightClick("id:channel-toggle-1");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-input");
  await app.type("id:channel-skew-input", "1us");
  await app.submit("id:channel-skew-input");
  // The view center is 2 µs; skewing CH1 right by 1 µs samples its value at 1 µs.
  await app.waitUntil(() => readouts(app).includes("10.000 V"));
});

test("math channels follow their inputs' skew and take their own skew", async () => {
  const app = await openUploadedScope(
    "skew-math.csv",
    "0,0,0\n1e-6,1,10\n2e-6,2,20\n3e-6,3,30\n4e-6,4,40\n",
  );
  // Enable the default math channel M = CH0 + CH1 at channel index 2.
  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  await app.press("id:math-enable");
  await app.waitFor("id:channel-label-2", { timeout: 20_000 });
  await app.waitUntil(() => readouts(app).includes("22.000 V"), { timeout: 20_000 });

  // CH1 skewed right by 1 µs: M(t) = CH0(t) + CH1(t - 1) at the 2 µs center = 2 + 10.
  await app.rightClick("id:channel-toggle-1");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-input");
  await app.type("id:channel-skew-input", "1us");
  await app.submit("id:channel-skew-input");
  await app.waitUntil(() => readouts(app).includes("12.000 V"), { timeout: 20_000 });
  expect(readouts(app)).not.toContain("22.000 V");

  // The math channel itself can be skewed from the legend too.
  await app.rightClick("id:channel-toggle-2");
  expect((app.menu() ?? []).map((entry) => entry.label)).toContain("设置时移（skew）…");
  await app.chooseMenuItem("设置时移（skew）…");
  await app.waitFor("id:channel-skew-input");
  await app.type("id:channel-skew-input", "1us");
  await app.submit("id:channel-skew-input");
  await app.waitFor("id:channel-skew-2");
  expect(app.texts()).toContain("+1.000 µs");
  // Skewing M right by 1 µs samples its value at 1 µs: CH0(1) + CH1(0) = 1 + 0.
  await app.waitUntil(() => readouts(app).includes("1.000 V"), { timeout: 20_000 });
});

test("visible merge entry merges selected channels", async () => {
  const app = await openScope();
  expect(app.shows("id:channel-merge")).toBe(true);

  await app.press("id:channel-merge");
  expect(app.shows("id:merge-hint")).toBe(true);
  await app.press("id:channel-toggle-1");
  expect(app.shows("id:merge-selected-1")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "").toContain("0891b2");
  await app.press("id:channel-toggle-3");
  await app.press("id:channel-toggle-5");
  expect(app.shows("id:merge-selected-3")).toBe(true);
  expect(app.shows("id:merge-selected-5")).toBe(true);
  await app.press("id:merge-apply");
  expect(app.shows("id:merge-hint")).toBe(false);
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH1 + CH3 + CH5");
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.shows("id:channel-name-label-1")).toBe(true);
  expect(app.shows("id:channel-name-label-3")).toBe(true);
  expect(app.shows("id:channel-name-label-5")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "").toContain("0891b2");

  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-0");
  await app.press("id:channel-toggle-1");
  await app.press("id:merge-apply");
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0 + CH1 + CH3 + CH5");
});

test("exiting merge mode restores channels", async () => {
  const app = await openScope();
  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-0");
  await app.press("id:channel-toggle-2");
  expect(app.shows("id:merge-selected-0")).toBe(true);
  expect(app.shows("id:merge-selected-2")).toBe(true);
  expect(app.viewStyle("id:channel-toggle-0")?.backgroundColor ?? "").toContain("3b82f6");

  await app.press("id:channel-merge");
  expect(app.shows("id:merge-hint")).toBe(false);
  expect(app.shows("id:merge-selected-0")).toBe(false);
  expect(app.shows("id:merge-selected-2")).toBe(false);
  expect(app.accessibility("id:channel-toggle-0")?.label).toBe("CH0 隐藏");
  expect(app.viewStyle("id:channel-toggle-0")?.backgroundColor ?? "").not.toContain("3b82f6");
  expect(app.viewStyle("id:channel-toggle-0")?.borderColors?.[0] ?? "").toContain("b98200");
  expect(app.shows("id:channel-label-0")).toBe(true);
  expect(app.shows("id:channel-label-2")).toBe(true);
});

test("channels can be merged and split again", async () => {
  const app = await openScope();
  expect(app.shows("id:lane-label-7")).toBe(true);
  expect(app.shows("id:channel-label-0")).toBe(true);

  await app.press("id:mode-merged");
  expect(app.shows("id:lane-label-1")).toBe(true);
  expect(app.shows("id:lane-label-2")).toBe(false);
  expect(app.accessibility("id:lane-label-1")?.label).toContain("CH0 + CH1 + CH2");
  expect(app.accessibility("id:lane-label-1")?.label).toContain("CH6");
  expect(app.texts()).toContain("CH0");
  expect(app.texts()).toContain("CH6");
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-1-1")).toBe(false);
  expect(app.shows("id:y-max-2")).toBe(false);
  expect(app.texts().filter((t) => t === "957.990 mV").length).toBe(1);

  await app.press("id:channel-toggle-6");
  expect(app.shows("id:channel-label-6")).toBe(false);
  expect(app.shows("id:channel-label-0")).toBe(true);

  await app.press("id:mode-separate");
  expect(app.shows("id:lane-label-2")).toBe(true);
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.shows("id:channel-label-0")).toBe(true);
  expect(app.shows("id:channel-label-6")).toBe(false);
});

test("merged lanes use the combined max/min of their channels as total voltage", async () => {
  const app = await openScope();
  const count = (text: string) => app.texts().filter((t) => t === text).length;

  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-2");
  await app.press("id:channel-toggle-3");
  await app.press("id:merge-apply");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH2 + CH3");

  // CH2: -0.150 ~ 0.929, CH3: -0.132 ~ 0.655 -> merged total: -0.150 ~ 0.929.
  expect(app.shows("id:y-max-3")).toBe(true);
  expect(app.shows("id:y-min-3")).toBe(true);
  expect(app.shows("id:y-max-3-3")).toBe(false);
  expect(count("929.220 mV")).toBe(1);
  expect(count("-149.560 mV")).toBe(1);
  expect(count("655.355 mV")).toBe(0);
  expect(count("-131.786 mV")).toBe(0);
  // Separate lanes use each channel's own full range.
  expect(count("636.924 mV")).toBe(1);
  expect(count("-626.408 mV")).toBe(1);
  expect(count("957.990 mV")).toBe(1);
  expect(count("-152.340 mV")).toBe(1);
  expect(count("734.061 mV")).toBe(1);
  expect(count("-132.804 mV")).toBe(1);
});

test("legend right-click merges arbitrary channels and splits them again", async () => {
  const app = await openScope();

  await app.rightClick("id:channel-toggle-1");
  const mergeLabels = (app.menu() ?? []).map((entry) => entry.label);
  expect(mergeLabels).toContain("与 CH0 合并");
  await app.chooseMenuItem("与 CH0 合并");
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.shows("id:lane-label-7")).toBe(false);
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0 + CH1");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH2");

  await app.rightClick("id:channel-toggle-3");
  await app.chooseMenuItem("与 CH2 合并");
  expect(app.shows("id:lane-label-5")).toBe(true);
  expect(app.shows("id:lane-label-6")).toBe(false);
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH2 + CH3");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH4");

  await app.rightClick("id:channel-toggle-1");
  const splitLabels = (app.menu() ?? []).map((entry) => entry.label);
  expect(splitLabels).toContain("取消合并");
  expect(splitLabels).not.toContain("与 CH0 合并");
  await app.chooseMenuItem("取消合并");
  expect(app.shows("id:lane-label-6")).toBe(true);
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH1");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH2 + CH3");
});

test("channel lanes can be reordered by dragging their labels", async () => {
  const app = await openScope();
  const first = app.layout("id:channel-label-0");
  const second = app.layout("id:channel-label-1");
  const lane = app.layout("id:lane-label-1");
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(lane).not.toBeNull();
  expect((first?.y ?? 0) < (second?.y ?? 0)).toBe(true);

  await app.drag("id:lane-label-1", { x: 0, y: (lane?.height ?? 0) + 10 });
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH1");
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH0");
  const firstAfter = app.layout("id:channel-label-0");
  const secondAfter = app.layout("id:channel-label-1");
  expect((firstAfter?.y ?? 0) > (secondAfter?.y ?? 0)).toBe(true);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
});

test("channel lane height can be adjusted by dragging the lane boundary", async () => {
  const app = await openScope();
  const before = Array.from({ length: 7 }, (_, index) => app.layout(`id:lane-label-${index + 1}`));
  expect(before.every((lane) => lane !== null)).toBe(true);

  await app.drag("id:lane-resize-1", { x: 0, y: 70 });
  const after = Array.from({ length: 7 }, (_, index) => app.layout(`id:lane-label-${index + 1}`));
  expect((after[0]?.height ?? 0) > (before[0]?.height ?? 0) + 30).toBe(true);
  for (let i = 1; i < 7; i++) {
    expect(Math.abs((after[i]?.height ?? 0) - (before[i]?.height ?? 0)) <= 1).toBe(true);
    expect((after[i]?.y ?? 0) > (before[i]?.y ?? 0)).toBe(true);
  }

  // Shrinking a lane leaves every other lane at its height too.
  await app.drag("id:lane-resize-1", { x: 0, y: -40 });
  const shrunk = Array.from({ length: 7 }, (_, index) => app.layout(`id:lane-label-${index + 1}`));
  expect((shrunk[0]?.height ?? 0) < (after[0]?.height ?? 0)).toBe(true);
  for (let i = 1; i < 7; i++) {
    expect(Math.abs((shrunk[i]?.height ?? 0) - (after[i]?.height ?? 0)) <= 1).toBe(true);
  }

  // The last lane also resizes on its own without changing the others.
  await app.scroll("id:lanes-viewport", 400);
  const beforeLast = app.layout("id:lane-label-7");
  await app.drag("id:lane-resize-7", { x: 0, y: 35 });
  const afterLast = app.layout("id:lane-label-7");
  expect((afterLast?.height ?? 0) > (beforeLast?.height ?? 0) + 15).toBe(true);
  for (let i = 1; i < 7; i++) {
    const beforeLane = app.layout(`id:lane-label-${i}`);
    expect(Math.abs((beforeLane?.height ?? 0) - (shrunk[i - 1]?.height ?? 0)) <= 1).toBe(true);
  }
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-max-2")).toBe(true);
});

test("many channels keep a readable height and scroll in a short window", async () => {
  const app = await openScope(undefined, 420);
  const first = app.layout("id:lane-label-1");
  const lastBefore = app.layout("id:lane-label-7");
  expect((first?.height ?? 0) >= 48).toBe(true);
  expect(lastBefore?.clipped).toBe(true);

  await app.scroll("id:lanes-viewport", 100);
  const lastAfter = app.layout("id:lane-label-7");
  expect(lastAfter?.clipped).toBe(false);
  expect((lastAfter?.y ?? 0) < (lastBefore?.y ?? 0)).toBe(true);
});

test("each channel axis uses its own range and stays fixed while zooming", async () => {
  const app = await openScope();
  const count = (text: string) => app.texts().filter((t) => t === text).length;
  expect(count("636.924 mV")).toBe(1); // CH0
  expect(count("-626.408 mV")).toBe(1);
  expect(count("957.990 mV")).toBe(1); // CH1
  expect(count("-152.340 mV")).toBe(1);
  expect(count("929.220 mV")).toBe(1); // CH2
  expect(count("-149.560 mV")).toBe(1);

  await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).not.toBe("视图 0.000 µs – 10.000 µs");
  expect(count("636.924 mV")).toBe(1);
  expect(count("-626.408 mV")).toBe(1);
  expect(count("957.990 mV")).toBe(1);
  expect(count("-152.340 mV")).toBe(1);
  expect(count("929.220 mV")).toBe(1);
  expect(count("-149.560 mV")).toBe(1);

  await app.press("id:mode-merged");
  expect(count("957.990 mV")).toBe(1);
  expect(count("-626.408 mV")).toBe(1);
  expect(count("636.924 mV")).toBe(0);
  expect(count("929.220 mV")).toBe(0);
});

test("AUTO setting enables per-channel auto voltage ranges and persists", async () => {
  const app = await openScope();
  const count = (target: App, text: string) => target.texts().filter((t) => t === text).length;
  expect(count(app, "636.924 mV")).toBe(1); // CH0 own max
  expect(count(app, "-626.408 mV")).toBe(1); // CH0 own min
  expect(count(app, "957.990 mV")).toBe(1); // CH1 own max
  expect(count(app, "-152.340 mV")).toBe(1); // CH1 own min

  for (let i = 0; i < 8; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(count(app, "636.924 mV")).toBe(1);
  const before = readouts(app);
  await app.press("id:auto-range");
  expect(readouts(app)).not.toEqual(before);
  await app.waitUntil(() => app.storage()["auto-range"] === "1");

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.accessibility("id:auto-range")?.selected === true);
  expect(count(reopened, "636.924 mV")).toBe(1);
  expect(count(reopened, "957.990 mV")).toBe(1);

  await reopened.press("id:auto-range");
  expect(reopened.accessibility("id:auto-range")?.selected).toBe(false);
  await reopened.waitUntil(() => reopened.storage()["auto-range"] === "0");
});

const editRangeLabel = async (app: App, label: string, text: string) => {
  const input = `id:${label}-input`;
  await app.press(`id:${label}`);
  await app.waitFor(input, { timeout: 20_000 });
  await app.clear(input);
  await app.type(input, text);
  await app.submit(input);
};

const rangeStorage = (app: App) => {
  const key = Object.keys(app.storage()).find((k) => k.startsWith("waveform-ranges:"));
  return key ? app.storage()[key] : undefined;
};

test("clicking a lane's top or bottom voltage sets the range by hand, wins over AUTO and persists per file", async () => {
  const app = await openScope();
  const count = (target: App, text: string) => target.texts().filter((t) => t === text).length;
  expect(count(app, "636.924 mV")).toBe(1); // CH0 max, fitted to the signal
  expect(app.accessibility("id:y-max-1")?.label).toBe("设置最高电压");

  // The lane reads in millivolts, so the editor offers and takes its number in millivolts.
  await app.press("id:y-max-1");
  expect(app.value("id:y-max-1-input") ?? "").toMatch(/^636\./);
  expect(app.texts()).toContain("mV");
  await app.clear("id:y-max-1-input");
  await app.type("id:y-max-1-input", "500");
  await app.submit("id:y-max-1-input");
  expect(app.shows("id:y-max-1-input")).toBe(false);
  expect(count(app, "636.924 mV")).toBe(0);
  expect(count(app, "500.000 mV")).toBe(1);
  expect(app.accessibility("id:y-max-1")?.label).toContain("500.000 mV");
  expect(app.accessibility("id:y-max-1")?.label).toContain("手动设定");

  // A typed unit wins over the lane's: 5.000 V, from where on the lane reads in volts.
  await editRangeLabel(app, "y-max-1", "5V");
  expect(count(app, "5.000 V")).toBe(1);
  expect(count(app, "-626.408 mV")).toBe(0);
  expect(count(app, "-0.626 V")).toBe(1);
  await editRangeLabel(app, "y-min-1", "-5V");
  expect(count(app, "-5.000 V")).toBe(1);
  // Other lanes keep their fitted range.
  expect(count(app, "957.990 mV")).toBe(1);

  // AUTO refits every lane to the visible window, except the one set by hand.
  await app.press("id:auto-range");
  await app.wheel("id:scope-plot", { y: -60 });
  expect(count(app, "5.000 V")).toBe(1);
  expect(count(app, "-5.000 V")).toBe(1);
  await app.press("id:view-reset");

  await app.waitUntil(() => rangeStorage(app) !== undefined);
  expect(JSON.parse(rangeStorage(app) ?? "{}")).toEqual({ "0": { min: -5, max: 5 } });

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.texts().includes("5.000 V"), { timeout: 20_000 });
  expect(count(reopened, "5.000 V")).toBe(1);
  expect(count(reopened, "-5.000 V")).toBe(1);
  expect(count(reopened, "957.990 mV")).toBe(1);
});

test("a hand-set voltage follows its channel through merges, splits and reordering; right-click resets it", async () => {
  const app = await openScope();
  const count = (text: string) => app.texts().filter((t) => t === text).length;

  await editRangeLabel(app, "y-max-1", "5V");
  // A merged lane shares one fitted range; splitting brings the hand-set one back.
  await app.press("id:mode-merged");
  expect(count("5.000 V")).toBe(0);
  expect(count("957.990 mV")).toBe(1);
  await app.press("id:mode-separate");
  expect(count("5.000 V")).toBe(1);

  // Reordering moves CH0's lane down: its hand-set maximum moves with it.
  const lane = app.layout("id:lane-label-1");
  await app.drag("id:lane-label-1", { x: 0, y: (lane?.height ?? 0) + 10 });
  expect(app.accessibility("id:lane-label-2")?.label).toBe("CH0");
  expect(app.accessibility("id:y-max-2")?.label).toContain("5.000 V");
  expect(app.accessibility("id:y-max-1")?.label).toBe("设置最高电压");

  await editRangeLabel(app, "y-max-1", "3V");
  await app.rightClick("id:y-max-1");
  const labels = (app.menu() ?? []).map((entry) => entry.label);
  expect(labels).toContain("设置最高电压");
  expect(labels).toContain("设置最低电压");
  expect(labels).toContain("恢复自动量程");
  expect(labels).toContain("全部恢复自动量程");
  await app.chooseMenuItem("全部恢复自动量程");
  expect(count("5.000 V")).toBe(0);
  expect(count("3.000 V")).toBe(0);
  expect(count("957.990 mV")).toBe(1);
  expect(count("636.924 mV")).toBe(1);
  await app.waitUntil(() => rangeStorage(app) === "{}");

  await editRangeLabel(app, "y-min-3", "-2V");
  expect(count("-2.000 V")).toBe(1);
  await app.rightClick("id:y-min-3");
  await app.chooseMenuItem("恢复自动量程");
  expect(count("-2.000 V")).toBe(0);
  expect(app.accessibility("id:y-min-3")?.label).toBe("设置最低电压");
  expect(app.accessibility("id:y-max-1")?.label).toBe("设置最高电压");
});

test("a merged lane takes a top and bottom voltage of its own, however it was merged", async () => {
  const app = await openScope();
  const count = (text: string) => app.texts().filter((t) => t === text).length;

  // Everything merged with the toolbar is one lane with one range of its own.
  await app.press("id:mode-merged");
  expect(app.accessibility("id:lane-label-1")?.label).toBe("CH0 + CH1 + CH2 + CH3 + CH4 + CH5 + CH6");
  await editRangeLabel(app, "y-max-1", "1V");
  // The host scrolls a focused editor into view; lanes that fit the viewport stay where they are.
  const top = app.layout("id:y-axis-labels")?.y;
  await editRangeLabel(app, "y-min-1", "-1V");
  expect(app.layout("id:y-axis-labels")?.y).toBe(top);
  expect(count("1.000 V")).toBe(1);
  expect(count("-1.000 V")).toBe(1);
  expect(count("957.990 mV")).toBe(0);
  expect(app.accessibility("id:y-max-1")?.label).toContain("手动设定");

  // Separated, every channel is back to its own fitted range.
  await app.press("id:mode-separate");
  expect(count("636.924 mV")).toBe(1);
  expect(count("1.000 V")).toBe(0);

  // A selection merged from the legend works the same; its range waits for that lane to come back.
  await app.press("id:channel-merge");
  await app.press("id:channel-toggle-2");
  await app.press("id:channel-toggle-3");
  await app.press("id:merge-apply");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH2 + CH3");
  await editRangeLabel(app, "y-min-3", "-2V");
  expect(count("-2.000 V")).toBe(1);
  await app.rightClick("id:channel-toggle-3");
  await app.chooseMenuItem("取消合并");
  expect(count("-2.000 V")).toBe(0);
  await app.rightClick("id:channel-toggle-3");
  await app.chooseMenuItem("与 CH2 合并");
  expect(app.accessibility("id:lane-label-3")?.label).toBe("CH2 + CH3");
  expect(count("-2.000 V")).toBe(1);
});

test("lane labels and readouts pick their voltage unit from the size of the range", async () => {
  // Sub-volt lanes read in millivolts, the default: the live readouts and the top and bottom labels alike.
  const millivolts = await openScope();
  expect(readouts(millivolts).length).toBe(21);
  expect(millivolts.texts()).toContain("-509.078 mV");
  expect(millivolts.texts()).toContain("636.924 mV");
  expect(millivolts.texts().some((text) => / V$/.test(text) || / µV$/.test(text))).toBe(false);

  const volts = await openUploadedScope("square-units.csv", makeSquareCsv(400));
  expect(volts.texts()).toContain("4.000 V");
  expect(volts.texts()).toContain("0.000 V");
  // The flat channels have no span at all and fall back to millivolts.
  expect(volts.texts()).toContain("0.000 mV");

  const kilovolts = await openUploadedScope("kilovolts.csv", makeSquareCsv(400, 4000));
  expect(kilovolts.texts()).toContain("4.000 kV");

  const microvolts = await openUploadedScope("microvolts.csv", makeMicrovoltCsv(400));
  expect(microvolts.texts()).toContain("12.300 µV");
  expect(microvolts.texts()).toContain("-12.300 µV");
});

test("a bound typed past the other keeps the span; Escape cancels and non-numbers are ignored", async () => {
  const app = await openUploadedScope("square-range.csv", makeSquareCsv(400));
  const count = (text: string) => app.texts().filter((t) => t === text).length;
  // CH0 swings between exactly 0 V and 4.000 V, so its lane reads in volts.
  expect(count("4.000 V")).toBe(1);

  // A minimum above the maximum slides the window up instead of being rejected.
  await editRangeLabel(app, "y-min-1", "10");
  expect(count("10.000 V")).toBe(1);
  expect(count("14.000 V")).toBe(1);
  expect(count("4.000 V")).toBe(0);
  // A maximum below the minimum slides it back down the same way.
  await editRangeLabel(app, "y-max-1", "6");
  expect(count("6.000 V")).toBe(1);
  expect(count("2.000 V")).toBe(1);
  expect(count("14.000 V")).toBe(0);

  await app.press("id:y-max-1");
  await app.waitFor("id:y-max-1-input", { timeout: 20_000 });
  await app.clear("id:y-max-1-input");
  await app.type("id:y-max-1-input", "99");
  await app.keyboard.press("escape");
  expect(app.shows("id:y-max-1-input")).toBe(false);
  expect(count("99.000 V")).toBe(0);
  expect(count("6.000 V")).toBe(1);

  await editRangeLabel(app, "y-min-1", "abc");
  expect(app.shows("id:y-min-1-input")).toBe(false);
  expect(count("2.000 V")).toBe(1);

  // Opening the editor and confirming without typing leaves the range as it is.
  await app.press("id:y-max-1");
  expect(app.value("id:y-max-1-input")).toBe("6");
  await app.submit("id:y-max-1-input");
  expect(count("6.000 V")).toBe(1);
  await app.waitUntil(() => rangeStorage(app) !== undefined);
  expect(JSON.parse(rangeStorage(app) ?? "{}")).toEqual({ "0": { min: 2, max: 6 } });

  // Clicking elsewhere applies the typed value as well.
  await app.press("id:y-max-1");
  await app.waitFor("id:y-max-1-input", { timeout: 20_000 });
  await app.clear("id:y-max-1-input");
  await app.type("id:y-max-1-input", "8");
  await app.press("id:auto-range");
  expect(app.shows("id:y-max-1-input")).toBe(false);
  expect(count("8.000 V")).toBe(1);
  expect(count("2.000 V")).toBe(1);
});

test("waveform smoothing toggles from the toolbar and persists", async () => {
  const app = await openScope();
  expect(app.accessibility("id:smooth-toggle")?.selected).toBe(false);
  await app.press("id:smooth-toggle");
  expect(app.accessibility("id:smooth-toggle")?.selected).toBe(true);
  await app.waitUntil(() => app.storage()["wave-smooth"] === "1");
  expect(app.shows("id:scope-plot")).toBe(true);

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.accessibility("id:smooth-toggle")?.selected === true);
  await reopened.press("id:smooth-toggle");
  expect(reopened.accessibility("id:smooth-toggle")?.selected).toBe(false);
  await reopened.waitUntil(() => reopened.storage()["wave-smooth"] === "0");
});

test("box selection zooms into the selected time region", async () => {
  const app = await openScope();
  await app.press("id:box-zoom");
  expect(app.accessibility("id:box-zoom")?.selected).toBe(true);

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  const zoomed = viewRange(app);
  expect(zoomed).not.toBe("视图 0.000 µs – 10.000 µs");
  expect(zoomed.startsWith("视图 5.000 µs – ")).toBe(true);
  expect(app.accessibility("id:box-zoom")?.selected).toBe(false);

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  expect(viewRange(app)).not.toBe(zoomed);
});

test("mouse wheel zooms, dragging pans, and reset returns to the full view", async () => {
  const app = await openScope();
  expect(viewRange(app)).toBe("视图 0.000 µs – 10.000 µs");

  await app.wheel("id:scope-plot", { y: -60 });
  const zoomed = viewRange(app);
  expect(zoomed).not.toBe("视图 0.000 µs – 10.000 µs");

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  const panned = viewRange(app);
  expect(panned).not.toBe(zoomed);
  expect(panned).not.toBe("视图 0.000 µs – 10.000 µs");

  await app.press("id:mode-merged");
  expect(viewRange(app)).toBe(panned);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-2")).toBe(false);

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.000 µs – 10.000 µs");
});

const addX = "添加 X 辅助线（时间）";
const addY = "添加 Y 辅助线（电压）";
const guideList = "辅助线与量测…";

test("guides replace old menus, snap to samples and survive zoom, reset and reopen", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await app.rightClick("id:scope-plot");
  const labels = (app.menu() ?? []).map(entry => entry.label);
  expect(labels).toContain(addX);
  expect(labels).toContain(addY);
  expect(labels).not.toContain("添加 X 光标线（时间）");
  expect(labels).not.toContain("文字标注（点击位置）…");
  await app.chooseMenuItem(addX);
  expect(plotLabel(app)).toMatch(/X1 5(\.0\d*)? µs/);
  await app.drag("id:scope-plot", { x: -130, y: 0 });
  await app.waitUntil(() => plotLabel(app).includes("X1 3."));
  await addLine(app, addX);
  await app.drag("id:scope-plot", { x: -65, y: 0 });
  await addLine(app, addX);
  expect(plotLabel(app)).not.toContain("Δt");
  await addLine(app, guideList);
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-3");
  await app.waitUntil(() => plotLabel(app).includes("X3 − X1   Δt "));
  await app.press("id:dimension-reverse-4");
  expect(plotLabel(app)).toContain("X1 − X3   Δt -");
  await app.press("id:guide-edit-1");
  await app.clear("id:guide-name");
  await app.type("id:guide-name", "起点");
  await app.press("id:guide-save");
  expect(plotLabel(app)).toContain("起点 − X3   Δt -");
  await app.press("id:guide-close");
  expect(app.shows("id:guide-panel")).toBe(false);
  await app.wheel("id:scope-plot", { y: -60 });
  const reading = plotLabel(app).split("Δt ")[1];
  await app.press("id:view-reset");
  expect(plotLabel(app)).toContain("Δt " + reading);
  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => plotLabel(reopened).includes("起点 − X3   Δt -"));
  await addLine(reopened, guideList);
  await reopened.press("id:dimension-auto-4");
  expect(plotLabel(reopened)).toContain("X3 − 起点   Δt ");
  await reopened.press("id:guide-delete-1");
  expect(plotLabel(reopened)).not.toContain("Δt");
  expect(plotLabel(reopened)).toContain("X3 ");
  await reopened.press("id:guide-close");
  await addLine(reopened, "清除全部辅助线与量测");
  expect(plotLabel(reopened)).not.toContain("X3 ");
});

test("guides snap X to interpolated crossings and support editable Y voltages", async () => {
  const app = await openUploadedScope("snap.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await addLine(app, addY);
  await addLine(app, "编辑 Y1…");
  await app.clear("id:guide-name");
  await app.type("id:guide-name", "阈值");
  await app.clear("id:guide-voltage");
  await app.type("id:guide-voltage", "bad");
  await app.press("id:guide-save");
  expect(app.shows("id:guide-error")).toBe(true);
  await app.clear("id:guide-voltage");
  await app.type("id:guide-voltage", "1000 mV");
  await app.press("id:guide-save");
  expect(plotLabel(app)).toContain("阈值 1.000 V");
  await app.press("id:guide-close");
  await addLine(app, addX);
  await app.waitUntil(() => plotLabel(app).includes("X1 199.250 µs"));
  const dx = (app.layout("id:scope-plot")?.width ?? 0) * 50 / 399;
  await app.drag("id:scope-plot", { x: dx, y: 0 });
  await app.waitUntil(() => plotLabel(app).includes("X1 249.750 µs"));
  await addLine(app, addY);
  await addLine(app, "添加量测线…");
  await app.press("id:pair-with-1");
  expect(plotLabel(app)).toContain("Y2 − 阈值   ΔV 1.000 V");
  await app.press("id:dimension-reverse-4");
  expect(plotLabel(app)).toContain("阈值 − Y2   ΔV -1.000 V");
  await app.press("id:guide-close");
  await app.drag("id:scope-plot", { x: 0, y: 55 });
  expect(plotLabel(app)).not.toContain("Y2 2.000 V");
  await addLine(app, guideList);
  await app.press("id:dimension-delete-4");
  expect(plotLabel(app)).not.toContain("ΔV");
  expect(plotLabel(app)).toContain("阈值 1.000 V");
});

test("guides pair nonadjacent Y lines, coexist and keep signed order across crossings", async () => {
  const app = await openUploadedScope("pairs.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  for (const volts of [1, 2, 3]) {
    await addLine(app, addY);
    await addLine(app, guideList);
    await app.press(`id:guide-edit-${volts}`);
    await app.clear("id:guide-voltage");
    await app.type("id:guide-voltage", String(volts));
    await app.press("id:guide-save");
    await app.press("id:guide-close");
  }
  await addLine(app, guideList);
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-3");
  await app.press("id:guide-pair-2");
  await app.press("id:pair-with-3");
  expect(plotLabel(app)).toContain("Y3 − Y1   ΔV 2.000 V");
  expect(plotLabel(app)).toContain("Y3 − Y2   ΔV 1.000 V");
  await app.press("id:dimension-reverse-4");
  expect(plotLabel(app)).toContain("Y1 − Y3   ΔV -2.000 V");
  await app.press("id:guide-edit-3");
  await app.clear("id:guide-voltage");
  await app.type("id:guide-voltage", "500mV");
  await app.press("id:guide-save");
  expect(plotLabel(app)).toContain("Y1 − Y3   ΔV 500.000 mV");
  expect(plotLabel(app)).toContain("Y2 − Y3   ΔV 1.500 V");
  await app.press("id:guide-delete-2");
  expect(plotLabel(app)).not.toContain("Y2");
  expect(plotLabel(app)).toContain("Y1 − Y3   ΔV 500.000 mV");
});

test("guides keep arrow anchors and fixed subtraction order after dragging and zooming", async () => {
  const app = await openUploadedScope("arrow.csv", makeSquareCsv(401));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await app.drag("id:scope-plot", { x: -100, y: 0 });
  await addLine(app, addX);
  await addLine(app, "添加量测线…");
  await app.press("id:pair-with-1");
  await app.press("id:guide-close");
  await app.drag("id:scope-plot", { x: 100, y: 0 });
  await addLine(app, "固定为 X2 − X1");
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const arrow = () => JSON.parse(app.storage()[key]).dimensions[0];
  await app.waitUntil(() => arrow().auto === false);
  const y = arrow().anchor.value;
  const before = plotLabel(app).split("Δt ")[1];
  await app.drag("id:scope-plot", { x: 0, y: 70 });
  await app.waitUntil(() => arrow().anchor.value < y);
  const moved = arrow().anchor.value;
  await app.wheel("id:scope-plot", { y: -60 });
  expect(arrow().anchor.value).toBe(moved);
  expect(plotLabel(app)).toContain("Δt " + before);
  const bounds = app.layout("id:scope-plot")!;
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:scope-plot", position: { x: bounds.width / 2, y: bounds.height / 2 + 70 } },
    { type: "move", position: { x: bounds.width / 2, y: bounds.height / 2 } },
    { type: "up" },
  ] }]);
  await addLine(app, "改为 X1 − X2");
  expect(plotLabel(app)).toContain("X1 − X2   Δt -");
  await addLine(app, "恢复自动顺序");
  expect(plotLabel(app)).toContain("X2 − X1   Δt " + before);
});

const UNIT_TO_US: Record<string, number> = { ps: 1e-6, ns: 1e-3, "µs": 1, ms: 1e3, s: 1e6 };
const viewBoundsUs = (app: App): [number, number] => {
  const m = plotLabel(app).match(/视图 ([\d.]+) ([^ –；]+) – ([\d.]+) ([^ –；]+)/);
  if (!m) return [NaN, NaN];
  const scale = (unit: string) => UNIT_TO_US[unit] ?? 1;
  return [Number(m[1]) * scale(m[2]), Number(m[3]) * scale(m[4])];
};
const guideTimeUs = (app: App, label: string): number => {
  const at = plotLabel(app).indexOf(`${label} `);
  if (at < 0) return NaN;
  const m = plotLabel(app).slice(at + label.length).match(/^ ([\d.]+) ([^ –；]+)/);
  return m ? Number(m[1]) * (UNIT_TO_US[m[2]] ?? 1) : NaN;
};

test("guide names jump the view and measurements zoom to fit both guides", async () => {
  const app = await openUploadedScope("jump.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await app.drag("id:scope-plot", { x: -130, y: 0 });
  await addLine(app, addX);
  await addLine(app, addY);
  await addLine(app, guideList);
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-2");

  // A name click opens the trigger-jump window (10% of the capture) centered
  // on the line, wherever the view was before.
  await app.press("id:guide-jump-2");
  const [a, b] = viewBoundsUs(app);
  expect(b - a).toBeGreaterThan(38);
  expect(b - a).toBeLessThan(42);
  const x2 = guideTimeUs(app, "X2");
  expect(x2).toBeGreaterThanOrEqual(a);
  expect(x2).toBeLessThanOrEqual(b);

  // A measurement click frames both of its guides with context.
  await app.press("id:dimension-jump-4");
  const [c, d] = viewBoundsUs(app);
  const x1 = guideTimeUs(app, "X1");
  expect(c).toBeLessThanOrEqual(x1);
  expect(d).toBeGreaterThanOrEqual(x2);

  // A Y guide has no time position: its click highlights without navigating.
  const before = viewBoundsUs(app);
  await app.press("id:guide-jump-3");
  expect(viewBoundsUs(app)).toEqual(before);
  expect(plotLabel(app)).toContain("X1");
  expect(plotLabel(app)).toContain("X2");
});

test("guide and measurement colors are editable and persist", async () => {
  const app = await openUploadedScope("colored.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await app.drag("id:scope-plot", { x: -130, y: 0 });
  await addLine(app, addX);
  await addLine(app, guideList);
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-2");
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const state = () => JSON.parse(app.storage()[key]);

  // A guide swatch applies immediately and persists to storage.
  await app.press("id:guide-edit-1");
  await app.press("id:guide-color-2");
  await app.waitUntil(() => state().lines[0].color === 2);
  await app.press("id:guide-save");

  // The measurement color dot opens its own editor; picking then Auto resets.
  await app.press("id:dimension-color-3");
  await app.press("id:dimension-color-5");
  await app.waitUntil(() => state().dimensions[0].color === 5);
  await app.press("id:dimension-color-auto");
  await app.waitUntil(() => state().dimensions[0].color === undefined);
  await app.press("id:dimension-color-done");

  // Back to auto on the guide too.
  await app.press("id:guide-edit-1");
  await app.press("id:guide-color-auto");
  await app.waitUntil(() => state().lines[0].color === undefined);
});

test("guides park where dropped and snap to real samples only when near", async () => {
  const app = await openUploadedScope("irregular.csv", "0,0,1\n0.000001,4,0\n0.000004,0,1\n0.00001,4,0\n");
  await addLine(app, addX);
  // Dropped mid-view with no crossing or sample in reach: free position.
  await app.waitUntil(() => plotLabel(app).includes("X1 5.000 µs"));
  // Dragging near the 4 µs sample pulls it in: the snapped time is the true
  // sample stamp, not a uniform-grid guess.
  const width = app.layout("id:scope-plot")?.width ?? 0;
  await app.drag("id:scope-plot", { x: -(width * 0.9) / 10, y: 0 });
  await app.waitUntil(() => plotLabel(app).includes("X1 4.000 µs"));
});

test("pairing finishes on the plot: click a target guide or empty space", async () => {
  const app = await openUploadedScope("pairclick.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const state = () => JSON.parse(app.storage()[key]);

  // Right-click the X1 line and choose the measure action; pairing is pending.
  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("添加量测线…");
  await app.waitUntil(() => app.shows("id:guide-panel"), { timeout: 5_000 });

  // Clicking empty space creates the second guide and the measurement.
  const bounds = app.layout("id:scope-plot")!;
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:scope-plot", position: { x: bounds.width * 0.3, y: bounds.height * 0.5 } },
    { type: "up" },
  ] }]);
  await app.waitUntil(() => state().lines.length === 2 && state().dimensions.length === 1, { timeout: 5_000 });

  // Clicking an existing guide (X2 at 30% width) finishes pairing on target.
  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("添加量测线…");
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:scope-plot", position: { x: bounds.width * 0.3, y: bounds.height * 0.5 } },
    { type: "up" },
  ] }]);
  await app.waitUntil(() => state().dimensions.length === 2, { timeout: 5_000 });

  // Right-click while pending cancels the pairing without creating anything.
  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("添加量测线…");
  await app.rightClick("id:scope-plot");
  await app.waitUntil(() => !app.shows("id:guide-panel"), { timeout: 5_000 }).catch(() => {});
  expect(state().lines.length).toBe(2);
  expect(state().dimensions.length).toBe(2);
});

test("hovering shows only the channel under the pointer with interpolated voltage", async () => {
  const app = await openScope();

  // Show one channel, whose waveform at the middle time stays away from the plot center.
  await onlyChannel(app, 0);
  await app.hover("id:scope-plot");
  expect(plotLabel(app)).not.toContain("t = ");

  // Then drag vertically (no horizontal pan) onto its trace at the middle time.
  const layout = app.layout("id:scope-plot");
  expect(layout).not.toBeNull();
  const height = layout ? layout.height : 0;
  expect(height).toBeGreaterThan(0);
  const readout = readouts(app)[0];
  const value = toVolts(readout);
  const min = -0.6264;
  const max = 0.6369;
  const rawSpan = max - min;
  const y0 = min - rawSpan * 0.08;
  const y1 = max + rawSpan * 0.08;
  const padY = Math.min(7, height * 0.08);
  const waveY = padY + ((y1 - value) / (y1 - y0)) * (height - padY * 2);
  await app.drag("id:scope-plot", { x: 0, y: waveY - height / 2 });

  const label = plotLabel(app);
  expect(label).toContain("t = ");
  expect(label).toContain("µs");
  expect(label).toContain("CH0");
  // The hovered voltage reads in its lane's unit.
  expect(label).toMatch(/CH0 -?[\d.]+ mV，t = /);
  expect(label).not.toContain("CH1");

  // Wheel-zoom far enough that the axis unit switches to ns, then ps.
  for (let i = 0; i < 12; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ns");
  for (let i = 0; i < 28; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ps");

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.000 µs – 10.000 µs");
});

test("channel colors follow Tektronix order and adapt between light and dark themes", async () => {
  const app = await openScope();
  const light0 = app.viewStyle("id:channel-toggle-0")?.borderColors?.[0] ?? "";
  const light1 = app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "";
  const light2 = app.viewStyle("id:channel-toggle-2")?.borderColors?.[0] ?? "";
  expect(light0).toContain("b98200");
  expect(light1).toContain("0891b2");
  expect(light2).toContain("dc2626");

  await app.press("id:theme-dark");
  await app.waitUntil(() =>
    (app.viewStyle("id:channel-toggle-0")?.borderColors?.[0] ?? "").includes("f6c90e"),
  );
  expect(app.viewStyle("id:channel-toggle-0")?.borderColors?.[0] ?? "").toContain("f6c90e");
  expect(app.viewStyle("id:channel-toggle-1")?.borderColors?.[0] ?? "").toContain("22d3ee");
  expect(app.viewStyle("id:channel-toggle-2")?.borderColors?.[0] ?? "").toContain("ff5a65");
  expect(app.viewStyle("id:channel-toggle-3")?.borderColors?.[0] ?? "").toContain("32d583");
  expect(app.viewStyle("id:channel-toggle-4")?.borderColors?.[0] ?? "").toContain("ff9f43");
  expect(app.viewStyle("id:channel-toggle-5")?.borderColors?.[0] ?? "").toContain("5b9dff");
  expect(app.viewStyle("id:channel-toggle-6")?.borderColors?.[0] ?? "").toContain("e879f9");
});

test("language defaults to English, switches between Chinese and English, and persists the last choice", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: TEST_WAVEFORM_DIR },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("Oscilloscope Waveforms"));
  expect(app.texts()).toContain("Upload waveforms");
  expect(app.texts()).not.toContain("示波器波形");
  expect(app.shows("id:language-toggle")).toBe(true);

  await app.waitFor("id:wave-file-act.csv", { timeout: 20_000 });
  await app.press("id:wave-file-act.csv");
  await app.waitFor("id:scope-chart", { timeout: 20_000 });
  expect(app.texts()).toContain("Oscilloscope Waveform");
  expect(app.texts()).toContain("Signal 0");
  expect(plotLabel(app)).toContain("Split waveform view");

  await app.rightClick("id:scope-plot");
  const menu = (app.menu() ?? []).map((entry) => entry.label);
  expect(menu).toContain("Add X guide (time)");
  expect(menu).toContain("Add Y guide (voltage)");
  expect(menu).toContain("Guides and measurements…");
  await app.chooseMenuItem("Add X guide (time)");
  expect(plotLabel(app)).toContain("X1 ");

  await app.press("id:language-zh");
  expect(app.texts()).toContain("示波器波形");
  await app.waitUntil(() => plotLabel(app).includes("分轨波形图"));
  expect(app.texts()).toContain("信号 0");
  await app.waitUntil(() => app.storage()["app-language"] === "zh-CN");

  const restoredZh = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "en-US",
    storage: app.storage(),
  });
  await restoredZh.waitFor("id:home-screen", { timeout: 20_000 });
  await restoredZh.waitUntil(() => restoredZh.texts().includes("示波器波形"));
  expect(restoredZh.texts()).toContain("上传波形");
  expect(restoredZh.texts()).not.toContain("Oscilloscope Waveforms");

  await restoredZh.press("id:language-en");
  await restoredZh.waitUntil(() => restoredZh.storage()["app-language"] === "en");
  const restoredEn = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: restoredZh.storage(),
  });
  await restoredEn.waitFor("id:home-screen", { timeout: 20_000 });
  await restoredEn.waitUntil(() => restoredEn.texts().includes("Oscilloscope Waveforms"));
  expect(restoredEn.texts()).toContain("Upload waveforms");
});

test("offline auto measurements show extended h6022-style metrics", async () => {
  const app = await openUploadedScope("sine-measure.csv", makeSineCsv(4096));
  await app.press("id:stats-toggle");
  await app.waitFor("id:auto-measure-panel", { timeout: 20_000 });
  await app.waitUntil(
    () => {
      const texts = app.texts();
      return texts.some((text) => text.includes("AC RMS")) && texts.some((text) => text.includes("Rise "));
    },
    { timeout: 20_000 },
  );
  const texts = app.texts();
  expect(
    texts.some((text) => text.includes("Vpp 2.000") && text.includes("Vmax 1.000") && text.includes("Vmin -1.000")),
  ).toBe(true);
  expect(texts.some((text) => text.includes("RMS 0.707") && text.includes("AC RMS 0.707"))).toBe(true);
  expect(texts.some((text) => text.includes("Freq 10.000 kHz") && text.includes("Duty 50.010%"))).toBe(true);
  expect(texts.some((text) => /Period \d+\.\d+ µs · Rise \d+\.\d+ µs · Fall \d+\.\d+ µs/.test(text))).toBe(true);
  expect(texts.some((text) => text.includes("Pulse+ ") && text.includes("Pulse− "))).toBe(true);
  expect(texts.some((text) => text.includes("Top ") && text.includes("Base ") && text.includes("Vamp "))).toBe(true);
  expect(texts.some((text) => text.includes("Overshoot ") && text.includes("Preshoot "))).toBe(true);
  expect(texts.some((text) => text.includes("Edges ↑") && text.includes("↓"))).toBe(true);
});

test("offline FFT spectrum panel shows peaks, THD, window and channel switches", async () => {
  const app = await openUploadedScope("sine-spectrum.csv", makeSineCsv(4096));
  await app.press("id:spectrum-toggle");
  await app.waitFor("id:spectrum-panel", { timeout: 20_000 });
  expect(app.shows("id:spectrum-canvas")).toBe(true);
  const waitReady = () =>
    app.waitUntil(
      () => {
        const summary = app.texts().find((text) => text.includes("峰值")) ?? "";
        return summary.includes("Vpk") && summary.includes("THD") && !summary.includes("正在计算");
      },
      { timeout: 20_000 },
    );
  await waitReady();
  let summary = app.texts().find((text) => text.includes("峰值")) ?? "";
  const frequency = Number(/峰值 ([\d.]+) kHz/.exec(summary)?.[1]);
  expect(frequency).toBeGreaterThan(9.9);
  expect(frequency).toBeLessThan(10.1);
  const ampMatch = /峰值 [\d.]+ kHz · ([\d.]+) (m|µ|k|)Vpk/.exec(summary);
  const ampScale: Record<string, number> = { m: 1e-3, µ: 1e-6, k: 1e3, "": 1 };
  const amplitude = Number(ampMatch?.[1] ?? NaN) * (ampScale[ampMatch?.[2] ?? ""] ?? NaN);
  expect(amplitude).toBeGreaterThan(0.9);
  expect(amplitude).toBeLessThan(1.1);
  expect(summary).toMatch(/THD [\d.]+%/);
  const peaks = app.texts().find((text) => text.includes("候选峰")) ?? "";
  expect(peaks).toContain("kHz");

  expect(app.accessibility("id:spectrum-scale-db")?.selected).toBe(true);
  await app.press("id:spectrum-scale-vpk");
  expect(app.accessibility("id:spectrum-scale-vpk")?.selected).toBe(true);
  await app.press("id:spectrum-scale-psd");
  expect(app.accessibility("id:spectrum-scale-psd")?.selected).toBe(true);
  await app.press("id:spectrum-scale-db");

  await app.type("id:spectrum-band-lo", "9000");
  await app.type("id:spectrum-band-hi", "11000");
  await app.waitUntil(() => {
    const band = app.texts().find((text) => text.includes("Vrms")) ?? "";
    const match = /([\d.]+) (m|µ|k|)Vrms/.exec(band);
    const scale: Record<string, number> = { m: 1e-3, µ: 1e-6, k: 1e3, "": 1 };
    const value = Number(match?.[1] ?? NaN) * (scale[match?.[2] ?? ""] ?? NaN);
    return value > 0.6 && value < 0.8;
  }, { timeout: 10_000 });

  expect(app.accessibility("id:spectrum-window-1")?.selected).toBe(true);
  await app.press("id:spectrum-window-3");
  expect(app.accessibility("id:spectrum-window-3")?.selected).toBe(true);
  await waitReady();
  summary = app.texts().find((text) => text.includes("峰值")) ?? "";
  expect(summary).toContain("Vpk");

  expect(app.accessibility("id:spectrum-channel-0")?.selected).toBe(true);
  await app.press("id:spectrum-channel-2");
  expect(app.accessibility("id:spectrum-channel-2")?.selected).toBe(true);
  await waitReady();

  await app.press("id:stats-toggle");
  expect(app.shows("id:spectrum-panel")).toBe(false);
  expect(app.shows("id:auto-measure-panel")).toBe(true);
});

test("measurement and spectrum panels drag, resize, and pop out into new windows", async () => {
  const app = await openScope();
  await app.press("id:stats-toggle");
  await app.waitFor("id:auto-measure-panel", { timeout: 20_000 });
  const autoInitial = app.layout("id:auto-measure-panel");
  expect(autoInitial).not.toBeNull();
  if (!autoInitial) throw new Error("auto measure panel layout missing");

  await app.drag("id:auto-measure-panel-drag", { x: -100, y: 50 });
  const autoMoved = app.layout("id:auto-measure-panel");
  expect(autoMoved).not.toBeNull();
  if (!autoMoved) throw new Error("moved auto measure panel layout missing");
  expect(autoMoved.x).toBeLessThan(autoInitial.x - 60);
  expect(autoMoved.y).toBeGreaterThan(autoInitial.y + 25);

  await app.drag("id:auto-measure-panel-resize", { x: 70, y: 50 });
  const autoResized = app.layout("id:auto-measure-panel");
  expect(autoResized).not.toBeNull();
  if (!autoResized) throw new Error("resized auto measure panel layout missing");
  expect(autoResized.width).toBeGreaterThan(autoMoved.width + 40);
  expect(autoResized.height).toBeGreaterThan(autoMoved.height + 20);

  await app.press("id:auto-measure-panel-popout");
  await app.waitUntil(() => app.windowIds().includes("auto-measure-popout"), { timeout: 10_000 });
  const autoPopout = app.window("auto-measure-popout");
  expect(autoPopout.state()).not.toBeNull();
  expect(app.shows("id:auto-measure-panel")).toBe(false);
  expect(app.accessibility("id:stats-toggle")?.selected).toBe(false);
  await autoPopout.pressClose();
  await app.waitUntil(() => !app.windowIds().includes("auto-measure-popout"), { timeout: 10_000 });

  await app.press("id:spectrum-toggle");
  await app.waitFor("id:spectrum-panel", { timeout: 20_000 });
  const spectrumInitial = app.layout("id:spectrum-panel");
  const canvasInitial = app.layout("id:spectrum-canvas");
  expect(spectrumInitial).not.toBeNull();
  expect(canvasInitial).not.toBeNull();
  if (!spectrumInitial || !canvasInitial) throw new Error("spectrum panel layout missing");

  await app.drag("id:spectrum-panel-drag", { x: -90, y: 40 });
  await app.drag("id:spectrum-panel-resize", { x: 70, y: 50 });
  const spectrumResized = app.layout("id:spectrum-panel");
  const canvasResized = app.layout("id:spectrum-canvas");
  expect(spectrumResized).not.toBeNull();
  expect(canvasResized).not.toBeNull();
  if (!spectrumResized || !canvasResized) throw new Error("resized spectrum panel layout missing");
  expect(spectrumResized.x).toBeLessThan(spectrumInitial.x - 50);
  expect(spectrumResized.width).toBeGreaterThan(spectrumInitial.width + 40);
  expect(canvasResized.width).toBeGreaterThan(canvasInitial.width + 30);

  await app.press("id:spectrum-panel-popout");
  await app.waitUntil(() => app.windowIds().includes("spectrum-popout"), { timeout: 10_000 });
  expect(app.window("spectrum-popout").state()).not.toBeNull();
  expect(app.shows("id:spectrum-panel")).toBe(false);
  expect(app.accessibility("id:spectrum-toggle")?.selected).toBe(false);

  await app.window("spectrum-popout").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("spectrum-popout"), { timeout: 10_000 });
  await app.press("id:spectrum-toggle");
  await app.waitFor("id:spectrum-panel", { timeout: 20_000 });
  expect(app.accessibility("id:spectrum-toggle")?.selected).toBe(true);
});

test("offline trigger search supports level and transition conditions", async () => {
  const app = await openUploadedScope("trigger-level.csv", makeTriggerCsv(4096));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-panel", { timeout: 20_000 });
  await app.waitFor("id:trigger-event-0", { timeout: 20_000 });
  expect(app.texts().some((text) => text.includes("个触发点"))).toBe(true);
  expect(app.accessibility("id:trigger-op1-0-0")?.selected).toBe(true);

  await app.clear("id:trigger-value1-0");
  expect(app.value("id:trigger-value1-0")).toBe("");
  await app.waitFor("id:trigger-invalid", { timeout: 10_000 });
  await app.type("id:trigger-value1-0", "0.5");
  expect(app.value("id:trigger-value1-0")).toBe("0.5");
  await app.waitFor("id:trigger-event-0", { timeout: 20_000 });

  const before = viewRange(app);
  await app.press("id:trigger-event-0");
  await app.waitUntil(() => viewRange(app) !== before, { timeout: 10_000 });

  await app.press("id:trigger-channel-0-1");
  await app.press("id:trigger-mode-transition-0");
  expect(app.value("id:trigger-value1-0")).toBe("0.5");
  await app.press("id:trigger-op1-0-1");
  await app.clear("id:trigger-value1-0");
  await app.type("id:trigger-value1-0", "0.5");
  expect(app.value("id:trigger-value1-0")).toBe("0.5");
  await app.press("id:trigger-op2-0-0");
  await app.clear("id:trigger-value2-0");
  await app.type("id:trigger-value2-0", "0.5");
  expect(app.value("id:trigger-value2-0")).toBe("0.5");
  expect(app.accessibility("id:trigger-channel-0-1")?.selected).toBe(true);
  expect(app.accessibility("id:trigger-mode-transition-0")?.selected).toBe(true);
  expect(app.accessibility("id:trigger-op1-0-1")?.selected).toBe(true);
  expect(app.accessibility("id:trigger-op2-0-0")?.selected).toBe(true);
  expect(app.value("id:trigger-value1-0")).toBe("0.5");
  expect(app.value("id:trigger-value2-0")).toBe("0.5");
  await app.waitUntil(
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("99.500 µs"),
    { timeout: 20_000 },
  );
  await app.press("id:trigger-toggle");
  expect(app.shows("id:trigger-panel")).toBe(false);
});

test("offline trigger search combines conditions with AND/OR logic", async () => {
  const app = await openUploadedScope("trigger-multi.csv", makeTriggerCsv(4096));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-panel", { timeout: 20_000 });
  await app.press("id:trigger-channel-0-1");
  await app.clear("id:trigger-value1-0");
  await app.type("id:trigger-value1-0", "0.5");
  await app.waitFor("id:trigger-event-0", { timeout: 20_000 });

  await app.press("id:trigger-add");
  await app.waitFor("id:trigger-condition-1", { timeout: 10_000 });
  await app.press("id:trigger-channel-1-2");
  await app.clear("id:trigger-value1-1");
  await app.type("id:trigger-value1-1", "0.5");
  await app.waitUntil(
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("25.000 µs"),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:trigger-logic-0")?.selected).toBe(true);

  await app.press("id:trigger-logic-1");
  expect(app.accessibility("id:trigger-logic-1")?.selected).toBe(true);
  await app.waitUntil(
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("0.000 µs"),
    { timeout: 20_000 },
  );

  await app.press("id:trigger-remove-1");
  await app.waitUntil(() => !app.shows("id:trigger-condition-1"), { timeout: 10_000 });
});

test("offline trigger search scans the full capture, not only the visible view", async () => {
  const app = await openUploadedScope("trigger-global.csv", makeTriggerCsv(4096));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-panel", { timeout: 20_000 });
  await app.press("id:trigger-channel-0-1");
  await app.clear("id:trigger-value1-0");
  await app.type("id:trigger-value1-0", "0.5");
  await app.waitUntil(() => app.texts().some((text) => text.includes("41 个触发点")), {
    timeout: 20_000,
  });

  const before = viewRange(app);
  await app.press("id:trigger-event-0");
  await app.waitUntil(() => viewRange(app) !== before, { timeout: 10_000 });
  await app.wait(500);
  const summary = app.texts().find((text) => text.includes("个触发点")) ?? "";
  expect(summary).toContain("41 个触发点");
  expect(plotLabel(app)).toContain("触发点标记 0.000 µs");
  expect(viewRange(app)).toBe("视图 0.000 µs – 409.500 µs");
  expect(app.texts().some((t) => t.includes("离线数据"))).toBe(false);

  await app.press("id:trigger-event-4");
  await app.waitUntil(() => viewRange(app) !== "视图 0.000 µs – 409.500 µs", { timeout: 10_000 });
  expect(viewRange(app)).toBe("视图 194.750 µs – 604.250 µs");
  expect(plotLabel(app)).toContain("触发点标记 399.500 µs");
});

test("offline trigger search supports advanced pulse width mode", async () => {
  const app = await openUploadedScope("trigger-advanced.csv", makeTriggerCsv(4096));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-panel", { timeout: 20_000 });
  await app.press("id:trigger-channel-0-1");
  await app.press("id:trigger-mode-pulsewidth-0");
  await app.waitFor("id:trigger-value2-0", { timeout: 10_000 });
  expect(app.accessibility("id:trigger-mode-pulsewidth-0")?.selected).toBe(true);
  await app.clear("id:trigger-value1-0");
  await app.type("id:trigger-value1-0", "0.5");
  await app.clear("id:trigger-value2-0");
  await app.type("id:trigger-value2-0", "40");
  await app.waitUntil(
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("149.500 µs"),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:trigger-op1-0-0")?.selected).toBe(true);
  await app.clear("id:trigger-value2-0");
  await app.type("id:trigger-value2-0", "60");
  await app.waitFor("id:trigger-empty", { timeout: 20_000 });
  await app.clear("id:trigger-value2-0");
  await app.waitFor("id:trigger-invalid", { timeout: 10_000 });
});

test("offline histogram can switch between visible and global range", async () => {
  const app = await openUploadedScope("histogram-global.csv", makeHistogramGlobalCsv(4096));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-panel", { timeout: 20_000 });
  await app.press("id:trigger-channel-0-1");
  await app.waitFor("id:trigger-event-0", { timeout: 20_000 });
  const before = viewRange(app);
  await app.press("id:trigger-event-0");
  await app.waitUntil(() => viewRange(app) !== before, { timeout: 10_000 });

  await app.press("id:histogram-toggle");
  await app.waitFor("id:histogram-panel", { timeout: 20_000 });
  await app.waitFor("id:histogram-canvas", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("范围 0.000 – 0.000")), {
    timeout: 20_000,
  });
  await app.press("id:histogram-scope-global");
  expect(app.accessibility("id:histogram-scope-global")?.selected).toBe(true);
  await app.waitUntil(() => app.texts().some((text) => text.includes("范围 -1.000 – 1.000")), {
    timeout: 20_000,
  });
  await app.press("id:histogram-scope-visible");
  await app.waitUntil(() => app.texts().some((text) => text.includes("范围 0.000 – 0.000")), {
    timeout: 20_000,
  });
});

test("offline amplitude histogram plots the visible distribution", async () => {
  const app = await openUploadedScope("sine-histogram.csv", makeSineCsv(4096));
  await app.press("id:histogram-toggle");
  await app.waitFor("id:histogram-panel", { timeout: 20_000 });
  await app.waitFor("id:histogram-canvas", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("范围 -1.000 – 1.000")), {
    timeout: 20_000,
  });
  const canvas = app.layout("id:histogram-canvas");
  expect(canvas).not.toBeNull();
  expect((canvas?.width ?? 0) > 100).toBe(true);
  expect((canvas?.height ?? 0) > 80).toBe(true);
  expect(app.accessibility("id:histogram-channel-0")?.selected).toBe(true);

  await app.press("id:histogram-channel-2");
  expect(app.accessibility("id:histogram-channel-2")?.selected).toBe(true);
  await app.waitUntil(() => app.texts().some((text) => text.includes("范围 -1.000 – 1.000")), {
    timeout: 20_000,
  });
  await app.press("id:histogram-toggle");
  expect(app.shows("id:histogram-panel")).toBe(false);
});

test("offline math channel combines channels and drives measurements", async () => {
  const app = await openUploadedScope("sine-math.csv", makeSineCsv(4096));
  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  expect(app.texts().some((text) => text.includes("M = CH0 + CH1"))).toBe(true);
  expect(app.accessibility("id:math-op-0")?.selected).toBe(true);
  expect(app.accessibility("id:math-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:math-b-1")?.selected).toBe(true);
  expect(app.shows("id:channel-toggle-7")).toBe(false);

  await app.press("id:math-enable");
  expect(app.accessibility("id:math-enable")?.selected).toBe(true);
  await app.waitFor("id:channel-label-7", { timeout: 20_000 });
  expect(app.shows("id:channel-toggle-7")).toBe(true);

  await app.press("id:stats-toggle");
  await app.waitFor("id:auto-measure-panel", { timeout: 20_000 });
  await app.waitUntil(
    () => {
      const texts = app.texts();
      return (
        texts.some(
          (text) =>
            text.includes("Vpp 4.000") && text.includes("Vmax 2.000") && text.includes("Vmin -2.000"),
        ) &&
        texts.some((text) => text.includes("RMS 1.415")) &&
        texts.some((text) => text.includes("Freq 10.000 kHz"))
      );
    },
    { timeout: 20_000 },
  );

  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  await app.press("id:math-op-2");
  expect(app.accessibility("id:math-op-2")?.selected).toBe(true);
  await app.press("id:stats-toggle");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("Vpp 1.000") && text.includes("Vmin 0.000")),
    { timeout: 20_000 },
  );

  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  await app.press("id:math-op-4");
  expect(app.shows("id:math-b-1")).toBe(false);
  await app.press("id:math-enable");
  await app.waitUntil(() => !app.shows("id:channel-label-7"), { timeout: 10_000 });
  expect(app.shows("id:channel-toggle-7")).toBe(false);
});

test("offline multiple math channels and reference waveform drive measurements", async () => {
  const app = await openUploadedScope("math-multi.csv", makeMathMultiCsv(4096));
  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });

  await app.press("id:math-slot-1");
  expect(app.accessibility("id:math-slot-1")?.selected).toBe(true);
  expect(app.texts().some((text) => text.includes("M2 = CH0 + CH1"))).toBe(true);
  await app.press("id:math-enable");
  await app.waitFor("id:channel-label-8", { timeout: 20_000 });
  expect(app.shows("id:channel-toggle-8")).toBe(true);

  await app.press("id:math-ref-file-0");
  await app.waitFor("id:math-ref-channel-2", { timeout: 10_000 });
  await app.press("id:math-ref-channel-2");
  await app.waitFor("id:channel-label-9", { timeout: 20_000 });
  expect(app.shows("id:channel-toggle-9")).toBe(true);
  expect(app.texts().some((text) => text.includes("CH2"))).toBe(true);

  await app.press("id:math-slot-0");
  await app.press("id:math-op-7");
  expect(app.accessibility("id:math-op-7")?.selected).toBe(true);
  expect(app.texts().some((text) => text.includes("M = CH0 − REF"))).toBe(true);
  await app.press("id:math-enable");
  await app.waitFor("id:channel-label-7", { timeout: 20_000 });

  await app.press("id:stats-toggle");
  await app.waitFor("id:auto-measure-panel", { timeout: 20_000 });
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("Vmax 1.500")) &&
      app.texts().some((text) => text.includes("Vmax 0.750")),
    { timeout: 20_000 },
  );

  await app.press("id:math-toggle");
  await app.waitFor("id:math-panel", { timeout: 20_000 });
  await app.press("id:math-ref-clear");
  await app.waitUntil(() => !app.shows("id:channel-label-9"), { timeout: 10_000 });
  expect(app.shows("id:channel-toggle-9")).toBe(false);
});

test("preamble metadata and units are imported from scope text exports", async () => {
  const app = await openUploadedScope("scope-export.txt", makePreambleCsv(2048));
  await app.press("id:stats-toggle");
  await app.waitFor("id:auto-measure-panel", { timeout: 20_000 });
  await app.waitUntil(
    () =>
      app.texts().some(
        (text) => text.includes("Vpp 2.000") && text.includes("Vmax 1.000") && text.includes("Vmin -1.000"),
      ) &&
      app.texts().some((text) => text.includes("Vpp 0.000") && text.includes("Vmax 2.000") && text.includes("Vmin 2.000")),
    { timeout: 20_000 },
  );
});

test("compare and report panel shows channel differences and exports JSON and CSV", async () => {
  const dir = `/tmp/nsh-wave-report-${Date.now()}-${uploadSeq++}`;
  const app = await openUploadedScopeAt(dir, "tone-report.csv", makeTwoChannelCsv(2000));
  await app.press("id:report-toggle");
  await app.waitFor("id:report-panel", { timeout: 20_000 });
  await app.waitUntil(() => app.shows("id:report-metric-Vpp") && !app.shows("id:report-loading"), {
    timeout: 20_000,
  });
  expect(app.texts().some((text) => text === "B − A")).toBe(true);
  expect(app.texts().some((text) => text.includes("1.877 V"))).toBe(true);
  expect(app.texts().some((text) => text.includes("-0.877 V (-46.710%)"))).toBe(true);

  await app.press("id:report-export-json");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("已导出到") && text.includes("metrics.json")),
    { timeout: 20_000 },
  );
  const jsonStatus = app.texts().find((text) => text.includes("metrics.json")) ?? "";
  expect(jsonStatus).toContain(`${dir}/exports/`);

  await app.press("id:report-export-csv");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("已导出到") && text.includes("metrics.csv")),
    { timeout: 20_000 },
  );
});

test("report panel switches channels from A/B selectors and swap button", async () => {
  const app = await openUploadedScope("report-switch.csv", makeTwoChannelCsv(2000));
  await app.press("id:report-toggle");
  await app.waitFor("id:report-panel", { timeout: 20_000 });
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("A · CH0")) &&
      app.texts().some((text) => text.includes("-0.877 V (-46.710%)")),
    { timeout: 20_000 },
  );
  expect(app.shows("id:report-swap")).toBe(true);
  expect(app.texts().some((text) => text.includes("A · CH0") && text.includes("B · CH1"))).toBe(true);
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-1")?.selected).toBe(true);

  // Choosing B's channel for A swaps the pair instead of doing nothing.
  await app.press("id:report-channel-a-1");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("A · CH1")) &&
      app.texts().some((text) => text.includes("B · CH0")) &&
      app.texts().some((text) => text.includes("+0.877 V")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-1")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(false);

  await app.press("id:report-swap");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("A · CH0")) &&
      app.texts().some((text) => text.includes("-0.877 V")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-1")?.selected).toBe(true);

  // Selecting B directly updates the B column and difference.
  await app.press("id:report-channel-b-2");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("B · CH2")) &&
      app.texts().some((text) => text.includes("-1.877 V (-100.000%)")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-2")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-1")?.selected).toBe(false);
});

test("library selection spans pages, respects search and supports ranges", async () => {
  const dir = `/tmp/nsh-wave-selection-${Date.now()}`;
  await mkdir(dir, { recursive: true });
  for (let i = 10; i < 22; i++) await writeFile(`${dir}/demo-${i}.csv`, "0,1\n1,2\n");
  const app = await openLibrary(dir);
  await app.waitFor("id:library-select-all");
  await app.press("id:library-sort-name");
  await app.press("id:wave-select-demo-10.csv");
  expect(app.accessibility("id:library-select-all")?.checked).toBe("mixed");
  await app.keyboard.down("shift");
  await app.press("id:wave-select-demo-12.csv");
  await app.keyboard.up("shift");
  expect(app.texts()).toContain("已选 3 / 12 项");
  await app.press("id:library-page-next");
  await app.press("id:library-select-page");
  expect(app.texts()).toContain("已选 5 / 12 项");
  await app.press("id:library-select-all");
  expect(app.texts()).toContain("已选 12 / 12 项");
  await app.press("id:library-page-prev");
  expect(app.accessibility("id:wave-select-demo-15.csv")?.checked).toBe("true");
  await app.press("id:library-select-all");
  expect(app.shows("id:selection-bar")).toBe(false);
  await app.keyboard.press("mod+a");
  expect(app.texts()).toContain("已选 12 / 12 项");
  await app.type("id:library-search-input", "demo-2");
  expect(app.shows("id:selection-bar")).toBe(false);
  await app.press("id:library-select-all");
  expect(app.texts()).toContain("已选 2 / 2 项");
  await app.press("id:selection-delete");
  await app.press("id:selection-delete-cancel");
  expect(app.texts()).toContain("已选 2 / 2 项");
  await app.press("id:selection-delete");
  await app.press("id:selection-delete-confirm");
  await app.waitUntil(() => app.texts().includes("已删除 2 个文件"));
  expect(await exists(`${dir}/demo-20.csv`)).toBe(false);
  expect(await exists(`${dir}/demo-21.csv`)).toBe(false);
  expect(await exists(`${dir}/demo-10.csv`)).toBe(true);
  await app.press("id:library-search-clear");
  expect(app.shows("id:library-pagination")).toBe(false);
});

test("library exports and moves only checked files", async () => {
  const dir = `/tmp/nsh-wave-checked-${Date.now()}`;
  const app = await openLibrary(dir);
  app.onPick(() => ["one.csv", "two.csv", "other.csv"].map((name) => ({
    name, type: "text/csv", data: encodeText(makeTwoChannelCsv(160)),
  })));
  await app.press("id:upload-wave");
  await app.waitFor("id:wave-file-other.csv", { timeout: 20_000 });
  await app.press("id:folder-new");
  await app.type("id:folder-name-input", "Target");
  await app.press("id:folder-editor-save");
  await app.waitFor("id:library-folder-Target");
  await app.press("id:wave-select-one.csv");
  expect(app.shows("id:batch-export")).toBe(false);
  await app.press("id:wave-select-two.csv");
  expect(app.shows("id:batch-export")).toBe(false);
  await app.press("id:selection-export");
  await app.waitUntil(() => app.texts().some((line) => line.includes("已打包 2 个文件")));
  const path = app.texts().find((line) => line.includes("已打包 2 个文件"))!.split("文件到 ")[1];
  const archive = new TextDecoder().decode(await readFile(path));
  expect(archive).toContain("one.csv");
  expect(archive).toContain("two.csv");
  expect(archive).not.toContain("other.csv");
  await app.press("id:selection-move");
  await app.press("id:library-move-dialog >> Target");
  await app.waitUntil(() => app.texts().includes("已移动 2 个文件"));
  expect(app.shows("id:selection-bar")).toBe(false);
  expect(app.shows("id:batch-export")).toBe(true);
  await app.press("id:library-folder-Target");
  expect(app.shows("id:wave-file-one.csv")).toBe(true);
  expect(app.shows("id:wave-file-two.csv")).toBe(true);
  expect(app.shows("id:wave-file-other.csv")).toBe(false);
  await app.press("id:library-select-all");
  await app.press("id:library-folder-all");
  expect(app.shows("id:selection-bar")).toBe(false);
});

test("library batch export summarizes metrics for every library file", async () => {
  const dir = `/tmp/nsh-wave-batch-${Date.now()}-${uploadSeq++}`;
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1080,
    height: 800,
    locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN" },
  });
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  app.onPick(() => [
    { name: "batch-a.csv", type: "text/csv", data: encodeText(makeTwoChannelCsv(2000)) },
    { name: "batch-b.csv", type: "text/csv", data: encodeText(makeMixedToneCsv(1024)) },
  ]);
  await app.press("id:upload-wave");
  await app.waitUntil(
    () => app.shows("id:wave-file-batch-a.csv") && app.shows("id:wave-file-batch-b.csv"),
    { timeout: 30_000 },
  );
  expect(app.shows("id:batch-export")).toBe(true);
  await app.press("id:batch-export");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("已批量导出 2 个文件")),
    { timeout: 30_000 },
  );
  const notice = app.texts().find((text) => text.includes("已批量导出 2 个文件")) ?? "";
  expect(notice).toContain(`${dir}/exports/`);
});

test("sop guide opens from the library and returns", async () => {
  const app = await openScope();
  await app.press("id:back-home");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
  await app.press("id:open-sop");
  await app.waitFor("id:sop-screen", { timeout: 20_000 });
  await app.press("id:sop-back");
  await app.waitFor("id:home-screen", { timeout: 20_000 });
});

const dragPlot = async (app: App, x: number, y: number, toX: number, toY: number) => {
  await app.touch([{ id: 1, actions: [
    { type: "down", target: "id:scope-plot", position: { x, y } },
    { type: "move", position: { x: toX, y: toY } },
    { type: "up" },
  ] }]);
};

const openSharedMeasurement = async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  for (const dx of [-130, 200, 0]) {
    await addLine(app, addX);
    if (dx) await app.drag("id:scope-plot", { x: dx, y: 0 });
  }
  await addLine(app, guideList);
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-3");
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-2");
  await app.press("id:guide-close");
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const saved = () => JSON.parse(app.storage()[key]);
  const { width, height } = app.layout("id:scope-plot")!;
  const mid = width / 2;
  const initial = viewRange(app);
  await app.press("id:pin-measurements");
  await dragPlot(app, mid + 75, height * 0.75, mid - 180, height * 0.08);
  await app.waitUntil(() => saved().frames?.length === 1);
  expect(viewRange(app)).toBe(initial);
  return { app, key, saved, mid, height };
};

test("pin measurements isolates shared endpoints, persists and releases independently", async () => {
  const { app, key, saved, mid, height } = await openSharedMeasurement();
  const pinned = saved();
  expect(pinned.lines.length).toBe(4);
  expect(pinned.dimensions[0].a).not.toBe(1);
  expect(pinned.dimensions[1].a).toBe(1);
  expect(plotLabel(app)).toContain("量测区 1");
  await app.drag("id:scope-plot", { x: 80, y: 0 });
  expect(saved().lines).toEqual(pinned.lines);
  await dragPlot(app, mid - 130, height * 0.9, mid - 80, height * 0.9);
  await app.waitUntil(() => saved().lines[0].value !== pinned.lines[0].value);
  expect(saved().lines[1].value).toBe(pinned.lines[1].value);
  await addLine(app, "隐藏量测");
  expect(plotLabel(app)).not.toContain("X3 − X1");
  expect(plotLabel(app)).toContain("X2 − X1");
  await addLine(app, guideList);
  await app.press("id:frame-visibility-6");
  await app.press("id:frame-rename-6");
  await app.clear("id:frame-name-6");
  await app.type("id:frame-name-6", "脉宽");
  await app.press("id:frame-save-6");
  await app.press("id:guide-close");
  const reopened = await openScope(app.storage());
  await onlyChannel(reopened, 0);
  await reopened.waitUntil(() => plotLabel(reopened).includes("脉宽"));
  await addLine(reopened, "解除固定");
  const released = JSON.parse(reopened.storage()[key]);
  expect(released.frames.length).toBe(0);
  expect(released.lines.length).toBe(4);
  expect(released.lines[0].value).toBe(saved().lines[0].value);
  expect(released.dimensions.length).toBe(2);
});

test("pin measurements selects free labels, ignores passing lines and supports cancel", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await addLine(app, addY);
  const { width, height } = app.layout("id:scope-plot")!;
  const mid = width / 2;
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const saved = () => JSON.parse(app.storage()[key]);
  await app.keyboard.press("f");
  await dragPlot(app, mid - 50, height * 0.3, mid + 50, height * 0.6);
  expect(saved().frames.length).toBe(0);
  await app.keyboard.press("escape");
  await app.press("id:pin-measurements");
  await dragPlot(app, 1, height * 0.2, mid + 50, height * 0.8);
  expect(saved().frames.length).toBe(1);
  expect(saved().lines[0].frame).toBe(undefined);
  expect(saved().lines[1].frame).toBe(3);
  await addLine(app, "编辑固定量测");
  const before = saved().lines[1].value;
  await app.drag("id:scope-plot", { x: 0, y: 55 });
  expect(saved().lines[1].value).not.toBe(before);
  await app.keyboard.press("escape");
  await addLine(app, "删除整组量测");
  expect(saved().frames.length).toBe(0);
  expect(saved().lines.length).toBe(1);
  expect(saved().lines[0].label).toBe("X1");
});

test("pin measurements excludes locked levels from snaps and constrains corner resizing", async () => {
  const app = await openUploadedScope("pin-level.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await addLine(app, addY);
  await addLine(app, "编辑 Y1…");
  await app.clear("id:guide-voltage");
  await app.type("id:guide-voltage", "1.000 V");
  await app.press("id:guide-save");
  await app.press("id:guide-close");
  await addLine(app, addY);
  await addLine(app, "添加量测线…");
  await app.press("id:pair-with-1");
  await app.press("id:guide-close");
  const { width, height } = app.layout("id:scope-plot")!;
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const saved = () => JSON.parse(app.storage()[key]);
  const right = width * 0.8;
  const bottom = height * 0.9;
  await app.keyboard.press("f");
  await dragPlot(app, width * 0.2, height * 0.3, right, bottom);
  expect(saved().frames.length).toBe(1);
  const pinned = saved();
  await addLine(app, "编辑固定量测");
  await dragPlot(app, right, bottom, width * 0.4, height * 0.4);
  const after = saved();
  expect(after.frames[0].end).toBeLessThan(pinned.frames[0].end);
  expect(after.frames[0].end).toBeGreaterThanOrEqual(199.49);
  expect(after.frames[0].bottom.value).toBeLessThanOrEqual(1.00001);
  expect(after.dimensions).toEqual(pinned.dimensions);
  expect(after.lines).toEqual(pinned.lines);
  await app.keyboard.press("escape");
  await addLine(app, addX);
  await app.waitUntil(() => [199, 200].includes(Math.round(saved().lines[2].value * 10) / 10));
  expect(saved().lines[2].crossing).toBe(undefined);
  await addLine(app, "清除未固定的辅助线与量测");
  expect(saved().lines).toEqual(pinned.lines);
  expect(saved().dimensions).toEqual(pinned.dimensions);
});

test("pin measurements rejoins unchanged copies and keeps overlapping groups independent", async () => {
  const { app, saved, mid, height } = await openSharedMeasurement();
  for (let i = 0; i < 2; i++) {
    await app.touch([{ id: 1, actions: [
      { type: "down", target: "id:scope-plot", position: { x: mid, y: height / 2 } },
      { type: "up" },
    ] }]);
  }
  await addLine(app, "完成编辑");
  await addLine(app, "解除固定");
  expect(saved().lines.length).toBe(3);
  expect(saved().dimensions[0].a).toBe(1);
  expect(saved().dimensions[1].a).toBe(1);
  await app.keyboard.press("f");
  await dragPlot(app, mid + 75, height * 0.75, mid - 180, height * 0.08);
  await app.keyboard.press("f");
  await dragPlot(app, mid - 180, height * 0.26, mid + 250, height * 0.88);
  expect(saved().frames.length).toBe(2);
  await app.wheel("id:scope-plot", { y: -60 });
  await app.press("id:view-reset");
  expect(saved().frames.length).toBe(2);
  await addLine(app, "删除整组量测");
  expect(saved().dimensions.length).toBe(1);
  expect(saved().frames.length).toBe(1);
  expect(plotLabel(app)).toContain("X3 − X1");
});

const annotations = (app: App) => {
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-markup:"));
  return key ? JSON.parse(app.storage()[key]) : [];
};

const tapPlot = (app: App, x: number, y: number) => app.touch([{ id: 1, actions: [
  { type: "down", target: "id:scope-plot", position: { x, y } }, { type: "up" },
] }]);

test("waveform annotations edit text, style, lock, hide, jump, undo and reopen", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, "在此添加文字…");
  await app.waitFor("id:note-input");
  await app.type("id:note-input", "电源上电");
  await app.press("id:note-editor-color-4");
  await app.press("id:note-size-18");
  await app.press("id:note-save");
  expect(plotLabel(app)).toContain("电源上电");
  expect(annotations(app)[0].size).toBe(18);
  expect(annotations(app)[0].color).toBe(4);
  await app.press("id:note-list");
  await app.press("id:note-lock-1");
  expect(annotations(app)[0].locked).toBe(true);
  await app.press("id:note-hide-1");
  expect(plotLabel(app)).not.toContain("电源上电");
  await app.press("id:note-jump-1");
  expect(plotLabel(app)).toContain("电源上电");
  const original = annotations(app);
  await app.drag("id:scope-plot", { x: 80, y: 30 });
  expect(annotations(app)).toEqual(original);
  await app.press("id:note-list");
  await app.press("id:note-lock-1");
  await app.press("id:note-edit-1");
  await app.clear("id:note-input");
  await app.type("id:note-input", "过冲");
  await app.press("id:note-save");
  expect(plotLabel(app)).toContain("过冲");
  await app.press("id:note-undo");
  expect(plotLabel(app)).toContain("电源上电");
  await app.press("id:note-redo");
  await app.press("id:note-exit");
  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => plotLabel(reopened).includes("过冲"));
  await addLine(reopened, "标注列表");
  await reopened.press("id:note-delete-1");
  expect(plotLabel(reopened)).not.toContain("过冲");
});

test("waveform annotations draw and resize shapes without changing guides", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, addX);
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const before = app.storage()[key];
  await app.keyboard.press("a");
  await app.waitFor("id:note-toolbar");
  const { width, height } = app.layout("id:scope-plot")!;
  const x = width / 2;
  const y = height / 2;
  await app.press("id:note-rect");
  await dragPlot(app, x, y, x + 150, y + 90);
  const box = annotations(app)[0];
  expect(box.kind).toBe("rect");
  await dragPlot(app, x + 150, y + 90, x + 200, y + 150);
  expect(annotations(app)[0].points[1].time).toBeGreaterThan(box.points[1].time);
  expect(annotations(app)[0].points[0]).toEqual(box.points[0]);
  for (const kind of ["arrow", "ellipse", "line", "pen"]) {
    await app.press("id:note-" + kind);
    await dragPlot(app, x - 170, y - 120, x, y);
  }
  expect(annotations(app).map((a: {kind: string}) => a.kind)).toEqual(["rect", "arrow", "ellipse", "line", "pen"]);
  await app.press("id:note-select");
  await app.press("id:note-list");
  await app.press("id:note-edit-2");
  await app.type("id:note-input", "上升沿");
  await app.press("id:note-weight-4");
  await app.press("id:note-save");
  expect(annotations(app)[1].weight).toBe(4);
  expect(plotLabel(app)).toContain("上升沿");
  await app.press("id:note-text");
  await tapPlot(app, 110, 70);
  await app.type("id:note-input", "取消");
  await app.keyboard.press("escape");
  expect(annotations(app).length).toBe(5);
  expect(app.storage()[key]).toBe(before);
  const saved = annotations(app);
  await app.press("id:pin-measurements");
  expect(app.shows("id:note-toolbar")).toBe(false);
  await app.keyboard.press("escape");
  await app.wheel("id:scope-plot", { y: -60 });
  await app.press("id:view-reset");
  expect(annotations(app)).toEqual(saved);
});

test("waveform annotations bookmark reads interpolated voltage and separates label movement", async () => {
  const app = await openUploadedScope("note-bookmark.csv", makeSquareCsv(400));
  await onlyChannel(app, 0);
  await app.press("id:annotations-toggle");
  const { width, height } = app.layout("id:scope-plot")!;
  const x = width / 2;
  const y = height / 2;
  await app.press("id:note-bookmark");
  await tapPlot(app, x, y + 105);
  await app.waitUntil(() => annotations(app).length === 1);
  const anchor = annotations(app)[0].points[0];
  expect(Math.abs(anchor.time - 199.5)).toBeLessThan(0.0001);
  expect(Math.abs(anchor.value - 2)).toBeLessThan(0.0001);
  expect(plotLabel(app)).toContain("199.500 µs");
  await dragPlot(app, x + 54, y - 35, x + 90, y - 55);
  expect(annotations(app)[0].points[0]).toEqual(anchor);
  expect(annotations(app)[0].offset.x).toBeGreaterThan(0);
  await dragPlot(app, x, y, x + 40, y);
  await app.waitUntil(() => annotations(app)[0].points[0].value === 4);
});

test("quick pairing uses the matching axis at intersections and cancels without stray lines", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await app.drag("id:scope-plot", { x: -140, y: 0 });
  await addLine(app, addX);
  await addLine(app, addY);
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const state = () => JSON.parse(app.storage()[key]);
  const { width, height } = app.layout("id:scope-plot")!;
  const x = width / 2;
  const y = height / 2;
  const pair = async () => {
    await tapPlot(app, x - 140, y - 75);
    await tapPlot(app, x - 140, y - 75);
    expect(app.shows("id:guide-panel")).toBe(false);
  };
  await pair();
  await tapPlot(app, x + 60, y);
  expect(state().lines.length).toBe(3);
  expect(state().dimensions.length).toBe(0);
  await tapPlot(app, x, y);
  expect(state().lines.length).toBe(3);
  expect(state().dimensions[0].b).toBe(2);
  expect(app.shows("id:guide-panel")).toBe(false);
  await pair();
  await app.keyboard.press("escape");
  await tapPlot(app, x + 120, y + 100);
  expect(state().dimensions.length).toBe(1);
  await pair();
  await tapPlot(app, x + 120, y + 100);
  expect(state().dimensions.length).toBe(2);
  expect(state().lines.length).toBe(4);
  expect(state().dimensions[1].anchor.value).toBeLessThan(state().dimensions[0].anchor.value);
});

const editGuideTime = async (app: App, id: number, value: string) => {
  await app.press(`id:guide-edit-${id}`);
  await app.clear("id:guide-time");
  await app.type("id:guide-time", value);
  await app.press("id:guide-save");
};

const chooseMeasurementRange = async (app: App, id: number | "view") => {
  await app.press("id:auto-range-select");
  await app.press(`id:auto-range-${id}`);
};

test("scope gate follows precise time guides and never substitutes the whole trace", async () => {
  const app = await openUploadedScope("gate.csv", makeSquareCsv(401));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await addLine(app, addX);
  await addLine(app, guideList);
  await editGuideTime(app, 1, "401us");
  expect(app.shows("id:guide-error")).toBe(true);
  await app.press("id:guide-cancel");
  await editGuideTime(app, 1, "10200 ns");
  await editGuideTime(app, 2, "0.0302 ms");
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-2");
  expect(app.texts().some(s => s.includes("1/|Δt|  50.000 kHz"))).toBe(true);
  await app.press("id:dimension-reverse-3");
  await app.press("id:guide-close");
  await app.press("id:stats-toggle");
  await chooseMeasurementRange(app, 3);
  const has = (part: string) => app.texts().some(s => s.includes(part));
  await app.waitUntil(() => has("Mean 4.000 V"));
  await app.wheel("id:scope-plot", { y: -60 });
  expect(has("Mean 4.000 V")).toBe(true);
  await chooseMeasurementRange(app, 0);
  await app.waitUntil(() => has("Vpp 4.000 V"));
  await chooseMeasurementRange(app, 3);
  await addLine(app, guideList);
  await editGuideTime(app, 2, "10.8");
  await app.waitUntil(() => has("所选区间没有采样点"));
  expect(has("Vpp ")).toBe(false);
  await editGuideTime(app, 2, "10.2");
  await app.waitUntil(() => has("两条时间线重合"));
  await app.press("id:guide-delete-1");
  await app.waitUntil(() => has("原区间已隐藏或删除"));
  await app.press("id:guide-close");
  await chooseMeasurementRange(app, "view");
  await app.waitUntil(() => has("Vpp 4.000 V"));
});

test("scope gate shows microvolt readings without rounding them to zero", async () => {
  const app = await openUploadedScope("small.csv", makeMicrovoltCsv(401));
  await app.press("id:stats-toggle");
  await app.waitUntil(() => app.texts().some(s => s.includes("Vpp 24.600 µV") && s.includes("Vmin -12.300 µV")));
});

test("scope gate keeps pinned ranges isolated across hide, undo and redo", async () => {
  const { app, saved } = await openSharedMeasurement();
  const frame = saved().frames[0].id;
  await app.press("id:stats-toggle");
  await chooseMeasurementRange(app, 4);
  await app.waitFor("id:auto-measure-0");
  const selected = () => app.accessibility("id:auto-range-select")?.label ?? "";
  expect(selected()).toContain(saved().frames[0].name);
  await addLine(app, guideList);
  await app.press(`id:frame-visibility-${frame}`);
  await app.waitFor("id:auto-measure-message");
  expect(app.shows("id:auto-measure-0")).toBe(false);
  await app.press("id:guide-undo");
  await app.waitFor("id:auto-measure-0");
  await app.press("id:guide-redo");
  await app.waitFor("id:auto-measure-message");
  await app.keyboard.press("mod+z");
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => saved().frames.length === 0);
  expect(selected()).toBe("X1 ↔ X3");
  await app.keyboard.press("mod+shift+z");
  await app.waitUntil(() => saved().frames.length === 1);
  expect(selected()).toContain(saved().frames[0].name);
});

test("scope gate undo restores all dependent measurements after deleting a shared guide", async () => {
  const { app, saved } = await openSharedMeasurement();
  await app.keyboard.press("mod+z");
  await addLine(app, guideList);
  expect(app.accessibility("id:guide-delete-1")?.label).toContain("关联的 2 条量测");
  await app.press("id:guide-delete-1");
  await app.waitUntil(() => saved().dimensions.length === 0);
  await app.press("id:guide-undo");
  await app.waitUntil(() => saved().dimensions.length === 2);
  await editGuideTime(app, 1, "2.5 us");
  expect(app.shows("id:guide-redo")).toBe(false);
});

test("scope gate sample snap wins over distant crossings and undo skips intermediate points", async () => {
  const app = await openUploadedScope("magnet.csv", makeSquareCsv(401));
  await onlyChannel(app, 0);
  await addLine(app, addY);
  await addLine(app, addX);
  await app.waitUntil(() => plotLabel(app).includes("X1 199.500 µs"));
  const { width, height } = app.layout("id:scope-plot")!;
  await dragPlot(app, width * 199.5 / 400, height * 0.2, width * 224.3 / 400, height * 0.2);
  await app.waitUntil(() => plotLabel(app).includes("X1 224.000 µs"));
  await app.keyboard.press("mod+z");
  expect(plotLabel(app)).toContain("X1 199.500 µs");
  await app.keyboard.press("mod+shift+z");
  expect(plotLabel(app)).toContain("X1 224.000 µs");
});

const openLinkedPair = async () => {
  const app = await openUploadedScope("linked.csv", makeSquareCsv(401));
  await onlyChannel(app, 0);
  await addLine(app, addX);
  await addLine(app, addX);
  await addLine(app, guideList);
  await editGuideTime(app, 1, "100 us");
  await editGuideTime(app, 2, "160 us");
  await app.press("id:guide-pair-1");
  await app.press("id:pair-with-2");
  await app.press("id:dimension-link-3");
  const key = Object.keys(app.storage()).find(k => k.startsWith("waveform-guides:"))!;
  const saved = () => JSON.parse(app.storage()[key]);
  await app.waitUntil(() => saved().dimensions[0].linked);
  return { app, saved };
};

test("precision scope linked pair preserves width at boundaries and on undo", async () => {
  const { app, saved } = await openLinkedPair();
  await editGuideTime(app, 1, "351");
  expect(app.shows("id:guide-error")).toBe(true);
  await app.press("id:guide-cancel");
  await editGuideTime(app, 1, "120");
  await app.waitUntil(() => saved().lines[1].value === 180);
  await app.press("id:guide-close");
  const { width, height } = app.layout("id:scope-plot")!;
  await dragPlot(app, width * 0.3, height/2, width * 0.95, height/2);
  await app.waitUntil(() => saved().lines[1].value === 400);
  expect(saved().lines[0].value).toBe(340);
  await app.keyboard.press("mod+z");
  await app.waitUntil(() => saved().lines[1].value === 180);
  expect(saved().lines[0].value).toBe(120);
  await addLine(app, guideList);
  await app.press("id:dimension-link-3");
  await editGuideTime(app, 1, "140");
  await app.waitUntil(() => saved().lines[0].value === 140);
  expect(saved().lines[1].value).toBe(180);
});

test("precision scope shared guides stay independent when linked", async () => {
  const { app, saved } = await openSharedMeasurement();
  await app.keyboard.press("mod+z");
  await addLine(app, guideList);
  expect(app.accessibility("id:dimension-link-4")?.label).toContain("复制共用");
  await app.press("id:dimension-link-4");
  await app.waitUntil(() => saved().lines.length === 4);
  const before = saved();
  expect(before.dimensions[0].a === before.dimensions[1].a).toBe(false);
  await editGuideTime(app, before.dimensions[0].a, "2 us");
  await app.waitUntil(() => saved().lines[3].value === 2);
  expect(saved().lines[0].value).toBe(before.lines[0].value);
  expect(saved().lines[1].value).toBe(before.lines[1].value);
});

test("precision scope endpoints and report follow the selected measurement range", async () => {
  const { app } = await openLinkedPair();
  await app.press("id:guide-close");
  await app.press("id:channel-toggle-1");
  await app.press("id:stats-toggle");
  await chooseMeasurementRange(app, 3);
  await app.waitFor("id:endpoints-0");
  expect(app.shows("id:endpoints-1")).toBe(true);
  expect(app.texts()).toContain("-4.000 V");
  await app.press("id:endpoints-0");
  expect(app.accessibility("id:endpoints-0")?.selected).toBe(true);
  await app.press("id:endpoints-1");
  expect(app.accessibility("id:endpoints-0")?.selected).toBe(false);
  await app.press("id:measure-exact");
  await app.press("id:measure-levels");
  await app.press("id:levels-20");
  await app.press("id:levels-save");
  await app.waitUntil(() => app.texts().some(s => s.includes("20.000 / 50.000 / 80.000%")));
  await app.press("id:report-toggle");
  await app.waitFor("id:report-metric-Vpp");
  expect(app.texts().some(s => s.includes("X1 ↔ X2") && s.includes("160.000 µs"))).toBe(true);
  expect(app.accessibility("id:report-exact")?.selected).toBe(true);
  await app.press("id:report-view");
  await app.waitUntil(() => app.texts().some(s => s.includes("401 / 401")));
  await app.press("id:report-follow");
  await app.waitUntil(() => app.texts().some(s => s.includes("61 / 61")));
});

test("precision scope extrema and reference level editing", async () => {
  const app = await openUploadedScope("statistics.csv", makeSquareCsv(401));
  await onlyChannel(app, 0);
  await app.press("id:stats-toggle");
  await app.press("id:measure-levels");
  await app.press("id:levels-v");
  await app.clear("id:level-low");
  await app.type("id:level-low", "2.000 V");
  await app.press("id:levels-save");
  expect(app.shows("id:level-low")).toBe(true);
  await app.clear("id:level-low");
  await app.type("id:level-low", "400mV");
  await app.press("id:levels-save");
  await app.press("id:measure-timing");
  await app.waitFor("id:stat-min-0-3");
  const before = viewRange(app);
  await app.press("id:stat-min-0-3");
  await app.waitUntil(() => viewRange(app) !== before);
});

test("precision scope paged search and signed propagation delay", async () => {
  const csv = Array.from({length: 12021}, (_, i) =>
    [i + "e-6", i%20 >= 3 && i%20 < 13 ? 1 : 0, i%20 >= 4 && i%20 < 14 ? 1 : 0].join(",")).join("\n");
  const app = await openUploadedScope("delay.csv", csv + "\n");
  await app.press("id:report-toggle");
  await app.waitUntil(() => app.texts().some(s => s.includes("1.000 µs") && s.includes("18.000°")));
  await app.press("id:report-swap");
  await app.waitUntil(() => app.texts().some(s => s.includes("-1.000 µs") && s.includes("-18.000°")));
  await app.press("id:trigger-toggle");
  await app.waitFor("id:trigger-next");
  expect(app.texts()).toContain("601 个触发点");
  await app.press("id:trigger-next");
  await app.waitFor("id:trigger-event-500");
  await app.press("id:trigger-prev");
  await app.waitFor("id:trigger-event-0");
});

test("precision scope timeline navigates and analysis panels opt into a cursor gate", async () => {
  const { app } = await openLinkedPair();
  await app.press("id:guide-close");
  await app.press("id:stats-toggle");
  await chooseMeasurementRange(app, 3);
  await app.waitFor("id:endpoints-0");
  await app.press("id:spectrum-toggle");
  await app.press("id:spectrum-follow");
  expect(app.texts().some(s => s.includes("X1 ↔ X2"))).toBe(true);
  await app.press("id:histogram-toggle");
  await app.press("id:histogram-follow");
  expect(app.texts().some(s => s.includes("X1 ↔ X2"))).toBe(true);
  await app.press("id:trigger-toggle");
  await app.press("id:trigger-follow");
  await app.waitUntil(() => app.texts().includes("1 个触发点"));
  const before = viewRange(app);
  await app.drag("id:time-overview", { x: 25, y: 0 });
  await app.waitUntil(() => viewRange(app) !== before);
  expect(app.texts()).toContain("1 个触发点");
});

test("precision scope exports the plotted waveform separately from the metric report", async () => {
  const dir = `/tmp/nsh-wave-plot-${Date.now()}-${uploadSeq++}`;
  await mkdir(dir, { recursive: true });
  await writeFile(dir + "/plot.csv", makeSquareCsv(401));
  const guides = JSON.stringify({ lines: [{ id: 1, label: "X1", axis: "x", channel: -1, value: 200 }],
    nextId: 2, dimensions: [], frames: [] });
  const notes = JSON.stringify([{ id: 1, kind: "text", color: 0, size: 14, weight: 2, text: "pulse test",
    points: [{time: 50, channel: 0, value: 2}] }]);
  const app = await open("./App.tsx", { platform: "macos", width: 1080, height: 800, locale: "zh-CN",
    storage: { [STORAGE_DIR_KEY]: dir, "app-language": "zh-CN",
      ["waveform-guides:" + dir + "/plot.csv"]: guides, ["waveform-guides:" + dir + "/.waveforms/plot.csv.wfm"]: guides,
      ["waveform-markup:" + dir + "/plot.csv"]: notes, ["waveform-markup:" + dir + "/.waveforms/plot.csv.wfm"]: notes } });
  await app.waitFor("id:wave-file-plot.csv", { timeout: 20000 });
  await app.press("id:wave-file-plot.csv");
  await app.waitFor("id:scope-chart", { timeout: 20000 });
  await onlyChannel(app, 0);
  await app.wait(350);
  await app.press("id:report-toggle");
  await app.waitFor("id:report-metric-Vpp");
  await app.press("id:report-export-wave");
  await app.waitFor("id:report-status", { timeout: 10000 });
  // The headless renderer explicitly reports unsupported offscreen canvases.
  if (app.texts().some(t => t.includes("this platform renders no offscreen canvases"))) {
    expect(app.texts().some(t => t.includes("导出失败"))).toBe(true);
    return;
  }
  expect(app.texts().some(t => t.includes("waveform.png") && t.includes("已导出到"))).toBe(true);
});

test("precision scope saved session restores the gated layout and supports rollback", async () => {
  const { app, saved } = await openLinkedPair();
  await app.press("id:guide-close");
  await app.press("id:stats-toggle");
  await chooseMeasurementRange(app, 3);
  await app.press("id:measure-exact");
  await app.press("id:report-toggle");
  await app.press("id:session-save");
  await app.waitUntil(() => app.texts().some(s => s.includes("已在本机保存")));
  await app.press("id:report-toggle");
  await addLine(app, guideList);
  await app.press("id:guide-delete-1");
  await app.press("id:guide-close");
  await app.press("id:channel-toggle-1");
  await app.press("id:report-toggle");
  await app.press("id:session-restore");
  await app.waitFor("id:session-revert");
  await app.waitUntil(() => saved().dimensions.length === 1);
  expect(saved().dimensions[0].linked).toBe(true);
  expect(app.accessibility("id:channel-toggle-1")?.selected).toBe(false);
  await app.waitUntil(() => app.texts().some(s => s.includes("61 / 61")));
  await app.press("id:session-revert");
  await app.waitUntil(() => saved().dimensions.length === 0);
  expect(app.accessibility("id:channel-toggle-1")?.selected).toBe(true);
});
