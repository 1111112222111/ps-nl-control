import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function createWindow(page: "command-bar" | "workspace") {
  const bar = page === "command-bar";
  const file = join(__dirname, "../renderer", page, "index.html");
  const win = new BrowserWindow({
    show: false, width: bar ? 500 : 1020, height: bar ? 102 : 700,
    useContentSize: bar,
    minWidth: bar ? undefined : 750, minHeight: bar ? undefined : 520,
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
  win.setPosition(Math.round(x + (width - win.getSize()[0]) / 2), Math.round(y + height * 0.24));
  win.show();
  win.focus();
  win.webContents.send("ready", text);
}
