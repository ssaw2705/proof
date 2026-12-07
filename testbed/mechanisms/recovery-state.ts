// Sổ khôi phục của CM, ghi bền ở phần kho không lùi (LOG_DIR, ngoài merchant-store):
//   claims: claim đã ký và sắp gửi relay mà chưa có kết cục (rule (R), B-SR12 bản v2, PH-03);
//   refunds: refund đã nhận ở cổng, chữ ký có thể đã rời server, chưa thấy nonce trên chuỗi vượt qua (rule (S′), PH-14).
// Vì sổ không lùi cùng kho, chữ ký refund cũ vẫn bị trừ khỏi bal_s sau khi kho lùi (09 mục 2, cách thứ ba của PF-3).
import { readFile } from "node:fs/promises";
import type { Channel } from "@x402/evm/batch-settlement/server";
import { isHash, type Hex } from "viem";
import { readSaved, saveDurably } from "../shared/durable.js";

export type PendingClaim = { sentAtMs: number; tx?: Hex };
export type SignedRefund = { id: Hex; config: Channel["channelConfig"]; nonce: string; amount: string };
type State = { claims: Record<string, PendingClaim>; refunds: Record<string, SignedRefund> };

export class RecoveryState {
  private state: State = { claims: {}, refunds: {} };
  constructor(readonly path: string, readonly relayLog: string) {}

  async start(): Promise<boolean> {
    const saved = await readSaved<State>(this.path);
    if (saved) this.state = saved;
    else await saveDurably(this.path, this.state);
    return !!saved;
  }

  get claims() { return Object.entries(this.state.claims); }
  get refunds() { return Object.values(this.state.refunds); }
  refund(id: string) { return this.state.refunds[id]; }

  async setClaim(id: string, claim?: PendingClaim) {
    await this.mutate(s => {
      const claims = { ...s.claims };
      if (claim) claims[id] = claim; else delete claims[id];
      return { ...s, claims };
    });
  }

  async setRefund(id: string, refund?: SignedRefund) {
    await this.mutate(s => {
      const refunds = { ...s.refunds };
      if (refund) refunds[id] = refund; else delete refunds[id];
      return { ...s, refunds };
    });
  }

  // Worker, cổng nhận và khoảng tĩnh lặng cùng ghi sổ này: xếp hàng các lần ghi và tính trạng thái mới từ trạng thái
  // đã ghi bền gần nhất, để hai lần ghi đồng thời không làm mất mục của nhau.
  private writes: Promise<unknown> = Promise.resolve();
  private mutate(change: (s: State) => State): Promise<void> {
    const p = this.writes.then(async () => {
      const next = change(this.state);
      await saveDurably(this.path, next);
      this.state = next;
    });
    this.writes = p.catch(() => undefined);
    return p;
  }

  // Một request mất phản hồi có thể đã tới relay. Dùng mã lô và dấu vết gửi để giải quyết khi khởi động lại.
  async fromRelay(id: string): Promise<Hex | "not-sent" | undefined> {
    let content: string;
    try { content = await readFile(this.relayLog, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    let sent: Hex | undefined;
    let refused = false;
    for (const line of content.trimEnd().split("\n")) {
      if (!line.includes(id)) continue;
      const e = JSON.parse(line) as { claimId?: string; event?: string; tx?: string; transaction?: string; success?: boolean };
      if (e.claimId !== id) continue;
      const tx = e.tx ?? e.transaction;
      if (tx && isHash(tx) && (e.event === "claim-send" || e.event === "claim-broadcast" || e.event === "claim-receipt" || e.event === "settle")) sent = tx;
      if ((e.event === "settle" && !e.success && !e.transaction) || (e.event === "settle-error" && !tx)) refused = true;
    }
    return sent ?? (refused ? "not-sent" : undefined);
  }
}

export function refundCeiling(balS: bigint, ch: bigint, pendingWithdrawal: bigint, capWithdrawal: boolean): bigint {
  return balS - ch - (capWithdrawal ? pendingWithdrawal : 0n);
}
