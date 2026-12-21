import { expect, open, test } from "nsh/test";

// Captures the built-in SOP manual's screenshots by driving the real app.
// Run with: nsh test --target macos SopShots.test.tsx
// Output: /tmp/sop-shots/*.png (compressed into docs/sop/ afterwards).

const STORAGE_DIR_KEY = "waveform-storage-dir";
const DIR = "/Users/wangwei/Downloads";
const OUT = "/tmp/sop-shots";

test(
  "capture sop screenshots",
  async () => {
    const app = await open("./App.tsx", {
      platform: "macos",
      width: 1080,
      height: 820,
      locale: "zh-CN",
      storage: { [STORAGE_DIR_KEY]: DIR, "app-language": "zh-CN" },
    });
    await app.waitFor("id:home-screen", { timeout: 20_000 });
    // Screenshots need a drawn window: a headless `nsh test` run cannot take
    // them, so end the test early and let `--target macos` do the capture.
    try {
      await app.screenshot(`${OUT}/probe.png`);
    } catch {
      console.log("skipping capture: run `nsh test --target macos SopShots.test.tsx` for screenshots");
      return;
    }
    await app.waitFor("id:wave-file-act.csv", { timeout: 20_000 });
    await app.screenshot(`${OUT}/library.png`);

    await app.press("id:wave-file-act.csv");
    await app.waitFor("id:scope-chart", { timeout: 20_000 });
    await app.screenshot(`${OUT}/viewer.png`);

    await app.press("id:stats-toggle");
    await app.waitFor("id:auto-measure-panel", { timeout: 10_000 });
    await app.waitUntil(
      () => {
        const texts = app.texts();
        return texts.some((text) => text.includes("AC RMS")) && texts.some((text) => text.includes("Vpp"));
      },
      { timeout: 30_000 },
    );
    await app.screenshot(`${OUT}/measure.png`);
    await app.press("id:stats-toggle");

    await app.press("id:spectrum-toggle");
    await app.waitFor("id:spectrum-panel", { timeout: 10_000 });
    await app.press("id:spectrum-channel-0");
    await app.screenshot(`${OUT}/spectrum.png`);
    await app.press("id:spectrum-toggle");

    await app.press("id:trigger-toggle");
    await app.waitFor("id:trigger-panel", { timeout: 10_000 });
    await app.press("id:trigger-add");
    await app.waitUntil(() => app.shows("id:trigger-event-0"), { timeout: 10_000 });
    await app.screenshot(`${OUT}/trigger.png`);
    await app.press("id:trigger-toggle");

    await app.press("id:histogram-toggle");
    await app.waitFor("id:histogram-panel", { timeout: 10_000 });
    await app.screenshot(`${OUT}/histogram.png`);
    await app.press("id:histogram-toggle");

    await app.press("id:math-toggle");
    await app.waitFor("id:math-panel", { timeout: 10_000 });
    await app.screenshot(`${OUT}/math.png`);
    await app.press("id:math-toggle");

    await app.press("id:report-toggle");
    await app.waitFor("id:report-panel", { timeout: 10_000 });
    await app.press("id:report-channel-a-0");
    await app.press("id:report-channel-b-1");
    await app.waitUntil(() => !app.shows("id:report-loading"), { timeout: 20_000 });
    await app.screenshot(`${OUT}/report.png`);
    await app.press("id:report-toggle");

    await app.rightClick("id:scope-plot");
    await app.chooseMenuItem("文字标注（点击位置）…");
    await app.waitFor("id:annotation-editor", { timeout: 10_000 });
    await app.type("id:annotation-input", "触发点");
    await app.press("id:annotation-save");
    await app.screenshot(`${OUT}/annotation.png`);

    await app.press("id:back-home");
    await app.waitFor("id:home-screen", { timeout: 10_000 });
    await app.press("id:open-sop");
    await app.waitFor("id:sop-screen", { timeout: 20_000 });
    await app.screenshot(`${OUT}/sop.png`);
    await app.press("id:sop-back");
  },
  300_000,
);
