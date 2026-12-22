import { Image, Scroll, Text, View, type ImageAsset } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { ThemeToggle } from "./appearance";
import { LanguageToggle } from "./i18n";
import { Icon } from "./ui/Icon";
import { secondaryButton } from "./ui/styles";
import guidesShot from "../docs/sop/guides.jpg";
import histogramShot from "../docs/sop/histogram.jpg";
import libraryShot from "../docs/sop/library.jpg";
import mathShot from "../docs/sop/math.jpg";
import measureShot from "../docs/sop/measure.jpg";
import reportShot from "../docs/sop/report.jpg";
import spectrumShot from "../docs/sop/spectrum.jpg";
import triggerShot from "../docs/sop/trigger.jpg";
import viewerShot from "../docs/sop/viewer.jpg";

export interface SopMarker {
  /** Horizontal position of the callout, in percent of the image width. */
  x: number;
  /** Vertical position of the callout, in percent of the image height. */
  y: number;
  /** i18n key of this marker's explanation. */
  key: TranslationKey;
}

export interface SopSection {
  titleKey: TranslationKey;
  bodyKeys?: TranslationKey[];
  shot?: ImageAsset;
  markers?: SopMarker[];
}

const SECTIONS: SopSection[] = [
  {
    titleKey: "sop.sec.prepare.title",
    bodyKeys: ["sop.sec.prepare.p1", "sop.sec.prepare.p2", "sop.sec.prepare.p3"],
  },
  {
    titleKey: "sop.sec.library.title",
    bodyKeys: ["sop.sec.library.p1"],
    shot: libraryShot,
    markers: [
      { x: 15, y: 18, key: "sop.lib.m1" },
      { x: 42, y: 27, key: "sop.lib.m2" },
      { x: 90, y: 28, key: "sop.lib.m3" },
      { x: 14, y: 46, key: "sop.lib.m4" },
      { x: 89, y: 43, key: "sop.lib.m5" },
      { x: 96, y: 28, key: "sop.lib.m6" },
    ],
  },
  {
    titleKey: "sop.sec.viewer.title",
    shot: viewerShot,
    markers: [
      { x: 3, y: 5, key: "sop.viewer.m1" },
      { x: 55, y: 5, key: "sop.viewer.m2" },
      { x: 28, y: 10, key: "sop.viewer.m3" },
      { x: 7, y: 40, key: "sop.viewer.m4" },
      { x: 50, y: 96, key: "sop.viewer.m5" },
    ],
  },
  {
    titleKey: "sop.sec.measure.title",
    shot: measureShot,
    markers: [
      { x: 59, y: 5, key: "sop.measure.m1" },
      { x: 91, y: 18, key: "sop.measure.m2" },
      { x: 75, y: 40, key: "sop.measure.m3" },
    ],
    bodyKeys: ["sop.sec.measure.p1"],
  },
  {
    titleKey: "sop.sec.spectrum.title",
    shot: spectrumShot,
    markers: [
      { x: 62, y: 22, key: "sop.spectrum.m1" },
      { x: 68, y: 25, key: "sop.spectrum.m2" },
      { x: 91, y: 25, key: "sop.spectrum.m3" },
      { x: 84, y: 18, key: "sop.spectrum.m4" },
      { x: 62, y: 33, key: "sop.spectrum.m5" },
      { x: 79, y: 52, key: "sop.spectrum.m6" },
    ],
  },
  {
    titleKey: "sop.sec.trigger.title",
    shot: triggerShot,
    markers: [
      { x: 55, y: 23, key: "sop.trigger.m1" },
      { x: 92, y: 23, key: "sop.trigger.m2" },
      { x: 60, y: 29, key: "sop.trigger.m3" },
      { x: 55, y: 60, key: "sop.trigger.m4" },
    ],
  },
  {
    titleKey: "sop.sec.histogram.title",
    shot: histogramShot,
    markers: [
      { x: 68, y: 23, key: "sop.histogram.m1" },
      { x: 65, y: 27, key: "sop.histogram.m2" },
      { x: 80, y: 40, key: "sop.histogram.m3" },
    ],
  },
  {
    titleKey: "sop.sec.math.title",
    shot: mathShot,
    markers: [
      { x: 61, y: 24, key: "sop.math.m1" },
      { x: 63, y: 28, key: "sop.math.m2" },
      { x: 60, y: 32, key: "sop.math.m3" },
      { x: 68, y: 42, key: "sop.math.m4" },
      { x: 91, y: 24, key: "sop.math.m5" },
    ],
  },
  {
    titleKey: "sop.sec.report.title",
    shot: reportShot,
    markers: [
      { x: 68, y: 21, key: "sop.report.m1" },
      { x: 68, y: 27, key: "sop.report.m2" },
      { x: 70, y: 50, key: "sop.report.m3" },
      { x: 60, y: 79, key: "sop.report.m4" },
    ],
  },
  {
    titleKey: "sop.sec.guides.title",
    shot: guidesShot,
    markers: [
      { x: 37, y: 21, key: "sop.guides.m1" },
      { x: 51, y: 30, key: "sop.guides.m2" },
    ],
    bodyKeys: ["sop.sec.guides.p1", "sop.sec.guides.p2"],
  },
  {
    titleKey: "sop.sec.settings.title",
    bodyKeys: ["sop.sec.settings.p1", "sop.sec.settings.p2"],
  },
];

function SopFigure({ shot, markers }: { shot: ImageAsset; markers?: SopMarker[] }) {
  return (
    <View>
      <View style={{ position: "relative" }}>
        <Image src={shot} style={{ width: "100%", borderRadius: 10, borderWidth: 1 }} class="border-border" />
        <If when={markers !== undefined}>
          <Each of={markers} key={(marker) => marker.key}>
            {(marker) => {
              const index = markers!.indexOf(marker()) + 1;
              return (
                <View
                  style={{
                    position: "absolute",
                    left: `${marker().x}%`,
                    top: `${marker().y}%`,
                    width: 20,
                    height: 20,
                    marginLeft: -10,
                    marginTop: -10,
                    borderRadius: 10,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "#2563eb",
                    borderColor: "#ffffff",
                    borderWidth: 1.5,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: "700", color: "#ffffff" }}>{index}</Text>
                </View>
              );
            }}
          </Each>
        </If>
      </View>
      <If when={markers !== undefined}>
        <View
          class="bg-card border border-border"
          style={{ marginTop: 8, borderRadius: 10, padding: 10, gap: 6 }}
        >
          <Each of={markers} key={(marker) => marker.key}>
            {(marker) => {
              const index = markers!.indexOf(marker()) + 1;
              return (
                <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                  <View
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 8,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: "#2563eb",
                      marginTop: 1,
                    }}
                  >
                    <Text style={{ fontSize: 10, fontWeight: "700", color: "#ffffff" }}>{index}</Text>
                  </View>
                  <Text class="text-foreground" style={{ fontSize: 12, flex: 1 }}>
                    {t(marker().key)}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function SopPage(props: { onBack: () => void }) {
  return (
    <View testID="sop-screen" class="bg-background" style={{ flex: 1 }}>
      <View style={{ flex: 1, flexDirection: "column", padding: 16, gap: 12 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View
              role="button"
              testID="sop-back"
              accessibilityLabel={t("sop.back")}
              onPress={props.onBack}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, width: 34, paddingLeft: 0, paddingRight: 0, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Icon name="back" size={15} />
            </View>
            <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
              {t("sop.title")}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <LanguageToggle />
            <ThemeToggle />
          </View>
        </View>
        <Scroll style={{ flex: 1 }}>
          <View style={{ flexDirection: "column", gap: 14, paddingBottom: 24 }}>
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              {t("sop.intro")}
            </Text>
            <Each of={SECTIONS} key={(section) => section.titleKey}>
              {(section) => {
                const item = section();
                return (
                  <View class="bg-card border border-border" style={{ borderRadius: 12, padding: 12, gap: 8 }}>
                    <Text class="text-foreground" style={{ fontSize: 15, fontWeight: "700" }}>
                      {t(item.titleKey)}
                    </Text>
                    <If when={item.bodyKeys !== undefined}>
                      <Each of={item.bodyKeys} key={(bodyKey) => bodyKey}>
                        {(bodyKey) => (
                          <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                            {t(bodyKey())}
                          </Text>
                        )}
                      </Each>
                    </If>
                    <If when={item.shot !== undefined}>
                      <SopFigure shot={item.shot!} markers={item.markers} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
