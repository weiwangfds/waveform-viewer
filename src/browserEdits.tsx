import { host, platform, signal, Storage, Text, UrlScheme, View } from "nsh";
import { Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { primaryButton, secondaryButton } from "./ui/styles";
import { webApiBase } from "./webApi";

type Raw = string | null;
type Reply = { ok: boolean; value: Raw };
type Conflict = { label: string; resolve: (replace: boolean) => void };
const conflicts = signal<Conflict[]>([]);
const inBrowser = () => platform.name === "web" && host.available();

function askBeforeReplacing(label: string) {
  return new Promise<boolean>((resolve) => conflicts.update((list) => [...list, { label, resolve }]));
}

export function EditConflicts() {
  const choose = (replace: boolean) => {
    const [current, ...rest] = conflicts();
    conflicts.set(rest);
    current?.resolve(replace);
  };
  return (
    <If when={conflicts().length > 0}>
      <Dialog role="alertdialog" testID="browser-conflict" animation="fade"
        accessibilityLabel={t("browser.conflict")} closeOnBackdropPress={false} closeOnEscape={false}
        backdropStyle={{ backgroundColor: "rgba(8,18,42,0.4)" }}
        class="bg-card border border-border shadow-lg"
        style={{ margin: "auto", width: 420, maxWidth: "92%", padding: 20, gap: 14, borderRadius: 14 }}>
        <Text class="text-foreground" style={{ fontSize: 16, fontWeight: "700" }}>{t("browser.conflict")}</Text>
        <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
          {t("browser.choose", { label: conflicts()[0]?.label ?? "" })}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <View role="button" testID="browser-latest" onPress={() => choose(false)}
            class="bg-primary" style={{ ...primaryButton, cursor: "pointer" }}>
            <Text class="text-primary-foreground" style={{ fontSize: 13 }}>{t("browser.latest")}</Text>
          </View>
          <View role="button" testID="browser-replace" onPress={() => choose(true)}
            class="bg-card border border-border" style={{ ...secondaryButton, cursor: "pointer" }}>
            <Text class="text-foreground" style={{ fontSize: 13 }}>{t("browser.replace")}</Text>
          </View>
        </View>
      </Dialog>
    </If>
  );
}

const exchange = (key: string, args: { action: "load"; initial: Raw } | { action: "save"; expected: Raw; value: Raw }) =>
  host.call<Reply>("waveform.localEdit", { scope: webApiBase(UrlScheme.url()), key, ...args });

export async function loadEdit(key: string): Promise<Raw> {
  const initial = await Storage.getItem(key);
  if (!inBrowser()) return initial;
  return (await exchange(key, { action: "load", initial })).value;
}

export async function saveEdit(key: string, expected: Raw, value: Raw, label: string,
  merge?: (current: Raw) => { value: Raw; conflict: boolean }): Promise<{ applied: boolean; value: Raw }> {
  if (!inBrowser()) {
    if (value === null) await Storage.removeItem(key);
    else await Storage.setItem(key, value);
    return { applied: true, value };
  }
  for (;;) {
    const result = await exchange(key, { action: "save", expected, value });
    if (result.ok) return { applied: true, value };
    const update = merge?.(result.value);
    if ((!update || update.conflict) && !await askBeforeReplacing(label)) {
      return { applied: false, value: (await loadEdit(key)) };
    }
    // Check again after the dialog, since another tab may have saved meanwhile.
    expected = result.value;
    if (update) value = update.value;
  }
}

/** Serialize autosaves from one viewer. Discard queued stale writes when the
 * user chooses the other tab's version, including snapshots from a drag. */
export function editRecord(key: string, label: () => string, acceptLatest: (raw: Raw) => void) {
  const initial = loadEdit(key);
  let version = initial;
  let generation = 0;
  const save = (value: string) => {
    const turn = generation;
    const pending = version.then(async (base) => {
      if (turn !== generation) return base;
      const result = await saveEdit(key, base, value, label());
      if (!result.applied) {
        generation++;
        acceptLatest(result.value);
      }
      return result.value;
    });
    const previous = version;
    version = pending.catch(() => previous);
    return pending;
  };
  return { initial, save };
}
