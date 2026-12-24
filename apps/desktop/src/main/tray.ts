import { app, Menu, nativeImage, Tray } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function createTray(show: () => void, workspace: () => void) {
  const iconFile = join(__dirname, "../assets/icon.png");
  let icon = existsSync(iconFile) ? nativeImage.createFromPath(iconFile).resize({ width: 32, height: 32 }) : nativeImage.createEmpty();
  if (icon.isEmpty()) {
    const pixels = Buffer.alloc(32 * 32 * 4);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      if (Math.hypot(x - 15.5, y - 15.5) > 15.5) continue;
      const mark = (x >= 8 && x <= 16 && Math.abs(Math.abs(y - 15) - (16 - x)) < 2.5)
        || (x >= 16 && x <= 24 && y >= 20 && y <= 23);
      pixels.writeUInt32LE(mark ? 0xffffffff : 0xff305cf1, (y * 32 + x) * 4);
    }
    icon = nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
  }
  const tray = new Tray(icon);
  tray.setToolTip("PS 指令");
  tray.on("click", show);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "输入指令", click: show }, { label: "指令库与设置", click: workspace },
    { type: "separator" }, { label: "退出", click: () => app.quit() }
  ]));
  return tray;
}
