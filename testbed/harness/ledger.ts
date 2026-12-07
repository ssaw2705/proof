// Dựng sổ sự thật (docs/research/03_metrics_and_mechanisms.md mục 2 và 3.2.1) từ hook quan sát của merchant
// (truth-observe.jsonl: mỗi lần updateChannel đã hoàn tất một dòng {t, channelId, prev, next, status}), và tùy chọn
// từ các lần harness tự đặt lại kho (tham số resets). oracle/index.ts hiện không truyền resets: lần lùi kho của kịch
// bản recovery hiện ra qua baseline "observed" ở lần ghi đầu tiên sau khi kho lùi. Kết quả là đầu vào của oracle.
//
// Quy tắc, rút từ hành vi quan sát được của SDK (results/manual/2026-10-29-observe-B0/):
//  - next > prev: một commit (prev, next]. Lần ghi giữ chỗ có prev = next nên không sinh commit.
//  - prev = null (bản ghi được tạo hoặc tạo lại) với next nhỏ hơn mốc lớn nhất đã commit: kho đã bị đặt lại baseline
//    về next (ví dụ B0 khởi động lại: SDK tạo lại bản ghi từ totalClaimed trên chuỗi, client ký lại từ đó).
//  - prev = null, next > 0 trên kênh chưa có commit nào: commit (0, next]. SDK 2.32 tạo bản ghi cùng lúc với phí đầu
//    tiên; SDK 2.28 ghi next = 0 trước nên không vào nhánh này.
//  - prev khác null nhưng nhỏ hơn mốc lớn nhất đã commit mà harness chưa ghi baseline: baseline về prev, nguyên nhân
//    "observed" (lùi kho không qua harness).
//  - Bản ghi bị xóa (next = null, ví dụ sau refund): không sinh sự kiện.
import type { LedgerEvent } from "../oracle/label.js";

export type Observation = { t: number; channelId: string; prev: string | null; next: string | null; status: string };
export type HarnessReset = { t: number; channelId: string; beta: bigint; cause: string };

export function buildLedger(observations: Observation[], resets: HarnessReset[] = []): LedgerEvent[] {
  type Item = { t: number; order: number; obs?: Observation; reset?: HarnessReset };
  const items: Item[] = [
    ...observations.map((obs, order) => ({ t: obs.t, order, obs })),
    ...resets.map((reset, order) => ({ t: reset.t, order: -1 - order, reset })),
  ].sort((u, v) => u.t - v.t || u.order - v.order);
  const maxB = new Map<string, bigint>();
  const out: LedgerEvent[] = [];
  const baseline = (channelId: string, beta: bigint, t: number, cause: string) => {
    if (beta < (maxB.get(channelId) ?? 0n)) {
      out.push({ kind: "baseline", channelId, beta, t, cause });
      maxB.set(channelId, beta);
    }
  };
  for (const it of items) {
    if (it.reset) {
      const c = it.reset.channelId.toLowerCase();
      baseline(c, it.reset.beta, it.t, it.reset.cause);
      continue;
    }
    const o = it.obs!;
    const c = o.channelId.toLowerCase();
    if (o.next === null) continue;
    const next = BigInt(o.next);
    if (o.prev === null) {
      if (!maxB.has(c) && next > 0n) {
        out.push({ kind: "commit", channelId: c, a: 0n, b: next, t: o.t });
        maxB.set(c, next);
        continue;
      }
      baseline(c, next, o.t, "recreated");
      continue;
    }
    const prev = BigInt(o.prev);
    baseline(c, prev, o.t, "observed");
    if (next > prev) {
      out.push({ kind: "commit", channelId: c, a: prev, b: next, t: o.t });
      if (next > (maxB.get(c) ?? 0n)) maxB.set(c, next);
    }
  }
  return out;
}

export function parseObservations(text: string): Observation[] {
  return text.split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l) as Observation);
}
