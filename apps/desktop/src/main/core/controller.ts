import {
  defaultLibrary, defaults, normalizeCommandText, type CommandInput, type Config, type LibraryItem, type Preview, type Result, type ShortcutSpec
} from "@ps/protocol";
import type { AppAdapter } from "./app-adapter";
import {
  authorizedMergeOp, checkMergeCommands, isMergeCommand, mentionsMerge, routeL1, similarItem, unsafeForSimilarity
} from "./router-l1";
import { KeywordIndex, keywordText } from "./keyword-index";
import { EmbeddingMatcher } from "./embedding-classifier";
import { routeL2 } from "./router-l2";
import { log } from "../logger";
import type { LibraryStore } from "../library-store";

const failure = (error: unknown) => ({
  state: "Error" as const, message: error instanceof Error ? error.message : "执行失败"
});
const missed = { state: "NotFound" as const, message: "未命中" };
const disabled = { state: "Disabled" as const, message: "该指令已停用" };
function checked(input: string) {
  if (typeof input !== "string" || !input.trim() || input.length > 1000) throw new Error("请输入 1–1000 个字符");
  if (mentionsMerge(input) && !authorizedMergeOp(input)) throw new Error("请单独输入“向下合并”或“合并所有可见图层”");
  return input.trim();
}

export class Controller {
  private busy = false;
  private index?: { source: LibraryItem[]; keywords: KeywordIndex };
  constructor(private app: AppAdapter, private config: () => Config, private semantic = routeL2,
    private library: Pick<LibraryStore, "app" | "remember"> = { app: defaultLibrary().apps[0], remember() {} },
    private send: (spec: ShortcutSpec) => Promise<string> = async () => { throw new Error("未启用快捷键发送"); },
    private matcher = process.versions.electron ? new EmbeddingMatcher(require("electron").app.getPath("userData")) : undefined) {
    this.configureMatcher();
  }

  configureMatcher() {
    void this.matcher?.setEnabled((this.config().localMatcher ?? defaults.localMatcher).enabled);
  }

  matcherStatus() {
    return this.matcher?.getStatus() ?? { state: "unavailable" as const, message: "模型不可用，使用原有本地匹配" };
  }

  private async local(input: string) {
    const items = this.library.app.items;
    const exact = routeL1(input, items);
    if (exact) return { match: exact, route: "L1" as const };
    if (unsafeForSimilarity(input)) return;
    const options = this.config().localMatcher ?? defaults.localMatcher;
    if (options.enabled && this.matcher?.getStatus().state === "ready") {
      if (!keywordText(input)) return;
      if (this.index?.source !== items) {
        const pool = items.filter(item => item.type !== "api" || !isMergeCommand(item.command));
        this.index = { source: items, keywords: new KeywordIndex(pool) };
      }
      const { keywords } = this.index;
      const hit = keywords.match(input);
      if (hit.kind === "unique") return { match: hit.item, route: "L1.5" as const };
      const candidates = hit.kind === "candidates" ? hit.items : keywords.items;
      const result = await this.matcher.match(input, candidates, options);
      // 推理期间可能编辑或停用指令，不能执行旧快照。
      if (this.library.app.items !== items) {
        const current = this.library.app.items.find(item => item.id === result?.id);
        if (current && !current.enabled) return { match: current, route: "L1.8" as const };
        throw new Error("指令库已变更，请重新输入");
      }
      if (this.matcher.getStatus().state === "ready") {
        const match = candidates.find(item => item.id === result?.id);
        if (match) return { match, route: "L1.8" as const };
        return;
      }
    }
    const match = similarItem(input, items);
    if (match) return { match, route: "L1.5" as const };
  }

  async testCommand(input: string, expectedId?: string): Promise<Result> {
    try {
      checked(input);
      const local = await this.local(input);
      if (!local) return missed;
      const { match, route } = local;
      if ("enabled" in match && !match.enabled) return disabled;
      if (expectedId !== undefined && (!("id" in match) || match.id !== expectedId)) return missed;
      const label = "name" in match ? match.name : match.command.action;
      const detail = match.type === "shortcut" ? [...match.shortcut.modifiers, match.shortcut.key].join("+")
        : match.command.action + " " + JSON.stringify(match.command.args);
      return { state: "Success", route, message: "已匹配「" + label + "」 · " + detail };
    } catch (e) { return failure(e); }
  }

  async generate(input: string): Promise<Preview> {
    try {
      const text = checked(input);
      if (!normalizeCommandText(text)) return missed;
      const match = routeL1(input, this.library.app.items);
      if (match && "enabled" in match && !match.enabled) return disabled;
      if (match?.type === "shortcut") throw new Error("请通过快捷键编辑器管理此指令");
      const commands = match ? [match.command] : await this.semantic(text, this.config(), this.app.context, this.app.presets);
      checkMergeCommands(input, commands);
      if (!commands.length) return missed;
      if (commands.length !== 1) throw new Error("请一次描述一个操作");
      return { state: "Preview", command: commands[0] };
    } catch (e) { return failure(e); }
  }

  async submit(input: CommandInput): Promise<Result> {
    if (this.busy) return failure(new Error("上一条指令仍在执行"));
    this.busy = true;
    let completed = 0;
    try {
      const raw = input.text;
      const text = checked(raw);
      if (!normalizeCommandText(text)) return missed;
      const { session, presets, context } = this.app;
      const local = await this.local(raw);
      const match = local?.match;
      if (match && "enabled" in match && !match.enabled) return disabled;
      const messages: string[] = [];
      if (match?.type === "shortcut") {
        messages.push(await this.send(match.shortcut));
      } else {
        const commands = match ? [match.command] : await this.semantic(text, this.config(), context, presets);
        checkMergeCommands(raw, commands);
        if (!commands.length) return missed;
        for (const command of commands) {
          if (!this.app.connected) throw new Error("Photoshop 未连接，请打开插件面板");
          if (this.app.session !== session) throw new Error("连接已变更，请重新输入");
          messages.push(await this.app.execute(command));
          completed++;
        }
      }
      try { this.library.remember(text); }
      catch { messages.push("执行成功，最近记录写入失败"); }
      return { state: "Success", route: local?.route ?? "L2", message: messages.join(" · ") };
    } catch (error) {
      log("failed");
      const prefix = completed ? "已完成 " + completed + " 步，后续停止。" : "";
      return { state: "Error", message: prefix + failure(error).message };
    } finally {
      this.busy = false;
    }
  }
}
