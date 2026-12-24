// 每次连接有独立的发送函数，旧请求不会向新会话发送结果。
function connectPlugin(handlers) {
  let current, timer, delay = 500, stopped = false;
  let queue = Promise.resolve();
  function retry() {
    if (stopped) return;
    handlers.connection(false);
    timer = setTimeout(open, delay);
    delay = Math.min(5000, delay * 2);
  }
  function open() {
    let socket;
    try { socket = new WebSocket("ws://127.0.0.1:8765"); }
    catch (e) { handlers.error(e); retry(); return; }
    current = socket;
    const active = () => current === socket && socket.readyState === 1;
    const send = packet => { if (active()) socket.send(JSON.stringify(packet)); };
    const enqueue = task => {
      queue = queue.then(() => active() && task(send)).catch(handlers.error);
    };
    socket.onopen = () => {
      if (!active()) return;
      send({ type: "hello", version: 1 });
      handlers.connection(true);
      enqueue(handlers.sync);
    };
    socket.onmessage = event => {
      if (!active()) return;
      let packet;
      try { packet = JSON.parse(event.data); } catch (_) { return; }
      if (!packet || packet.type !== "command" || typeof packet.id !== "string") return;
      delay = 500;
      enqueue(async reply => {
        const envelope = { type: "response", id: packet.id };
        try {
          const message = await handlers.command(packet, reply);
          reply({ ...envelope, ok: true, message });
        } catch (e) {
          const errText = (e && typeof e.message === "string" && e.message) ? e.message : String(e || "Photoshop 执行失败");
          handlers.error(e && typeof e === "object" ? e : new Error(errText));
          reply({ ...envelope, ok: false, error: errText });
        }
      });
    };
    socket.onerror = () => {
      handlers.error(new Error("无法连接 ws://127.0.0.1:8765"));
      try { socket.close(); } catch (_) {}
    };
    socket.onclose = () => {
      if (current !== socket) return;
      current = null;
      retry();
    };
  }
  open();
  return {
    send(packet) { if (current && current.readyState === 1) current.send(JSON.stringify(packet)); },
    stop() { stopped = true; clearTimeout(timer); if (current) current.close(); }
  };
}
module.exports = { connectPlugin };
