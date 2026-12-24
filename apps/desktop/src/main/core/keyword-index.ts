import { normalizeCommandText, type LibraryItem } from "@ps/protocol";
import { hasDigits, opposite, unsafeForSimilarity } from "./router-l1";

export function keywordText(text: string) {
  return normalizeCommandText(text)
    .replace(/^(?:请|帮我|给我|麻烦|我想|我要)+/, "")
    .replace(/一下|[吧呢啊了个把将为成到]/g, "");
}

export function eligible(key: string, item: LibraryItem) {
  return !hasDigits(item) && !opposite(key, keywordText(item.name)) && !opposite(key, keywordText(item.trigger));
}

type Hit = { kind: "none" } | { kind: "unique"; item: LibraryItem } | { kind: "candidates"; items: LibraryItem[] };

// 以库内连续短词构建词表。限制片段长度，让索引大小随库文本总长线性增长。
const maxWord = 6;
export class KeywordIndex {
  private postings = new Map<string, Map<string, LibraryItem>>();

  constructor(readonly items: LibraryItem[]) {
    for (const item of items) {
      if (hasDigits(item)) continue;
      for (const field of [item.name, item.trigger]) {
        const chars = Array.from(keywordText(field));
        for (let start = 0; start < chars.length; start++) {
          for (let n = 2; n <= maxWord && start + n <= chars.length; n++) {
            const word = chars.slice(start, start + n).join("");
            let list = this.postings.get(word);
            if (!list) this.postings.set(word, list = new Map());
            list.set(item.id, item);
          }
        }
      }
    }
  }

  match(input: string): Hit {
    if (unsafeForSimilarity(input)) return { kind: "none" };
    const key = keywordText(input);
    const chars = Array.from(key);
    let hits: LibraryItem[] | undefined;
    for (let i = 0; i < chars.length;) {
      let n = Math.min(maxWord, chars.length - i);
      for (; n >= 2; n--) {
        const list = this.postings.get(chars.slice(i, i + n).join(""));
        if (!list) continue;
        // 不同关键词必须指向同一条指令，冲突时交给向量层判断。
        hits = hits ? hits.filter(item => list.has(item.id)) : [...list.values()].filter(item => eligible(key, item));
        break;
      }
      i += Math.max(1, n);
    }
    if (!hits?.length) return { kind: "none" };
    return hits.length === 1 ? { kind: "unique", item: hits[0] } : { kind: "candidates", items: hits };
  }
}
