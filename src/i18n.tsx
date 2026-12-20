import { locale, Storage, Text, token, View } from "nsh";
import { availableLocales, setLocale, t } from "nsh/i18n";
import { Hint } from "./ui/Icon";

const LANGUAGE_KEY = "app-language";
const DEFAULT_LANGUAGE = "en";
const PREFERRED_LOCALES = ["zh-CN", "en"] as const;

let languageLoaded = false;

export function loadLanguage(): void {
  if (languageLoaded) return;
  languageLoaded = true;
  setLocale(DEFAULT_LANGUAGE);
  void Storage.getItem(LANGUAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      try {
        setLocale(raw);
      } catch {
        // Ignore a stale or malformed saved locale; keep the English default.
      }
    })
    .catch(() => {});
}

function selectLocale(next: string): void {
  setLocale(next);
  void Storage.setItem(LANGUAGE_KEY, next).catch(() => {});
}

export function defaultChannelName(index: number, channels: number): string {
  if (index === channels) return t("channel.math");
  if (index === channels + 1) return t("channel.math2");
  if (index === channels + 2) return t("channel.reference");
  return t("channel.signal", { index });
}

export function localizeChannelName(name: string, index: number, channels: number): string {
  if (index === channels || index === channels + 1 || index === channels + 2) {
    const key =
      index === channels ? "channel.math" : index === channels + 1 ? "channel.math2" : "channel.reference";
    const zhName = t(key, { locale: "zh-CN" });
    const enName = t(key, { locale: "en" });
    if (name === zhName || name === enName) return defaultChannelName(index, channels);
    return name;
  }
  const zhDefault = t("channel.signal", { index, locale: "zh-CN" });
  const enDefault = t("channel.signal", { index, locale: "en" });
  if (name === zhDefault || name === enDefault) return defaultChannelName(index, channels);
  return name;
}

function supportedLocales(): string[] {
  const available = availableLocales();
  const preferred = PREFERRED_LOCALES.filter((code) => available.includes(code));
  return preferred.length ? preferred : available;
}

export function LanguageToggle() {
  return (
    <View
      testID="language-toggle"
      accessibilityLabel={t("language.tooltip")}
      class="border border-border bg-muted/60"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: 10,
      }}
    >
      <Each of={supportedLocales()}>
        {(code) => {
          const lang = code();
          const zh = lang.startsWith("zh");
          const active = () => locale().split("-")[0] === lang.split("-")[0];
          return (
            <View
              role="button"
              testID={zh ? "language-zh" : `language-${lang}`}
              accessibilityLabel={zh ? t("language.switchZh") : t("language.switchEn")}
              accessibilityState={{ selected: active() }}
              tooltip={<Hint label={zh ? t("language.switchZh") : t("language.switchEn")} />}
              onPress={() => selectLocale(lang)}
              class={active() ? "bg-primary" : "bg-transparent"}
              style={{
                minWidth: 30,
                height: 28,
                paddingLeft: 6,
                paddingRight: 6,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 7,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 150,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={active() ? undefined : { backgroundColor: "rgba(127,127,127,0.1)" }}
              activeStyle={{ opacity: 0.75, transform: "scale(0.97)" }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "700",
                  color: active() ? token("primary-foreground") : token("muted-foreground"),
                }}
              >
                {zh ? t("language.zhShort") : t("language.enShort")}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
