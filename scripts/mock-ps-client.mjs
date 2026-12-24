import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import protocol from "@ps/protocol";
const { clamp, clampToolArgs, properties, tools } = protocol;

export function startMock() {
  const presets = [
    { presetName: "铅笔", group: "素描" }, { presetName: "水彩湿边", group: "水彩" },
    { presetName: "柔边圆", group: "默认" }, { presetName: "柔边圆", group: "收藏" }
  ];
  const state = { tool: "brush", brushName: "柔边圆", size: 32, hardness: 20, flow: 100, opacity: 100 };
  const layers = [{ name: "背景", visible: true, opacity: 100 }];
  let current = 0, socket, timer, stopped = false, delay = 250;
  const undo = [], redo = [];
  const snapshot = () => structuredClone({ state, layers, current });
  const context = () => ({ ...state, layer: layers[current].name });
  const send = data => socket.send(JSON.stringify(data));
  const sync = () => send({ type: "presets_synced", presets });
  const update = () => send({ type: "context_changed", context: context() });

  function execute({ action, args }) {
    const before = snapshot(), layer = layers[current];
    const value = (old, key) => clamp((args.relative ? old : 0) + args[key], key === "size" ? 1 : 0, key === "size" ? 5000 : 100);
    switch (action) {
      case "get_brush_presets": sync(); return "已同步 " + presets.length + " 支笔刷";
      case "get_context": return JSON.stringify(context());
      case "switch_tool": state.tool = args.tool; return "已切换为" + tools[args.tool];
      case "select_brush_preset": {
        const matches = presets.filter(p => p.presetName === args.presetName && (!args.group || args.group === p.group));
        if (matches.length !== 1) throw new Error(matches.length ? "请指定笔刷组" : "未找到笔刷");
        state.tool = "brush";
        state.brushName = args.presetName;
        return "已选择 " + args.presetName;
      }
      case "set_brush_properties":
        for (const key of properties) if (key in args) state[key] = value(state[key], key);
        return "画笔大小 " + state.size + "，不透明度 " + state.opacity + "%";
      case "layer_operation":
        switch (args.operation) {
          case "create":
            current = layers.push({ name: args.name ?? "新图层", blendMode: args.blendMode ?? "normal", opacity: 100, visible: true }) - 1;
            break;
          case "duplicate": current = layers.push({ ...layer, name: layer.name + " 副本" }) - 1; break;
          case "select": {
            const i = layers.findIndex(l => l.name === args.name);
            if (i < 0) throw new Error("未找到图层");
            current = i;
            break;
          }
          case "opacity": layer.opacity = value(layer.opacity, "opacity"); break;
          default: layer.visible = args.operation === "toggle_visibility" ? !layer.visible : args.operation === "show";
        }
        undo.push(before);
        redo.length = 0;
        return "当前图层 " + layers[current].name;
      case "history_operation": {
        const [from, to] = args.operation === "undo" ? [undo, redo] : [redo, undo];
        if (from.length < args.steps) throw new Error("历史记录不足");
        for (let i = 0; i < args.steps; i++) {
          to.push(snapshot());
          const saved = from.pop();
          layers.splice(0, layers.length, ...saved.layers);
          current = saved.current;
        }
        return "当前图层 " + layers[current].name;
      }
    }
  }

  function connect() {
    socket = new WebSocket("ws://127.0.0.1:8765");
    socket.on("open", () => {
      send({ type: "hello", version: 1 });
      sync();
      update();
    });
    socket.on("message", raw => {
      delay = 250;
      const packet = JSON.parse(raw.toString());
      if (packet.type !== "command") return;
      try {
        const message = execute(clampToolArgs(packet.action, packet.args));
        update();
        send({ type: "response", id: packet.id, ok: true, message });
      } catch (e) {
        send({ type: "response", id: packet.id, ok: false, error: e.message });
      }
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      if (!stopped) timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    });
  }
  connect();
  return {
    disconnect: () => socket.terminate(),
    stop() { stopped = true; clearTimeout(timer); socket.terminate(); }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("模拟插件连接 127.0.0.1:8765，按 Ctrl+C 退出");
  const mock = startMock();
  process.once("SIGINT", () => mock.stop());
}
