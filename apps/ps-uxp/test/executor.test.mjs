import test from "node:test";
import assert from "node:assert/strict";
import { createExecutor, parsePresets } from "../src/ps-executor.js";
import { readFileSync } from "node:fs";

function host() {
  const calls = [], modal = [];
  const active = { id: 24, name: "稿件", visible: true, opacity: 75, kind: "pixel" };
  const doc = {
    layers: [active], activeLayers: [active],
    async createLayer(opts) { calls.push(opts); return opts; }
  };
  const app = { documents: [doc], activeDocument: doc };
  const action = { async batchPlay([desc]) {
    if (desc._obj !== "get") { calls.push(desc); return [{}]; }
    const prop = desc._target[0]._property;
    if (prop === "presetManager") return [{presetManager:[{_obj:"brush",name:["粗线","细线"]}]}];
    if (prop === "tool") return [{tool:{_value:"paintbrushTool"},currentToolOptions:{
      opacity:{_value:85}, flow:{_value:45}, brush:{diameter:{_value:24},hardness:{_value:0}}
    }}];
    return [{ name:"细线" }];
  }};
  const core = { async executeAsModal(fn, opts) { modal.push(opts); return fn(); } };
  const constants = { BlendMode: { MULTIPLY:"multiply" }, LayerKind:{GROUP:"group"} };
  return { calls, modal, active, app, action, executor:createExecutor({app,action,core,constants}) };
}
test("UXP v5 仅允许两个本机端点", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json",import.meta.url)));
  assert.equal(manifest.manifestVersion,5);
  assert.deepEqual(manifest.requiredPermissions,{network:{domains:"all"}});
});
test("UXP 枚举扁平和嵌套预设、切换及拒绝重名误选", async () => {
  const { executor, calls, action } = host();
  assert.deepEqual(parsePresets([{name:"外",children:[{name:"内",items:["墨"]}]}])[0].preset,
    {presetName:"墨",group:"外/内"});
  assert.equal((await executor.enumerate()).length, 2);
  await executor.execute("select_brush_preset",{presetName:"细线"});
  assert.equal(calls.at(-1)._target[0]._name,"细线");
  await assert.rejects(executor.execute("select_brush_preset",{presetName:"不存在"}), /未找到/);
  action.batchPlay = async () => [{presetManager:[{name:["同名","同名"]}]}];
  await executor.enumerate();
  await assert.rejects(executor.execute("select_brush_preset",{presetName:"同名"}), /重名/);
});
test("UXP 读取实时状态后计算画笔增量和最终边界，写入位于模态作用域", async () => {
  const {executor,calls,modal}=host();
  assert.deepEqual(await executor.context(),{tool:"paintbrushTool",size:24,opacity:85,flow:45,hardness:0,layer:"稿件"});
  assert.equal(modal.length,0);
  await executor.execute("set_brush_properties",{size:-100,opacity:20,hardness:20,flow:-10,relative:true});
  assert.equal(modal.length,1);
  assert.equal(calls[0].to.diameter._value,1);
  assert.equal(calls[0].to.hardness._value,20);
  assert.equal(calls[1].to.opacity._value,100);
  assert.equal(calls[1].to.flow._value,35);
});
test("UXP 图层混合模式、选中、显隐、相对不透明度、历史和无文档报错", async () => {
  const { executor, calls, app, active }=host();
  const layer = (operation,args={})=>executor.execute("layer_operation",{operation,...args});
  await layer("create",{name:"光影",blendMode:"multiply"});
  assert.deepEqual(calls[0],{name:"光影",blendMode:"multiply"});
  await layer("select",{name:"稿件"});
  assert.equal(calls.at(-1)._target[0]._id,24);
  await layer("toggle_visibility");
  assert.equal(active.visible,false);
  await layer("opacity",{opacity:-10,relative:true});
  assert.equal(active.opacity,65);
  await executor.execute("history_operation",{operation:"undo",steps:2});
  assert.deepEqual(calls.slice(-2).map(c=>c._target[0]._value),["previous","previous"]);
  app.documents = [];
  await assert.rejects(layer("duplicate"), /无打开文档/);
});
