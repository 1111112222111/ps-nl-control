import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const BAR_WIDTH = 500;
let barHeight = 102;

export function setBarHeight(win: BrowserWindow, height: number) {
  const clamped = Math.min(540, Math.max(96, Math.ceil(height)));
  if (clamped === barHeight) return;
  barHeight = clamped;
  const { x, y } = win.getBounds();
  // 始终显式传入固定宽度与目标高度，彻底避免 Windows DPI 下窗口逐次变大。
  win.setBounds({ x, y, width: BAR_WIDTH, height: barHeight });
}

export function createWindow(page: "command-bar" | "workspace") {
  const bar = page === "command-bar";
  const file = join(__dirname, "../renderer", page, "index.html");
  const win = new BrowserWindow({
    show: false,
    width: bar ? BAR_WIDTH : 1020,
    height: bar ? barHeight : 700,
    minWidth: bar ? BAR_WIDTH : 750,
    maxWidth: bar ? BAR_WIDTH : undefined,
    minHeight: bar ? 96 : 520,
    maxHeight: bar ? 540 : undefined,
    frame: !bar, resizable: !bar, alwaysOnTop: bar, skipTaskbar: bar,
    roundedCorners: true,
    icon: join(__dirname, "../assets/icon.ico"),
    ...(!bar && { titleBarStyle: "hidden", titleBarOverlay: { color: "#ffffff", symbolColor: "#475062", height: 48 } }),
    backgroundColor: "#FFFFFF", autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"), contextIsolation: true,
      nodeIntegration: false, sandbox: true, devTools: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== pathToFileURL(file).href) event.preventDefault();
  });
  void win.loadFile(file);
  return win;
}

export function showBar(win: BrowserWindow, text = "") {
  if (win.webContents.isLoadingMainFrame()) {
    win.webContents.once("did-finish-load", () => showBar(win, text));
    return;
  }
  const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  win.setBounds({
    x: Math.round(x + (width - BAR_WIDTH) / 2),
    y: Math.round(y + height * 0.24),
    width: BAR_WIDTH,
    height: barHeight
  });
  win.show();
  win.focus();
  win.webContents.send("ready", text);
}
