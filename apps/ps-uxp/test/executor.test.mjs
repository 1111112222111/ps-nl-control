import test from "node:test";
import assert from "node:assert/strict";
import { createExecutor, parsePresets } from "../src/ps-executor.js";
import { readFileSync } from "node:fs";

function host() {
  const calls = [], modal = [];
  const active = { id: 24, name: "稿件", visible: true, opacity: 75, kind: "pixel" };
  const doc = {
    id: 7, width: 1920, height: 1080, zoom: 100,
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
  return { calls, modal, active, doc, app, action, executor:createExecutor({app,action,core,constants}) };
}
test("UXP v5 仅允许两个本机端点，版本为 1.1.0 且图标文件完整", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json",import.meta.url)));
  assert.equal(manifest.manifestVersion,5);
  assert.equal(manifest.version,"1.1.0");
  assert.deepEqual(manifest.requiredPermissions,{network:{domains:"all"}});
  assert.equal(manifest.icons.length,2);
  assert.equal(manifest.entrypoints[0].icons.length,2);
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

test("UXP 新增工具均使用对应工具引用", async () => {
  const {executor,calls,modal} = host();
  for (const [tool,ref] of Object.entries({
    lasso:"lassoTool",eyedropper:"eyedropperTool",text:"typeCreateOrEditTool",pen:"penTool",
    crop:"cropTool",gradient:"gradientTool",clone:"cloneStampTool",hand:"handTool",zoom:"zoomTool"
  })) {
    await executor.execute("switch_tool",{tool});
    assert.equal(calls.at(-1)._obj,"select");
    assert.deepEqual(calls.at(-1)._target,[{_ref:ref}]);
  }
  assert.equal(modal.length,9);
});

const descriptors = [
  ["layer_operation","add_mask",{_obj:"make",new:{_class:"channel"},
    at:{_ref:"channel",_enum:"channel",_value:"mask"},using:{_enum:"userMaskEnabled",_value:"revealAll"}}],
  ["layer_operation","merge_visible",{_obj:"mergeVisible"}],
  ["layer_operation","merge_down",{_obj:"mergeLayersNew"}],
  ["layer_operation","convert_smart_object",{_obj:"newPlacedLayer"}],
  ["selection_operation","select_all",{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],to:{_enum:"ordinal",_value:"all"}}],
  ["selection_operation","deselect",{_obj:"set",_target:[{_ref:"channel",_property:"selection"}],to:{_enum:"ordinal",_value:"none"}}],
  ["selection_operation","invert",{_obj:"inverse"}],
  ["view_operation","actual_pixels",{_obj:"select",_target:[{_ref:"menuItemClass",_enum:"menuItemType",_value:"actualPixels"}]}],
  ["view_operation","fit_screen",{_obj:"select",_target:[{_ref:"menuItemClass",_enum:"menuItemType",_value:"fitOnScreen"}]}]
];
test("UXP 新动作模态描述符正确，缺文档和无效操作不发命令", async () => {
  const {executor,calls,modal,app} = host();
  for (const [name,operation,descriptor] of descriptors) {
    await executor.execute(name,{operation});
    assert.deepEqual(calls.at(-1),{...descriptor,_options:{dialogOptions:"dontDisplay"}});
  }
  assert.equal(modal.length,descriptors.length);
  for (const name of ["layer_operation","selection_operation","view_operation"])
    await assert.rejects(executor.execute(name,{operation:"other"}),/无效/);
  app.documents = [];
  for (const [name,operation] of descriptors)
    await assert.rejects(executor.execute(name,{operation}),/无打开文档/);
  assert.equal(calls.length,descriptors.length);
});
test("UXP 合并可见图层和选区、视图无需活动图层，向下合并要求单选", async () => {
  const {executor,app,calls,active} = host();
  app.activeDocument.activeLayers = [];
  for (const [name,operation] of descriptors) {
    const result = executor.execute(name,{operation});
    if (name==="layer_operation" && operation!=="merge_visible") await assert.rejects(result,/请先选择图层/);
    else await result;
  }
  assert.equal(calls[0]._obj,"mergeVisible");
  app.activeDocument.activeLayers = [active,{id:25}];
  await assert.rejects(executor.execute("layer_operation",{operation:"merge_down"}),/只选择一个/);
  assert.equal(calls.length,6);
});
test("UXP 透传批处理返回的错误与拒绝原因", async () => {
  const {executor,action} = host();
  for (const [name,operation] of descriptors) {
    for (const error of [{_obj:"error",message:"宿主拒绝"},{result:-1,message:"宿主拒绝"}]) {
      action.batchPlay = async()=>[error];
      await assert.rejects(executor.execute(name,{operation}),/宿主拒绝/);
    }
    action.batchPlay = async()=>{throw new Error("宿主异常");};
    await assert.rejects(executor.execute(name,{operation}),/宿主异常/);
  }
});
test("UXP 动态画布缩放使用 setPanZoom、像素单位中心、DOM zoom 预读与边界钳制", async () => {
  const {executor,calls,modal,doc,app,action} = host();
  let readInModal = false;
  Object.defineProperty(doc,"zoom",{
    configurable:true,
    get() { readInModal = modal.length > 0; return 25; }
  });
  const msg = await executor.execute("view_operation",{operation:"zoom",percent:25,relative:true});
  assert.equal(msg,"画布缩放 50%");
  assert.equal(readInModal,false);
  assert.equal(modal.length,1);
  assert.deepEqual(calls[0],{
    _obj:"setPanZoom",
    _target:[{_ref:"document",_id:7}],
    x:{_unit:"pixelsUnit",_value:960},
    y:{_unit:"pixelsUnit",_value:540},
    z:{_unit:"percentUnit",_value:0.5},
    resize:false,
    animate:false,
    _options:{dialogOptions:"dontDisplay"}
  });

  // 高倍率相对减少
  Object.defineProperty(doc,"zoom",{configurable:true,get:()=>200});
  assert.equal(await executor.execute("view_operation",{operation:"zoom",percent:-25,relative:true}),"画布缩放 175%");
  assert.equal(calls.at(-1).z._value,1.75);

  // 绝对缩放不依赖当前 zoom，并钳制在 [1, 3200]
  Object.defineProperty(doc,"zoom",{configurable:true,get:()=>{throw new Error("不应读取");}});
  assert.equal(await executor.execute("view_operation",{operation:"zoom",percent:5000}),"画布缩放 3200%");
  assert.equal(calls.at(-1).z._value,32);
  assert.equal(await executor.execute("view_operation",{operation:"zoom",percent:0}),"画布缩放 1%");
  assert.equal(calls.at(-1).z._value,0.01);

  // 读取失败或非法 zoom 时不进入模态、不写入
  const before = calls.length, modalBefore = modal.length;
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:10,relative:true}),/无法读取当前缩放比例/);
  Object.defineProperty(doc,"zoom",{configurable:true,get:()=>0});
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:10,relative:true}),/无法读取当前缩放比例/);
  assert.equal(calls.length,before);
  assert.equal(modal.length,modalBefore);

  // 非法尺寸 / 文档 ID / 无文档
  doc.width = 0;
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:100}),/文档尺寸/);
  doc.width = 1920; doc.id = 0;
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:100}),/文档 ID/);
  doc.id = 7; app.documents = [];
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:100}),/无打开文档/);

  // 模态内文档切换或关闭拒绝写入
  app.documents = [doc];
  const origModal = createExecutor({
    app,
    action,
    core:{async executeAsModal(fn){app.activeDocument = {id:99}; return fn();}},
    constants:{BlendMode:{},LayerKind:{}}
  });
  await assert.rejects(origModal.execute("view_operation",{operation:"zoom",percent:100}),/活动文档已变化/);
  app.activeDocument = doc;
  action.batchPlay = async()=>[{_obj:"error",message:"缩放失败"}];
  await assert.rejects(executor.execute("view_operation",{operation:"zoom",percent:100}),/缩放失败/);
});
