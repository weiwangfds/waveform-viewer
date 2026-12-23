import { Canvas, Text, token } from "nsh";
import { Tooltip } from "nsh/base";
import { resolveTheme } from "nsh-o11y";

export type IconName =
  | "light"
  | "dark"
  | "system"
  | "separate"
  | "merge"
  | "auto"
  | "smooth"
  | "box"
  | "pin"
  | "annotate"
  | "measure"
  | "spectrum"
  | "report"
  | "trigger"
  | "histogram"
  | "math"
  | "reset"
  | "back"
  | "rename"
  | "tag"
  | "trash"
  | "refresh"
  | "popout"
  | "locate"
  | "search"
  | "close"
  | "upload"
  | "sidebar"
  | "grid"
  | "more"
  | "download"
  | "folder"
  | "folderOpen"
  | "chevronRight"
  | "chevronDown"
  | "plus";

export interface IconProps {
  name: IconName;
  size?: number;
  color?: "foreground" | "muted" | "inverse" | "accent" | "danger";
}

export function Icon(props: IconProps) {
  const size = props.size ?? 16;
  return (
    <Canvas
      style={{ width: size, height: size, pointerEvents: "none" }}
      draw={(cx, { width, height }) => {
        const t = resolveTheme(undefined, "system-ui", 11);
        const color = props.color === "danger" ? token("destructive") : props.color === "accent" ? token("accent-foreground") : props.color === "inverse" ? "#ffffff" : props.color === "muted" ? t.muted : t.text;
        const unit = Math.min(width, height) / 16;
        cx.save();
        cx.scale(unit, unit);
        cx.strokeStyle = color;
        cx.fillStyle = color;
        cx.lineWidth = 1.45;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        const stroke = () => cx.stroke();
        const line = (x1: number, y1: number, x2: number, y2: number) => {
          cx.beginPath();
          cx.moveTo(x1, y1);
          cx.lineTo(x2, y2);
          stroke();
        };
        switch (props.name) {
          case "light": {
            cx.beginPath();
            cx.arc(8, 8, 2.7, 0, Math.PI * 2);
            stroke();
            for (let i = 0; i < 8; i++) {
              const a = (i * Math.PI) / 4;
              line(8 + Math.cos(a) * 4.7, 8 + Math.sin(a) * 4.7, 8 + Math.cos(a) * 6.6, 8 + Math.sin(a) * 6.6);
            }
            break;
          }
          case "dark": {
            cx.beginPath();
            cx.moveTo(10.4, 2.3);
            cx.bezierCurveTo(6.5, 2.7, 3.7, 5.7, 3.7, 9.1);
            cx.bezierCurveTo(3.7, 12.3, 6.3, 14.5, 9.3, 14.5);
            cx.bezierCurveTo(11.3, 14.5, 13.2, 13.4, 14.2, 11.7);
            cx.bezierCurveTo(10.5, 12.3, 7.4, 9.8, 7.4, 6.8);
            cx.bezierCurveTo(7.4, 4.7, 8.5, 3.2, 10.4, 2.3);
            cx.closePath();
            cx.fill();
            break;
          }
          case "system": {
            cx.beginPath();
            cx.roundRect(1.8, 2.6, 12.4, 8.8, 1.4);
            stroke();
            line(8, 11.4, 8, 13.7);
            line(5.2, 13.8, 10.8, 13.8);
            break;
          }
          case "separate": {
            cx.beginPath();
            cx.roundRect(2, 2, 12, 3, 1);
            stroke();
            cx.beginPath();
            cx.roundRect(2, 6.5, 12, 3, 1);
            stroke();
            cx.beginPath();
            cx.roundRect(2, 11, 12, 3, 1);
            stroke();
            break;
          }
          case "merge": {
            cx.beginPath();
            cx.moveTo(2.2, 3);
            cx.lineTo(6.4, 3);
            cx.lineTo(10.2, 6.4);
            cx.lineTo(13.8, 6.4);
            cx.moveTo(2.2, 13);
            cx.lineTo(6.4, 13);
            cx.lineTo(10.2, 9.6);
            cx.lineTo(13.8, 9.6);
            stroke();
            break;
          }
          case "auto": {
            line(2.3, 2.8, 13.7, 2.8);
            line(2.3, 13.2, 13.7, 13.2);
            cx.beginPath();
            cx.moveTo(8, 4.2);
            cx.lineTo(8, 11.8);
            cx.moveTo(5.9, 6.3);
            cx.lineTo(8, 4.2);
            cx.lineTo(10.1, 6.3);
            cx.moveTo(5.9, 9.7);
            cx.lineTo(8, 11.8);
            cx.lineTo(10.1, 9.7);
            stroke();
            break;
          }
          case "smooth": {
            cx.beginPath();
            cx.moveTo(2.2, 10.4);
            cx.bezierCurveTo(4.6, 2.2, 6.6, 2.2, 8.0, 8.0);
            cx.bezierCurveTo(9.4, 13.8, 11.4, 13.8, 13.8, 5.6);
            stroke();
            cx.beginPath();
            cx.arc(2.3, 10.4, 1.15, 0, Math.PI * 2);
            cx.arc(13.7, 5.6, 1.15, 0, Math.PI * 2);
            cx.fill();
            break;
          }
          case "annotate": {
            cx.beginPath();
            cx.moveTo(2, 14);
            cx.lineTo(3, 10);
            cx.lineTo(11.4, 1.6);
            cx.lineTo(14.4, 4.6);
            cx.lineTo(6, 13);
            cx.closePath();
            stroke();
            line(9.7, 3.3, 12.7, 6.3);
            line(9, 14, 14, 14);
            break;
          }
          case "pin": {
            cx.setLineDash([2, 2]);
            cx.beginPath();
            cx.roundRect(1, 1, 14, 14, 2);
            stroke();
            cx.setLineDash([]);
            cx.beginPath();
            cx.arc(8, 7, 2.2, Math.PI, 2 * Math.PI);
            stroke();
            cx.fillRect(4.6, 7, 6.8, 5);
            break;
          }
          case "box": {
            cx.setLineDash([2.1, 1.7]);
            cx.beginPath();
            cx.roundRect(2.2, 3, 11.6, 10, 1.2);
            stroke();
            cx.setLineDash([]);
            line(5.5, 8, 10.5, 8);
            line(8, 5.5, 8, 10.5);
            break;
          }
          case "measure": {
            cx.beginPath();
            cx.roundRect(1.8, 4.4, 12.4, 7.2, 1.3);
            stroke();
            line(4.7, 4.4, 4.7, 7.4);
            line(7.4, 4.4, 7.4, 6.4);
            line(10.1, 4.4, 10.1, 7.4);
            break;
          }
          case "spectrum": {
            line(2.2, 13.3, 13.8, 13.3);
            line(3.4, 13.1, 3.4, 8.6);
            line(5.9, 13.1, 5.9, 4.8);
            line(8.4, 13.1, 8.4, 9.8);
            line(10.9, 13.1, 10.9, 6.6);
            line(13.1, 13.1, 13.1, 11.2);
            break;
          }
          case "trigger": {
            line(2.2, 12.9, 13.8, 12.9);
            cx.beginPath();
            cx.moveTo(2.4, 11.2);
            cx.lineTo(6.0, 11.2);
            cx.lineTo(6.0, 4.5);
            cx.lineTo(13.8, 4.5);
            stroke();
            cx.beginPath();
            cx.arc(6.0, 7.8, 1.5, 0, Math.PI * 2);
            cx.fill();
            break;
          }
          case "histogram": {
            line(2.4, 13.3, 13.6, 13.3);
            cx.beginPath();
            cx.roundRect(3.2, 8.2, 2.0, 5.1, 0.4);
            cx.roundRect(6.4, 4.6, 2.0, 8.7, 0.4);
            cx.roundRect(9.6, 6.8, 2.0, 6.5, 0.4);
            stroke();
            break;
          }
          case "math": {
            line(2.2, 8, 13.8, 8);
            line(8, 2.4, 8, 13.6);
            cx.beginPath();
            cx.moveTo(2.6, 5.4);
            cx.bezierCurveTo(4.4, 2.8, 5.9, 2.8, 7.0, 8.0);
            cx.bezierCurveTo(8.1, 13.2, 9.8, 13.2, 13.4, 5.6);
            stroke();
            break;
          }
          case "reset": {
            cx.beginPath();
            cx.arc(8, 8, 4.9, -Math.PI * 0.25, Math.PI * 1.25);
            stroke();
            cx.beginPath();
            cx.moveTo(9.7, 1.7);
            cx.lineTo(11.7, 4.1);
            cx.lineTo(8.7, 5.1);
            cx.stroke();
            break;
          }
          case "back": {
            line(13, 8, 3.4, 8);
            cx.beginPath();
            cx.moveTo(7.2, 4.2);
            cx.lineTo(3.4, 8);
            cx.lineTo(7.2, 11.8);
            stroke();
            break;
          }
          case "rename": {
            cx.beginPath();
            cx.moveTo(2.6, 13.4);
            cx.lineTo(3.4, 10.1);
            cx.lineTo(10.6, 2.9);
            cx.lineTo(13.1, 5.4);
            cx.lineTo(5.9, 12.6);
            cx.closePath();
            stroke();
            line(9.5, 4, 12, 6.5);
            break;
          }
          case "tag": {
            cx.beginPath();
            cx.moveTo(2.4, 7.6);
            cx.lineTo(2.4, 2.7);
            cx.lineTo(7.3, 2.7);
            cx.lineTo(13.5, 8.9);
            cx.lineTo(8.7, 13.7);
            cx.closePath();
            stroke();
            cx.beginPath();
            cx.arc(5.1, 5.2, 1.05, 0, Math.PI * 2);
            cx.fill();
            break;
          }
          case "trash": {
            line(2.8, 4.1, 13.2, 4.1);
            line(6.1, 4.1, 6.1, 2.5);
            line(9.9, 4.1, 9.9, 2.5);
            cx.beginPath();
            cx.moveTo(4.3, 4.4);
            cx.lineTo(4.9, 13.4);
            cx.lineTo(11.1, 13.4);
            cx.lineTo(11.7, 4.4);
            stroke();
            line(6.7, 6.2, 6.9, 11.5);
            line(9.3, 6.2, 9.1, 11.5);
            break;
          }
          case "popout": {
            cx.beginPath();
            cx.moveTo(6.4, 3.2);
            cx.lineTo(2.8, 3.2);
            cx.lineTo(2.8, 13.2);
            cx.lineTo(12.8, 13.2);
            cx.lineTo(12.8, 9.6);
            stroke();
            line(7.8, 8.2, 13.6, 2.4);
            line(9.4, 2.2, 13.8, 2.2);
            line(13.8, 2.2, 13.8, 6.6);
            break;
          }
          case "refresh": {
            cx.beginPath();
            cx.arc(8, 8, 4.9, -Math.PI * 0.35, Math.PI * 1.35);
            stroke();
            cx.beginPath();
            cx.moveTo(11.4, 2.4);
            cx.lineTo(12.2, 5.4);
            cx.lineTo(9.2, 5.7);
            stroke();
            break;
          }
          case "report": {
            cx.beginPath();
            cx.roundRect(3, 1.8, 10, 12.4, 1.4);
            stroke();
            line(5.2, 5.6, 10.8, 5.6);
            line(5.2, 8.2, 10.8, 8.2);
            line(5.2, 10.8, 8.8, 10.8);
            break;
          }
          case "locate": {
            cx.beginPath();
            cx.arc(8, 8, 4.2, 0, Math.PI * 2);
            stroke();
            cx.beginPath();
            cx.arc(8, 8, 1.2, 0, Math.PI * 2);
            cx.fill();
            line(8, 1.4, 8, 4.2);
            line(8, 11.8, 8, 14.6);
            line(1.4, 8, 4.2, 8);
            line(11.8, 8, 14.6, 8);
            break;
          }
          case "search": {
            cx.beginPath();
            cx.arc(7.2, 7.2, 4.3, 0, Math.PI * 2);
            stroke();
            line(10.4, 10.4, 13.6, 13.6);
            break;
          }
          case "close": {
            line(3.8, 3.8, 12.2, 12.2);
            line(12.2, 3.8, 3.8, 12.2);
            break;
          }
          case "sidebar": {
            cx.beginPath();
            cx.roundRect(1.6, 2.3, 12.8, 11.4, 2);
            stroke();
            line(6, 2.5, 6, 13.5);
            break;
          }
          case "grid": {
            for (const x of [2, 9.2]) for (const y of [2, 9.2]) {
              cx.beginPath();
              cx.roundRect(x, y, 4.8, 4.8, 1);
              stroke();
            }
            break;
          }
          case "more": {
            for (const x of [3, 8, 13]) {
              cx.beginPath();
              cx.arc(x, 8, 1.2, 0, Math.PI * 2);
              cx.fill();
            }
            break;
          }
          case "upload": {
            line(8, 2, 8, 10);
            line(4.7, 5.3, 8, 2);
            line(11.3, 5.3, 8, 2);
            cx.beginPath();
            cx.moveTo(2.2, 10);
            cx.lineTo(2.2, 13.5);
            cx.lineTo(13.8, 13.5);
            cx.lineTo(13.8, 10);
            stroke();
            break;
          }
          case "download": {
            line(8, 2.4, 8, 9.8);
            cx.beginPath();
            cx.moveTo(4.9, 7.2);
            cx.lineTo(8, 10.3);
            cx.lineTo(11.1, 7.2);
            stroke();
            cx.beginPath();
            cx.moveTo(2.8, 10.8);
            cx.lineTo(2.8, 13.2);
            cx.lineTo(13.2, 13.2);
            cx.lineTo(13.2, 10.8);
            stroke();
            break;
          }
          case "folder": {
            cx.beginPath();
            cx.moveTo(1.9, 12.8);
            cx.lineTo(1.9, 3.6);
            cx.lineTo(6.2, 3.6);
            cx.lineTo(7.6, 5.2);
            cx.lineTo(14.1, 5.2);
            cx.lineTo(14.1, 12.8);
            cx.closePath();
            stroke();
            break;
          }
          case "folderOpen": {
            cx.beginPath();
            cx.moveTo(1.9, 12.8);
            cx.lineTo(1.9, 3.6);
            cx.lineTo(6.2, 3.6);
            cx.lineTo(7.6, 5.2);
            cx.lineTo(12.4, 5.2);
            cx.lineTo(12.4, 7.2);
            cx.moveTo(1.9, 12.8);
            cx.lineTo(3.8, 7.2);
            cx.lineTo(14.3, 7.2);
            cx.lineTo(12.6, 12.8);
            cx.lineTo(1.9, 12.8);
            stroke();
            break;
          }
          case "chevronRight": {
            cx.beginPath();
            cx.moveTo(6.2, 3.6);
            cx.lineTo(10.6, 8);
            cx.lineTo(6.2, 12.4);
            stroke();
            break;
          }
          case "chevronDown": {
            cx.beginPath();
            cx.moveTo(3.6, 6.2);
            cx.lineTo(8, 10.6);
            cx.lineTo(12.4, 6.2);
            stroke();
            break;
          }
          case "plus": {
            line(8, 3.2, 8, 12.8);
            line(3.2, 8, 12.8, 8);
            break;
          }
        }
        cx.restore();
      }}
    />
  );
}

export function Hint(props: { label: string }) {
  return (
    <Tooltip
      placement="top"
      delay={350}
      class="bg-card border border-border shadow-lg"
      style={{
        paddingLeft: 8,
        paddingRight: 8,
        paddingTop: 4,
        paddingBottom: 4,
        borderRadius: 6,
      }}
    >
      <Text class="text-card-foreground" style={{ fontSize: 11, fontWeight: "500" }}>
        {props.label}
      </Text>
    </Tooltip>
  );
}
