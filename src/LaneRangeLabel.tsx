import { Input } from "nsh/base";
import { effect, keymap, Text, token, View, type Accessor } from "nsh";
import { Hint } from "./ui/Icon";

export interface LaneRangeLabelProps {
  testID: string;
  /** The lane's top or bottom voltage, as shown while it is not being edited. */
  value: Accessor<string>;
  /** The range was set by hand rather than fitted to the signal. */
  manual: Accessor<boolean>;
  editing: Accessor<boolean>;
  draft: Accessor<string>;
  /** The unit a typed value is taken in, shown beside the input. */
  unit: Accessor<string>;
  label: string;
  onStart: () => void;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  /** The input took the keyboard focus. */
  onFocus: () => void;
  onContextMenu: (at: { x: number; y: number }) => void;
}

/** A lane's top or bottom voltage: click it to type a value, right-click it to go back to automatic. */
export function LaneRangeLabel(props: LaneRangeLabelProps) {
  // A focused input keeps Escape for itself (it blurs, which would commit), so the
  // binding takes it first while the value is being edited; it goes with the effect.
  effect(() => {
    if (!props.editing()) return;
    return keymap.bind("escape", () => props.onCancel(), { when: "always" });
  });
  return (
    <>
      <If when={props.editing()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Input
            testID={`${props.testID}-input`}
            value={props.draft()}
            autoFocus
            selectTextOnFocus
            onFocus={props.onFocus}
            onChange={(e) => props.onChange(e.value)}
            onSubmit={props.onCommit}
            onBlur={props.onCommit}
            style={{
              width: 40,
              height: 15,
              paddingLeft: 2,
              paddingRight: 2,
              fontSize: 10,
              fontVariant: ["tabular-nums"],
              textAlign: "right",
              color: token("foreground"),
              borderRadius: 3,
              borderWidth: 1,
              borderColor: "#3b82f6",
              backgroundColor: token("card"),
            }}
          />
          <Text
            style={{ fontSize: 10, fontVariant: ["tabular-nums"], color: token("muted-foreground") }}
          >
            {props.unit()}
          </Text>
        </View>
      </If>
      <If when={!props.editing()}>
        <View
          testID={props.testID}
          role="button"
          accessibilityLabel={props.label}
          tooltip={<Hint label={props.label} />}
          onPress={props.onStart}
          onContextMenu={(e) => props.onContextMenu(e.pagePosition)}
          style={{
            paddingLeft: 3,
            paddingRight: 3,
            borderRadius: 3,
            cursor: "pointer",
            backgroundColor: props.manual() ? "rgba(59,130,246,0.16)" : "transparent",
            transitionProperty: "colors",
            transitionDuration: 140,
            transitionTimingFunction: "ease-out",
          }}
          hoverStyle={{
            backgroundColor: props.manual() ? "rgba(59,130,246,0.28)" : "rgba(127,127,127,0.12)",
          }}
        >
          <Text
            style={{
              fontSize: 10,
              fontWeight: props.manual() ? "600" : "normal",
              fontVariant: ["tabular-nums"],
              color: props.manual() ? token("accent-foreground") : token("muted-foreground"),
            }}
          >
            {props.value()}
          </Text>
        </View>
      </If>
    </>
  );
}
