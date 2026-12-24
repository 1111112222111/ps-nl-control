import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate as flush } from "node:timers/promises";

function fixture() {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    classList = { toggle(){} };
    value = "";
    focus() {}
    scrollIntoView() {}
    select() {}
    append(item) { this.children.push(item); }
    replaceChildren() { this.children=[]; }
    get childElementCount() { return this.children.length; }
    setAttribute(key,value) { this[key]=value; }
    removeAttribute(key) { delete this[key]; }
  }
  const body = new Element(), input = new Element(), message = new Element();
  const nodes = { "#command":input,  "#message":message };
  const document = {
    body, querySelector: id => nodes[id] ?? new Element(), createElement:()=>new Element(),
    addEventListener: (name,cb) => { document[name]=cb; }
  };
  const submitted = [];
  let ready, hide, restore, outcome = "Success";
  const ps = {
    onRestoreError: cb => { restore = cb; },
    history: async () => ({ open:true, items:[{text:"历史",time:1}] }),
    testCommand: async () => ({state:"NotFound", message:"未命中"}),
    onReady: cb => {ready=cb;}, onStatus(){},
    status:async()=>({connected:true,count:2,autoHideMs:1200,hasKey:false}),
    submit:async text => {
      submitted.push(text);
      return {state:outcome, message:"执行结果"};
    },
    hide(){}
  };
  const window = { ps, clearTimeout:()=>{hide=undefined;}, setTimeout: cb => {hide=cb;return 1;} };
  const script = readFileSync(new URL("../dist/renderer/command-bar/main.js",import.meta.url),"utf8");
  runInNewContext(script,{window,document,ResizeObserver:class {observe(){}}});
  return {
    start(){ready();input.value="铅笔";}, input, submitted, message, restore, ps,
    key:(key,extra={})=>document.keydown({target:input,key,preventDefault(){},...extra}),
    state:()=>body.dataset.state, autoHide:()=>hide, result:value=>{outcome=value;}
  };
}
test("悬浮框忽略 IME 组合期和 229，阻止重复提交，方向键回填历史并自动隐藏", async () => {
  const f=fixture();
  f.start();
  f.input.dispatchEvent(new Event("compositionstart"));
  f.key("Enter");
  f.input.dispatchEvent(new Event("compositionend"));
  f.key("Enter",{isComposing:true});
  f.key("Enter",{keyCode:229});
  assert.deepEqual(f.submitted,[]);
  f.key("Enter"); f.key("Enter");
  assert.equal(f.state(),"Processing");
  await flush();
  assert.deepEqual(f.submitted,["铅笔"]);
  assert.equal(f.state(),"Success");
  f.autoHide()();
  assert.equal(f.state(),"Hidden");
  f.start(); await flush(); f.key("ArrowDown"); await flush();
  assert.equal(f.input.value,"历史");
  assert.deepEqual(f.submitted,["铅笔"]);
});
test("restore-error 保留原输入、忽略过期响应，未命中与停用不会打开工作区", async () => {
  const f=fixture();
  f.start(); f.key("Enter"); f.restore("发送失败"); await flush();
  assert.equal(f.state(),"Error");
  assert.equal(f.input.value,"铅笔");
  assert.equal(f.message.textContent,"发送失败");
  for (const outcome of ["Error","NotFound","Disabled"]) {
    f.result(outcome); f.key("Enter"); await flush();
    assert.equal(f.state(),outcome);
    assert.equal(f.autoHide(),undefined);
    assert.equal(f.input.value,"铅笔");
  }
  f.key("Escape");
  assert.equal(f.state(),"Hidden");
});
test("悬浮框预览显示匹配层级，丢弃晚到的旧预览", async () => {
  const f = fixture(), pending = [];
  f.ps.testCommand = () => new Promise(resolve=>pending.push(resolve));
  f.start();
  for (const text of ["切换画笔","切换为铅笔"]) {
    f.input.value = text;
    f.input.oninput();
  }
  pending[1]({state:"Success",route:"L1.5",message:"已匹配「铅笔工具」 · switch_tool"});
  await flush();
  assert.equal(f.message.textContent,"已匹配「铅笔工具」 [L1.5]");
  pending[0]({state:"Success",route:"L1",message:"已匹配「画笔工具」 · switch_tool"});
  await flush();
  assert.equal(f.message.textContent,"已匹配「铅笔工具」 [L1.5]");
  assert.deepEqual(f.submitted,[]);
});

test("多行粘贴被阻止且保留原值，过期预览不能覆盖提示，单行粘贴放行", async () => {
  const f = fixture();
  function paste(text) {
    const event = new Event("paste",{cancelable:true});
    event.clipboardData = {getData:format=>format==="text/plain" ? text : ""};
    f.input.dispatchEvent(event);
    return event.defaultPrevented;
  }
  f.ps.testCommand = async ()=>({state:"Success",route:"L1.5",message:"已匹配「铅笔工具」"});
  f.start();
  f.input.oninput();
  for (const text of ["切换为\n铅笔","切换为铅笔\r撤销","\r\n切换铅笔","切换铅笔\n"]) {
    assert.equal(paste(text),true);
    await flush();
    assert.equal(f.input.value,"铅笔");
    assert.equal(f.message.textContent,"暂不支持粘贴多行指令");
  }
  assert.equal(paste("新建图层 My Layer"),false);
  assert.deepEqual(f.submitted,[]);
  f.key("Enter");
  assert.equal(paste("切换为\n铅笔"),true);
  assert.equal(f.state(),"Processing");
  await flush();
  assert.equal(f.state(),"Success");
  assert.deepEqual(f.submitted,["铅笔"]);
});

test("渲染脚本使用安全 DOM 和严格 CSP", () => {
  for (const page of ["command-bar","workspace"]) {
    const read = file => readFileSync(new URL("../dist/renderer/"+page+"/"+file, import.meta.url),"utf8");
    assert.doesNotMatch(read("main.js"), /innerHTML|insertAdjacentHTML|eval\(/);
    assert.match(read("index.html"),/default-src 'none'; style-src 'self'; script-src 'self'/);
    assert.doesNotMatch(read("index.html"),/unsafe-inline|Photoshop 2025/);
  }
});
