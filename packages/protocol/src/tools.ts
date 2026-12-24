export const tools = {
  brush: "画笔", pencil: "铅笔", eraser: "橡皮擦", move: "移动",
  lasso: "套索", zoom: "缩放", hand: "抓手", eyedropper: "吸管",
  crop: "裁剪", text: "文字", pen: "钢笔", gradient: "渐变", clone: "仿制图章"
};
export type Tool = keyof typeof tools;
export const blends = {
  normal: "正常", multiply: "正片叠底", screen: "滤色", overlay: "叠加",
  softLight: "柔光", hardLight: "强光", darken: "变暗", lighten: "变亮",
  color: "颜色", luminosity: "明度", difference: "差值"
};
export type Preset = { presetName: string; group?: string };
export const properties = ["size", "opacity", "flow", "hardness"] as const;
export type Brush = Partial<Record<typeof properties[number], number>>;
type Layer =
  | { operation: "create"; name?: string; blendMode?: keyof typeof blends }
  | { operation: "duplicate" | "toggle_visibility" | "show" | "hide" | "add_mask" | "merge_visible" | "merge_down" | "convert_smart_object" }
  | { operation: "select"; name: string }
  | { operation: "opacity"; opacity: number; relative?: boolean };
type Args = {
  switch_tool: { tool: Tool };
  select_brush_preset: Preset;
  set_brush_properties: Brush & { relative?: boolean };
  layer_operation: Layer;
  selection_operation: { operation: "select_all" | "deselect" | "invert" };
  view_operation:
    | { operation: "actual_pixels" | "fit_screen" }
    | { operation: "zoom"; percent: number; relative?: boolean };
  history_operation: { operation: "undo" | "redo"; steps?: number };
  get_context: Record<string, never>;
  get_brush_presets: Record<string, never>;
};
export type Action = keyof Args;
export type Command = { [A in Action]: { action: A; args: Args[A] } }[Action];

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function validName(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 512 && !/[\x00-\x1f]/.test(value);
}
export function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) throw new Error("参数必须是有限数字");
  return Math.min(max, Math.max(min, value));
}
function invalid(): never { throw new Error("不支持的指令或参数无效"); }

// 相对值保留符号，执行器读取实时状态后再次限制最终值。
export function clampToolArgs(action: unknown, input: unknown): Command {
  if (!record(input)) return invalid();
  const args = { ...input };
  function allow(...keys: string[]) {
    if (Object.keys(args).some(k => !keys.includes(k))) invalid();
  }
  function number(key: string, min: number, max: number) {
    const n = args[key];
    if (typeof n !== "number") return invalid();
    args[key] = clamp(n, args.relative ? -max : min, max);
  }
  if ("relative" in args && typeof args.relative !== "boolean") invalid();
  switch (action) {
    case "switch_tool":
      allow("tool");
      if (typeof args.tool !== "string" || !Object.hasOwn(tools, args.tool)) invalid();
      break;
    case "select_brush_preset":
      allow("presetName", "group");
      if (!validName(args.presetName) || ("group" in args && !validName(args.group))) invalid();
      break;
    case "set_brush_properties":
      allow(...properties, "relative");
      if (!properties.some(k => k in args)) invalid();
      for (const k of properties) if (k in args) number(k, k === "size" ? 1 : 0, k === "size" ? 5000 : 100);
      break;
    case "layer_operation":
      switch (args.operation) {
        case "create":
          allow("operation", "name", "blendMode");
          if ("name" in args && !validName(args.name)) invalid();
          if ("blendMode" in args && (typeof args.blendMode !== "string" || !Object.hasOwn(blends, args.blendMode))) invalid();
          break;
        case "select":
          allow("operation", "name");
          if (!validName(args.name)) invalid();
          break;
        case "opacity":
          allow("operation", "opacity", "relative");
          number("opacity", 0, 100);
          break;
        case "duplicate": case "toggle_visibility": case "show": case "hide":
        case "add_mask": case "merge_visible": case "merge_down": case "convert_smart_object":
          allow("operation");
          break;
        default: invalid();
      }
      break;
    case "selection_operation":
      allow("operation");
      if (args.operation !== "select_all" && args.operation !== "deselect" && args.operation !== "invert") invalid();
      break;
    case "view_operation":
      if (args.operation === "actual_pixels" || args.operation === "fit_screen") {
        allow("operation");
      } else if (args.operation === "zoom") {
        allow("operation", "percent", "relative");
        number("percent", 1, 3200);
      } else invalid();
      break;
    case "history_operation":
      allow("operation", "steps");
      if (args.operation !== "undo" && args.operation !== "redo") invalid();
      if ("steps" in args) {
        if (!Number.isInteger(args.steps)) invalid();
        number("steps", 1, 20);
      } else args.steps = 1;
      break;
    case "get_context": case "get_brush_presets":
      allow();
      break;
    default: return invalid();
  }
  return { action, args } as Command;
}
