import {
  defaultLibrary, normalizeCommandText, type CommandInput, type Config, type Preview, type Result, type ShortcutSpec
} from "@ps/protocol";
import type { AppAdapter } from "./app-adapter";
import { routeL1WithSource } from "./router-l1";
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
  return input.trim();
}

export class Controller {
  private busy = false;
  constructor(private app: AppAdapter, private config: () => Config, private semantic = routeL2,
    private library: Pick<LibraryStore, "app" | "remember"> = { app: defaultLibrary().apps[0], remember() {} },
    private send: (spec: ShortcutSpec) => Promise<string> = async () => { throw new Error("未启用快捷键发送"); }) {}

  testCommand(input: string, expectedId?: string): Result {
    try {
      checked(input);
      const local = routeL1WithSource(input, this.library.app.items, { allowSimilar: true });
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
      const match = routeL1WithSource(text, this.library.app.items, { allowSimilar: false })?.match;
      if (match && "enabled" in match && !match.enabled) return disabled;
      if (match?.type === "shortcut") throw new Error("请通过快捷键编辑器管理此指令");
      const commands = match ? [match.command] : await this.semantic(text, this.config(), this.app.context, this.app.presets);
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
      const local = routeL1WithSource(raw, this.library.app.items, { allowSimilar: true });
      const match = local?.match;
      if (match && "enabled" in match && !match.enabled) return disabled;
      const messages: string[] = [];
      if (match?.type === "shortcut") {
        messages.push(await this.send(match.shortcut));
      } else {
        const commands = match ? [match.command] : await this.semantic(text, this.config(), context, presets);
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
