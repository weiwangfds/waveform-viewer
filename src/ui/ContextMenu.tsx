import { computed, platform, signal, Text, token, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";

type ContextMenuItem = { type?: "separator"; label?: string; onSelect?: () => void };
type MenuState = { items: ContextMenuItem[]; x: number; y: number; seq: number };

const menuState = signal<MenuState | null>(null);
let nextSeq = 1;

/** Opens a native context menu on desktop, or the in-page NSH overlay on web. */
export function openContextMenu(items: MenuItem[], at: { x: number; y: number }): void {
  if (platform.name === "web") {
    menuState.set({
      items: items as unknown as ContextMenuItem[],
      x: at.x,
      y: at.y,
      seq: nextSeq++,
    });
    return;
  }
  void Menu.popup(items, at).catch(() => {});
}

const MENU_WIDTH = 236;
const ROW_HEIGHT = 30;
const SEPARATOR_HEIGHT = 9;
const EDGE_GAP = 8;

export function ContextMenuHost() {
  const viewport = signal({ width: 1280, height: 800 });
  const view = computed(() => {
    const state = menuState();
    if (!state) return null;
    const rows = state.items.map((item, index) => ({ key: index, item }));
    const height = rows.reduce(
      (sum, row) => sum + (row.item.type === "separator" ? SEPARATOR_HEIGHT : ROW_HEIGHT),
      8,
    );
    const size = viewport();
    const left = Math.max(EDGE_GAP, Math.min(state.x, size.width - MENU_WIDTH - EDGE_GAP));
    const top = Math.max(EDGE_GAP, Math.min(state.y, size.height - height - EDGE_GAP));
    return { rows, left, top, height };
  });

  const choose = (item: ContextMenuItem) => {
    menuState.set(null);
    if (item.type !== "separator") item.onSelect?.();
  };

  return (
    <If when={view() !== null}>
      <View
        testID="web-context-menu-backdrop"
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          zIndex: 1000,
        }}
        onLayout={(e) => viewport.set({ width: e.bounds.size.width, height: e.bounds.size.height })}
        onPress={() => menuState.set(null)}
        onContextMenu={() => menuState.set(null)}
      >
        <View
          testID="web-context-menu"
          role="menu"
          class="bg-card border border-border shadow-lg"
          style={{
            position: "absolute",
            left: view()?.left ?? 0,
            top: view()?.top ?? 0,
            width: MENU_WIDTH,
            padding: 4,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "rgba(127,127,127,0.24)",
            backgroundColor: token("card"),
            flexDirection: "column",
          }}
        >
          <Each of={view()?.rows ?? []} key={(row: { key: number; item: ContextMenuItem }) => row.key}>
            {(row: () => { key: number; item: ContextMenuItem }) => {
              const item = row().item;
              if (item.type === "separator") {
                return (
                  <View
                    style={{
                      height: 1,
                      marginTop: 4,
                      marginBottom: 4,
                      backgroundColor: "rgba(127,127,127,0.22)",
                    }}
                  />
                );
              }
              const label = item.label ?? "";
              return (
                <View
                  role="button"
                  testID={`web-context-menu-item-${row().key}`}
                  accessibilityLabel={label}
                  onPress={() => choose(item)}
                  style={{
                    height: ROW_HEIGHT,
                    paddingLeft: 10,
                    paddingRight: 10,
                    borderRadius: 5,
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                  hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                  activeStyle={{ opacity: 0.72 }}
                >
                  <Text
                    class="text-card-foreground"
                    style={{ fontSize: 12, color: token("card-foreground") }}
                  >
                    {label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </If>
  );
}
