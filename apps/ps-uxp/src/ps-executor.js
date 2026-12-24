const toolIds = {
  brush: "paintbrushTool", pencil: "pencilTool", eraser: "eraserTool", move: "moveTool",
  lasso: "lassoTool", zoom: "zoomTool", hand: "handTool", eyedropper: "eyedropperTool",
  crop: "cropTool", text: "typeCreateOrEditTool", pen: "penTool",
  gradient: "gradientTool", clone: "cloneStampTool"
};
const toolLabels = {
  brush: "画笔", pencil: "铅笔", eraser: "橡皮擦", move: "移动", lasso: "套索", zoom: "缩放",
  hand: "抓手", eyedropper: "吸管", crop: "裁剪", text: "文字", pen: "钢笔", gradient: "渐变", clone: "仿制图章"
};
const brushTools = ["paintbrushTool", "pencilTool", "eraserTool", "cloneStampTool"];
const target = ref => ({ _ref: ref, _enum: "ordinal", _value: "targetEnum" });
const unit = (value, name = "percentUnit") => ({ _unit: name, _value: value });
const numeric = value => typeof value === "number" ? value : value && value._value;
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const named = name => typeof name === "string" && name.trim() && name.length <= 512;
function bounded(value, min, max) {
  if (!Number.isFinite(value)) throw new Error("画笔或图层参数无效");
  return Math.max(min, Math.min(value, max));
}
function adjusted(args, key, current) {
  if (args.relative && !Number.isFinite(current)) throw new Error("无法读取当前值，请改用绝对值");
  if (!Number.isFinite(args[key])) throw new Error("需要数值参数");
  return bounded((args.relative ? current : 0) + args[key], key === "size" ? 1 : 0, key === "size" ? 5000 : 100);
}

// 部分版本提供扁平 name 列表，部分描述符按组嵌套。
function parsePresets(raw) {
  const items = [];
  function walk(node, path, depth) {
    if (!node || depth > 20) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, path, depth + 1);
      return;
    }
    if (typeof node === "string") node = { name: node };
    const name = node.name || node.presetName || node.brushName;
    if (Array.isArray(name)) return walk(name, path, depth + 1);
    const children = node.children || node.brushes || node.presets || node.items;
    if (children) {
      walk(children, named(name) ? [...path, name] : path, depth + 1);
      return;
    }
    if (!named(name)) return;
    const group = node.group || path.join("/");
    const preset = { presetName: name };
    if (named(group)) preset.group = group;
    items.push({ preset, id: node.ID || node.id || node.brushID, index: items.length + 1 });
  }
  walk(raw, [], 0);
  return items;
}

function createExecutor({ app, action, core, constants }) {
  let catalog = [];
  async function play(descriptor) {
    const [result] = await action.batchPlay([{ ...descriptor, _options: { dialogOptions: "dontDisplay" } }], {});
    if (!result || result._obj === "error" || result.result < 0)
      throw new Error((result && result.message) || ("Photoshop 不支持此操作: " + JSON.stringify(descriptor._obj)));
    return result;
  }
  const property = key => play({ _obj: "get", _target: [{ _property: key }, target("application")] });
  const optional = promise => promise.catch(() => ({}));
  async function enumerate() {
    const result = await optional(property("presetManager"));
    const managers = result.presetManager;
    let items = [];
    if (Array.isArray(managers)) {
      const brushes = managers.find(m => m && [m._obj, m._class, m.kind && m.kind._value, m.presetKind && m.presetKind._value]
        .some(kind => ["brush","brushPreset","brushes"].includes(kind)));
      // Photoshop 的传统 presetManager 第一项为画笔。
      const entry = brushes || managers[0];
      if (entry) items = parsePresets(entry.brushes || entry.presets || entry.name);
    }
    if (!items.length) {
      for (const key of ["brushes","brushPresets"]) {
        const data = await optional(property(key));
        items = parsePresets(data[key]);
        if (items.length) break;
      }
    }
    if (!items.length) throw new Error("无法枚举笔刷，请检查 Photoshop 的画笔面板并重新同步");
    catalog = items;
    return items.map(item => item.preset);
  }

  async function context() {
    const info = await optional(property("tool"));
    const opts = info.currentToolOptions || (await optional(property("currentToolOptions"))).currentToolOptions || {};
    const shape = opts.brush || {};
    const ctx = {};
    const rawTool = info.tool;
    const candidates = [
      rawTool && rawTool._value, rawTool && rawTool._id, rawTool && rawTool._obj, rawTool && rawTool._enum, rawTool,
      app.currentTool && app.currentTool.id, app.currentTool
    ];
    let id = candidates.find(v => typeof v === "string" && v !== "ordinal" && v !== "targetEnum");
    if (id === "PbTl" || id === "brsh") id = "paintbrushTool";
    if (id) ctx.tool = id;
    const brushName = shape.name || opts.brushName;
    if (named(brushName)) ctx.brushName = brushName;
    for (const [key,value] of Object.entries({
      size: shape.diameter || opts.masterDiameter, hardness: shape.hardness,
      flow: opts.flow, opacity: opts.opacity
    })) {
      const n = numeric(value);
      if (Number.isFinite(n)) ctx[key] = n;
    }
    if (app.documents.length) {
      const layer = app.activeDocument.activeLayers[0];
      if (layer) ctx.layer = layer.name;
    }
    return ctx;
  }

  function switchTool(tool) {
    if (!has(toolIds, tool)) throw new Error("不支持此工具");
    return play({ _obj: "select", _target: [{ _ref: toolIds[tool] }], dontRecord: true, forceNotify: true });
  }
  async function selectPreset(args) {
    if (!named(args.presetName)) throw new Error("缺少笔刷名称");
    if (!catalog.length) await enumerate();
    const matches = catalog.filter(item => item.preset.presetName === args.presetName);
    const options = matches.filter(item => !args.group || item.preset.group === args.group);
    if (!options.length) throw new Error(matches.length ? "未找到对应笔刷组，请重新同步" : "未找到笔刷，请重新同步");
    if (options.length !== 1) throw new Error("笔刷重名，请指定可识别的笔刷组");
    const item = options[0];
    const refs = [];
    if (Number.isInteger(item.id)) refs.push({ _id: item.id });
    if (matches.length === 1) refs.push({ _name: args.presetName });
    // 仅扁平、唯一的列表可安全尝试按序号选择。
    if (!item.preset.group && matches.length === 1) refs.push({ _index: item.index });
    if (!refs.length) throw new Error("Photoshop 未提供重名笔刷的独立 ID，无法安全选择");
    await switchTool("brush");
    for (const ref of refs) {
      try {
        await play({ _obj: "select", _target: [{ _ref: "brush", ...ref }] });
        return "已选择笔刷 " + args.presetName;
      } catch (_) { /* 尝试下一个可用引用 */ }
    }
    throw new Error("未能切换笔刷，请重新同步并检查预设名称");
  }

  async function setBrush(args, current) {
    if (!brushTools.includes(current.tool))
      throw new Error("请先切换到画笔、铅笔、橡皮擦或仿制图章（当前识别: " + (current.tool || "未知") + "）");
    const shape = {}, options = {}, summary = [];
    for (const [key, label] of Object.entries({ size:"大小", hardness:"硬度", opacity:"不透明度", flow:"流量" })) {
      if (!has(args,key)) continue;
      const value = adjusted(args, key, current[key]);
      if (key === "size") shape.diameter = unit(value, "pixelsUnit");
      else if (key === "hardness") shape.hardness = unit(value);
      else options[key] = unit(value);
      summary.push(label + " " + value + (key === "size" ? " px" : "%"));
    }
    if (!summary.length) throw new Error("缺少画笔参数");
    if (Object.keys(shape).length) {
      try {
        await play({ _obj:"set", _target:[target("brush")], to:{ _obj:"brush", ...shape } });
      } catch (e) {
        // 部分 Photoshop 版本需要通过 currentToolOptions 的 masterDiameter 修改大小。
        if (shape.diameter && !shape.hardness) {
          await play({ _obj:"set", _target:[{ _ref: current.tool }], to:{ _obj:"currentToolOptions", masterDiameter: shape.diameter } });
        } else {
          throw e;
        }
      }
    }
    if (Object.keys(options).length)
      await play({ _obj:"set", _target:[{ _ref: current.tool }], to:{ _obj:"currentToolOptions", ...options } });
    return summary.join("，");
  }

  function documentRequired() {
    if (!app.documents.length) throw new Error("无打开文档，请先打开 Photoshop 文档");
    return app.activeDocument;
  }
  async function layerOperation(args) {
    const doc = documentRequired();
    if (args.operation === "create") {
      const options = {};
      if (args.name !== undefined) {
        if (!named(args.name)) throw new Error("图层名称无效");
        options.name = args.name;
      }
      if (args.blendMode) {
        const mode = constants.BlendMode[String(args.blendMode).toUpperCase()];
        if (!mode) throw new Error("不支持此混合模式");
        options.blendMode = mode;
      }
      const created = await doc.createLayer(options);
      return "已新建图层 " + created.name;
    }
    if (args.operation === "select") {
      const found = [];
      function visit(layers) {
        for (const layer of layers) {
          if (layer.name === args.name) found.push(layer);
          if (layer.kind === constants.LayerKind.GROUP) visit(layer.layers);
        }
      }
      visit(doc.layers);
      if (!found.length) throw new Error("未找到图层");
      if (found.length > 1) throw new Error("存在重名图层，请先区分名称");
      await play({ _obj: "select", _target: [{ _ref: "layer", _id: found[0].id }], makeVisible: false });
      return "已选中 " + args.name;
    }
    if (args.operation === "merge_visible") {
      await play({ _obj: "mergeVisible" });
      return "已合并可见图层";
    }
    const layer = doc.activeLayers[0];
    if (!layer) throw new Error("请先选择图层");
    switch (args.operation) {
      case "duplicate": await layer.duplicate(); return "已复制 " + layer.name;
      case "add_mask":
        await play({ _obj: "make", new: { _class: "channel" },
          at: { _ref: "channel", _enum: "channel", _value: "mask" },
          using: { _enum: "userMaskEnabled", _value: "revealAll" } });
        return "已添加图层蒙版";
      case "merge_down":
        // 多选时 mergeLayersNew 会合并选中项，不能当作向下合并。
        if (doc.activeLayers.length !== 1) throw new Error("向下合并请只选择一个图层");
        await play({ _obj: "mergeLayersNew" });
        return "已向下合并图层";
      case "convert_smart_object":
        await play({ _obj: "newPlacedLayer" });
        return "已转换为智能对象";
      case "toggle_visibility": case "show": case "hide":
        layer.visible = args.operation === "toggle_visibility" ? !layer.visible : args.operation === "show";
        return (layer.visible ? "已显示 " : "已隐藏 ") + layer.name;
      case "opacity":
        layer.opacity = adjusted(args, "opacity", layer.opacity);
        return "图层不透明度 " + Math.round(layer.opacity) + "%";
      default: throw new Error("无效图层操作");
    }
  }
  async function selectionOperation({ operation }) {
    documentRequired();
    if (operation === "invert") {
      await play({ _obj: "inverse" });
      return "已反选选区";
    }
    if (operation !== "select_all" && operation !== "deselect") throw new Error("无效选区操作");
    const all = operation === "select_all";
    await play({ _obj: "set", _target: [{ _ref: "channel", _property: "selection" }],
      to: { _enum: "ordinal", _value: all ? "all" : "none" } });
    return all ? "已全选" : "已取消选择";
  }
  function prepareZoom(args) {
    const doc = documentRequired();
    const docId = doc.id;
    if (!Number.isInteger(docId) || docId <= 0) throw new Error("无法读取文档 ID，无法执行画布缩放");
    const width = doc.width, height = doc.height;
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0)
      throw new Error("无法读取文档尺寸，无法执行画布缩放");
    if (!Number.isFinite(args.percent)) throw new Error("需要数值参数");
    let base = 0;
    if (args.relative) {
      let currentZoom;
      try { currentZoom = doc.zoom; } catch (_) { currentZoom = NaN; }
      if (!Number.isFinite(currentZoom) || currentZoom <= 0)
        throw new Error("无法读取当前缩放比例，请改用绝对值");
      base = currentZoom;
    }
    return {
      docId,
      center: { x: width / 2, y: height / 2 },
      finalPercent: bounded(base + args.percent, 1, 3200)
    };
  }
  async function viewOperation(args, preZoom) {
    const { operation } = args;
    if (operation === "zoom") {
      const targetDoc = app.activeDocument;
      if (!preZoom || !targetDoc || targetDoc.id !== preZoom.docId)
        throw new Error("活动文档已变化，已取消画布缩放");
      await play({
        _obj: "setPanZoom",
        _target: [{ _ref: "document", _id: preZoom.docId }],
        x: unit(preZoom.center.x, "pixelsUnit"),
        y: unit(preZoom.center.y, "pixelsUnit"),
        z: unit(preZoom.finalPercent / 100, "percentUnit"),
        resize: false,
        animate: false
      });
      return "画布缩放 " + Math.round(preZoom.finalPercent * 10) / 10 + "%";
    }
    documentRequired();
    if (operation !== "actual_pixels" && operation !== "fit_screen") throw new Error("无效视图操作");
    const actual = operation === "actual_pixels";
    await play({ _obj: "select", _target: [{ _ref: "menuItemClass", _enum: "menuItemType",
      _value: actual ? "actualPixels" : "fitOnScreen" }] });
    return actual ? "已缩放到 100%" : "已适合屏幕";
  }
  async function history(args) {
    documentRequired();
    if (!["undo","redo"].includes(args.operation)) throw new Error("无效历史操作");
    const undo = args.operation === "undo";
    const steps = bounded(args.steps === undefined ? 1 : args.steps, 1, 20);
    if (!Number.isInteger(steps)) throw new Error("历史步数必须为整数");
    for (let i = 0; i < steps; i++) {
      try {
        await play({ _obj:"select", _target:[{ _ref:"historyState", _enum:"ordinal", _value:undo ? "previous" : "next" }] });
      } catch (_) { throw new Error("历史记录不足或不可用，已执行 " + i + " 步"); }
    }
    return (undo ? "已撤销 " : "已重做 ") + steps + " 步";
  }
  async function execute(actionName, args) {
    if (actionName === "get_context") {
      const c = await context();
      const tool = Object.keys(toolIds).find(k => toolIds[k] === c.tool);
      return [
        "工具 " + (toolLabels[tool] || c.tool || "未知"), "笔刷 " + (c.brushName || "未知"),
        "大小 " + (c.size === undefined ? "未知" : c.size + " px"),
        "不透明度 " + (c.opacity === undefined ? "未知" : c.opacity + "%"),
        "图层 " + (c.layer || "无")
      ].join(" · ");
    }
    // 在进入 executeAsModal 之前先读取上下文或文档缩放状态，避免只读操作在模态作用域内触发 PS 弹窗警告。
    const preContext = actionName === "set_brush_properties" ? await context() : undefined;
    const preZoom = actionName === "view_operation" && args && args.operation === "zoom"
      ? prepareZoom(args) : undefined;
    return core.executeAsModal(async () => {
      switch (actionName) {
        case "switch_tool": await switchTool(args.tool); return "已切换为" + toolLabels[args.tool];
        case "select_brush_preset": return selectPreset(args);
        case "set_brush_properties": return setBrush(args, preContext);
        case "layer_operation": return layerOperation(args);
        case "selection_operation": return selectionOperation(args);
        case "view_operation": return viewOperation(args, preZoom);
        case "history_operation": return history(args);
        default: throw new Error("不支持的 Photoshop 指令");
      }
    }, { commandName: "PS 指令" });
  }
  return { context, enumerate, execute };
}
module.exports = { createExecutor, parsePresets };
