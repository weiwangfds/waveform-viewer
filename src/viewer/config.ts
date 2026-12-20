export const segmentedStyle = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 2,
  padding: 3,
  borderRadius: 10,
  borderWidth: 1,
  borderColor: "rgba(127,127,127,0.14)",
  backgroundColor: "rgba(127,127,127,0.07)",
};

export const segmentButtonStyle = {
  minWidth: 36,
  paddingLeft: 11,
  paddingRight: 11,
  paddingTop: 5,
  paddingBottom: 5,
  borderRadius: 7,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

export const iconButtonStyle = {
  width: 32,
  height: 30,
  paddingLeft: 0,
  paddingRight: 0,
  paddingTop: 0,
  paddingBottom: 0,
  borderRadius: 8,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

export const iconSegmentButtonStyle = {
  width: 30,
  height: 26,
  paddingLeft: 0,
  paddingRight: 0,
  paddingTop: 0,
  paddingBottom: 0,
  borderRadius: 7,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};

export const CHANNEL_NAMES_KEY = "channel-names";
export const AUTO_RANGE_KEY = "auto-range";
export const SMOOTH_KEY = "wave-smooth";

export const LANE_TRANSITION = {
  duration: 220,
  create: { type: "easeOut" as const, property: "opacity" as const, duration: 180 },
  update: { type: "easeInEaseOut" as const, duration: 220 },
  delete: { type: "easeIn" as const, property: "opacity" as const, duration: 140 },
};
