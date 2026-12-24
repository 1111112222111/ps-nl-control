import type { Command, Context, Preset } from "@ps/protocol";

export interface AppAdapter {
  readonly connected: boolean;
  readonly session: number;
  readonly context: Context;
  readonly presets: Preset[];
  execute(command: Command): Promise<string>;
}
