import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  clampToolArgs, defaults, normalizeCommandText, photoshop, record, ungrouped,
  validateConfig, validName, type Config
} from "@ps/protocol";
import { LibraryStore, readData, writeData } from "./library-store";

function readConfig(data: unknown) {
  if (!record(data) || (data.aliases !== undefined && !Array.isArray(data.aliases)))
    throw new Error("旧配置格式无效");
  const config = validateConfig(data.llm === undefined ? {
    ...data, historyOpen: data.historyOpen ?? defaults.historyOpen,
    llm: { kind: "openai", baseUrl: data.baseUrl, model: data.model, apiKey: data.apiKey, timeoutMs: data.timeoutMs }
  } : data);
  return { config, aliases: (data.aliases ?? []) as unknown[] };
}

function migrate(library: LibraryStore, aliases: unknown[]) {
  const next = structuredClone(library.current);
  const { items } = next.apps.find(a => a.id === photoshop)!;
  const used = new Set(items.flatMap(i => [i.name, i.trigger].map(normalizeCommandText)));
  const sources = new Set(items.map(i => i.source));
  for (const alias of aliases) {
    if (!record(alias) || !validName(alias.keyword)) continue;
    const { keyword, ...target } = alias;
    const key = normalizeCommandText(keyword);
    if (!key || used.has(key)) continue;
    let command;
    try { command = clampToolArgs("tool" in target ? "switch_tool" : "select_brush_preset", target); }
    catch { continue; }
    const source = createHash("sha256").update(JSON.stringify([key, Object.entries(command.args).sort()])).digest("hex");
    if (sources.has(source)) continue;
    items.push({ id: randomUUID(), name: keyword.trim(), trigger: "", enabled: true, group: ungrouped,
      type: "api", command, source });
    used.add(key);
    sources.add(source);
  }
  library.save(next);
}

export class ConfigStore {
  private readonly file: string;
  current: Config;
  constructor(userData: string, readonly library = new LibraryStore(userData), private persist = writeData) {
    this.file = join(userData, "config.json");
    const { config, aliases } = readData(this.file, readConfig, () => ({ config: structuredClone(defaults), aliases: [] }));
    this.current = config;
    if (!config.migratedAliasesToLibrary) {
      // 第二次写入失败时保留旧配置，重启按来源指纹重试。
      migrate(library, aliases);
      this.save({ ...config, migratedAliasesToLibrary: true });
    }
    library.seedBuiltins();
  }
  save(config: Config) {
    const next = validateConfig(config);
    this.persist(this.file, next);
    this.current = next;
  }
}
