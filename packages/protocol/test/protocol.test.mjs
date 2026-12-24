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
test("图层、选区、视图新动作严格校验操作枚举及参数", () => {
  for (const [action, operations] of Object.entries({
    layer_operation: ["toggle_visibility","add_mask","merge_visible","merge_down","convert_smart_object"],
    selection_operation: ["select_all","deselect","invert"],
    view_operation: ["actual_pixels","fit_screen"]
  })) {
    for (const operation of operations) {
      assert.deepEqual(clampToolArgs(action,{operation}),{action,args:{operation}});
      assert.throws(()=>clampToolArgs(action,{operation,name:"多余"}));
    }
    for (const args of [{},{operation:"unknown"},{operation:["invert"]}])
      assert.throws(()=>clampToolArgs(action,args));
  }
  for (const operation of ["actual_pixels","fit_screen"]) {
    assert.throws(()=>clampToolArgs("view_operation",{operation,percent:100}));
    assert.throws(()=>clampToolArgs("view_operation",{operation,relative:true}));
  }
  const zoom = args => clampToolArgs("view_operation",{operation:"zoom",...args}).args;
  assert.deepEqual(zoom({percent:200}),{operation:"zoom",percent:200});
  assert.equal(zoom({percent:0}).percent,1);
  assert.equal(zoom({percent:5000}).percent,3200);
  assert.deepEqual(zoom({percent:-25,relative:true}),{operation:"zoom",percent:-25,relative:true});
  assert.equal(zoom({percent:-5000,relative:true}).percent,-3200);
  assert.equal(zoom({percent:5000,relative:true}).percent,3200);
  for (const bad of [{},{percent:NaN},{percent:Infinity},{percent:"100"},{percent:100,relative:1},{percent:100,extra:true}])
    assert.throws(()=>clampToolArgs("view_operation",{operation:"zoom",...bad}));
});
test("内置记录允许旧库缺省，保留未知 ID，拒绝无效或重复 ID", () => {
  const lib = protocol.defaultLibrary();
  assert.deepEqual(lib.seededBuiltins,lib.apps[0].items.map(item=>item.id));
  delete lib.seededBuiltins;
  assert.deepEqual(protocol.validateLibrary(lib),lib);
  for (const seededBuiltins of [null,"x",{},[""],["  "],["x","x"],[1],["bad\n"]])
    assert.throws(()=>protocol.validateLibrary({...lib,seededBuiltins}));
  for (const seededBuiltins of [[],["custom","brush"]])
    assert.deepEqual(protocol.validateLibrary({...lib,seededBuiltins}).seededBuiltins,seededBuiltins);
});
test("28 条预置指令，空触发语与应用内跨字段规范化查重", () => {
  const {defaultLibrary,validateLibrary,normalizeCommandText} = protocol;
  assert.equal(normalizeCommandText(" ＡＢ，　Ｃ！５０％ "), "abc50%");
  assert.equal(normalizeCommandText("流量 - ５．５％。"), "流量-5.5%");
  assert.notEqual(normalizeCommandText("流量-5.5%"),normalizeCommandText("流量55%"));
  const lib = defaultLibrary(), app = lib.apps[0];
  assert.deepEqual(validateLibrary(lib),lib);
  assert.equal(app.items.length,28);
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
