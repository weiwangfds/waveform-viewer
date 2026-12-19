import { Scroll, Text, token, View, type Accessor } from "nsh";
import { t } from "nsh/i18n";
import type { AnnotationState, WaveAnnotation } from "./scopeData";
import { annotationShapeLabel, annotationTimeLabel } from "./scope/annotations";
import { Hint, Icon } from "./ui/Icon";

const iconButtonStyle = {
  width: 26,
  height: 24,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  borderRadius: 6,
  cursor: "pointer" as const,
};

export interface AnnotationPanelProps {
  annotations: Accessor<AnnotationState>;
  range: Accessor<[number, number]>;
  onJump: (annotation: WaveAnnotation) => void;
  onEdit: (id: number) => void;
  onDelete: (id: number) => void;
}

export function AnnotationPanel(props: AnnotationPanelProps) {
  return (
    <View
      testID="annotation-panel"
      class="bg-card border border-border shadow-lg"
      style={{
        position: "absolute",
        right: 10,
        top: 10,
        width: 318,
        maxHeight: 420,
        flexDirection: "column",
        gap: 7,
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 9,
        paddingBottom: 9,
        borderRadius: 10,
        overflow: "hidden",
        zIndex: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text class="text-card-foreground" style={{ fontSize: 12, fontWeight: "700", color: token("card-foreground") }}>
            {t("scope.annotations")}
          </Text>
          <Text
            testID="annotation-count"
            class="text-muted-foreground"
            style={{ fontSize: 10, fontWeight: "600", color: token("muted-foreground") }}
          >
            {t("scope.annotationCount", { count: props.annotations().items.length })}
          </Text>
        </View>
        <Text class="text-muted-foreground" style={{ fontSize: 10, color: token("muted-foreground") }}>
          {t("scope.annotationRightClick")}
        </Text>
      </View>

      {props.annotations().items.length === 0 ? (
        <Text
          testID="annotation-empty"
          class="text-muted-foreground"
          style={{ fontSize: 11, lineHeight: 17, color: token("muted-foreground") }}
        >
          {t("scope.annotationEmpty")}
        </Text>
      ) : (
        <Scroll style={{ maxHeight: 330 }}>
          <View style={{ flexDirection: "column", gap: 2 }}>
            <Each of={props.annotations().items} key={(annotation) => annotation.id}>
              {(annotation) => {
                const a = annotation();
                const name = a.text || annotationShapeLabel(a.shape);
                return (
                  <View
                    testID={`annotation-item-${a.id}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingTop: 5,
                      paddingBottom: 5,
                      borderBottomWidth: 1,
                      borderBottomColor: "rgba(127,127,127,0.14)",
                    }}
                  >
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: a.color }} />
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text
                        testID={`annotation-text-${a.id}`}
                        class="text-foreground"
                        style={{ fontSize: 12, fontWeight: "600", color: token("foreground") }}
                      >
                        {name}
                      </Text>
                      <Text
                        testID={`annotation-time-${a.id}`}
                        class="text-muted-foreground"
                        style={{ fontSize: 10, color: token("muted-foreground") }}
                      >
                        {annotationTimeLabel(a, props.range()[1] - props.range()[0])}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID={`annotation-jump-${a.id}`}
                      accessibilityLabel={t("scope.jumpAnnotationLabel", { name })}
                      tooltip={<Hint label={t("scope.jumpAnnotation")} />}
                      onPress={() => props.onJump(a)}
                      style={iconButtonStyle}
                      hoverStyle={{ backgroundColor: "rgba(59,130,246,0.14)" }}
                      activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                    >
                      <Icon name="locate" size={13} color="foreground" />
                    </View>
                    <View
                      role="button"
                      testID={`annotation-edit-${a.id}`}
                      accessibilityLabel={t("scope.editAnnotationLabel", { name })}
                      tooltip={<Hint label={t("scope.editAnnotation")} />}
                      onPress={() => props.onEdit(a.id)}
                      style={iconButtonStyle}
                      hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
                      activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                    >
                      <Icon name="rename" size={13} color="foreground" />
                    </View>
                    <View
                      role="button"
                      testID={`annotation-delete-${a.id}`}
                      accessibilityLabel={t("scope.deleteAnnotationLabel", { name })}
                      tooltip={<Hint label={t("scope.deleteAnnotation")} />}
                      onPress={() => props.onDelete(a.id)}
                      style={iconButtonStyle}
                      hoverStyle={{ backgroundColor: "rgba(220,38,38,0.14)" }}
                      activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
                    >
                      <Icon name="trash" size={13} color="foreground" />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      )}
    </View>
  );
}
