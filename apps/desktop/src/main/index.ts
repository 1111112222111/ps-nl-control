import { app, dialog, globalShortcut, ipcMain, type BrowserWindow, type Tray } from "electron";
import { type Status } from "@ps/protocol";
import { PhotoshopAdapter } from "./core/ps-adapter";
import { PsServer } from "./core/ws-server";
import { Controller } from "./core/controller";
import { ConfigStore } from "./config-store";
import { createTray } from "./tray";
import { createWindow, showBar } from "./window";
import { sendHotkey } from "./win-hotkey-sender";
import { registerIpc, applyConfig } from "./ipc";
import { log } from "./logger";

let tray: Tray | undefined;
const server = new PsServer();
async function main() {
  let store: ConfigStore;
  try { store = new ConfigStore(app.getPath("userData")); }
  catch {
    log("config_error");
    throw new Error("无法读写配置或指令库，请检查用户数据目录");
  }
  const bar = createWindow("command-bar");
  let workspace: BrowserWindow | undefined;
  const openWorkspace = () => {
    if (!workspace) {
      const win = workspace = createWindow("workspace");
      win.once("ready-to-show", () => win.show());
      win.on("closed", () => { workspace = undefined; });
    } else {
      workspace.show();
      workspace.focus();
    }
  };
  const show = () => showBar(bar);
  let quitting = false;
  let pinned = false;
  app.on("before-quit", () => { quitting = true; });
  bar.on("close", event => {
    if (!quitting) { event.preventDefault(); bar.hide(); }
  });
  bar.on("blur", () => {
    if (!pinned && !quitting && bar.isVisible()) bar.hide();
  });
  const adapter = new PhotoshopAdapter(server, () => {
    if (!bar.isDestroyed()) bar.webContents.send("status", status());
  });
  const status = (): Status => ({
    connected: adapter.connected, count: adapter.presets.length,
    autoHideMs: store.current.autoHideMs, hasKey: !!store.current.llm.apiKey
  });
  const controller = new Controller(adapter, () => store.current, undefined, store.library, async spec => {
    bar.hide();
    try { return await sendHotkey(spec); }
    catch (e) {
      if (!quitting && !bar.isDestroyed()) {
        bar.show();
        bar.focus();
        bar.webContents.send("restore-error", e instanceof Error ? e.message : "快捷键发送失败");
      }
      throw e;
    }
  });
  let registered = "";
  const hotkeyError = () => registered ? "" : "热键注册失败，可能被系统占用。请更换组合键，或通过托盘唤起。";
  function bind(key: string) {
    try { return globalShortcut.register(key, show); } catch { return false; }
  }
  registerIpc(ipcMain, bar, () => workspace, openWorkspace, text => showBar(bar, text),
    controller, store, status, next => {
      registered = applyConfig(next, registered, bind, key => globalShortcut.unregister(key), store);
    }, hotkeyError, next => { pinned = next; });
  await server.start();
  tray = createTray(show, openWorkspace);
  if (bind(store.current.hotkey)) registered = store.current.hotkey;
  else openWorkspace();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(main).catch(error => {
    dialog.showErrorBox("PS 指令启动失败", error.message);
    app.quit();
  });
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    tray?.destroy();
    void server.stop();
  });
}
