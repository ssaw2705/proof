// Ghi log có cấu trúc (JSONL) và đếm lệnh gọi RPC theo từng request HTTP.
// Lấy lại từ 5d156ee3:testbed/shared/instrument.ts; LOG_DIR là đường dẫn thư mục (shared/config.ts).
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { custom, http, type Hex, type Transport } from "viem";
import { LOG_DIR, RPC_URL } from "./config.js";

type RequestScope = { rpcCalls: number; rpcMethods: Record<string, number>; rpcMs: Record<string, number>; t0: number; trace?: [string, number, number][] };
const TRACE = process.env.TRACE === "1";
const scope = new AsyncLocalStorage<RequestScope>();

export function withScope<T>(fn: () => Promise<T>): Promise<{ value: T; rpc: RequestScope }> {
  const s: RequestScope = { rpcCalls: 0, rpcMethods: {}, rpcMs: {}, t0: performance.now(), ...(TRACE ? { trace: [] } : {}) };
  return scope.run(s, async () => ({ value: await fn(), rpc: s }));
}

// Transport viem bọc HTTP transport để đếm số lệnh JSON-RPC thuộc về request hiện tại.
export function countingTransport(url = RPC_URL, onSendRaw?: (raw: Hex, sSendMs: number) => void): Transport {
  const inner = http(url, { batch: false })({ retryCount: 0 });
  return custom({
    async request({ method, params }) {
      const s = scope.getStore();
      if (s) {
        s.rpcCalls++;
        s.rpcMethods[method] = (s.rpcMethods[method] ?? 0) + 1;
      }
      const t0 = performance.now();
      try {
        if (method === "eth_sendRawTransaction" && typeof params?.[0] === "string") onSendRaw?.(params[0] as Hex, Date.now());
        return await inner.request({ method, params } as never);
      } finally {
        // Tổng thời gian chờ theo từng phương thức RPC (để tách thời gian chain khỏi thời gian xử lý).
        if (s) s.rpcMs[method] = Number(((s.rpcMs[method] ?? 0) + performance.now() - t0).toFixed(2));
        // TRACE=1: [phương thức, thời điểm bắt đầu tính từ đầu request (ms), thời lượng (ms)]
        if (s?.trace) s.trace.push([method, Number((t0 - s.t0).toFixed(1)), Number((performance.now() - t0).toFixed(1))]);
      }
    },
  });
}

export function createLogger(component: string, dir = LOG_DIR) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${component}.jsonl`);
  return (event: Record<string, unknown>) => {
    const line = JSON.stringify({ ts: Date.now(), component, ...event }, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    appendFileSync(file, line + "\n");
  };
}
