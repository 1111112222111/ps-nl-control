import { clampToolArgs, record, validName, type Command } from "./tools";

export const photoshop = "photoshop-2026";
export const ungrouped = "未分组";
// 只生成比较键。保留百分号、小数点和正负号，避免不同数值被当成同一条指令。
export const normalizeCommandText = (s: string) => s.normalize("NFKC").toLowerCase()
  .replace(/\s/gu, "")
  .replace(/(?!%|-(?=\d)|(?<=\d)\.(?=\d))\p{P}/gu, "");

export const modifiers = ["Ctrl", "Alt", "Shift", "Win"] as const;
export type Modifier = typeof modifiers[number];
export type ShortcutSpec = { modifiers: Modifier[]; key: string };
export const keyCodes: Readonly<Record<string, number>> = Object.freeze({
  ...Object.fromEntries(Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", c => [c, c.charCodeAt(0)])),
  ...Object.fromEntries(Array.from({length: 24}, (_, i) => ["F" + (i + 1), 112 + i])),
  Space: 32, Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Insert: 45,
  Home: 36, End: 35, PageUp: 33, PageDown: 34, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  "[": 219, "]": 221, "-": 189, "=": 187, ",": 188, ".": 190, "/": 191, "\\": 220, ";": 186, "'": 222
});

export function validateShortcut(value: unknown): ShortcutSpec {
  if (!record(value) || !Array.isArray(value.modifiers) || typeof value.key !== "string" ||
      !Object.hasOwn(keyCodes, value.key)) throw new Error("快捷键主键无效");
  const keys = value.modifiers;
  const ordered = modifiers.filter(m => keys.includes(m));
  if (ordered.length !== keys.length) throw new Error("修饰键重复或无效");
  return { modifiers: ordered, key: value.key };
}

type ItemBase = { id: string; name: string; trigger: string; group: string; enabled: boolean; source?: string };
export type LibraryItem = ItemBase & (
  | { type: "api"; command: Command }
  | { type: "shortcut"; shortcut: ShortcutSpec }
);
export type HistoryItem = { appId: string; text: string; time: number };
export type LibraryApp = { id: string; name: string; groups: string[]; items: LibraryItem[] };
export type LibraryState = { apps: LibraryApp[]; history: HistoryItem[] };
export type LibraryChange =
  | { kind: "save"; item: LibraryItem }
  | { kind: "delete"; id: string }
  | { kind: "group"; name: string; previous?: string }
  | { kind: "deleteGroup"; name: string };

export function defaultLibrary(): LibraryState {
  const items: LibraryItem[] = [];
  function add(id: string, group: string, name: string, trigger: string, command: Command) {
    items.push({ id, group, name, trigger, type: "api", enabled: true, command: clampToolArgs(command.action, command.args) });
  }
  add("pencil","工具","铅笔工具","切换铅笔",{ action:"switch_tool", args:{tool:"pencil"} });
  add("brush","工具","画笔工具","切换画笔",{ action:"switch_tool", args:{tool:"brush"} });
  add("eraser","工具","橡皮擦工具","切换橡皮擦",{ action:"switch_tool", args:{tool:"eraser"} });
  add("move","工具","移动工具","切换移动工具",{ action:"switch_tool", args:{tool:"move"} });
  add("create","图层","新建图层","新建空白图层",{ action:"layer_operation", args:{operation:"create"} });
  add("duplicate","图层","复制图层","复制当前图层",{ action:"layer_operation", args:{operation:"duplicate"} });
  add("opacity","图层","调整图层不透明度","不透明度设为 50%",{ action:"layer_operation", args:{operation:"opacity",opacity:50} });
  add("undo","编辑","撤销","撤销上一步",{ action:"history_operation", args:{operation:"undo"} });
  add("redo","编辑","重做","重做上一步",{ action:"history_operation", args:{operation:"redo"} });
  return { apps: [{ id: photoshop, name: "Photoshop 2026", groups: ["工具","图层","编辑",ungrouped], items }], history: [] };
}

function label(value: unknown): string {
  if (!validName(value) || !normalizeCommandText(value)) throw new Error("名称或触发语无效");
  return value.trim();
}

export function validateLibrary(data: unknown): LibraryState {
  if (!record(data) || !Array.isArray(data.apps) || !Array.isArray(data.history))
    throw new Error("指令库格式无效");
  const appIds = new Set<string>();
  const apps = data.apps.map((app: unknown): LibraryApp => {
    if (!record(app) || !validName(app.id) || appIds.has(app.id) || !Array.isArray(app.groups) || !Array.isArray(app.items))
      throw new Error("应用数据无效");
    appIds.add(app.id);
    const groups = app.groups.map(label);
    if (!groups.includes(ungrouped) || new Set(groups.map(normalizeCommandText)).size !== groups.length)
      throw new Error("分组缺失或重复");
    const ids = new Set<string>(), seen = new Set<string>();
    const items = app.items.map((entry: unknown): LibraryItem => {
      if (!record(entry) || !validName(entry.id) || ids.has(entry.id) || typeof entry.enabled !== "boolean" ||
          typeof entry.group !== "string" || !groups.includes(entry.group) ||
          (entry.source !== undefined && !validName(entry.source))) throw new Error("指令数据无效");
      ids.add(entry.id);
      const name = label(entry.name);
      const trigger = entry.trigger === undefined || (typeof entry.trigger === "string" && !entry.trigger.trim())
        ? "" : label(entry.trigger);
      for (const key of [name, trigger].filter(Boolean).map(normalizeCommandText)) {
        if (seen.has(key)) throw new Error("指令名称或触发语重复");
        seen.add(key);
      }
      const base = { id: entry.id, name, trigger, group: entry.group, enabled: entry.enabled,
        ...(entry.source ? { source: entry.source } : {}) };
      if (entry.type === "shortcut") return { ...base, type: entry.type, shortcut: validateShortcut(entry.shortcut) };
      if (entry.type === "api" && record(entry.command))
        return { ...base, type: entry.type, command: clampToolArgs(entry.command.action, entry.command.args) };
      throw new Error("指令类型无效");
    });
    return { id: app.id, name: label(app.name), groups, items };
  });
  if (!appIds.has(photoshop)) throw new Error("缺少 Photoshop 指令库");
  const history = data.history.map((h: unknown): HistoryItem => {
    if (!record(h) || typeof h.appId !== "string" || !appIds.has(h.appId) || typeof h.text !== "string" ||
        !h.text.trim() || h.text.length > 1000 || typeof h.time !== "number" || !Number.isSafeInteger(h.time))
      throw new Error("历史记录无效");
    return { appId: h.appId, text: h.text, time: h.time };
  });
  return { apps, history: history.slice(0, 20) };
}
