(() => {
  type Item = import("@ps/protocol").LibraryItem;
  type Change = import("@ps/protocol").LibraryChange;
  type Command = import("@ps/protocol").Command;
  type Shortcut = import("@ps/protocol").ShortcutSpec;
  const api = window.ps;
  const el = (id: string) => document.getElementById(id)!;
  const input = (id: string) => el(id) as HTMLInputElement;
  const form = el("editor") as HTMLFormElement;
  const dialog = document.querySelector("dialog")!;
  const filter = input("filter"), picker = el("groupPicker") as HTMLSelectElement;
  const chat = el("conversation"), prompt = el("prompt") as HTMLTextAreaElement;
  let library: import("@ps/protocol").LibraryApp;
  let folded = new Set<string>(), timer: number, composing = false;

  function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
    const n = document.createElement(tag);
    n.className = cls;
    n.textContent = text;
    return n;
  }
  function button(text: string, cls: string, action: () => void, title = text) {
    const b = node("button", cls, text);
    b.type = "button";
    b.title = title;
    b.setAttribute("aria-label", title);
    b.onclick = action;
    return b;
  }
  function toast(text: string) {
    window.clearTimeout(timer);
    el("toast").textContent = text;
    el("toast").hidden = false;
    timer = window.setTimeout(() => { el("toast").hidden = true; }, 3200);
  }
  const reason = (e: unknown) => e instanceof Error ? e.message.replace(/^.*?Error: /, "") : "操作失败，请重试";
  let statusTimer: number;
  async function refreshMatcher() {
    window.clearTimeout(statusTimer);
    if (el("preferences").hidden) return;
    try {
      const status = await api.matcherStatus();
      el("matcherStatus").textContent = status.message;
      if (status.state === "loading" || status.state === "ready")
        statusTimer = window.setTimeout(refreshMatcher, status.state === "loading" ? 600 : 5000);
    } catch { el("matcherStatus").textContent = "无法读取本地模型状态"; }
  }
  function switchTab(settings: boolean) {
    el("library").hidden = settings;
    el("preferences").hidden = !settings;
    void refreshMatcher();
    el("viewTitle").textContent = settings ? "设置" : "指令库";
    el("app").classList.toggle("sel", !settings);
    el("app").setAttribute("aria-current", settings ? "false" : "page");
    el("settingsLink").setAttribute("aria-current", settings ? "page" : "false");
    chat.hidden = true;
    dismiss();
  }
  function dismiss() {
    el("genMenu").hidden = el("cmdMenu").hidden = true;
    document.querySelectorAll('[aria-expanded=true][aria-haspopup]').forEach(n => n.setAttribute("aria-expanded","false"));
  }
  function menu(anchor: HTMLElement, panel: HTMLElement) {
    const visible = anchor.getAttribute("aria-expanded") === "true";
    dismiss();
    if (visible) return;
    anchor.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    const rect = anchor.getBoundingClientRect();
    panel.style.left = Math.max(6, rect.right - panel.offsetWidth) + "px";
    panel.style.top = (rect.bottom + panel.offsetHeight + 8 < innerHeight
      ? rect.bottom + 5 : Math.max(6, rect.top - panel.offsetHeight - 5)) + "px";
    panel.querySelector("button")?.focus();
  }
  document.addEventListener("click", e => {
    if (!(e.target as Element).closest("[aria-haspopup]")) dismiss();
  });
  window.addEventListener("resize", dismiss);
  el("results").onscroll = dismiss;
  el("gen").setAttribute("aria-haspopup", "true");
  el("gen").onclick = () => menu(el("gen"), el("genMenu"));
  el("app").onclick = () => switchTab(false);
  el("settingsLink").onclick = () => switchTab(true);
  document.addEventListener("compositionstart", () => { composing = true; });
  document.addEventListener("compositionend", () => { composing = false; });
  document.addEventListener("keydown", e => {
    if (composing || e.isComposing || e.keyCode === 229 || dialog.open) return;
    if (e.key === "Escape") {
      if (!el("genMenu").hidden || !el("cmdMenu").hidden) dismiss();
      else chat.hidden = true;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "f" && !el("library").hidden) {
      e.preventDefault();
      chat.hidden = true;
      filter.focus();
      filter.select();
    }
  });

  function groups(select: HTMLSelectElement, value: string) {
    select.replaceChildren();
    if (select === picker) select.add(new Option("全部分组", ""));
    for (const g of library.groups) select.add(new Option(g, g));
    select.value = library.groups.includes(value) ? value : select === picker ? "" : "未分组";
  }
  async function change(value: Change) {
    library = await api.change(value);
    groups(picker, picker.value);
    render();
  }
  function render() {
    const query = filter.value.trim().toLowerCase();
    const results = el("results");
    const scroll = results.scrollTop;
    results.replaceChildren();
    const visible = library.groups.filter(g => !picker.value || picker.value === g);
    el("foldAll").textContent = visible.every(g => folded.has(g)) ? "全部展开" : "全部收起";
    (el("foldAll") as HTMLButtonElement).disabled = !!query;
    for (const group of visible) {
      const rows = library.items.filter(i => i.group === group && [i.name, i.trigger].some(s => s.toLowerCase().includes(query)));
      if (query && !rows.length) continue;
      const block = node("section", "groupblock"), head = node("div","grouphead");
      const closed = !query && folded.has(group);
      const fold = button("", "fold", () => {
        if (closed) folded.delete(group); else folded.add(group);
        render();
      }, group);
      fold.setAttribute("aria-expanded", String(!closed));
      fold.disabled = !!query;
      const chevron = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      chevron.setAttribute("viewBox", "0 0 24 24");
      chevron.setAttribute("fill", "none");
      chevron.setAttribute("stroke", "currentColor");
      chevron.setAttribute("stroke-width", "2");
      chevron.setAttribute("stroke-linecap", "round");
      chevron.setAttribute("stroke-linejoin", "round");
      chevron.setAttribute("aria-hidden", "true");
      const chevronPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
      chevronPath.setAttribute("d", "M6 9l6 6 6-6");
      chevron.append(chevronPath);
      fold.append(chevron, node("span", "trunc", group), node("small", "", String(rows.length)));
      head.append(fold);
      head.append(button("✎","icon", () => editGroup(group), "管理分组 " + group));
      block.append(head);
      if (!closed) {
        for (const item of rows) block.append(row(item));
        if (!rows.length) block.append(node("p","empty","该分组暂无指令"));
      }
      results.append(block);
    }
    if (!results.childElementCount) results.append(node("p","empty","未找到匹配的指令"));
    results.scrollTop = scroll;
  }
  function row(item: Item) {
    const line = node("div", "cols entry");
    const name = node("div", "cmd");
    if (!item.enabled) name.classList.add("disabled");
    const label = node("span", "boundName");
    label.append(node("span","trunc",item.name));
    if (item.type === "shortcut") label.append(node("small","trunc", [...item.shortcut.modifiers,item.shortcut.key].join(" + ")));
    name.append(label);
    const words = node("div","words");
    words.append(button(item.trigger || "+", item.trigger ? "word" : "addword",
      () => editItem(item), "编辑触发语 · " + item.name));
    const kind = node("span", "commandType", item.type === "api" ? "API" : "快捷键");
    kind.dataset.type = kind.textContent!;
    const toggle = button("", "switch", () => {
      void change({ kind:"save", item:{ ...item, enabled: !item.enabled } }).catch(e => toast(reason(e)));
    }, "启用 " + item.name);
    toggle.setAttribute("role","switch");
    toggle.setAttribute("aria-checked",String(item.enabled));
    const more = button("•••","icon morecmd", () => {
      const panel = el("cmdMenu");
      const remove = button("删除", "", () => confirmDelete("删除「" + item.name + "」？", { kind:"delete", id:item.id }));
      remove.dataset.action = "delete";
      panel.replaceChildren(button("测试指令", "", () => {
          if (!item.enabled) { toast("该指令已停用，请先启用后再测试"); return; }
          void api.fill(item.id);
        }),
        button(item.type === "shortcut" ? "编辑快捷键指令" : "编辑名称与触发语", "", () => editItem(item)),
        button("移动至", "", () => editItem(item, undefined, true)), node("hr"), remove);
      menu(more, panel);
    }, item.name + " 的更多操作");
    more.setAttribute("aria-haspopup","true");
    more.setAttribute("aria-expanded","false");
    line.append(name, words, kind, toggle, more);
    return line;
  }
  filter.oninput = picker.onchange = () => render();
  el("foldAll").onclick = () => {
    const visible = library.groups.filter(g => !picker.value || picker.value === g);
    const expand = visible.every(g => folded.has(g));
    visible.forEach(g => expand ? folded.delete(g) : folded.add(g));
    render();
  };

  function field(title: string, value = "", required = true) {
    const wrapper = node("label","",title);
    const control = node("input","field");
    control.value = value;
    control.required = required;
    control.maxLength = 512;
    wrapper.append(control);
    return { wrapper, control };
  }
  function editor(title: string, fields: HTMLElement[], action: () => Promise<void>, submit = "保存", extra?: HTMLElement) {
    const heading = node("h3","",title);
    heading.id = "editorTitle";
    const header = node("div","spread"), footer = node("footer");
    header.append(heading, button("×","icon", () => dialog.close(),"关闭"));
    const warning = node("div");
    warning.id = "warning";
    warning.setAttribute("role","alert");
    const save = node("button",submit === "删除" ? "btn destructive" : "btn primary",submit);
    footer.append(extra ?? button("取消","btn", () => dialog.close()), save);
    form.replaceChildren(header,...fields,warning,footer);
    form.onsubmit = async e => {
      e.preventDefault();
      if (composing || save.disabled) return;
      save.disabled = true;
      try { await action(); if (submit !== "测试") dialog.close(); }
      catch (err) { warning.textContent = reason(err); }
      finally { save.disabled = false; }
    };
    if (!dialog.open) {
      dialog.showModal();
      void api.modalOverlay?.(true);
    }
    form.querySelector<HTMLElement>("input, select")?.focus();
  }
  dialog.addEventListener("close", () => { void api.modalOverlay?.(false); });
  function confirmDelete(text: string, value: Change) {
    editor("确认删除", [node("p","",text)], () => change(value), "删除");
  }
  function editGroup(previous?: string) {
    const isDefault = previous === "未分组";
    const name = field("分组名称", previous);
    if (isDefault) {
      name.control.readOnly = true;
      editor("管理分组", [name.wrapper, node("p", "", "「未分组」为系统默认分组，用于接收已删除分组中的指令，不支持改名或删除。")],
        async () => {}, "关闭");
      return;
    }
    editor(previous ? "管理分组" : "新建分组", [name.wrapper],
      () => change({ kind:"group", name:name.control.value, previous }), "保存",
      previous ? button("删除分组","link danger", () => confirmDelete("组内指令将移至「未分组」。",
        { kind:"deleteGroup", name:previous })) : undefined);
  }
  el("newGroup").onclick = () => editGroup();

  function capture(e: KeyboardEvent): Shortcut | undefined {
    if (composing || e.isComposing || e.keyCode === 229 || e.key === "Tab") return;
    e.preventDefault();
    if (["Control","Shift","Alt","Meta"].includes(e.key)) return;
    const modifiers: Shortcut["modifiers"] = [];
    if (e.ctrlKey) modifiers.push("Ctrl");
    if (e.altKey) modifiers.push("Alt");
    if (e.shiftKey) modifiers.push("Shift");
    if (e.metaKey) modifiers.push("Win");
    const key = /^(Key[A-Z]|Digit\d)$/.test(e.code) ? e.code.slice(-1) : e.key === " " ? "Space" : e.key;
    return { modifiers, key };
  }
  function editItem(item?: Item, preview?: { name: string; command: Command }, moving = false) {
    const name = field("指令名称", item?.name ?? preview?.name);
    const trigger = field("触发语（选填）", item?.trigger, false);
    const group = node("select","field");
    const label = node("label","","分组");
    label.append(group);
    groups(group, item?.group ?? picker.value);
    const fields: HTMLElement[] = moving ? [label] : [name.wrapper, trigger.wrapper, label];
    let shortcut = item?.type === "shortcut" ? item.shortcut : undefined;
    const command = item?.type === "api" ? item.command : preview?.command;
    if (!command && !moving) {
      const key = field("快捷键");
      key.control.readOnly = true;
      key.control.placeholder = "点击后按下组合键，例如 Ctrl + G";
      if (shortcut) key.control.value = [...shortcut.modifiers,shortcut.key].join(" + ");
      key.control.onkeydown = e => {
        const spec = capture(e);
        if (spec) {
          shortcut = spec;
          key.control.value = [...spec.modifiers,spec.key].join(" + ");
        }
      };
      fields.push(key.wrapper);
    }
    editor(moving ? "移动至" : command ? "API 指令" : "快捷键指令", fields, async () => {
      const base = { id:item?.id ?? crypto.randomUUID(), enabled:item?.enabled ?? true,
        name:name.control.value, trigger:trigger.control.value, group:group.value };
      if (!command && !shortcut) throw new Error("请录入快捷键");
      await change({ kind:"save", item: command ? { ...base, type:"api", command }
        : { ...base, type:"shortcut", shortcut:shortcut! } });
      toast("已保存到「" + base.group + "」");
    });
  }
  el("shortcut").onclick = () => editItem();
  el("custom").onclick = () => {
    chat.hidden = false;
    prompt.value = filter.value;
    prompt.focus();
  };
  el("closeChat").onclick = () => { chat.hidden = true; el("gen").focus(); };
  const composer = el("chat") as HTMLFormElement;
  prompt.onkeydown = e => {
    if (!composing && !e.isComposing && e.keyCode !== 229 && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) composer.requestSubmit();
    }
  };
  composer.onsubmit = async e => {
    e.preventDefault();
    const text = prompt.value.trim(), send = el("send") as HTMLButtonElement;
    if (send.disabled || composing || !text) return;
    send.disabled = true;
    const messages = el("messages"), reply = node("div","reply","正在生成…");
    messages.append(node("p","bubble",text),reply);
    messages.scrollTop = messages.scrollHeight;
    prompt.value = "";
    try {
      const result = await api.generate(text);
      if (result.state === "Preview") {
        const { command } = result;
        reply.className = "previewCmd";
        reply.replaceChildren(node("b","","指令预览"), node("div","step",command.action),
          node("div","step", JSON.stringify(command.args)),
          button("保存到指令库","btn primary", () => editItem(undefined,{name:text, command})));
      } else reply.textContent = result.message;
    } catch { reply.textContent = "无法生成，请重试"; }
    finally { send.disabled = false; messages.scrollTop = messages.scrollHeight; }
  };

  const key = input("apiKey"), remove = input("remove"), save = input("save");
  function keyState(hasKey: boolean) {
    key.value = "";
    key.placeholder = hasKey ? "已保存 · 留空保留原密钥" : "本地模型可留空";
    key.disabled = remove.checked = false;
    remove.disabled = !hasKey;
  }
  function notify(text: string, error = false) {
    el("notice").textContent = text;
    el("notice").classList.toggle("error",error);
  }
  remove.onchange = () => { key.disabled = remove.checked; };
  input("hotkey").onkeydown = e => {
    const spec = capture(e);
    if (spec) input("hotkey").value = [...spec.modifiers.map(k => k === "Win" ? "Super" : k), spec.key].join("+");
  };
  async function init() {
    library = await api.library();
    groups(picker,"");
    render();
    const { config, hasKey, warning } = await api.readConfig();
    const matcher = config.localMatcher!;
    input("matcherEnabled").checked = matcher.enabled;
    for (const id of ["minScore","minMargin"] as const) input(id).value = String(matcher[id]);
    for (const id of ["hotkey","autoHideMs"] as const) input(id).value = String(config[id]);
    for (const id of ["kind","baseUrl","model","timeoutMs"] as const) input(id).value = String(config.llm[id]);
    keyState(hasKey);
    if (warning) { switchTab(true); notify(warning,true); }
    save.disabled = false;
    el("preferences").onsubmit = async e => {
      e.preventDefault();
      if (save.disabled || composing) return;
      save.disabled = true;
      try {
        const result = await api.saveConfig({
          ...config, hotkey: input("hotkey").value, autoHideMs: input("autoHideMs").valueAsNumber,
          localMatcher: { enabled: input("matcherEnabled").checked,
            minScore: input("minScore").valueAsNumber, minMargin: input("minMargin").valueAsNumber },
          llm: { kind: input("kind").value === "local" ? "local" : "openai",
            baseUrl: input("baseUrl").value, model: input("model").value, timeoutMs: input("timeoutMs").valueAsNumber,
            ...(remove.checked ? { apiKey: "" } : key.value.trim() ? { apiKey:key.value.trim() } : {}) }
        });
        if (result.ok) { keyState(result.hasKey); notify("设置已保存，热键已生效"); void refreshMatcher(); }
        else notify(result.message, true);
      } catch { notify("无法保存，请重试", true); }
      finally { save.disabled = false; }
    };
  }
  void init().catch(() => toast("无法读取指令库或设置，请重新打开窗口"));
})();
