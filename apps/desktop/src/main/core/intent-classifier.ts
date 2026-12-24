import type { LibraryItem } from "@ps/protocol";

/** confidence 必须是 [0, 1] 内的有限数值。 */
export type IntentCandidate = { id: string; confidence: number };
export type IntentClassifier = (text: string, items: LibraryItem[]) => Promise<IntentCandidate | undefined>;
