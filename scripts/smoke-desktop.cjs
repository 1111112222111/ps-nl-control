// 在独立的 Electron 用户目录中验证真实渲染脚本和 IPC，不连接外部 API。
const { app, BrowserWindow, dialog } = require("electron");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const assert = require("node:assert/strict");

app.setPath("userData", mkdtempSync(join(tmpdir(), "ps-nl-smoke-")));
app.disableHardwareAcceleration();
dialog.showErrorBox = (_, message) => { console.error(message); app.exit(1); };
app.on("web-contents-created", (_, contents) => {
  contents.on("render-process-gone", (_, details) => console.error("renderer", details));
  contents.on("did-fail-load", (_, code, reason) => console.error("load", code, reason));
  contents.on("preload-error", (_, file, error) => console.error(file, error));
  contents.on("console-message", (_, level, message) => { if (level >= 3) console.error(message); });
});
setTimeout(() => { console.error("Electron 验证超时"); app.exit(1); }, 20000);
require("../apps/desktop/dist/main/index.js");

async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await pause(40);
  }
  console.error(BrowserWindow.getAllWindows().map(w => [w.webContents.getURL(), w.webContents.isLoading()]));
  throw new Error("等待窗口状态超时");
}
const page = name => BrowserWindow.getAllWindows().find(w =>
  w.webContents.getURL().endsWith("/" + name + "/index.html") && !w.webContents.isLoading());
async function verify() {
  const bar = await until(() => page("command-bar"));
  const evaluate = code => bar.webContents.executeJavaScript(code);
  const state = () => evaluate("document.body.dataset.state");
  assert.equal(await evaluate("typeof require"), "undefined");
  assert.equal(await evaluate("typeof window.ps.submit"), "function");
  bar.webContents.send("ready");
  await until(async () => await state() === "Ready");
  const key = value => evaluate("document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:" + JSON.stringify(value) + "}))");
  await evaluate("document.querySelector('input').value='切换铅笔';document.querySelector('input').dispatchEvent(new CompositionEvent('compositionstart'))");
  await key("Enter");
  await pause(80);
  assert.equal(await state(), "Ready");
  await evaluate("document.querySelector('input').dispatchEvent(new CompositionEvent('compositionend'))");
  await key("Enter");
  await until(async () => await state() === "Error");
  const { startMock } = await import("./mock-ps-client.mjs");
  const mock = startMock();
  try {
    await until(() => evaluate("window.ps.status().then(s=>s.count===4)"));
    await key("Enter");
    await until(async () => await state() === "Success");
    await until(async () => await state() === "Hidden");
    assert.equal(await evaluate("window.ps.history().then(r=>r.items.length)"), 1);
    await evaluate("window.ps.workspace()");
    const workspace = await until(() => page("workspace"));
    const inspect = code => workspace.webContents.executeJavaScript(code);
    await until(() => inspect("!document.querySelector('#save').disabled"));
    assert.equal(await inspect("document.querySelectorAll('.entry').length"), 28);
    assert.equal(await inspect("window.ps.readConfig().then(r=>'apiKey' in r.config || 'apiKey' in r.config.llm)"), false);
    assert.equal(await inspect("document.querySelector('#app').click(); document.querySelector('#conversation').hidden"), true);
    assert.equal(await inspect("document.querySelector('#gen').click();document.querySelector('#custom').click();document.querySelector('#conversation').hidden"), false);
    assert.equal(await inspect("window.ps.generate('新建图层 My Layer').then(r=>r.command.args.name)"), "My Layer");
    assert.equal(await evaluate("window.ps.history().then(r=>r.items.length)"), 1);
    console.log("Electron smoke OK: IPC, IME, success, history, auto-hide, workspace, preview, key redaction");
  } finally { mock.stop(); }
}
app.whenReady().then(verify).then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
