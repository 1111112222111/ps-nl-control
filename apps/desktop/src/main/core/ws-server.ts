import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { record, type Command, type DaemonCommand, type PluginResponse } from "@ps/protocol";
import { log } from "../logger";

type Pending = {
  resolve: (response: PluginResponse) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

export class PsServer {
  private server?: WebSocketServer;
  private client?: WebSocket;
  private pending = new Map<string, Pending>();
  session = 0;
  get connected() { return this.client?.readyState === WebSocket.OPEN; }
  onEvent: (event: Record<string, unknown>) => void = () => {};
  onConnection: () => void = () => {};

  start() {
    return new Promise<void>((resolve, reject) => {
      const server = this.server = new WebSocketServer({
        host: "127.0.0.1", port: 8765, maxPayload: 8 * 1024 * 1024,
        verifyClient: ({ origin }: { origin?: string }) => {
          // 允许空/null/UXP 插件来源，拒绝普通网页来源防止 CSWSH。
          const allowed = !origin || origin === "null" ||
            origin.startsWith("uxp://") || origin.startsWith("plugin://") ||
            origin.startsWith("file://") || origin.startsWith("http://127.0.0.1") ||
            origin.startsWith("http://localhost");
          if (!allowed) console.info(JSON.stringify({ time: new Date().toISOString(), event: "rejected_origin", origin }));
          return allowed;
        }
      });
      server.on("error", () => {
        log("listen_error");
        reject(new Error("无法监听 127.0.0.1:8765，请检查端口占用"));
      });
      server.once("listening", resolve);
      server.on("connection", socket => {
        const timer = setTimeout(() => socket.terminate(), 5000);
        socket.on("error", () => socket.terminate());
        socket.on("close", () => {
          clearTimeout(timer);
          if (this.client !== socket) return;
          this.client = undefined;
          for (const p of this.pending.values()) {
            clearTimeout(p.timeout);
            p.reject(new Error("Photoshop 连接已断开"));
          }
          this.pending.clear();
          log("disconnected");
          this.onConnection();
        });
        socket.on("message", (raw, binary) => {
          let msg: unknown;
          try { msg = JSON.parse(raw.toString()); } catch { return socket.close(1007); }
          if (binary || !record(msg)) return socket.close(1003);
          if (this.client !== socket) {
            if (this.client || msg.type !== "hello" || msg.version !== 1) return socket.close(1008);
            clearTimeout(timer);
            this.client = socket;
            this.session++;
            log("connected");
            this.onConnection();
            return;
          }
          if (msg.type !== "response") return this.onEvent(msg);
          if (typeof msg.id !== "string") return;
          const p = this.pending.get(msg.id);
          if (!p) return;
          clearTimeout(p.timeout);
          this.pending.delete(msg.id);
          if (msg.ok === true && typeof msg.message === "string")
            p.resolve({ type: "response", id: msg.id, ok: true, message: msg.message.slice(0, 1024) });
          else p.reject(new Error(typeof msg.error === "string" ? msg.error.slice(0, 512) : "插件响应无效"));
        });
      });
    });
  }

  request(command: Command): Promise<PluginResponse> {
    const socket = this.client;
    if (!socket || !this.connected) return Promise.reject(new Error("Photoshop 未连接"));
    const packet: DaemonCommand = { ...command, type: "command", id: randomUUID() };
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(packet.id);
        reject(new Error("Photoshop 响应超时，请先检查执行结果"));
      }, 15000);
      this.pending.set(packet.id, { resolve, reject, timeout });
      socket.send(JSON.stringify(packet), error => { if (error) socket.terminate(); });
    });
  }

  async stop() {
    const server = this.server;
    if (!server) return;
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
