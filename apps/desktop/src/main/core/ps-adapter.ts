import { clampToolArgs, properties, record, validName, type Preset, type Command, type Context } from "@ps/protocol";
import type { AppAdapter } from "./app-adapter";
import { PsServer } from "./ws-server";
import { log } from "../logger";

export class PhotoshopAdapter implements AppAdapter {
  context: Context = {};
  presets: Preset[] = [];
  get connected() { return this.server.connected; }
  get session() { return this.server.session; }

  constructor(private server: PsServer, changed: () => void = () => {}) {
    server.onConnection = () => {
      this.context = {};
      this.presets = [];
      changed();
    };
    server.onEvent = msg => {
      if (msg.type === "presets_synced" && Array.isArray(msg.presets)) {
        const result: Preset[] = [];
        for (const p of msg.presets) {
          if (!record(p) || !validName(p.presetName) || (p.group !== undefined && !validName(p.group))) continue;
          result.push({ presetName: p.presetName, ...(p.group ? { group: p.group } : {}) });
        }
        this.presets = result;
        changed();
      }
      if (msg.type === "context_changed" && record(msg.context)) {
        const src = msg.context, context: Context = {};
        for (const k of ["tool", "brushName", "layer"] as const)
          if (validName(src[k])) context[k] = src[k];
        for (const k of properties)
          if (typeof src[k] === "number" && Number.isFinite(src[k])) context[k] = src[k];
        this.context = context;
      }
    };
  }

  async execute(command: Command) {
    const checked = clampToolArgs(command.action, command.args);
    log("execute", checked.action);
    const reply = await this.server.request(checked);
    if (!reply.ok) throw new Error(reply.error);
    return reply.message;
  }
}
