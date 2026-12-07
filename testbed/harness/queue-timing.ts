// 09 §1.3, §4. Mỗi khoảng rảnh bắt đầu khi có hàng gấp đã ghi và không có lô bay.
// Một lần chọn lô kết thúc khoảng rảnh cho cả worker. Một hàng có thể chờ qua nhiều lô.
// sendByMs của một hàng là mốc s cuối cùng mà (W) còn giữ đích của nó ở phần lộ. Khoảng rảnh chỉ tính tới mốc muộn nhất
// trong các hàng gấp đang chờ: sau mốc đó không còn hàng nào để gửi, nên thời gian rảnh sau đó không phải phản ứng chậm.
// Nếu tính cả phần sau mốc, một phí bị lỡ trong vòng Δ trước mốc sẽ kéo lượt ra ngoài giả định và che mất phản ví dụ.
type Event = { event: string; atMs?: number; sMarkMs?: number; urgent?: string[]; sendByMs?: (number | null)[]; occupied?: boolean;
  claimId?: string; rows?: { id: string; urgent: boolean }[] };

export function queueTiming(events: Event[], horizonMs: number | undefined) {
  const episodes: { channelId: string; readyAtMs: number; markMs?: number; submitted?: boolean }[] = [];
  const open = new Map<string, number>();
  const marked = new Map<string, Map<string, number>>();
  let idleSince: number | undefined, idleUntil = Infinity;
  let maxMs = 0, intervals = 0, monitored = false, complete = true;
  let lastMs: number | undefined;
  function closeIdle(at: number) {
    if (idleSince === undefined) return;
    if (at < idleSince) complete = false;
    else maxMs = Math.max(maxMs, Math.min(at, idleUntil) - idleSince);
    intervals++;
    idleSince = undefined;
  }
  for (const e of events) {
    if (e.event === "queue-monitor-start") {
      if (idleSince !== undefined || open.size) complete = false;
      monitored = true;
      open.clear();
      idleSince = undefined;
    } else if (e.event === "claim-mark" && e.claimId && e.sMarkMs !== undefined) {
      const selected = new Map<string, number>();
      for (const row of e.rows ?? []) {
        const i = open.get(row.id);
        if (row.urgent && i !== undefined) {
          episodes[i].markMs ??= e.sMarkMs;
          selected.set(row.id, i);
        }
      }
      marked.set(e.claimId, selected);
      if (selected.size) closeIdle(e.sMarkMs);
    } else if (e.event === "submit" && e.claimId) {
      const selected = marked.get(e.claimId);
      for (const row of e.rows ?? []) {
        const i = selected?.get(row.id);
        if (i !== undefined) episodes[i].submitted = true;
      }
    } else if (monitored && e.event === "queue-state" && Array.isArray(e.urgent) && typeof e.atMs === "number") {
      lastMs = e.atMs;
      const current = new Set(e.urgent);
      for (const id of open.keys()) if (!current.has(id)) open.delete(id);
      for (const id of current) if (!open.has(id)) {
        open.set(id, episodes.length);
        episodes.push({ channelId: id, readyAtMs: e.atMs });
      }
      const until = Math.max(-Infinity, ...e.urgent.map((_, i) => e.sendByMs?.[i] ?? Infinity));
      if (e.occupied || !open.size || (idleSince !== undefined && e.atMs > idleUntil)) closeIdle(e.atMs);
      if (!e.occupied && open.size && until > e.atMs) {
        idleSince ??= e.atMs;
        idleUntil = until;
      }
    }
  }
  if (idleSince !== undefined) {
    if (horizonMs === undefined || lastMs === undefined || horizonMs < lastMs) complete = false;
    else closeIdle(horizonMs);
  }
  return { measured: monitored && lastMs !== undefined && complete, intervals, maxMs: monitored ? maxMs : null,
    episodes: episodes.length, neverMarked: episodes.filter(x => x.markMs === undefined).length,
    neverSubmitted: episodes.filter(x => !x.submitted) };
}
