import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";
import { LibraryStore } from "../dist/main/library-store.js";
import { ConfigStore } from "../dist/main/config-store.js";
import { applyConfig, registerIpc } from "../dist/main/ipc.js";
import { buildHotkeyScript, runPowerShell, sendHotkey } from "../dist/main/win-hotkey-sender.js";
import { defaults, defaultLibrary } from "@ps/protocol";
import { authorizedMergeOp, routeL1, routeL1WithSource, similarItem } from "../dist/main/core/router-l1.js";
import { routeL2, parseCalls } from "../dist/main/core/router-l2.js";
import { Controller } from "../dist/main/core/controller.js";
import { PhotoshopAdapter } from "../dist/main/core/ps-adapter.js";
import { PsServer } from "../dist/main/core/ws-server.js";
import { createMockDocument, startMock } from "../../../scripts/mock-ps-client.mjs";

async function until(predicate) {
  for(let i=0;i<100;i++){ if(predicate()) return; await wait(30); }
  assert.fail("等待插件状态超时");
}

const input = text => ({ source: "text", text });
const presets = [{ presetName: "铅笔" },{ presetName: "水彩湿边笔刷" }];
const config = { ...defaults, llm: {...defaults.llm,apiKey:"test-only"} };
const response = (...calls) => ({choices:[{finish_reason:"tool_calls",message: {tool_calls: calls.map(([name,args]) =>
  ({ type:"function", function:{name, arguments:JSON.stringify(args)} }))}}]});
const compound = response(["switch_tool",{tool:"brush"}], ["set_brush_properties",{size:15000,opacity:55}]);

const spec = { key:"G", modifiers:["Ctrl"] };
const shortcut = { type:"shortcut", shortcut:spec, id:"group", group:"工具", name:"建立组", trigger:"Ctrl G", enabled:true };
function mockLibrary() {
  const app = defaultLibrary().apps[0], history = [];
  app.items.push({...shortcut});
  return { app, history, remember:text=>history.push(text) };
}
const offline = { connected:false, session:1, context:{}, presets, execute:async()=>assert.fail() };

test("触发语优先于名称；停用拦截早于正则、语义、快捷键和连接检查", async () => {
  const lib = mockLibrary();
  const [pencil,brush] = lib.app.items;
  assert.equal(routeL1(" 画笔工具！", [brush,{...pencil,trigger:"画笔工具"}]).id,"pencil");
  for (const item of lib.app.items) item.enabled = false;
  const ctl = new Controller(offline,()=>defaults,async()=>assert.fail(),lib,async()=>assert.fail());
  for (const text of [" 切 换 ，铅笔！","切换—铅笔"," 画笔 工具。","不透明度设为 ５０％！","ＣＴＲＬ，Ｇ","撤 销！！"])
    assert.equal((await ctl.submit(input(text))).state,"Disabled");
  assert.equal((await ctl.submit(input("？！"))).state,"NotFound");
  assert.deepEqual(lib.history,[]);
});
test("L1 数值、原始名称与复合指令回退，不做模糊猜测", () => {
  const local = text => routeL1(text,[])?.command;
  for (const prefix of ["画笔","笔刷"]) assert.equal(local(prefix+"不透明度 50%").action,"set_brush_properties");
  for (const prefix of ["","图层","将当前图层的"]) assert.equal(local(prefix+"不透明度设为 ４５％").args.operation,"opacity");
  assert.deepEqual(local("画笔大小减10").args,{size:-10,relative:true});
  assert.equal(local("不透明度 150%").args.opacity,100);
  assert.equal(local("流量+15").args.relative,true);
  assert.equal(local("硬度50").args.hardness,50);
  assert.equal(local("重做35步").args.steps,20);
  assert.equal(local("显示当前图层").args.operation,"show");
  assert.equal(local("图层显隐").args.operation,"toggle_visibility");
  assert.equal(local("当前笔刷").action,"get_context");
  assert.equal(local("设置画笔大小为50").args.size,50);
  assert.equal(local("新建图层 My Layer").args.name,"My Layer");
  assert.equal(local("新建图层名为 My Normal").args.name,"My Normal");
  assert.equal(local("选择图层 Ｍy  Layer！").args.name,"Ｍy  Layer！");
  assert.equal(local("切换笔刷预设 My Ｂrush!").args.presetName,"My Ｂrush!");
  assert.equal(local("新建图层 正片叠底").args.blendMode,"multiply");
  assert.equal(local("新建图层名为正片叠底").args.name,"正片叠底");
  assert.deepEqual(local("新建图层名为Ink，混合模式为正片叠底").args,{operation:"create",name:"Ink",blendMode:"multiply"});
  for (const text of ["新建图层 线稿并复制","水彩湿边笔","切铅笔","新建图层再把大小调到10","缩小加 25%","放大减 25%"])
    assert.equal(local(text),undefined,text);
  assert.deepEqual(local("缩放到 200%"),{action:"view_operation",args:{operation:"zoom",percent:200}});
  assert.deepEqual(local("缩小到 50%"),{action:"view_operation",args:{operation:"zoom",percent:50}});
  assert.deepEqual(local("缩放到 ２００％"),{action:"view_operation",args:{operation:"zoom",percent:200}});
  assert.deepEqual(local("缩放加 ２５．５％"),{action:"view_operation",args:{operation:"zoom",percent:25.5,relative:true}});
  assert.deepEqual(local("缩放＋２５％"),{action:"view_operation",args:{operation:"zoom",percent:25,relative:true}});
  assert.deepEqual(local("放大 15"),{action:"view_operation",args:{operation:"zoom",percent:15,relative:true}});
  assert.deepEqual(local("缩小 30%"),{action:"view_operation",args:{operation:"zoom",percent:-30,relative:true}});
  assert.deepEqual(local("缩放 0%"),{action:"view_operation",args:{operation:"zoom",percent:1}});
  assert.deepEqual(local("缩放 5000%"),{action:"view_operation",args:{operation:"zoom",percent:3200}});
});
test("停用实际像素后缩放到 100% 仍返回 Disabled", async () => {
  const lib = mockLibrary();
  lib.app.items.find(i=>i.id==="actual_pixels").enabled = false;
  const ctl = new Controller(offline,()=>defaults,async()=>assert.fail(),lib,async()=>assert.fail());
  assert.equal((await ctl.submit(input("缩放到 100%"))).state,"Disabled");
});
const localRoute = (text, items = defaultLibrary().apps[0].items) =>
  routeL1WithSource(text, items, {allowSimilar:true});
const candidate = (trigger, id = "one", name = "快捷键") => ({...shortcut, id, trigger, name});

test("新增 19 条内置指令的名称与触发语均精确匹配指定动作", async () => {
  const entries = [
    ["lasso","套索工具","切换套索"],["eyedropper","吸管工具","切换吸管"],["text","文字工具","切换文字"],
    ["pen","钢笔工具","切换钢笔"],["crop","裁剪工具","切换裁剪"],["gradient","渐变工具","切换渐变"],
    ["clone","仿制图章工具","切换仿制图章"],["hand","抓手工具","切换抓手"],["zoom","缩放工具","切换缩放"],
    ["toggle_visibility","切换图层显隐","切换显隐"],["add_mask","添加图层蒙版","添加蒙版"],
    ["merge_visible","合并可见图层","合并所有可见图层"],["merge_down","向下合并图层","向下合并"],
    ["convert_smart_object","转换为智能对象","转为智能对象"],["select_all","全选","全部选中"],
    ["deselect","取消选择","取消选区"],["invert","反选","反选选区"],
    ["actual_pixels","实际像素","缩放到 100%"],["fit_screen","适合屏幕","适应屏幕"]
  ];
  const lib = mockLibrary(), executed = [];
  const ctl = new Controller({...offline,connected:true,execute:async cmd=>{executed.push(cmd);return "ok";}},
    ()=>defaults,async()=>assert.fail(),lib);
  for (const [i,[id,name,trigger]] of entries.entries()) {
    const action = i<9 ? "switch_tool" : i<14 ? "layer_operation" : i<17 ? "selection_operation" : "view_operation";
    const command = {action,args:i<9 ? {tool:id} : {operation:id}};
    for (const text of [name,trigger]) {
      const hit = localRoute(text);
      assert.equal(hit.route,"L1",text);
      assert.equal(hit.match.id,id);
      assert.deepEqual(hit.match.command,command);
    }
    assert.equal((await ctl.submit(input(trigger))).route,"L1");
    assert.deepEqual(executed.at(-1),command);
  }
  assert.equal(lib.history.length,19);
});

const layerCommand = operation => ({action:"layer_operation",args:{operation}});
const readyMatcher = match => ({setEnabled(){},getStatus:()=>({state:"ready"}),match});

test("合并白名单检查原文与 NFKC，三个入口在语义、执行和历史之前拒绝", async () => {
  const lib = mockLibrary(), calls = [];
  const effect = name => async()=>{calls.push(name);return [];};
  const ctl = new Controller({...offline,connected:true,execute:effect("执行")},()=>defaults,effect("L2"),
    lib,effect("快捷键"),readyMatcher(effect("向量")));
  const down = lib.app.items.find(i=>i.id==="merge_down");
  async function rejected(text) {
    for (const result of [await ctl.submit(input(text)),await ctl.generate(text),await ctl.testCommand(text)])
      assert.equal(result.state,"Error",text);
  }
  for (const text of ["请合并当前图层","不执行向下合并","向下合并好不好","向㊦合并","向下合并！","向下合，并",
      "新建图层再 向下合并","新建图层后向下合并","请帮我向下合并","请合并所有可见图层？"]) {
    assert.equal(authorizedMergeOp(text),undefined,text);
    assert.equal(localRoute(text),undefined,text);
    assert.equal(routeL1(text,[]),undefined,text);
    await rejected(text);
  }
  for (const text of ["不执行向下合并","向下合并好不好","压平画面","合并所有可见图层"]) {
    lib.app.items = [{...down,trigger:text}];
    await rejected(text);
  }
  assert.throws(()=>localRoute("合并所有可见图层",lib.app.items),/合并方向/);
  assert.deepEqual([calls,lib.history],[[],[]]);
  assert.equal(authorizedMergeOp(" 给 我 向 下 合 并 图 层 "),"merge_down");
  assert.equal(authorizedMergeOp("帮我合并可见图层"),"merge_visible");
  assert.equal(localRoute("请向下合并",[candidate("向下合并")]),undefined);
  assert.equal(similarItem("请压平画面",[{...down,trigger:"压平画面"}]),undefined);
});

test("L2 合并必须单条且方向一致，整组预检不执行前置动作", async () => {
  const down = layerCommand("merge_down"), visible = layerCommand("merge_visible");
  const create = layerCommand("create"), lib = mockLibrary(), executed = [], calls = [];
  let result;
  const ctl = new Controller({...offline,connected:true,execute:async cmd=>{executed.push(cmd);return "ok";}},
    ()=>defaults,async text=>{calls.push(text);return result;},lib);
  for (const [text,commands] of [["请向下合并",[visible]],["请合并可见图层",[down]],["请向下合并",[down,down]],
      ["请向下合并",[create,down]],["请向下合并",[down,create]],["未知",[visible]]]) {
    result = commands;
    assert.equal((await ctl.submit(input(text))).state,"Error",text);
    assert.equal((await ctl.generate(text)).state,"Error",text);
  }
  assert.equal(calls.length,12);
  assert.deepEqual([executed,lib.history],[[],[]]);
  result = [down];
  assert.equal((await ctl.testCommand("请向下合并")).state,"NotFound");
  assert.deepEqual(await ctl.generate("请向下合并"),{state:"Preview",command:down});
  assert.equal((await ctl.submit(input("请向下合并"))).route,"L2");
  assert.deepEqual(executed,[down]);
  assert.deepEqual(lib.history,["请向下合并"]);
});

test("ready 匹配器过滤合并关键词和向量候选，原数组替换时重建索引并拒绝过期推理", async () => {
  const lib = mockLibrary(), pools = [];
  const down = lib.app.items.find(i=>i.id==="merge_down");
  const pen = lib.app.items.find(i=>i.id==="pen");
  lib.app.items = [{...down,trigger:"压平画面"},pen];
  let replace = false;
  const matcher = readyMatcher(async (_,items)=>{
    pools.push(items);
    if (replace) lib.app.items = [...lib.app.items];
    return {id:replace ? pen.id : down.id};
  });
  const ctl = new Controller(offline,()=>defaults,async()=>assert.fail(),lib,undefined,matcher);
  assert.equal((await ctl.testCommand("请向下合并")).state,"NotFound");
  assert.equal(pools.length,0);
  for (const text of ["请压平画面","陌生词"]) assert.equal((await ctl.testCommand(text)).state,"NotFound");
  assert.deepEqual(pools,[[pen],[pen]]);
  assert.equal(pools[0],pools[1]);
  assert.equal((await ctl.testCommand("请钢笔工具")).route,"L1.5");
  lib.app.items = [down,{...pen,trigger:"压平画面"}];
  assert.equal((await ctl.testCommand("请压平画面","pen")).route,"L1.5");
  replace = true;
  assert.match((await ctl.testCommand("陌生词")).message,/指令库已变更/);
  assert.notEqual(pools.at(-1),pools[0]);
  assert.deepEqual(lib.history,[]);
});

test("L1 优先保留原参数，L1.5 先统一动词再去前缀和虚词，空键不匹配", () => {
  assert.equal(localRoute(" 切换，铅笔！").route,"L1");
  assert.equal(localRoute("调整图层不透明度").route,"L1");
  const layer = localRoute(" 新建图层 My Layer ",[candidate("新建图层MyLayer吧")]);
  assert.equal(layer.route,"L1");
  assert.equal(layer.match.command.args.name,"My Layer");
  for (const text of ["切换为铅笔","帮我切换到铅笔","切到铅笔","请使用铅笔","麻烦帮我选用一下铅笔吧",
      "给我换成铅笔","我想改为铅笔","我要切成铅笔","请 切换到 铅笔！","请铅笔工具"]) {
    const result = localRoute(text);
    assert.equal(result?.route,"L1.5",text);
    assert.equal(result.match.id,"pencil",text);
  }
  assert.equal(localRoute("请一下",[candidate("帮我","empty","吧")]),undefined);
  assert.equal(localRoute("请甲",[candidate("甲乙")]),undefined);
  assert.equal(localRoute("请甲",[candidate("甲")]).match.id,"one");
  assert.equal(localRoute("请合并当前图层",[candidate("合并当前图层")]),undefined);
});

test("L1.5 Dice 按重复次数取交集，包含 0.72 得分和 0.12 分差边界", () => {
  assert.equal(localRoute("复制作当前图层").match.id,"duplicate"); // 8/11
  assert.equal(localRoute("aaaaab",[candidate("aaaaac")]).route,"L1.5"); // 8/10
  assert.equal(localRoute("aaaaaab",[candidate("aaab")]),undefined); // 6/9
  const query = "abcdefghijklmn";
  const best = candidate("abcdefghijxyz"); // 18/25 = 0.72
  const next = candidate("abcdefgz","two"); // 12/20 = 0.60
  const close = candidate("abcdefghxy","three"); // 14/22，分差不足 0.12
  assert.equal(localRoute(query,[best]).route,"L1.5");
  assert.equal(localRoute(query,[candidate("abcdefghijxyzw")]),undefined); // 18/26
  for (const items of [[next,best],[best,next]]) assert.equal(localRoute(query,items).match.id,"one");
  assert.equal(localRoute(query,[best,next,close]),undefined);
});

test("L1.5 按 id 合并名称与触发语，归一化冲突和相似度并列均回退", async () => {
  const same = candidate("切换铅笔","one","使用铅笔");
  assert.equal(localRoute("请切到铅笔",[same]).match.id,"one");
  const typo = "复制作当前图层";
  const duplicate = candidate("复制当前图层","copy","请复制当前图层");
  assert.equal(localRoute(typo,[duplicate]).match.id,"copy");
  assert.equal(localRoute(typo,[candidate("图层副本","copy","复制当前图层")]).match.id,"copy");
  assert.equal(localRoute(typo,[duplicate,candidate("帮我复制当前图层","other")]),undefined);
  const lib = mockLibrary(), calls = [];
  lib.app.items.push({...candidate("选用铅笔","other"),enabled:false});
  const ctl = new Controller(offline,()=>defaults,async text=>{calls.push(text);return [];},lib);
  assert.equal((await ctl.testCommand("请切到铅笔","pencil")).state,"NotFound");
  assert.equal((await ctl.submit(input("请切到铅笔"))).state,"NotFound");
  assert.deepEqual(calls,["请切到铅笔"]);
  assert.deepEqual(lib.history,[]);
});

test("L1.5 对原文拦截否定、复合动作和首尾换行，控制器仅在提交时回退语义", async () => {
  const target = "复制当前选中的背景图层";
  for (const prefix of ["不要","别","别再","不准","禁止","无需","不用","不能","不想","无须","并非","不是","勿"])
    assert.equal(localRoute(prefix+target,[candidate(target)]),undefined,prefix);
  for (const suffix of ["然后","接着","并且","并撤销","以及","同时","顺便","依次","再把","再重做","再撤销",";","；",",","，"])
    assert.equal(localRoute("请"+target+suffix,[candidate(target)]),undefined,suffix);
  const calls = [], lib = mockLibrary();
  const ctl = new Controller(offline,()=>defaults,async text=>{calls.push(text);return [];},lib);
  const texts = ["不要切换铅笔","别撤销上一步","复制当前图层并撤销","切换为铅笔\n撤销",
    "\n切换为铅笔","切换为铅笔\r","切换为\r\n铅笔","切换为铅笔，","请复制当前图层;"];
  for (const text of texts) {
    assert.equal((await ctl.testCommand(text)).state,"NotFound",text);
    assert.equal((await ctl.submit(input(text))).state,"NotFound",text);
  }
  assert.deepEqual(calls,texts.map(text=>text.trim()));
  assert.deepEqual(lib.history,[]);
});

test("L1.5 排除含数字的输入或整条候选，L1 参数仍可用", () => {
  const target = "复制当前选中的背景图层";
  for (const n of ["5","５"]) {
    assert.equal(localRoute(target+n,[candidate(target)]),undefined);
    assert.equal(localRoute("请"+target,[candidate(target+n,"a",target)]),undefined);
    assert.equal(localRoute("请"+target,[candidate(target,"b",target+n)]),undefined);
  }
  assert.equal(localRoute("请调整图层不透明度"),undefined);
  assert.equal(localRoute("不透明度设为 ５０％").route,"L1");
  assert.equal(localRoute("画笔大小 ５").route,"L1");
});

test("L1.5 双向排除高相似度的对立操作", () => {
  const suffix = "当前选中的背景图层";
  assert.equal(localRoute("显示"+suffix,[candidate("查看"+suffix)]).route,"L1.5"); // 16/20
  for (const [a,b] of [["隐藏","显示"],["关闭","打开"],["开启","隐藏"],["撤销","重做"],["撤回","重做"],
      ["UNDO","redo"],["放大","缩小"],["加大","减小"],["增加","减少"],["提高","降低"],["上","下"],
      ["新建","删除"],["创建","移除"],["复制","删除"]]) {
    const tail = a === "UNDO" ? suffix+"的全部操作" : suffix;
    assert.equal(localRoute(a+tail,[candidate(b+tail)]),undefined,a);
    assert.equal(localRoute(b+tail,[candidate(a+tail)]),undefined,b);
  }
});

test("L1.5 预览校验 expectedId，提交透传路由，生成只走精确、参数或语义匹配", async () => {
  const lib = mockLibrary(), calls = [], executed = [], sent = [];
  const app = {...offline,connected:true,execute:async cmd=>{executed.push(cmd);return "ok";}};
  const semantic = async text=>{calls.push(text);return [{action:"get_context",args:{}}];};
  const ctl = new Controller(app,()=>defaults,semantic,lib,async key=>{sent.push(key);return "ok";});
  assert.equal((await ctl.testCommand("切换为铅笔","pencil")).route,"L1.5");
  assert.equal((await ctl.testCommand("切换为铅笔","brush")).state,"NotFound");
  assert.equal((await ctl.testCommand("复制作当前图层","duplicate")).route,"L1.5");
  assert.equal((await ctl.testCommand("复制作当前图层","pencil")).state,"NotFound");
  assert.equal((await ctl.generate("切换铅笔")).command.args.tool,"pencil");
  assert.equal((await ctl.generate("新建图层 My Layer")).command.args.name,"My Layer");
  for (const text of ["切换为铅笔","复制作当前图层","请建立组"])
    assert.equal((await ctl.generate(text)).command.action,"get_context");
  assert.deepEqual(calls,["切换为铅笔","复制作当前图层","请建立组"]);
  assert.deepEqual([executed,sent,lib.history],[[],[],[]]);
  for (const text of [" 切换为铅笔 ","复制作当前图层","请建立组"])
    assert.equal((await ctl.submit(input(text))).route,"L1.5");
  assert.deepEqual(executed.map(cmd=>cmd.action),["switch_tool","layer_operation"]);
  assert.deepEqual(sent,[spec]);
  assert.deepEqual(lib.history,["切换为铅笔","复制作当前图层","请建立组"]);
  assert.equal((await ctl.submit(input("未知"))).route,"L2");
});

test("L1.5 归一化和 Dice 命中停用 API 或快捷键时不调用语义、执行或历史", async () => {
  const calls = [], lib = mockLibrary();
  const effect = name => async ()=>{calls.push(name);return [];};
  const app = {...offline,connected:true,execute:effect("api")};
  const ctl = new Controller(app,()=>defaults,effect("L2"),lib,effect("shortcut"));
  for (const item of [lib.app.items.find(i=>i.id==="duplicate"),candidate("复制当前图层")]) {
    lib.app.items = [{...item,enabled:false}];
    for (const text of ["请复制当前图层","复制作当前图层"]) {
      assert.equal((await ctl.testCommand(text)).state,"Disabled");
      assert.equal((await ctl.submit(input(text))).state,"Disabled");
    }
  }
  assert.deepEqual(calls,[]);
  assert.deepEqual(lib.history,[]);
});

test("语义请求携带精简上下文、本地无密钥时省略认证头", async () => {
  const calls = await routeL2("墨笔再放大",config,{layer:"线稿"},
    Array.from({length:20},(_,i)=>({presetName:"墨笔"})),async (url,options)=>{
      assert.equal(url,defaults.llm.baseUrl+"/chat/completions");
      assert.equal(options.headers.Authorization,"Bearer test-only");
      const body=JSON.parse(options.body), payload=JSON.parse(body.messages[1].content);
      assert.equal(body.tools.length,9);
      const operations = name => body.tools.find(t=>t.function.name===name).function.parameters.properties.operation.enum;
      assert.deepEqual(operations("selection_operation"),["select_all","deselect","invert"]);
      assert.deepEqual(operations("view_operation"),["actual_pixels","fit_screen","zoom"]);
      for (const op of ["add_mask","merge_visible","merge_down","convert_smart_object"])
        assert.ok(operations("layer_operation").includes(op));
      assert.equal(payload.presets.length,8);
      assert.equal(payload.context.layer,"线稿");
      assert.ok(!options.body.includes(config.llm.apiKey));
      return Response.json(compound);
    });
  assert.equal(calls[1].args.size,5000);
  await routeL2("?",{...defaults,llm:{...defaults.llm,kind:"local"}},{},[],async (_,options)=>{
    assert.equal("Authorization" in options.headers,false);
    return Response.json(response());
  });
});
test("合法空工具为未命中，畸形、截断、缺密钥、超时或 HTTP 失败报错", async () => {
  for (const finish_reason of ["stop","tool_calls"]) for (const message of [{},{tool_calls:[]}]) {
    const ctl = new Controller(offline,()=>config,async()=>parseCalls({choices:[{finish_reason,message}]}));
    assert.equal((await ctl.submit(input("未知"))).state,"NotFound");
  }
  for (const bad of [response(["delete",{}]), response(["switch_tool",{tool:"other"}]),
      response(["set_brush_properties",{size:"1"}]),{}, {choices:[{message:{}}]},
      ...[null,"",{},[{}]].map(tool_calls=>({choices:[{finish_reason:"stop",message:{tool_calls}}]})),
      {choices:[{finish_reason:"length",message:{}}]}, {choices:[{finish_reason:"stop",message:null}]}])
    assert.throws(()=>parseCalls(bad));
  await assert.rejects(routeL2("?",defaults,{},[]),/API Key/);
  await assert.rejects(routeL2("?",{...config,llm:{...config.llm,timeoutMs:10}},{},[],async (_, {signal}) => {
    await wait(100,null,{signal});
  }),/超时/);
  await assert.rejects(routeL2("?",config,{},[],async ()=>new Response("private", {status:401})), /HTTP 401$/);
  await assert.rejects(routeL2("?",config,{},[],async ()=>new Response("{")), /响应无效/);
});
test("断线可发送快捷键，本地测试与单条生成只预览，整组预检和中途停止", async () => {
  const app = {...offline}, lib = mockLibrary();
  let count=0;
  const ctl = new Controller(app,()=>config,async()=>parseCalls(compound),lib,async()=>{ count++;return "ok"; });
  assert.equal((await ctl.testCommand("建立组","group")).state,"Success");
  assert.equal((await ctl.testCommand("未知")).state,"NotFound");
  assert.equal((await ctl.generate("新建图层 My Layer")).state,"Preview");
  assert.equal((await ctl.generate("组合")).state,"Error");
  assert.equal(count,0);
  assert.deepEqual(lib.history,[]);
  assert.equal((await ctl.submit(input("建立组"))).state,"Success");
  assert.equal(count,1);
  assert.match((await ctl.submit(input("切换铅笔"))).message,/未连接/);
  app.connected=true;
  const invalid = new Controller(app,()=>config,async()=>parseCalls(response(
    ["switch_tool",{tool:"brush"}],["layer_operation",{operation:"delete"}])));
  assert.match((await invalid.submit(input("测试组合"))).message,/无效/);
  count=0;
  app.execute=async()=>{if (++count===2) throw new Error("无打开文档"); return "ok";};
  assert.match((await ctl.submit(input("测试组合"))).message,/已完成 1 步.*无打开文档/);
  assert.equal(count,2);
  assert.deepEqual(lib.history,["建立组"]);
});
test("模拟客户端撤销、重做完整还原画笔、选区、视图、图层和活动索引，失败不动历史", () => {
  const {execute,snapshot} = createMockDocument();
  const run = (action,operation,extra={})=>execute({action,args:{operation,...extra}});
  const layer = (op,extra)=>run("layer_operation",op,extra);
  const history = (operation,steps=1)=>run("history_operation",operation,{steps});
  const initial = snapshot();
  assert.throws(()=>layer("merge_down"),/向下合并/);
  assert.throws(()=>layer("merge_visible"),/不足/);
  assert.throws(()=>layer("select",{name:"不存在"}),/未找到/);
  assert.throws(()=>history("undo"),/不足/);
  execute({action:"switch_tool",args:{tool:"clone"}});
  execute({action:"set_brush_properties",args:{size:83}});
  run("selection_operation","select_all");
  assert.equal(snapshot().state.selection,"all");
  run("selection_operation","invert");
  assert.equal(snapshot().state.selection,"none");
  run("selection_operation","select_all");
  run("selection_operation","deselect");
  assert.equal(snapshot().state.selection,"none");
  run("view_operation","actual_pixels");
  assert.equal(snapshot().state.zoom,100);
  run("view_operation","zoom",{percent:250});
  assert.equal(snapshot().state.zoom,250);
  run("view_operation","zoom",{percent:-50,relative:true});
  assert.equal(snapshot().state.zoom,200);
  run("view_operation","zoom",{percent:5000,relative:true});
  assert.equal(snapshot().state.zoom,3200);
  history("undo",3);
  assert.equal(snapshot().state.zoom,100);
  run("view_operation","fit_screen");
  assert.equal(snapshot().state.view,"fit_screen");
  run("view_operation","actual_pixels");
  run("selection_operation","select_all");
  layer("create",{name:"底稿"});
  layer("add_mask");
  layer("convert_smart_object");
  const edited = snapshot();
  assert.equal(edited.layers[1].mask,true);
  assert.equal(edited.layers[1].smartObject,true);
  assert.equal(edited.state.view,"actual_pixels");
  assert.equal(edited.state.size,83);
  layer("merge_down");
  const merged = snapshot();
  assert.deepEqual([merged.layers.length,merged.current],[1,0]);
  history("undo");
  assert.deepEqual(snapshot(),edited);
  assert.throws(()=>layer("add_mask"),/已有/);
  assert.throws(()=>history("redo",2),/不足/);
  history("redo");
  assert.deepEqual(snapshot(),merged);
  history("undo",14);
  assert.deepEqual(snapshot(),initial);
  history("redo",13);
  assert.deepEqual(snapshot(),edited);
  layer("toggle_visibility");
  layer("create",{name:"顶层"});
  const before = snapshot();
  layer("merge_visible");
  assert.deepEqual(snapshot().layers.map(l=>[l.name,l.visible]),[["底稿",false],["顶层",true]]);
  assert.equal(snapshot().current,1);
  assert.throws(()=>history("redo"),/不足/);
  history("undo");
  assert.deepEqual(snapshot(),before);
});

test("固定回环端口联调：握手、同步、精确匹配、连续执行、断线重连", async t => {
  const server = new PsServer();
  const app = new PhotoshopAdapter(server);
  await server.start();
  const mock = startMock();
  t.after(async()=>{mock.stop();await server.stop();});
  await until(()=>app.connected && app.presets.length===4 && app.context.size===32);
  const ctl = new Controller(app,()=>config,(...args)=>routeL2(...args, async()=>Response.json(compound)));
  const run = text => ctl.submit(input(text));
  assert.equal((await run("切换铅笔")).route,"L1");
  assert.equal(app.context.tool,"pencil");
  assert.equal((await run("画笔大小减100")).route,"L1");
  assert.equal(app.context.size,1);
  assert.equal((await run("帮我切到画笔然后调参数")).route,"L2");
  assert.equal(app.context.size,5000);
  assert.equal(app.context.opacity,55);
  await run("新建图层 线稿 正片叠底");
  await run("复制图层");
  assert.equal(app.context.layer,"线稿 副本");
  await run("撤销");
  assert.equal(app.context.layer,"线稿");
  await run("重做");
  assert.equal(app.context.layer,"线稿 副本");
  for (const text of ["切换套索","全部选中","反选选区","取消选区","缩放到 100%","适应屏幕",
      "添加蒙版","转为智能对象","向下合并","合并所有可见图层"])
    assert.equal((await run(text)).route,"L1",text);
  assert.equal(app.context.layer,"线稿");
  assert.equal((await run("向下合并")).state,"Error");
  await run("撤销2步");
  assert.equal(app.context.layer,"线稿 副本");
  mock.disconnect();
  await until(()=>!app.connected && app.presets.length===0);
  await until(()=>app.session===2 && app.presets.length===4);
  assert.equal((await run("当前工具")).state,"Success");
});

test("UXP 面板脚本、真实 WebSocket 客户端和模拟 Photoshop 宿主联调", async t => {
  const server = new PsServer();
  const adapter = new PhotoshopAdapter(server);
  await server.start();
  let plugin;
  t.after(async () => { plugin?.stop(); await server.stop(); });
  let tool = "paintbrushTool";
  const photoshop = {
    app: { documents: [] }, core: { executeAsModal: fn => fn() },
    action: {
      addNotificationListener() {},
      async batchPlay([desc]) {
        const ref = desc._target[0];
        if (desc._obj === "select") tool = ref._ref;
        if (ref._property === "presetManager") return [{ presetManager:[{ name:["炭笔"] }] }];
        if (ref._property === "tool") return [{ tool:{_value:tool}, currentToolOptions:{} }];
        return [{}];
      }
    }
  };
  const entry = new URL("../../ps-uxp/src/index.js",import.meta.url);
  const load = createRequire(entry);
  const nodes = {};
  const document = { getElementById(id) { return nodes[id] ??= {addEventListener(){}}; } };
  plugin = runInNewContext(readFileSync(entry,"utf8")+"\nclient;", {
    document, setTimeout, clearTimeout, require: id => id === "photoshop" ? photoshop : load(id)
  });
  await until(() => adapter.connected && adapter.presets.length === 1);
  assert.equal(nodes.count.textContent,"已同步 1 支笔刷");
  assert.equal(adapter.context.tool,"paintbrushTool");
  const controller = new Controller(adapter,()=>defaults);
  assert.equal((await controller.submit(input("切换铅笔"))).state,"Success");
  assert.equal(adapter.context.tool,"pencilTool");
  assert.match((await controller.submit(input("复制图层"))).message,/无打开文档/);
  assert.match(nodes.last.textContent,/无打开文档/);
});

const directory = () => mkdtempSync(join(tmpdir(),"ps-nl-test-"));
test("迁移先落库后置位，来源指纹可应对中断和改名，冲突跳过，删除不复活", () => {
  const dir = directory(), file = join(dir,"config.json");
  const old = {hotkey:"Ctrl+Space",port:8765,autoHideMs:500,baseUrl:"https://example.com/v1",
    apiKey:"fake",model:"old",timeoutMs:999,aliases:[
      {keyword:"笔尖",presetName:"My Brush",group:"My Set"},{keyword:"切 换 铅 笔！",tool:"brush"},
      {keyword:"Ｐ",tool:"eraser"},{keyword:"p",tool:"move"}]};
  writeFileSync(file,JSON.stringify(old));
  const interrupted = new LibraryStore(dir);
  interrupted.save = () => { throw new Error("library interrupted"); };
  assert.throws(()=>new ConfigStore(dir,interrupted),/library interrupted/);
  assert.deepEqual(JSON.parse(readFileSync(file)),old);
  assert.throws(()=>new ConfigStore(dir,undefined,()=>{throw new Error("interrupt");}),/interrupt/);
  assert.deepEqual(JSON.parse(readFileSync(file)),old);
  const library = new LibraryStore(dir);
  assert.equal(library.app.items.length,11);
  const alias = library.app.items.find(i=>i.name==="笔尖");
  assert.deepEqual(alias.command.args,{presetName:"My Brush",group:"My Set"});
  library.change({kind:"save",item:{...alias,name:"已改名"}});
  const store = new ConfigStore(dir);
  assert.equal(store.library.app.items.length,30);
  assert.deepEqual(store.current.llm,{kind:"openai",baseUrl:old.baseUrl,model:old.model,timeoutMs:999,apiKey:"fake"});
  assert.equal(store.current.migratedAliasesToLibrary,true);
  assert.equal("aliases" in JSON.parse(readFileSync(file)),false);
  store.library.change({kind:"delete",id:alias.id});
  assert.equal(new ConfigStore(dir).library.app.items.length,29);
});
test("旧别名优先占用新触发语，补齐落盘失败后重启补偿，冲突项与删除项不复活", () => {
  const dir = directory(), file = join(dir,"config.json");
  writeFileSync(file,JSON.stringify({...defaults,aliases:[{keyword:"切 换 套 索！",tool:"brush"}]}));
  const library = new LibraryStore(dir), save = library.save.bind(library);
  library.save = next=>{
    if (next.seededBuiltins?.length===28) throw new Error("补齐中断");
    save(next);
  };
  assert.throws(()=>new ConfigStore(dir,library),/补齐中断/);
  assert.equal(JSON.parse(readFileSync(file)).migratedAliasesToLibrary,true);
  assert.equal(library.app.items.length,10);
  assert.equal(new LibraryStore(dir).current.seededBuiltins.length,9);
  const store = new ConfigStore(dir).library;
  assert.equal(store.app.items.length,28);
  assert.equal(store.current.seededBuiltins.length,28);
  const alias = store.app.items.find(i=>i.source);
  assert.equal(alias.command.args.tool,"brush");
  assert.ok(!store.app.items.some(i=>i.id==="lasso"));
  for (const id of [alias.id,"zoom"]) store.change({kind:"delete",id});
  assert.equal(new ConfigStore(dir).library.app.items.length,26);
});
test("无种入记录的旧库保留已删基线与自定义 ID，跨字段避让并复用规范化分组", () => {
  const dir = directory(), old = defaultLibrary(true), app = old.apps[0];
  delete old.seededBuiltins;
  app.items.shift();
  app.groups.push("选 区");
  app.items.push({...shortcut,id:"pen",name:"保留我的钢笔",trigger:"添 加 图层蒙版！"});
  writeFileSync(join(dir,"library.json"),JSON.stringify(old));
  writeFileSync(join(dir,"config.json"),JSON.stringify({...defaults,migratedAliasesToLibrary:true}));
  const store = new ConfigStore(dir).library;
  assert.equal(store.app.items.length,26);
  assert.equal(store.current.seededBuiltins.length,28);
  assert.ok(!store.app.items.some(i=>["pencil","add_mask"].includes(i.id)));
  assert.equal(store.app.items.find(i=>i.id==="pen").type,"shortcut");
  assert.equal(store.app.items.filter(i=>i.group==="选 区").length,3);
  assert.ok(!store.app.groups.includes("选区"));
  const items = store.app.items;
  store.seedBuiltins();
  assert.equal(store.app.items,items);
  store.change({kind:"delete",id:"pen"});
  assert.equal(new ConfigStore(dir).library.app.items.length,25);
});
test("损坏文件保留 .bak，分组改名与删除、历史去重和上限", () => {
  const dir = directory();
  for (const file of ["library","config"]) writeFileSync(join(dir,file+".json"),"{bad");
  const {library} = new ConfigStore(dir);
  for (const file of ["library","config"]) assert.equal(readFileSync(join(dir,file+".json.bak"),"utf8"),"{bad");
  library.change({kind:"group",previous:"工具",name:"我的常用"});
  assert.equal(library.app.items[0].group,"我的常用");
  library.change({kind:"deleteGroup",name:"我的常用"});
  assert.equal(library.app.items[0].group,"未分组");
  assert.throws(()=>library.change({kind:"deleteGroup",name:"未分组"}));
  for (let i=0;i<25;i++) library.remember(String(i));
  library.remember("20");
  const history = new LibraryStore(dir).current.history;
  assert.equal(history.length,20);
  assert.equal(history[0].text,"20");
  assert.equal(new Set(history.map(h=>h.text)).size,20);
});
test("IPC 校验窗口和主帧，嵌套密钥不回传，省略、清空和换地址分离", () => {
  const store = new ConfigStore(directory());
  store.save({...store.current,llm:config.llm});
  const window = () => ({isDestroyed:()=>false,webContents:{mainFrame:{},send(){}}});
  const bar=window(), ws=window(), handlers={};
  const event={sender:ws.webContents,senderFrame:ws.webContents.mainFrame};
  registerIpc({handle:(name,fn)=>handlers[name]=fn},bar,()=>ws,()=>{},()=>{}, {},store,()=>({}),next=>store.save(next),()=>"");
  const read = handlers["read-config"], save = value=>handlers["save-config"](event,value);
  assert.throws(()=>read({...event,senderFrame:{}}),/无权/);
  assert.throws(()=>read({...event,sender:bar.webContents}),/无权/);
  assert.throws(()=>handlers.submit(event,"指令"),/无权/);
  const result=read(event);
  assert.equal("apiKey" in result.config.llm,false);
  assert.equal(JSON.stringify(result).includes("test-only"),false);
  assert.ok(save(result.config).ok);
  assert.equal(store.current.llm.apiKey,"test-only");
  result.config.llm.baseUrl="https://example.org";
  assert.equal(save(result.config).ok,false);
  assert.equal(store.current.llm.baseUrl,defaults.llm.baseUrl);
  result.config.llm.apiKey="";
  assert.ok(save(result.config).ok);
  assert.equal(store.current.llm.apiKey,"");
});
test("热键注册失败保留原绑定，落盘失败撤回新注册", () => {
  const removed = [], unregister=k=>removed.push(k);
  const fail = {save(){throw new Error("模拟写入失败");}};
  assert.throws(()=>applyConfig(defaults,"F5",()=>false,unregister,fail),/注册/);
  assert.deepEqual(removed,[]);
  assert.throws(()=>applyConfig(defaults,"F5",()=>true,unregister,fail),/写入/);
  assert.deepEqual(removed,[defaults.hotkey]);
  assert.equal(applyConfig(defaults,"F5",()=>true,unregister,{save(){}}),defaults.hotkey);
  assert.deepEqual(removed,[defaults.hotkey,"F5"]);
});
test("生成的脚本使用完整 INPUT 联合体、严格版本、逐键前台检查、计数和逆序释放", () => {
  const script=buildHotkeyScript(spec,1234567);
  for (const pattern of [/ProductMajorPart/,/\$major -eq 27/,/GetWindowThreadProcessId/,/GetAsyncKeyState/,
      /GetForegroundWindow/,/FieldOffset\(0\).*MOUSEINPUT/,/SendInput\(1,/,/Marshal.SizeOf\(typeof\(INPUT\)\)/,
      /foreach \(\$key[\s\S]*Get-Front[\s\S]*Get-Milliseconds[\s\S]*Send-Key \$key \$false/,
      /finally[\s\S]*\$pressed.Count - 1[\s\S]*\$i--[\s\S]*Send-Key \$key \$true/])
    assert.match(script,pattern);
  assert.equal(script.match(/\$sent -ne 1/g).length,2);
  assert.doesNotMatch(script,/keybd_event|\.Path -like/i);
  assert.throws(()=>buildHotkeyScript({...spec,key:"G;exit"},1));
  assert.throws(()=>buildHotkeyScript(spec,"1;exit"));
});
test("发送失败、强制终止与超时不写历史，释放失败指出键名", async () => {
  const lib=mockLibrary();
  for (const [output,pattern] of [["ERROR 失焦",/失焦/],["ERROR 发送超时",/超时/],["ERROR 按键发送不完整",/不完整/],
    ["RELEASE 71,162",/手动点按.*Ctrl.*G/],["",/响应异常/],[null,/强制终止.*手动点按/]]) {
    const ctl=new Controller(offline,()=>defaults,undefined,lib,key=>sendHotkey(key, async ()=>{
      if (output===null) throw new Error("强制终止");
      return output;
    }));
    const result=await ctl.submit(input("建立组"));
    assert.equal(result.state,"Error");
    assert.match(result.message,pattern);
  }
  assert.deepEqual(lib.history,[]);
});

test("PowerShell 执行生成逻辑：替换系统接口，验证版本、失焦、用户按键、异常与超时",
  {skip:process.platform!=="win32"}, async () => {
    const script = buildHotkeyScript(spec,100);
    // 保留并编译 P/Invoke 声明，但移除所有真实系统调用入口。
    const declarations = script.slice(0,script.indexOf("function Get-Instances"));
    const logic = script.slice(script.indexOf("$deadline ="));
    assert.ok(logic.startsWith("$deadline ="));
    assert.doesNotMatch(logic,/\[NativeKeys\]|Get-Process/);
    const cases = [
      ["ok","OK","D162 D71 U71 U162"],
      ["wrong","一个 Photoshop",""],["unknown","读取",""],["multi","一个 Photoshop",""],
      ["zero","主窗口",""],["owner","主窗口",""],["front","前台",""],["noFront","前台",""],
      ["loss","前台","D162 U162"],["timeout","超时","D162 U162"],["alt","其他修饰键",""],
      ["win","其他修饰键",""],["shift","其他修饰键",""],["left","OK","D71 U71"],["right","OK","D71 U71"],
      ["both","OK","D71 U71"],["main","OK","D162 U162"],["all","OK",""],
      ["partial","不完整","D162 D71 U162"],["exception","模拟异常","D162 D71 U162"],
      ["release","RELEASE 71","D162 D71 U71 U162"],["releaseBoth","RELEASE 71,162","D162 D71 U71 U162"]
    ];
    const harness = `
function Get-Instances {
  $p = [pscustomobject]@{Id=42; ProcessName='Photoshop'; MainWindowHandle=9; Path='C:\\Photoshop 2026'}
  if ($case -eq 'zero') { $p.MainWindowHandle=0 }
  $p
  if ($case -eq 'multi') { $p }
}
function Get-Major {
  if ($case -eq 'wrong') { return 26 }
  if ($case -ne 'unknown') { return 27 }
}
function Get-Owner($h) {
  if ($h -eq 9 -and $case -eq 'owner') { return 13 }
  if ($h -eq 10 -and ($case -eq 'front' -or ($case -eq 'loss' -and $events.Count))) { return 13 }
  return 42
}
function Get-Front { if ($case -eq 'noFront') { return 0 }; return 10 }
function Get-Milliseconds { if ($case -eq 'timeout' -and $events.Count) { return 101 }; return 1 }
function Test-Held($k) {
  return (($case -eq 'alt' -and $k -eq 165) -or ($case -eq 'shift' -and $k -eq 160) -or
    ($case -eq 'win' -and $k -eq 92) -or ($case -in 'both','all' -and $k -in 162,163) -or
    ($case -eq 'left' -and $k -eq 162) -or ($case -eq 'right' -and $k -eq 163) -or
    ($case -in 'main','all' -and $k -eq 71))
}
function Send-Key($k,$up) {
  if ($up) { $events.Add("U$k") } else { $events.Add("D$k") }
  if ($up -and $case -eq 'releaseBoth') { throw '模拟异常' }
  if ($k -eq 71) {
    if ($case -eq 'exception') { throw '模拟异常' }
    if ($case -eq 'partial' -or ($up -and $case -eq 'release')) { return 0 }
  }
  return 1
}
function Invoke-Simulation {
${logic}
}
foreach ($case in @(${cases.map(([name])=>"'"+name+"'").join(",")})) {
  $events = [Collections.Generic.List[string]]::new()
  $result = Invoke-Simulation
  Write-Output ($case + '|' + $result + '|' + ($events -join ' '))
}
`;
    const output=await runPowerShell(declarations+harness,15000);
    const lines=output.split(/\r?\n/);
    assert.equal(lines.length,cases.length,output);
    for (const [i,[name,status,events]] of cases.entries()) {
      const [actual,message,log]=lines[i].split("|");
      assert.equal(actual,name);
      assert.ok(message.includes(status),lines[i]);
      assert.equal(log,events,lines[i]);
    }
  });
