import { record, validName } from "./tools";

export type LocalMatcherConfig = { enabled: boolean; minScore: number; minMargin: number };
export type Config = {
  hotkey: string; port: 8765; autoHideMs: number; historyOpen: boolean;
  localMatcher?: LocalMatcherConfig;
  llm: { kind: "openai" | "local"; baseUrl: string; model: string; apiKey: string; timeoutMs: number };
  migratedAliasesToLibrary?: boolean;
};
export const defaults: Config & { localMatcher: LocalMatcherConfig } = {
  hotkey: "Alt+Space", port: 8765, autoHideMs: 1200, historyOpen: false,
  localMatcher: { enabled: true, minScore: 0.78, minMargin: 0.06 },
  llm: { kind: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "", timeoutMs: 8000 }
};

export function validateConfig(data: unknown): Config {
  if (!record(data) || data.port !== 8765 || !validName(data.hotkey) || !record(data.llm) ||
      typeof data.historyOpen !== "boolean" ||
      (data.migratedAliasesToLibrary !== undefined && typeof data.migratedAliasesToLibrary !== "boolean"))
    throw new Error("请检查热键、固定端口和模型配置");
  const { baseUrl, model, apiKey, timeoutMs, kind } = data.llm;
  const { autoHideMs } = data;
  if ((kind !== "local" && kind !== "openai") || !validName(baseUrl) || !validName(model) ||
      typeof apiKey !== "string" || /[\r\n]/.test(apiKey))
    throw new Error("请检查 API 地址、模型和密钥格式");
  let url: URL;
  try { url = new URL(baseUrl); } catch { throw new Error("API 地址无效"); }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || /[?#]/.test(baseUrl))
    throw new Error("API 地址需使用 HTTPS 或本机 HTTP，且不能含凭据、查询或片段");
  if (typeof autoHideMs !== "number" || !Number.isInteger(autoHideMs) || autoHideMs < 200 || autoHideMs > 60000 ||
      typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000)
    throw new Error("隐藏时间应为 200–60000 ms，超时应为 100–120000 ms");
  const matcher = data.localMatcher === undefined ? defaults.localMatcher : data.localMatcher;
  if (!record(matcher) || typeof matcher.enabled !== "boolean") throw new Error("本地语义匹配配置无效");
  const { enabled, minScore, minMargin } = matcher;
  if (typeof minScore !== "number" || !(minScore >= 0.5 && minScore <= 0.99))
    throw new Error("最低相似度应为 0.5–0.99");
  if (typeof minMargin !== "number" || !(minMargin >= 0 && minMargin <= 0.5))
    throw new Error("最低分差应为 0–0.5");
  return { hotkey: data.hotkey.trim(), port: 8765, autoHideMs, historyOpen: data.historyOpen,
    localMatcher: { enabled, minScore, minMargin },
    llm: { kind, baseUrl: url.href.replace(/\/+$/, ""), model: model.trim(), apiKey: apiKey.trim(), timeoutMs },
    ...(data.migratedAliasesToLibrary === undefined ? {} : { migratedAliasesToLibrary: data.migratedAliasesToLibrary }) };
}
