import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from "electron";
import { photoshop, validateConfig, record, type Config, type Status } from "@ps/protocol";
import type { Controller } from "./core/controller";
import type { ConfigStore } from "./config-store";

export function applyConfig(next: Config, registered: string, bind: (key: string) => boolean,
  unregister: (key: string) => void, store: Pick<ConfigStore, "save">) {
  const changed = registered !== next.hotkey;
  if (changed && !bind(next.hotkey)) throw new Error("无法注册热键，请检查格式或更换组合键");
  try { store.save(next); }
  catch {
    if (changed) unregister(next.hotkey);
    throw new Error("写入用户配置失败，热键未更改");
  }
  if (changed && registered) unregister(registered);
  return next.hotkey;
}

export function registerIpc(ipc: IpcMain, bar: BrowserWindow, workspace: () => BrowserWindow | undefined,
  openWorkspace: () => void, fill: (text: string) => void, controller: Controller, store: ConfigStore,
  status: () => Status, apply: (config: Config) => void, hotkeyError: () => string,
  onPin?: (pinned: boolean) => void) {
  function guard(event: IpcMainInvokeEvent, window?: BrowserWindow) {
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) throw new Error("窗口无权执行此操作");
  }
  const { library } = store;
  let lastBarHeight = 0;
  let pinned = false;
  ipc.handle("status", event => { guard(event, bar); return status(); });
  ipc.handle("hide", event => { guard(event, bar); bar.hide(); });
  ipc.handle("pin", (event, value) => {
    guard(event, bar);
    if (typeof value === "boolean") pinned = value;
    onPin?.(pinned);
    return pinned;
  });
  ipc.handle("modal-overlay", (event, open) => {
    const win = workspace();
    guard(event, win);
    if (win && typeof open === "boolean" && typeof win.setTitleBarOverlay === "function") {
      try { win.setTitleBarOverlay({ color: open ? "#dbdde1" : "#ffffff", symbolColor: "#475062" }); }
      catch { /* 忽略不支持 titleBarOverlay 的平台 */ }
    }
  });
  ipc.handle("height", (event, height) => {
    guard(event, bar);
    if (Number.isFinite(height)) {
      const clamped = Math.min(540, Math.max(96, Math.ceil(height)));
      if (clamped !== lastBarHeight) {
        lastBarHeight = clamped;
        // 固定宽度并使用 setContentSize，避免 Windows DPI 缩放下每次重开导致窗口变大。
        bar.setContentSize(500, clamped);
      }
    }
  });
  ipc.handle("workspace", event => { guard(event, bar); bar.hide(); openWorkspace(); });
  ipc.handle("submit", (event, text) => {
    guard(event, bar);
    if (typeof text === "string") return controller.submit({ source: "text", text });
    throw new Error("无效输入");
  });
  ipc.handle("history", (event, open) => {
    guard(event, bar);
    if (typeof open === "boolean" && open !== store.current.historyOpen)
      store.save({ ...store.current, historyOpen: open });
    return { open: store.current.historyOpen, items: library.current.history.filter(h => h.appId === photoshop) };
  });
  ipc.handle("test", (event, text, id) => {
    guard(event, event.sender === bar.webContents ? bar : workspace());
    return controller.testCommand(text, id);
  });
  ipc.handle("library", event => { guard(event, workspace()); return library.app; });
  ipc.handle("change", (event, change) => { guard(event, workspace()); return library.change(change); });
  ipc.handle("fill", (event, id) => {
    guard(event, workspace());
    const item = library.app.items.find(i => i.id === id);
    if (item?.enabled) fill(item.trigger || item.name);
  });
  ipc.handle("generate", (event, text) => { guard(event, workspace()); return controller.generate(text); });
  ipc.handle("read-config", event => {
    guard(event, workspace());
    const { llm: { apiKey, ...llm }, migratedAliasesToLibrary, ...rest } = store.current;
    return { config: { ...rest, llm }, hasKey: !!apiKey, warning: hotkeyError() };
  });
  ipc.handle("save-config", (event, value) => {
    guard(event, workspace());
    try {
      if (!record(value) || !record(value.llm)) throw new Error("配置格式无效");
      const current = store.current;
      const supplied = Object.hasOwn(value.llm, "apiKey");
      const next = validateConfig({ ...value, historyOpen: current.historyOpen,
        migratedAliasesToLibrary: current.migratedAliasesToLibrary,
        llm: { ...value.llm, apiKey: supplied ? value.llm.apiKey : current.llm.apiKey } });
      if (!supplied && current.llm.apiKey && next.llm.baseUrl !== current.llm.baseUrl)
        throw new Error("修改 API 地址后，请重新输入或移除原密钥");
      apply(next);
      bar.webContents.send("status", status());
      return { ok: true, hasKey: !!next.llm.apiKey };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "保存设置失败" };
    }
  });
}
