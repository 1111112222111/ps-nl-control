// HTML 入口的 UXP 加载器与 CommonJS 测试宿主可能使用不同的相对路径基准。
function localModule(name) {
  try { return require("./src/" + name); }
  catch (_) { return require("./" + name); }
}
const { connectPlugin } = localModule("ws-client.js");
const { createExecutor } = localModule("ps-executor.js");
const photoshop = require("photoshop");
const executor = createExecutor(photoshop);
const byId = id => document.getElementById(id);
const syncButton = byId("sync");
let online = false, updating = false, refreshTimer;
function report(error) {
  byId("last").textContent = error.message || "操作失败，请重试";
}
async function refresh(send) {
  const context = await executor.context();
  send({ type: "context_changed", context });
  return context;
}
async function sync(send) {
  updating = true;
  syncButton.disabled = true;
  try {
    const presets = await executor.enumerate();
    send({ type: "presets_synced", presets });
    const message = "已同步 " + presets.length + " 支笔刷";
    byId("count").textContent = message;
    byId("last").textContent = presets.length ? "笔刷列表已更新" : "未发现可用笔刷";
    return message;
  } finally {
    updating = false;
    syncButton.disabled = !online;
  }
}
const client = connectPlugin({
  connection(connected) {
    online = connected;
    byId("status").textContent = online ? "已连接桌面端" : "已断开，正在重连";
    byId("dot").className = online ? "online" : "";
    syncButton.disabled = !online || updating;
    if (!online) byId("count").textContent = "已同步 0 支笔刷";
  },
  error: report,
  async sync(send) {
    await refresh(send).catch(report);
    await sync(send);
  },
  async command(packet, send) {
    if (packet.action === "get_brush_presets") return sync(send);
    const message = await executor.execute(packet.action, packet.args);
    // 已完成的修改不可因后续状态查询失败而提示用户重复执行。
    await refresh(send).catch(report);
    byId("last").textContent = message;
    return message;
  }
});
syncButton.addEventListener("click", () => {
  if (online && !updating) sync(client.send).catch(report);
});

// 跟踪用户在 Photoshop 中直接切换工具、图层和文档的操作。
Promise.resolve().then(() => photoshop.action.addNotificationListener(["select", "set", "make", "open", "close", "delete"], () => {
  clearTimeout(refreshTimer);
  if (online) refreshTimer = setTimeout(() => refresh(client.send).catch(report), 300);
})).catch(report);
