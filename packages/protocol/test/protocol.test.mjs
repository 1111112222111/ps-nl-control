import test from "node:test";
import assert from "node:assert/strict";
import protocol from "../dist/index.js";
const { clampToolArgs, defaults, validateConfig } = protocol;
test("数值边界与相对调整", () => {
  const brush = args => clampToolArgs("set_brush_properties", args).args;
  assert.deepEqual(brush({ size: 0, flow: -1, opacity: 140, hardness: 101 }),
    { size: 1, flow: 0, opacity: 100, hardness: 100 });
  assert.equal(brush({ size: 6000 }).size, 5000);
  assert.equal(brush({ size: -25, relative: true }).size, -25);
  assert.equal(clampToolArgs("layer_operation", { operation: "opacity", opacity: -5 }).args.opacity, 0);
  for (const [steps, expected] of [[0,1],[30,20]])
    assert.equal(clampToolArgs("history_operation", { operation: "redo", steps }).args.steps, expected);
});
test("拒绝非有限数、类型混淆、额外属性和无效枚举", () => {
  for (const args of [{}, { size: NaN }, { opacity: "50" }, { flow: 1, relative: 1 }, { size: 4, other: 1 }])
    assert.throws(() => clampToolArgs("set_brush_properties", args));
  assert.throws(() => clampToolArgs("switch_tool", { tool: "constructor" }));
  assert.throws(() => clampToolArgs("layer_operation", { operation: "select" }));
});
test("嵌套配置限制端口、地址、类型和超时", () => {
  assert.deepEqual(validateConfig(defaults), defaults);
  assert.throws(() => validateConfig({...defaults,port:9000}));
  for (const override of [{baseUrl:"http://example.com"},{kind:"other"},{apiKey:null},{timeoutMs:99}])
    assert.throws(() => validateConfig({...defaults,llm:{...defaults.llm,...override}}));
});
test("九条预置指令，空触发语与应用内跨字段规范化查重", () => {
  const {defaultLibrary,validateLibrary,normalizeCommandText} = protocol;
  assert.equal(normalizeCommandText(" ＡＢ，　Ｃ！５０％ "), "abc50%");
  assert.equal(normalizeCommandText("流量 - ５．５％。"), "流量-5.5%");
  assert.notEqual(normalizeCommandText("流量-5.5%"),normalizeCommandText("流量55%"));
  const lib = defaultLibrary(), app = lib.apps[0];
  assert.deepEqual(validateLibrary(lib),lib);
  assert.equal(app.items.length,9);
  assert.equal(app.name,"Photoshop 2026");
  app.items[0].trigger = "";
  delete app.items[1].trigger;
  assert.equal(validateLibrary(lib).apps[0].items[1].trigger,"");
  const original = {...app.items[0]};
  for (const field of ["trigger","name"]) for (const text of ["画 笔工具！"," 切换，橡皮擦！","不透明度设为５０％"]) {
    app.items[0] = {...original, [field]:text, enabled:false};
    assert.throws(()=>validateLibrary(lib),/重复/);
  }
  app.items[0] = original;
  lib.apps.push({...structuredClone(app),id:"another"});
  assert.doesNotThrow(()=>validateLibrary(lib));
});
test("快捷键只允许已知主键和修饰键", () => {
  for (const key of ["constructor","__proto__","G;echo","Ctrl",""]) {
    assert.throws(()=>protocol.validateShortcut({key,modifiers:[]}));
  }
  for (const modifiers of [["Ctrl","Ctrl"],["ctrl"],["Alt","unknown"],null])
    assert.throws(()=>protocol.validateShortcut({key:"G",modifiers}));
  assert.deepEqual(protocol.validateShortcut({key:"G",modifiers:["Shift","Ctrl"]}), {key:"G",modifiers:["Ctrl","Shift"]});
});
