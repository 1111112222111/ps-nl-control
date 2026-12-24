import type { Brush, Command, Preset } from "./tools";

export type CommandInput = { source: "text" | "voice"; text: string };
export type Context = Brush & { tool?: string; brushName?: string; layer?: string };
export type DaemonCommand = Command & { type: "command"; id: string };
export type PluginResponse = { type: "response"; id: string } & (
  | { ok: true; message: string; context?: Context; presets?: Preset[] }
  | { ok: false; error: string }
);
export type PluginEvent =
  | { type: "hello"; version: 1 }
  | { type: "presets_synced"; presets: Preset[] }
  | { type: "context_changed"; context: Context };
export type Result =
  | { state: "Success"; message: string; route: "L1" | "L1.5" | "L1.8" | "L2" }
  | { state: "NotFound" | "Disabled" | "Error"; message: string };
export type Preview = { state: "Preview"; command: Command } | Exclude<Result, { state: "Success" }>;
export type Status = { connected: boolean; count: number; autoHideMs: number; hasKey: boolean };
export type MatcherStatus = { state: "ready" | "loading" | "disabled" | "unavailable"; message: string };
