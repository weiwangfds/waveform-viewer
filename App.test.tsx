import { expect, open, test, type App } from "nsh/test";
import { stat } from "fs/promises";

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
const readouts = (app: App) => app.texts().filter((t) => /^-?\d+\.\d{3}$/.test(t));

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
  expect(app.texts()).toContain("0.958");
  expect(app.texts()).toContain("-0.626");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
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
  expect(app.texts().filter((t) => t === "0.958").length).toBe(1);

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
  expect(count("0.929")).toBe(1);
  expect(count("-0.150")).toBe(1);
  expect(count("0.655")).toBe(0);
  expect(count("-0.132")).toBe(0);
  // Separate lanes use each channel's own full range.
  expect(count("0.637")).toBe(1);
  expect(count("-0.626")).toBe(1);
  expect(count("0.958")).toBe(1);
  expect(count("-0.152")).toBe(1);
  expect(count("0.734")).toBe(1);
  expect(count("-0.133")).toBe(1);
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
  expect(count("0.637")).toBe(1); // CH0
  expect(count("-0.626")).toBe(1);
  expect(count("0.958")).toBe(1); // CH1
  expect(count("-0.152")).toBe(1);
  expect(count("0.929")).toBe(1); // CH2
  expect(count("-0.150")).toBe(1);

  await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).not.toBe("视图 0.00 µs – 10.00 µs");
  expect(count("0.637")).toBe(1);
  expect(count("-0.626")).toBe(1);
  expect(count("0.958")).toBe(1);
  expect(count("-0.152")).toBe(1);
  expect(count("0.929")).toBe(1);
  expect(count("-0.150")).toBe(1);

  await app.press("id:mode-merged");
  expect(count("0.958")).toBe(1);
  expect(count("-0.626")).toBe(1);
  expect(count("0.637")).toBe(0);
  expect(count("0.929")).toBe(0);
});

test("AUTO setting enables per-channel auto voltage ranges and persists", async () => {
  const app = await openScope();
  const count = (target: App, text: string) => target.texts().filter((t) => t === text).length;
  expect(count(app, "0.637")).toBe(1); // CH0 own max
  expect(count(app, "-0.626")).toBe(1); // CH0 own min
  expect(count(app, "0.958")).toBe(1); // CH1 own max
  expect(count(app, "-0.152")).toBe(1); // CH1 own min

  for (let i = 0; i < 8; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(count(app, "0.637")).toBe(1);
  const before = app.texts().filter((t) => /^-?\d+\.\d{3}$/.test(t));
  await app.press("id:auto-range");
  expect(app.texts().filter((t) => /^-?\d+\.\d{3}$/.test(t))).not.toEqual(before);
  await app.waitUntil(() => app.storage()["auto-range"] === "1");

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => reopened.accessibility("id:auto-range")?.selected === true);
  expect(count(reopened, "0.637")).toBe(1);
  expect(count(reopened, "0.958")).toBe(1);

  await reopened.press("id:auto-range");
  expect(reopened.accessibility("id:auto-range")?.selected).toBe(false);
  await reopened.waitUntil(() => reopened.storage()["auto-range"] === "0");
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
  expect(zoomed).not.toBe("视图 0.00 µs – 10.00 µs");
  expect(zoomed.startsWith("视图 5.00 µs – ")).toBe(true);
  expect(app.accessibility("id:box-zoom")?.selected).toBe(false);

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  expect(viewRange(app)).not.toBe(zoomed);
});

test("mouse wheel zooms, dragging pans, and reset returns to the full view", async () => {
  const app = await openScope();
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");

  await app.wheel("id:scope-plot", { y: -60 });
  const zoomed = viewRange(app);
  expect(zoomed).not.toBe("视图 0.00 µs – 10.00 µs");

  await app.drag("id:scope-plot", { x: 120, y: 0 });
  const panned = viewRange(app);
  expect(panned).not.toBe(zoomed);
  expect(panned).not.toBe("视图 0.00 µs – 10.00 µs");

  await app.press("id:mode-merged");
  expect(viewRange(app)).toBe(panned);
  expect(app.shows("id:y-max-1")).toBe(true);
  expect(app.shows("id:y-min-1")).toBe(true);
  expect(app.shows("id:y-max-2")).toBe(false);

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
});

test("right-click menu adds X and Y cursor lines and measures intervals", async () => {
  const app = await openScope();

  await app.rightClick("id:scope-plot");
  const menu = app.menu();
  expect(menu).not.toBeNull();
  const labels = (menu ?? []).map((entry) => entry.label);
  expect(labels).toContain("添加 X 光标线（时间）");
  expect(labels).toContain("添加 Y 光标线（电压）");
  expect(labels).toContain("清除全部标记");
  await app.chooseMenuItem("添加 X 光标线（时间）");
  expect(plotLabel(app)).toContain("X1 5.00 µs");
  expect(plotLabel(app)).not.toContain("Δt ");

  await app.wheel("id:scope-plot", { y: -60 });
  await app.drag("id:scope-plot", { x: 120, y: 0 });
  await addLine(app, "添加 X 光标线（时间）");
  let label = plotLabel(app);
  expect(label).toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain(" Δt ");

  await app.press("id:view-reset");
  expect(plotLabel(app)).not.toContain("X1 ");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");

  await onlyChannel(app, 0);
  await addLine(app, "添加 Y 光标线（电压）");
  expect(plotLabel(app)).toContain("Y1 ");
  await app.wheel("id:scope-plot", { y: -60 });
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("Y2 ");
  expect(label).toContain(" ΔV ");
  expect(label).not.toContain("总 ΔV");
  await app.wheel("id:scope-plot", { y: -60 });
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("Y3 ");
  expect(label).toContain("总 ΔV");
});

test("X and Y multi-line measurements coexist and accumulate", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);

  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  let label = plotLabel(app);
  expect(label).toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain("Y1 ");
  expect(label).toContain("Y2 ");
  expect(label).toContain(" Δt ");
  expect(label).toContain(" ΔV ");
  expect(label).not.toContain("总 Δt");
  expect(label).not.toContain("总 ΔV");

  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  label = plotLabel(app);
  expect(label).toContain("X3 ");
  expect(label).toContain("Y3 ");
  expect(label).toContain("总 Δt");
  expect(label).toContain("总 ΔV");
  expect(label.split("X1 ").length - 1).toBe(1);
  expect(label.split("Y1 ").length - 1).toBe(1);
});

test("cursor lines can be deleted one by one or all cleared", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");
  await addLine(app, "添加 X 光标线（时间）");
  await addLine(app, "添加 Y 光标线（电压）");

  await app.rightClick("id:scope-plot");
  const labels = (app.menu() ?? []).map((entry) => entry.label);
  expect(labels).toContain("删除 X1");
  expect(labels).toContain("删除 X2");
  expect(labels).toContain("删除 Y1");
  expect(labels).toContain("删除 Y2");
  expect(labels).toContain("清除全部标记");
  await app.chooseMenuItem("删除 X1");
  let label = plotLabel(app);
  expect(label).not.toContain("X1 ");
  expect(label).toContain("X2 ");
  expect(label).toContain("Y1 ");
  expect(label).toContain("Y2 ");

  await addLine(app, "添加 X 光标线（时间）");
  expect(plotLabel(app)).toContain("X3 ");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("清除全部标记");
  label = plotLabel(app);
  expect(label).not.toContain("X2 ");
  expect(label).not.toContain("X3 ");
  expect(label).not.toContain("Y1 ");
  expect(label).not.toContain("Y2 ");
});

test("measurement cursor lines can be dragged", async () => {
  const app = await openScope();
  await onlyChannel(app, 0);

  await addLine(app, "添加 X 光标线（时间）");
  const xLine = () => /X1 ([^；]+)/.exec(plotLabel(app))?.[1] ?? "";
  expect(xLine()).toBe("5.00 µs");
  await app.drag("id:scope-plot", { x: 100, y: 0 });
  expect(xLine()).not.toBe("5.00 µs");

  await app.press("id:view-reset");
  await addLine(app, "添加 Y 光标线（电压）");
  const yLine = () => /Y1 ([^；]+)/.exec(plotLabel(app))?.[1] ?? "";
  const beforeY = yLine();
  await app.drag("id:scope-plot", { x: 0, y: 80 });
  expect(yLine()).not.toBe(beforeY);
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
  const value = Number(readout);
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
  expect(label).not.toContain("CH1");

  // Wheel-zoom far enough that the axis unit switches to ns, then ps.
  for (let i = 0; i < 12; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ns");
  for (let i = 0; i < 28; i++) await app.wheel("id:scope-plot", { y: -60 });
  expect(viewRange(app)).toContain("ps");

  await app.press("id:view-reset");
  expect(viewRange(app)).toBe("视图 0.00 µs – 10.00 µs");
});

test("right-click annotation tools add text and range annotations that edit, delete, and persist", async () => {
  const app = await openScope();

  await app.rightClick("id:scope-plot");
  const menuLabels = (app.menu() ?? []).map((entry) => entry.label);
  expect(menuLabels).toContain("文字标注（点击位置）…");
  expect(menuLabels).toContain("矩形标注（拖动绘制）…");
  expect(menuLabels).toContain("椭圆标注（拖动绘制）…");
  expect(menuLabels).toContain("区间标注（拖动绘制）…");
  expect(menuLabels).toContain("箭头标注（拖动绘制）…");
  expect(menuLabels).toContain("画笔标注（自由绘制）…");
  expect(menuLabels).toContain("标注列表（0）…");
  await app.chooseMenuItem("文字标注（点击位置）…");

  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加文字标注");
  await app.type("id:annotation-input", "触发点");
  await app.clear("id:annotation-start-input");
  await app.type("id:annotation-start-input", "2.5");
  await app.press("id:annotation-save");
  expect(app.shows("id:annotation-editor")).toBe(false);
  expect(plotLabel(app)).toContain("标注：触发点（2.50 µs）");
  await app.waitUntil(() => {
    const raw = Object.values(app.storage()).find((value) => value.includes("触发点"));
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as { items?: { text?: string; labelFy?: number }[] };
      const saved = parsed.items?.find((item) => item.text === "触发点");
      return typeof saved?.labelFy === "number" && saved.labelFy > 0.3 && saved.labelFy < 0.7;
    } catch {
      return false;
    }
  });

  await app.rightClick("id:scope-plot");
  const withOne = (app.menu() ?? []).map((entry) => entry.label);
  expect(withOne).toContain("标注列表（1）…");
  expect(withOne).toContain("撤销最近标注");
  await app.chooseMenuItem("标注列表（1）…");
  expect(app.shows("id:annotation-panel")).toBe(true);
  expect(app.shows("id:annotation-item-1")).toBe(true);
  expect(app.texts()).toContain("触发点");

  await app.press("id:annotation-edit-1");
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("编辑文字标注");
  await app.clear("id:annotation-input");
  await app.type("id:annotation-input", "触发点已更新");
  await app.press("id:annotation-color-1");
  await app.press("id:annotation-save");
  expect(plotLabel(app)).toContain("触发点已更新");
  expect(app.texts()).toContain("触发点已更新");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("区间标注（拖动绘制）…");
  expect(app.shows("id:annotation-tool-hint")).toBe(true);
  await app.drag("id:scope-plot", { x: 100, y: 0 });
  expect(app.shows("id:annotation-tool-hint")).toBe(false);
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加区间标注");
  expect(app.value("id:annotation-end-input")).not.toBe("");
  await app.type("id:annotation-input", "异常区间");
  await app.press("id:annotation-save");
  expect(app.shows("id:annotation-item-2")).toBe(true);
  expect(plotLabel(app)).toContain("异常区间（");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("区间标注（拖动绘制）…");
  await app.drag("id:scope-plot", { x: 80, y: 0 });
  await app.type("id:annotation-input", "无效区间");
  await app.clear("id:annotation-end-input");
  await app.type("id:annotation-end-input", "0");
  await app.press("id:annotation-save");
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("结束时间必须大于开始时间");
  await app.press("id:annotation-cancel");

  await app.press("id:annotation-delete-2");
  expect(app.shows("id:annotation-item-2")).toBe(false);
  expect(plotLabel(app)).not.toContain("异常区间");

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => plotLabel(reopened).includes("触发点已更新"));
  await reopened.rightClick("id:scope-plot");
  await reopened.chooseMenuItem("标注列表（1）…");
  expect(reopened.shows("id:annotation-item-1")).toBe(true);
  expect(reopened.texts()).toContain("触发点已更新");

  await reopened.rightClick("id:scope-plot");
  const reopenedMenu = (reopened.menu() ?? []).map((entry) => entry.label);
  expect(reopenedMenu).toContain("清除全部标注");
  await reopened.chooseMenuItem("清除全部标注");
  expect(plotLabel(reopened)).not.toContain("触发点已更新");
  expect(reopened.shows("id:annotation-item-1")).toBe(false);
});

test("rectangle and other Snipaste-style shape annotations draw, edit and persist", async () => {
  const app = await openScope();

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("矩形标注（拖动绘制）…");
  expect(app.shows("id:annotation-tool-hint")).toBe(true);
  await app.drag("id:scope-plot", { x: 100, y: 60 });
  expect(app.shows("id:annotation-tool-hint")).toBe(false);
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加矩形标注");
  expect(app.value("id:annotation-start-input")).not.toBe("");
  expect(app.value("id:annotation-end-input")).not.toBe("");

  await app.type("id:annotation-input", "异常框选");
  await app.press("id:annotation-save");
  expect(app.shows("id:annotation-editor")).toBe(false);
  expect(plotLabel(app)).toContain("异常框选");
  await app.waitUntil(() =>
    Object.values(app.storage()).some(
      (value) => value.includes("异常框选") && value.includes('"shape":"rect"') && value.includes('"box"'),
    ),
  );

  await app.rightClick("id:scope-plot");
  const menu = (app.menu() ?? []).map((entry) => entry.label);
  expect(menu).toContain("编辑标注：异常框选");
  expect(menu).toContain("删除标注：异常框选");
  expect(menu).toContain("撤销最近标注");
  await app.chooseMenuItem("编辑标注：异常框选");
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("编辑矩形标注");
  expect(app.value("id:annotation-end-input")).not.toBe("");
  await app.clear("id:annotation-input");
  await app.type("id:annotation-input", "异常框选已更新");
  await app.press("id:annotation-save");
  expect(plotLabel(app)).toContain("异常框选已更新");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("标注列表（1）…");
  expect(app.shows("id:annotation-panel")).toBe(true);
  expect(app.shows("id:annotation-item-1")).toBe(true);
  expect(app.texts()).toContain("异常框选已更新");

  const reopened = await openScope(app.storage());
  await reopened.waitUntil(() => plotLabel(reopened).includes("异常框选已更新"));
  await reopened.rightClick("id:scope-plot");
  await reopened.chooseMenuItem("标注列表（1）…");
  expect(reopened.shows("id:annotation-item-1")).toBe(true);
  expect(reopened.texts()).toContain("异常框选已更新");
});

test("ellipse, arrow and freehand pen annotations use right-click tools and undo", async () => {
  const app = await openScope();

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("椭圆标注（拖动绘制）…");
  await app.drag("id:scope-plot", { x: 80, y: 50 });
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加椭圆标注");
  await app.type("id:annotation-input", "椭圆区域");
  await app.press("id:annotation-save");
  expect(plotLabel(app)).toContain("椭圆区域");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("箭头标注（拖动绘制）…");
  await app.drag("id:scope-plot", { x: 120, y: -40 });
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加箭头标注");
  expect(app.shows("id:annotation-start-input")).toBe(false);
  expect(app.shows("id:annotation-end-input")).toBe(false);
  await app.type("id:annotation-input", "指向异常");
  await app.press("id:annotation-save");
  expect(plotLabel(app)).toContain("指向异常");

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("画笔标注（自由绘制）…");
  await app.drag("id:scope-plot", { x: 90, y: 30 });
  expect(app.shows("id:annotation-editor")).toBe(true);
  expect(app.texts()).toContain("添加画笔标注");
  // Shape annotations can be saved without text.
  await app.press("id:annotation-save");
  expect(plotLabel(app)).toContain("画笔标注（");

  await app.waitUntil(() =>
    Object.values(app.storage()).some(
      (value) =>
        value.includes('"shape":"ellipse"') &&
        value.includes('"shape":"arrow"') &&
        value.includes('"shape":"pen"'),
    ),
  );

  await app.rightClick("id:scope-plot");
  await app.chooseMenuItem("矩形标注（拖动绘制）…");
  expect(app.shows("id:annotation-tool-hint")).toBe(true);
  await app.rightClick("id:scope-plot");
  expect(app.shows("id:annotation-tool-hint")).toBe(false);

  await app.rightClick("id:scope-plot");
  expect((app.menu() ?? []).map((entry) => entry.label)).toContain("撤销最近标注");
  await app.chooseMenuItem("撤销最近标注");
  expect(plotLabel(app)).not.toContain("画笔标注（");
  expect(plotLabel(app)).toContain("指向异常");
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
  expect(menu).toContain("Add X cursor line (time)");
  expect(menu).toContain("Add Y cursor line (voltage)");
  expect(menu).toContain("Rectangle annotation (drag to draw)…");
  await app.chooseMenuItem("Add X cursor line (time)");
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
  expect(texts.some((text) => text.includes("Freq 10.000 kHz") && text.includes("Duty 50.0%"))).toBe(true);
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
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("99.50 µs"),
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
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("25.00 µs"),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:trigger-logic-0")?.selected).toBe(true);

  await app.press("id:trigger-logic-1");
  expect(app.accessibility("id:trigger-logic-1")?.selected).toBe(true);
  await app.waitUntil(
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("0 µs"),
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
  expect(plotLabel(app)).toContain("触发点标记 0 µs");
  expect(viewRange(app)).toBe("视图 0.00 µs – 409.50 µs");
  expect(app.texts().some((t) => t.includes("离线数据"))).toBe(false);

  await app.press("id:trigger-event-4");
  await app.waitUntil(() => viewRange(app) !== "视图 0.00 µs – 409.50 µs", { timeout: 10_000 });
  expect(viewRange(app)).toBe("视图 194.75 µs – 604.25 µs");
  expect(plotLabel(app)).toContain("触发点标记 399.5 µs");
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
    () => (app.accessibility("id:trigger-event-0")?.label ?? "").includes("149.5 µs"),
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
  expect(app.texts().some((text) => text.includes("1.8765 V"))).toBe(true);
  expect(app.texts().some((text) => text.includes("-0.87652 V (-46.7%)"))).toBe(true);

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
      app.texts().some((text) => text.includes("-0.87652 V (-46.7%)")),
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
      app.texts().some((text) => text.includes("+0.87652 V")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-1")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(false);

  await app.press("id:report-swap");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("A · CH0")) &&
      app.texts().some((text) => text.includes("-0.87652 V")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-1")?.selected).toBe(true);

  // Selecting B directly updates the B column and difference.
  await app.press("id:report-channel-b-2");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text.includes("B · CH2")) &&
      app.texts().some((text) => text.includes("-1.8765 V (-100.0%)")),
    { timeout: 20_000 },
  );
  expect(app.accessibility("id:report-channel-a-0")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-2")?.selected).toBe(true);
  expect(app.accessibility("id:report-channel-b-1")?.selected).toBe(false);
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
