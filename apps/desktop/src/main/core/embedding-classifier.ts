import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaults, record, type LibraryItem, type LocalMatcherConfig, type MatcherStatus } from "@ps/protocol";
import { writeData } from "../library-store";
import type { IntentClassifier } from "./intent-classifier";
import { eligible, keywordText } from "./keyword-index";
import { unsafeForSimilarity } from "./router-l1";

const model = "bge-small-zh-v1.5";
type Embedder = (text: string) => Promise<ArrayLike<number>>;
type Thresholds = Pick<LocalMatcherConfig, "minScore" | "minMargin">;

async function loadOffline(): Promise<Embedder> {
  const packaged = process.resourcesPath && join(process.resourcesPath, "models");
  const root = packaged && existsSync(join(packaged, model)) ? packaged : resolve(__dirname, "../../../models");
  if (!existsSync(join(root, model, "onnx", "model_quantized.onnx"))) throw new Error("缺少本地模型");

  // 使用 Node 的 CommonJS 入口，模型缺失或禁用时不加载原生运行库。
  const { env, pipeline } = require("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = root;
  env.useFSCache = false;
  const extract = await pipeline("feature-extraction", model, {
    device: "cpu", dtype: "q8", local_files_only: true
  });
  return async text => {
    const { data } = await extract(text, { pooling: "cls", normalize: true });
    if (data.length !== 512) throw new Error("模型输出维度无效");
    return data;
  };
}

function unit(values: ArrayLike<number>, size?: number) {
  const vector = Array.from(values);
  if (!vector.length || (size !== undefined && vector.length !== size) || !vector.every(Number.isFinite))
    throw new Error("向量无效");
  const norm = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  if (!Number.isFinite(norm) || !norm) throw new Error("向量长度无效");
  return vector.map(n => n / norm);
}

export class EmbeddingMatcher {
  private status: MatcherStatus = { state: "disabled", message: "已关闭，使用原有本地匹配" };
  private embed?: Embedder;
  private loading?: Promise<void>;
  private cache?: Record<string, unknown>;
  private file: string;

  constructor(userData: string, injected?: Embedder) {
    this.embed = injected;
    this.file = join(userData, "embeddings.json");
  }

  getStatus() { return this.status; }

  async setEnabled(enabled: boolean) {
    if (!enabled) {
      this.status = { state: "disabled", message: "已关闭，使用原有本地匹配" };
      return;
    }
    if (this.status.state === "ready") return;
    this.status = { state: "loading", message: "正在加载本地模型，暂用原有本地匹配" };
    try {
      if (!this.embed) {
        this.loading ??= loadOffline().then(embed => { this.embed = embed; }).finally(() => { this.loading = undefined; });
        await this.loading;
      }
      if (this.status.state === "loading") this.status = { state: "ready", message: "模型已就绪，离线运行" };
    } catch {
      if (this.status.state === "loading") this.unavailable();
    }
  }

  private unavailable() {
    this.status = { state: "unavailable", message: "模型不可用，已回退到原有本地匹配" };
  }

  private readCache() {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (record(data)) return data;
    } catch { /* 首次使用或缓存损坏，按需重建。 */ }
    return {};
  }

  readonly classify: IntentClassifier = (text, items) => this.match(text, items);

  async match(text: string, items: LibraryItem[], thresholds: Thresholds = defaults.localMatcher) {
    if (this.status.state !== "ready" || !this.embed || unsafeForSimilarity(text)) return;
    const key = keywordText(text);
    if (!key) return;
    const candidates = items.filter(item => eligible(key, item));
    if (!candidates.length) return;
    try {
      const query = unit(await this.embed(text.trim()));
      const cache = this.cache ??= this.readCache();
      let dirty = false;
      const scores = new Map<string, number>();
      for (const item of candidates) {
        for (const value of [item.name, item.trigger]) {
          if (!value) continue;
          const hash = model + ":" + createHash("sha256").update(value).digest("hex");
          const saved = cache[hash];
          let vector: number[] | undefined;
          if (Array.isArray(saved) && saved.length === query.length) {
            try { vector = unit(saved, query.length); } catch { /* 只重算损坏的条目。 */ }
          }
          if (!vector) {
            vector = unit(await this.embed(value), query.length);
            cache[hash] = vector;
            dirty = true;
          }
          const score = query.reduce((sum, n, i) => sum + n * vector[i], 0);
          scores.set(item.id, Math.max(scores.get(item.id) ?? -1, Math.min(1, score)));
        }
      }
      if (dirty) {
        try { writeData(this.file, cache); } catch { /* 缓存不可写时仍可使用内存向量。 */ }
      }
      const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
      if (first && first[1] + Number.EPSILON >= thresholds.minScore &&
          (!second || first[1] - second[1] + Number.EPSILON >= thresholds.minMargin))
        return { id: first[0], confidence: first[1] };
    } catch {
      if (this.status.state === "ready") this.unavailable();
    }
  }
}
