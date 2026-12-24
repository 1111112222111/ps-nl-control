(() => {
  type Result = import("@ps/protocol").Result;
  type Status = import("@ps/protocol").Status;
  type State = "Hidden" | "Ready" | "Processing" | Result["state"];
  const api = window.ps;
  const input = document.querySelector<HTMLInputElement>("#command")!;
  const run = document.querySelector<HTMLButtonElement>("#run")!;
  const message = document.querySelector<HTMLElement>("#message")!;
  const connection = document.querySelector<HTMLElement>("#connection")!;
  const more = document.querySelector<HTMLButtonElement>("#more")!;
  const pin = document.querySelector<HTMLButtonElement>("#pin");
  const history = document.querySelector<HTMLElement>("#history")!;
  let items: import("@ps/protocol").HistoryItem[] = [];
  let state: State = "Hidden", selected = -1, pinned = false;
  let timer: number | undefined, composing = false, generation = 0;
  let status: Status = { connected: false, count: 0, hasKey: false, autoHideMs: 1200 };

  function hint() { return status.connected ? "Photoshop 2026 已连接" : "插件未连接 · 可使用快捷键"; }
  function update(next: Status) {
    status = next;
    connection.classList.toggle("online", next.connected);
    connection.title = hint();
    if (state === "Ready" && !input.value) message.textContent = hint();
  }
  function transition(next: State, text: string) {
    window.clearTimeout(timer);
    state = next;
    document.body.dataset.state = next;
    input.readOnly = state === "Processing";
    run.disabled = input.readOnly || !input.value.trim();
    message.textContent = text;
    if (state !== "Hidden") input.focus();
  }
  function hide(workspace = false) {
    generation++;
    transition("Hidden", "");
    void (workspace ? api.workspace() : api.hide());
  }
  function preview() {
    const current = ++generation;
    transition("Ready", hint());
    if (!input.value.trim() || composing) return;
    void api.testCommand(input.value).then(result => {
      if (current !== generation) return;
      message.textContent = result.state === "Success" ? result.message.split(" · ")[0] + " [" + result.route + "]"
        : result.state === "NotFound" ? "按 Enter 尝试语义识别" : result.message;
    }).catch(() => {});
  }
  function recall(index: number) {
    if (state === "Processing" || composing || !items.length) return;
    selected = (index + items.length) % items.length;
    input.value = items[selected].text;
    preview();
    renderHistory();
    history.children[selected]?.scrollIntoView({ block: "nearest" });
  }
  function renderHistory() {
    history.replaceChildren();
    if (history.hidden) return;
    if (!items.length) history.textContent = "还没有执行记录";
    items.forEach((item, i) => {
      const row = document.createElement("button");
      row.className = i === selected ? "hist active" : "hist";
      const name = document.createElement("span"), time = document.createElement("small");
      name.className = "grow trunc";
      name.textContent = item.text;
      time.textContent = i === selected ? "按 Enter 执行" : new Date(item.time).toLocaleString();
      row.append(name, time);
      row.onclick = () => recall(i);
      history.append(row);
    });
  }
  async function refresh(open?: boolean) {
    try {
      const data = await api.history(open);
      items = data.items;
      history.hidden = !data.open;
      more.setAttribute("aria-expanded", String(data.open));
      selected = -1;
      renderHistory();
    } catch { message.textContent = "无法读取或保存最近记录"; }
  }
  async function submit() {
    if (state === "Processing" || composing || !input.value.trim()) return;
    const current = ++generation;
    transition("Processing", "正在执行…");
    let result: Result;
    try { result = await api.submit(input.value); }
    catch { result = { state: "Error", message: "无法联系控制中心，请重试" }; }
    if (current !== generation) return;
    transition(result.state, result.message);
    if (result.state === "Success") {
      input.select();
      void refresh();
      timer = window.setTimeout(() => hide(), status.autoHideMs);
    }
  }

  input.addEventListener("compositionstart", () => { composing = true; window.clearTimeout(timer); });
  input.addEventListener("compositionend", () => { composing = false; });
  input.addEventListener("paste", event => {
    if (!/[\r\n]/.test(event.clipboardData?.getData("text/plain") ?? "")) return;
    event.preventDefault();
    if (state === "Processing") return;
    generation++;
    transition("Error", "暂不支持粘贴多行指令");
  });
  input.oninput = () => { selected = -1; preview(); renderHistory(); };
  document.addEventListener("keydown", event => {
    if (event.isComposing || composing || event.keyCode === 229) return;
    if (event.key === "Escape") { hide(); return; }
    if (event.target !== input) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) void submit();
    } else if (!history.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      recall(event.key === "ArrowDown" ? selected + 1 : selected < 0 ? items.length - 1 : selected - 1);
    }
  });
  run.onclick = () => void submit();
  more.onclick = () => void refresh(history.hidden);
  if (pin) {
    pin.onclick = () => {
      const next = !pinned;
      void api.pin?.(next).then(val => {
        pinned = Boolean(val);
        pin.setAttribute("aria-pressed", String(pinned));
        pin.title = pinned ? "已常驻（点击恢复失焦自动隐藏）" : "常驻显示（当前失去焦点自动隐藏）";
      }).catch(() => {});
    };
  }
  document.querySelector<HTMLButtonElement>("#settings")!.onclick = () => hide(true);
  api.onReady(text => {
    if (state === "Processing") { input.focus(); return; }
    composing = false;
    input.value = text ?? "";
    preview();
    void api.status().then(update);
    void refresh();
  });
  api.onRestoreError(text => {
    generation++;
    composing = false;
    transition("Error", text);
  });
  api.onStatus(update);
  const palette = document.querySelector<HTMLElement>("#palette") ?? document.body;
  new ResizeObserver(() => void api.height(Math.ceil(palette.getBoundingClientRect().height))).observe(palette);
})();
