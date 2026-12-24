import { blends, clampToolArgs, normalizeCommandText, type Command, type LibraryItem } from "@ps/protocol";

function simple(text: string): Command | undefined {
  if (/(然后|接着|并且|(?:再|并)(?:把|将|设置|复制|切换|选择|切到|调|新建|隐藏|显示)|[;\n])/.test(text)) return;
  const preset = /^(?:(?:切换到|切换|选择|使用)\s*)?(?:笔刷|画笔)预设\s*[:：]?\s*(.+)$/.exec(text);
  if (preset) return clampToolArgs("select_brush_preset", { presetName: preset[1].trim() });
  const history = /^(撤销|撤回|undo|重做|redo)\s*(\d+)?\s*(?:步|次)?$/i.exec(text);
  if (history) return clampToolArgs("history_operation", {
    operation: /^(重做|redo)$/i.test(history[1]) ? "redo" : "undo", steps: Number(history[2] ?? 1)
  });
  if (/^(?:查询|查看|显示)?(?:当前)?(?:状态|上下文|工具|(?:画笔|笔刷)(?:大小|名称?|不透明度)?|不透明度|图层|活动图层)(?:是什么|是多少|多少)?\??$/.test(text) &&
      !/^(工具|图层|画笔|笔刷|显示(?:当前)?图层)$/.test(text)) return { action: "get_context", args: {} };
  if (/^(?:同步|刷新|列出|查看)?(?:画笔|笔刷)(?:预设|列表)$/.test(text)) return { action: "get_brush_presets", args: {} };
  const prop = /^(?:把|将|设置|调整)?\s*(?:当前)?(图层|画笔|笔刷)?\s*的?\s*(大小|直径|尺寸|不透明度|流量|硬度|size|opacity|flow|hardness)\s*(设置为|调整为|调整到|设为|调到|调为|改为|为|增加|加大|减小|减少|降低|提高|加|减|[+-])?\s*(\d+(?:\.\d+)?)\s*(?:%|像素|px)?$/.exec(text.normalize("NFKC").toLowerCase());
  if (prop) {
    const names: Record<string, string> = { 大小: "size", 直径: "size", 尺寸: "size", 不透明度: "opacity", 流量: "flow", 硬度: "hardness" };
    const key = names[prop[2]] ?? prop[2], op = prop[3] ?? "";
    const negative = /^(减小|减少|降低|减|-)$/.test(op);
    const relative = negative || /^(增加|加大|提高|加|\+)$/.test(op);
    const value = Number(prop[4]) * (negative ? -1 : 1);
    if (prop[1] === "图层" || (!prop[1] && key === "opacity")) return key === "opacity"
      ? clampToolArgs("layer_operation", { operation: "opacity", opacity: value, relative }) : undefined;
    return clampToolArgs("set_brush_properties", { [key]: value, relative });
  }
  if (/^(?:(?:切换)?(?:当前)?图层(?:显隐|可见性)|切换显隐(?:当前)?图层)$/.test(text))
    return { action: "layer_operation", args: { operation: "toggle_visibility" } };
  const layer = /^(复制|显示|隐藏)(?:当前)?图层$/.exec(text);
  if (layer) {
    const operations: Record<string, string> = { 复制: "duplicate", 显示: "show", 隐藏: "hide" };
    return clampToolArgs("layer_operation", { operation: operations[layer[1]] });
  }
  const select = /^(?:选中|选择)图层\s*[:：]?\s*(.+)$/.exec(text);
  if (select) return clampToolArgs("layer_operation", { operation: "select", name: select[1].trim() });
  const create = /^(?:新建|创建)图层\s*(名为|叫做|叫|[:：])?\s*(.*)$/.exec(text);
  if (create) {
    let name = create[2].trim();
    const suffix = /(?:^|[,，\s]+)(?:混合模式(?:为)?\s*)?([^,，\s]+)$/.exec(name);
    // 明确指定名称时，不能把名称末尾的 Normal 等单词当成混合模式。
    const blend = suffix && (!create[1] || suffix[0].includes("混合模式")) &&
      Object.entries(blends).find(([k,v]) => v === suffix[1] || k.toLowerCase() === suffix[1].toLowerCase());
    if (blend) name = name.slice(0,suffix.index).trim();
    if (!create[1] && /[,，]|混合模式/.test(name)) return;
    return clampToolArgs("layer_operation", { operation: "create", ...(name ? {name} : {}),
      ...(blend ? {blendMode:blend[0]} : {}) });
  }
}

export function routeL1(input: string, items: LibraryItem[]) {
  const key = normalizeCommandText(input);
  if (!key) return;
  for (const field of ["trigger", "name"] as const) {
    const item = items.find(i => i[field] && normalizeCommandText(i[field]) === key);
    if (item) return item;
  }
  const command = simple(input.trim());
  if (command) return { type: "api" as const, command };
}
