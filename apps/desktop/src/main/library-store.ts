import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultLibrary, normalizeCommandText, photoshop, record, ungrouped, validateLibrary, validName,
  type LibraryChange, type LibraryState
} from "@ps/protocol";

export function readData<T>(file: string, parse: (value: unknown) => T, fallback: () => T): T {
  if (!existsSync(file)) return fallback();
  // I/O 错误直接上报，只有内容损坏才备份。
  const text = readFileSync(file, "utf8");
  try { return parse(JSON.parse(text)); }
  catch {
    renameSync(file, existsSync(file + ".bak") ? file + "." + randomUUID() + ".bak" : file + ".bak");
    return fallback();
  }
}

export function writeData(file: string, data: unknown) {
  const temp = file + "." + randomUUID() + ".tmp";
  writeFileSync(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600, flush: true });
  renameSync(temp, file);
}

export class LibraryStore {
  private readonly file: string;
  current: LibraryState;
  constructor(userData: string) {
    this.file = join(userData, "library.json");
    this.current = readData(this.file, validateLibrary, () => defaultLibrary(true));
    if (!existsSync(this.file)) this.save(this.current);
  }
  get app() { return this.current.apps.find(a => a.id === photoshop)!; }

  seedBuiltins() {
    const seeded = new Set(this.current.seededBuiltins ?? defaultLibrary(true).seededBuiltins);
    const pending = defaultLibrary().apps[0].items.filter(item => !seeded.has(item.id));
    if (!pending.length) return;
    const next = structuredClone(this.current);
    const app = next.apps.find(a => a.id === photoshop)!;
    const ids = new Set(app.items.map(item => item.id));
    const used = new Set(app.items.flatMap(item => [item.name, item.trigger].map(normalizeCommandText)));
    for (const item of pending) {
      // 冲突也视为已处理，避免用户删除或改名后再次追加。
      seeded.add(item.id);
      const keys = [item.name, item.trigger].map(normalizeCommandText);
      if (ids.has(item.id) || keys.some(key => used.has(key))) continue;
      const group = app.groups.find(name => normalizeCommandText(name) === normalizeCommandText(item.group));
      if (group) item.group = group;
      else app.groups.splice(app.groups.indexOf(ungrouped), 0, item.group);
      app.items.push(item);
      for (const key of keys) used.add(key);
    }
    next.seededBuiltins = [...seeded];
    this.save(next);
  }

  save(state: LibraryState) {
    const next = validateLibrary(state);
    writeData(this.file, next);
    this.current = next;
  }

  change(change: LibraryChange) {
    if (!record(change)) throw new Error("操作无效");
    const next = structuredClone(this.current);
    const app = next.apps.find(a => a.id === photoshop)!;
    switch (change.kind) {
      case "save": {
        if (!record(change.item)) throw new Error("指令无效");
        const index = app.items.findIndex(i => i.id === change.item.id);
        const item = { ...change.item, source: app.items[index]?.source };
        if (index < 0) app.items.push(item);
        else app.items[index] = item;
        break;
      }
      case "delete": {
        const index = app.items.findIndex(i => i.id === change.id);
        if (index < 0) throw new Error("指令不存在");
        app.items.splice(index, 1);
        break;
      }
      case "group":
      case "deleteGroup": {
        if (!validName(change.name)) throw new Error("请输入分组名称");
        const previous = change.kind === "group" ? change.previous : change.name;
        const name = change.kind === "group" ? change.name.trim() : ungrouped;
        if (previous === undefined) app.groups.splice(app.groups.indexOf(ungrouped), 0, name);
        else {
          const index = app.groups.indexOf(previous);
          if (index < 0 || previous === ungrouped) throw new Error("无法更改此分组");
          if (change.kind === "group") app.groups[index] = name;
          else app.groups.splice(index, 1);
          for (const item of app.items) if (item.group === previous) item.group = name;
        }
        break;
      }
      default: throw new Error("操作无效");
    }
    this.save(next);
    return this.app;
  }

  remember(text: string) {
    const history = this.current.history.filter(h => h.appId !== photoshop || h.text !== text);
    history.unshift({ appId: photoshop, text, time: Date.now() });
    this.save({ ...this.current, history });
  }
}
