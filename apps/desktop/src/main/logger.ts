import type { Action } from "@ps/protocol";

// 白名单日志，永不序列化原始输入、配置、模型响应、异常或图层数据。
export function log(event: "connected" | "disconnected" | "execute" | "failed" | "listen_error" | "config_error",
                    action?: Action) {
  console.info(JSON.stringify({ time: new Date().toISOString(), event, action }));
}
