import { pathToFileURL } from "node:url";
import WebSocket from "ws";
import protocol from "@ps/protocol";
const { clamp, clampToolArgs, properties, tools } = protocol;

export function createMockDocument() {
  const presets = [
    { presetName: "铅笔", group: "素描" }, { presetName: "水彩湿边", group: "水彩" },
    { presetName: "柔边圆", group: "默认" }, { presetName: "柔边圆", group: "收藏" }
  ];
  let state = { tool: "brush", brushName: "柔边圆", size: 32, hardness: 20, flow: 100, opacity: 100,
    selection: "none", view: "fit_screen", zoom: 100 };
  let layers = [{ name: "背景", visible: true, opacity: 100 }], current = 0;
  const undo = [], redo = [];
  const snapshot = () => structuredClone({ state, layers, current });
  const context = () => ({ ...state, layer: layers[current].name });

  function apply({ action, args }) {
    const layer = layers[current];
    const value = (old, key) => clamp((args.relative ? old : 0) + args[key], key === "size" ? 1 : 0, key === "size" ? 5000 : 100);
    switch (action) {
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
      case "selection_operation":
        state.selection = args.operation === "invert" ? (state.selection === "all" ? "none" : "all")
          : args.operation === "select_all" ? "all" : "none";
        return state.selection === "all" ? "已全选" : "已取消选择";
      case "view_operation":
        state.view = args.operation;
        if (args.operation === "zoom") {
          state.zoom = clamp((args.relative ? state.zoom : 0) + args.percent, 1, 3200);
          return "画布缩放 " + Math.round(state.zoom * 10) / 10 + "%";
        }
        if (args.operation === "actual_pixels") {
          state.zoom = 100;
          return "已缩放到 100%";
        }
        return "已适合屏幕";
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
          case "toggle_visibility": case "show": case "hide":
            layer.visible = args.operation === "toggle_visibility" ? !layer.visible : args.operation === "show";
            break;
          case "add_mask":
            if (layer.mask) throw new Error("图层已有蒙版");
            layer.mask = true;
            break;
          case "convert_smart_object": layer.smartObject = true; break;
          case "merge_down":
            if (!current || !layer.visible || !layers[current - 1].visible) throw new Error("无可向下合并的图层");
            layers.splice(current - 1, 2, { name: layers[current - 1].name, visible: true, opacity: 100 });
            current--;
            break;
          case "merge_visible": {
            const visible = layers.filter(l => l.visible);
            if (visible.length < 2) throw new Error("可见图层不足");
            const top = visible.at(-1);
            layers = layers.filter(l => !l.visible || l === top);
            current = layers.indexOf(top);
            layers[current] = { name: top.name, visible: true, opacity: 100 };
            break;
          }
          default: throw new Error("无效图层操作");
        }
        return "当前图层 " + layers[current].name;
      default: throw new Error("无效指令");
    }
  }

  function execute({ action, args }) {
    const command = clampToolArgs(action, args);
    if (action === "get_context") return JSON.stringify(context());
    if (action === "get_brush_presets") return "已同步 " + presets.length + " 支笔刷";
    if (action === "history_operation") {
      const { operation, steps } = command.args;
      const [from, to] = operation === "undo" ? [undo, redo] : [redo, undo];
      if (from.length < steps) throw new Error("历史记录不足");
      for (let i = 0; i < steps; i++) {
        to.push(snapshot());
        ({ state, layers, current } = from.pop());
      }
      return "当前图层 " + layers[current].name;
    }
    const before = snapshot();
    const message = apply(command);
    undo.push(before);
    redo.length = 0;
    return message;
  }
  return { presets, context, snapshot, execute };
}

export function startMock() {
  const { presets, context, execute } = createMockDocument();
  let socket, timer, stopped = false, delay = 250;
  const send = data => socket.send(JSON.stringify(data));
  const sync = () => send({ type: "presets_synced", presets });
  const update = () => send({ type: "context_changed", context: context() });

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
        const message = execute(packet);
        if (packet.action === "get_brush_presets") sync();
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
