import { contextBridge, ipcRenderer } from "electron";
import type { Config, HistoryItem, LibraryApp, LibraryChange, MatcherStatus, Preview, Result, Status } from "@ps/protocol";

type Settings = Omit<Config, "llm" | "migratedAliasesToLibrary"> & { llm: Omit<Config["llm"], "apiKey"> };
type SaveResult = { ok: true; hasKey: boolean } | { ok: false; message: string };
const bridge = {
  submit: (text: string): Promise<Result> => ipcRenderer.invoke("submit", text),
  status: (): Promise<Status> => ipcRenderer.invoke("status"),
  hide: (): Promise<void> => ipcRenderer.invoke("hide"),
  pin: (value?: boolean): Promise<boolean> => ipcRenderer.invoke("pin", value),
  modalOverlay: (open: boolean): Promise<void> => ipcRenderer.invoke("modal-overlay", open),
  height: (height: number): Promise<void> => ipcRenderer.invoke("height", height),
  workspace: (): Promise<void> => ipcRenderer.invoke("workspace"),
  fill: (id: string): Promise<void> => ipcRenderer.invoke("fill", id),
  onReady: (fn: (text?: string) => void) => { ipcRenderer.on("ready", (_, text) => fn(text)); },
  onRestoreError: (fn: (message: string) => void) => { ipcRenderer.on("restore-error", (_, message) => fn(message)); },
  onStatus: (fn: (status: Status) => void) => { ipcRenderer.on("status", (_, data) => fn(data)); },
  history: (open?: boolean): Promise<{ open: boolean; items: HistoryItem[] }> => ipcRenderer.invoke("history", open),
  library: (): Promise<LibraryApp> => ipcRenderer.invoke("library"),
  change: (value: LibraryChange): Promise<LibraryApp> => ipcRenderer.invoke("change", value),
  testCommand: (text: string, id?: string): Promise<Result> => ipcRenderer.invoke("test", text, id),
  generate: (text: string): Promise<Preview> => ipcRenderer.invoke("generate", text),
  matcherStatus: (): Promise<MatcherStatus> => ipcRenderer.invoke("matcher-status"),
  readConfig: (): Promise<{ config: Settings; hasKey: boolean; warning: string }> => ipcRenderer.invoke("read-config"),
  saveConfig: (value: Settings & { llm: { apiKey?: string } }): Promise<SaveResult> => ipcRenderer.invoke("save-config", value)
};
contextBridge.exposeInMainWorld("ps", bridge);
export type Bridge = typeof bridge;
