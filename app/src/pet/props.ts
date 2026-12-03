import type { PetActivity } from "../lib/types";
import type { ActivityPose } from "./atlas";
import type { CharacterBox } from "./overlays";
import props from "./art/props.json";

const PROP_KEYS: Partial<Record<PetActivity, keyof typeof props>> = {
  work: "laptop", focus: "laptop", sit: "cushion", eat: "bowl", drink: "cup", lie: "pillow", sleep: "quilt",
};

export function drawProp(ctx: CanvasRenderingContext2D, box: CharacterBox, pose: ActivityPose, neck: number) {
  const a = pose.prop;
  if (!a) return;
  const key = PROP_KEYS[a];
  if (!key) return;
  const dy = ["sit","lie","sleep"].includes(a) ? 0 : Math.min(0.06, Math.max(-0.12, neck - 0.76));
  ctx.save();
  ctx.lineJoin = "round";
  const shapes = props[key] as [string, number[]][];
  shapes.forEach(([color, path], i) => {
    ctx.beginPath();
    for (let j = 0; j < path.length; j += 2) {
      const x = box.x + path[j]! * 0.01 * box.w;
      const y = box.y + (path[j + 1]! * 0.01 + dy) * box.h;
      if (j === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = key === "laptop" && i === 2 && pose.phase % 4 >= 2 ? "#c6e8da" : "#" + color;
    ctx.fill();
    ctx.strokeStyle = "#423f43";
    ctx.lineWidth = Math.max(0.75, box.w / 96);
    ctx.stroke();
  });
  ctx.restore();
}
