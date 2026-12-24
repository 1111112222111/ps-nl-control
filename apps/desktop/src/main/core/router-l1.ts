import { blends, clampToolArgs, normalizeCommandText, type Command, type LibraryItem } from "@ps/protocol";

const plainTextOnly = /^\s*[\p{L}\p{N}\s]+\s*$/u;
type MergeOp = "merge_visible" | "merge_down";

export function authorizedMergeOp(rawText: string): MergeOp | undefined {
  if (!plainTextOnly.test(rawText) || !plainTextOnly.test(rawText.normalize("NFKC"))) return;
  const norm = normalizeCommandText(rawText);
  if (/^(?:请|帮我|给我)?合并(?:所有)?可见图层$/.test(norm)) return "merge_visible";
  if (/^(?:请|帮我|给我)?向下合并(?:图层)?$/.test(norm)) return "merge_down";
}

export function mentionsMerge(rawText: string) {
  return normalizeCommandText(rawText).includes("合并");
}

export function isMergeCommand(cmd: Command): cmd is { action: "layer_operation"; args: { operation: MergeOp } } {
  return cmd.action === "layer_operation" && (cmd.args.operation === "merge_visible" || cmd.args.operation === "merge_down");
}

export function checkMergeCommands(rawText: string, commands: Command[]) {
  const merge = commands.find(isMergeCommand);
  if (merge && (commands.length !== 1 || merge.args.operation !== authorizedMergeOp(rawText)))
    throw new Error("合并方向必须与原文一致，且只能单独执行一次");
}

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
  const zoomText = text.normalize("NFKC");
  const zoomAbs = /^(?:请|帮我|给我)?(?:把|将)?(?:画布|视图)?(?:缩放到|缩放为|缩放至|放大到|放大至|缩小到|缩小至|缩放)\s*(\d+(?:\.\d+)?)\s*%?$/.exec(zoomText);
  if (zoomAbs) return clampToolArgs("view_operation", { operation: "zoom", percent: Number(zoomAbs[1]) });
  const zoomUp = /^(?:请|帮我|给我)?(?:把|将)?(?:画布|视图)?(?:缩放(?:增加|加大|提高|加|\+)|放大\s*(?:增加|加大|提高|加|\+)?)\s*(\d+(?:\.\d+)?)\s*%?$/.exec(zoomText);
  if (zoomUp) return clampToolArgs("view_operation", { operation: "zoom", percent: Number(zoomUp[1]), relative: true });
  const zoomDown = /^(?:请|帮我|给我)?(?:把|将)?(?:画布|视图)?(?:缩放(?:减小|减少|降低|减|-)|缩小\s*(?:减小|减少|降低|减|-)?)\s*(\d+(?:\.\d+)?)\s*%?$/.exec(zoomText);
  if (zoomDown) return clampToolArgs("view_operation", { operation: "zoom", percent: -Number(zoomDown[1]), relative: true });
}

export function routeL1(input: string, items: LibraryItem[]) {
  const key = normalizeCommandText(input);
  if (!key) return;
  const merge = mentionsMerge(input);
  if (merge && !authorizedMergeOp(input)) return;
  for (const field of ["trigger", "name"] as const) {
    const item = items.find(i => i[field] && normalizeCommandText(i[field]) === key);
    if (item) {
      if (item.type === "api") checkMergeCommands(input, [item.command]);
      return item;
    }
  }
  if (merge) return;
  const command = simple(input.trim());
  if (command) return { type: "api" as const, command };
}

const negation = /不要|别|不准|禁止|无需|不用|不能|不想|无须|并非|不是|勿/;
const compound = /然后|接着|并且|(?<!合)并|以及|同时|顺便|依次|再[把将设复切选调新隐显撤销重]|[;；\r\n,，]/;
const digit = /[0-9０-９]/;
const opposites = [
  [/撤销|撤回|undo/, /重做|redo/],
  [/显示|打开|开启/, /隐藏|关闭/],
  [/放大|加大|增加|提高/, /缩小|减小|减少|降低/],
  [/上/, /下/],
  [/新建|创建/, /删除|移除/],
  [/复制/, /删除/]
];

function similarKey(text: string) {
  return normalizeCommandText(text)
    .replace(/^(?:请|帮我|给我|麻烦|我想|我要)+/, "")
    .replace(/切换到|切换成|切换为|换到|换成|换为|切到|切成|切为|改为|改成|使用|选用/g, "切换")
    .replace(/^(?:切(?!换)|换)/, "切换")
    .replace(/一下|[吧呢啊了个把将为成到]/g, "");
}

function bigrams(text: string) {
  const chars = Array.from(text);
  const counts = new Map<string, number>();
  for (let i = 1; i < chars.length; i++) {
    const pair = chars[i - 1] + chars[i];
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return { counts, size: chars.length - 1 };
}

export function unsafeForSimilarity(input: string) {
  return mentionsMerge(input) || negation.test(input) || compound.test(input) || digit.test(input);
}

export function hasDigits(item: LibraryItem) {
  return digit.test(item.trigger) || digit.test(item.name);
}

export function opposite(key: string, value: string) {
  return opposites.some(([a, b]) => (a.test(key) && b.test(value)) || (b.test(key) && a.test(value)));
}

export function similarItem(input: string, items: LibraryItem[]) {
  // 必须在去掉空白和标点之前检查原文，尤其是首尾换行。
  if (unsafeForSimilarity(input)) return;
  const key = similarKey(input);
  if (!key) return;

  const candidates = new Map<string, { item: LibraryItem; keys: Set<string> }>();
  for (const item of items) {
    if (hasDigits(item) || (item.type === "api" && isMergeCommand(item.command))) continue;
    const candidate = candidates.get(item.id) ?? { item, keys: new Set<string>() };
    for (const field of [item.trigger, item.name]) {
      const value = similarKey(field);
      if (value) candidate.keys.add(value);
    }
    candidates.set(item.id, candidate);
  }

  let unique: LibraryItem | undefined;
  for (const { item, keys } of candidates.values()) {
    if (!keys.has(key)) continue;
    if (unique) return; // 归一化冲突时不能再按相似度猜测。
    unique = item;
  }
  if (unique) return unique;

  const query = bigrams(key);
  if (!query.size) return;
  function dice(value: string) {
    if (opposite(key, value)) return 0;
    const other = bigrams(value);
    let shared = 0;
    for (const [pair, count] of other.counts) shared += Math.min(count, query.counts.get(pair) ?? 0);
    return 2 * shared / (query.size + other.size);
  }

  let best: LibraryItem | undefined, first = 0, second = 0;
  for (const { item, keys } of candidates.values()) {
    let score = 0;
    for (const value of keys) score = Math.max(score, dice(value));
    if (score > first) {
      best = item;
      second = first;
      first = score;
    } else second = Math.max(second, score);
  }
  // 相减的舍入误差不能排除恰好达到分差阈值的候选。
  if (first >= 0.72 && first - second + Number.EPSILON >= 0.12) return best;
}

export function routeL1WithSource(input: string, items: LibraryItem[], { allowSimilar }: { allowSimilar: boolean }) {
  const match = routeL1(input, items);
  if (match) return { match, route: "L1" as const };
  if (!allowSimilar || mentionsMerge(input)) return;
  const similar = similarItem(input, items);
  if (similar) return { match: similar, route: "L1.5" as const };
}
