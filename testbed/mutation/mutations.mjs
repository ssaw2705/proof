// Đột biến của engine (docs/reports/reviews/2026-11-30_engine_rule_conformance.md, 58 mã của v4) và các đột biến
// thêm cho mã của campaign v5 (R2: test với λ̂; R4: bản sửa "skipped rows"). Mỗi đột biến là một hoặc vài phép thay
// chuỗi; mỗi chuỗi `find` phải xuất hiện đúng một lần trong file, nếu không công cụ chạy báo lỗi (đột biến lệch mã).
// Dựng lại ngày 07/12/2026 từ mô tả trong bảng của bản rà 30/11 (bản sao ngoài repo của v4 không được lưu lại).
// Đường dẫn tính từ testbed/.
const Q = "mechanisms/queue.ts", E = "mechanisms/engine.ts", P = "mechanisms/policies.ts", ST = "merchant/configs/storage.ts",
  RS = "mechanisms/recovery-state.ts", CW = "mechanisms/chain-watch.ts", V = "harness/verdict.ts", QT = "harness/queue-timing.ts";
const m = (id, rule, what, file, find, replace) => ({ id, rule, what, edits: [{ file, find, replace }] });

export const MUTATIONS = [
  // (E)
  m("E", "E", "bỏ fsync file", ST, `if (result.status === "updated") await syncFile(recordPath(directory, id));`, ``),
  // (K)
  m("K-gate", "K", "đổi > thành ≥ ở cổng", Q, `r.b > bal) return { ok: false, reason: "exceeds-balance" }`, `r.b >= bal) return { ok: false, reason: "exceeds-balance" }`),
  m("K-deposit", "K", "bỏ kiểm lúc ghi của request nạp", E, `if (charge && rs && (rs.deposit || this.policy.protections.bindCommit !== false)) {`, `if (charge && rs && (!rs.deposit && this.policy.protections.bindCommit !== false)) {`),
  m("K-wait", "K", "bỏ bước đợi watcher thấy khoản nạp", E, `if (confirmed && pendingDeposit?.deposit && this.cache.get(k)?.pendingRequest) {`, `if (false) {`),
  m("K-voucher", "K", "voucher thiếu số dư đi thẳng tới cập nhật", Q, `if (stage !== "receipt-only-deposit" && r.b > bal)`, `if (stage === "gate" && r.b > bal)`),
  m("K-commit", "T, nguyên tử", "bỏ xét voucher trong callback kho", E, `if (charge && rs && (rs.deposit || this.policy.protections.bindCommit !== false)) {`, `if (charge && rs && (rs.deposit)) {`),
  // (T)
  m("T-amount", "T", "vô hiệu hóa chế độ lượng", Q, `const amountOK = rules.amountMode && r.b <= bal - c.w;`, `const amountOK = false;`),
  m("T-first", "T", "ép vế một luôn sai", Q, `return { ok: lhs < c.d, worst: { y: c.id, lhs, d: c.d } };`, `return { ok: false, worst: { y: c.id, lhs, d: c.d } };`),
  m("T-second", "T", "bỏ kiểm hạn hàng đứng sau", Q, `if (!(lhs < (y.d as number))) return`, `if (false) return`),
  m("T-slot1", "T, 5-Δ", "vế một dùng L", Q, `slot * (p.rX + ceilDiv(aheadAt(`, `p.L * (p.rX + ceilDiv(aheadAt(`),
  m("T-slot2", "T, 5-Δ", "vế hai dùng L", Q, `slot * (p.rX + ceilDiv(aheadWith(`, `p.L * (p.rX + ceilDiv(aheadWith(`),
  m("T-committed", "T", "DBF tính cả giữ chỗ của kênh khác", Q, `rules.dbfReservations ? x : { ...x, ch: x.chc }`, `x`),
  m("S-serial", "T, S", "bỏ hàng chờ tuần tự", E, `const p = this.gateQ.then(fn, fn);`, `const p = Promise.resolve().then(fn);`),
  m("bind-ablation", "T, ablation", "CM-noBind vẫn kiểm lúc ghi", E, `if (charge && rs && (rs.deposit || this.policy.protections.bindCommit !== false)) {`, `if (charge && rs && (rs.deposit || true)) {`),
  m("delta-ablation", "T, ablation", "CM-noDelta vẫn dùng L + Δ", P, `name.startsWith("CM") && name !== "CM-noDelta" ? DELTA_S : 0`, `name.startsWith("CM") ? DELTA_S : 0`),
  m("T-noK", "T, ablation", "CM-noK bỏ phép kiểm thời gian lúc ghi của request nạp", Q, `if (c.w > 0n && c.seen) {`, `if (c.w > 0n && c.seen && stage !== "receipt-only-deposit") {`),
  // (N)
  m("N-slot", "N, 5-Δ", "tử số trừ L thay cho L + Δ", Q, `const s = p.D - p.tauObs - p.m - slot - p.rX * slot;`, `const s = p.D - p.tauObs - p.m - p.L - p.rX * slot;`),
  m("N-den", "N, 5-Δ", "mẫu số L thay cho L + Δ", Q, `Math.floor(s / slot)`, `Math.floor(s / p.L)`),
  m("N-count", "N", "không đếm kênh đã cách ly", Q, `export const nDep = (all: Chan[]) => all.filter(c => uFin(c)).length;`, `export const nDep = (all: Chan[]) => all.filter(c => uFin(c) && !c.quarantined).length;`),
  m("N-transition", "N", "áp bộ đếm cả lên kênh đã có phí chưa trả", Q, `rules.counter && !uFin(c) && nDep(all) + 1 > nMax(p)`, `rules.counter && nDep(all) + 1 > nMax(p)`),
  // (S)
  m("S-resv", "S, N", "bỏ giữ chỗ khỏi ch hiệu dụng", E, `ch: chc > resvB ? chc : resvB,`, `ch: chc,`),
  m("S-busy", "S", "bỏ từ chối channel-busy", E, `if (this.policy.protections && this.resv.has(id)) return this.reject(id, b, raw.type, "channel-busy");`, ``),
  m("S-owner", "S", "trả giữ chỗ theo kênh thay vì theo payload", E, `if (!settled && (!this.policy.protections || this.resv.get(id)?.payment === p)) this.resv.delete(id);`, `if (!settled) this.resv.delete(id);`),
  m("S-leak-verify", "S", "bỏ phần trả giữ chỗ khi verify không hợp lệ", E, `finally { if (!valid) await release(a[0], false); }`, `finally { }`),
  m("S-partial", "S", "chỉ trả chỗ khi phí thực đạt mức giữ", E, `(this.policy.protections ? closedPending && r.status === "updated" :`, `(this.policy.protections ? closedPending && r.status === "updated" && BigInt(r.channel.chargedCumulativeAmount) >= rs.b :`),
  // (W)
  m("W-key", "W", "khóa hữu hạn cho mọi kênh đang rút", Q, `if (mode === "exposed") return c.cls === "F" && unsafe(c) ? c.d : INF;`, `if (mode === "exposed") return c.d;`),
  m("W-order", "W", "đảo thứ tự khóa", Q, `if (ku !== kv) return ku < kv ? -1 : 1;`, `if (ku !== kv) return ku < kv ? 1 : -1;`),
  m("W-XLOW", "W, Cor. packing", "bỏ lọc XLOW", Q, `pol.xPlacement === "xlow" && ordered.some(x => urgent(x.c))`, `false && ordered.some(x => urgent(x.c))`),
  m("W-target", "W", "đổi > thành ≥ ở ngưỡng hạ đích", Q, `sMark + p.L > c.d - p.m`, `sMark + p.L >= c.d - p.m`),
  m("W-delta", "W", "cộng Δ vào thời gian xét đích", Q, `sMark + p.L > c.d - p.m`, `sMark + p.L + (p.delta ?? 0) > c.d - p.m`),
  // (S'), refund
  m("S-refund", "S", "bỏ ch khỏi trần hoàn", RS, `return balS - ch - (capWithdrawal ? pendingWithdrawal : 0n);`, `return balS - (capWithdrawal ? pendingWithdrawal : 0n);`),
  m("Sprime-withdraw", "S'", "bỏ w khỏi trần hoàn", RS, `return balS - ch - (capWithdrawal ? pendingWithdrawal : 0n);`, `return balS - ch;`),
  m("Sprime-balance", "S'", "số dư chưa trừ bút toán hoàn", E, `return max(0n, observed.bal - BigInt(this.recovery?.refund(id)?.amount ?? 0));`, `return observed.bal;`),
  m("S-refund-durable", "S'", "không đợi ghi sổ refund trước khi ký", E, `await this.recovery.setRefund(id, { id: id as Hex,`, `void this.recovery.setRefund(id, { id: id as Hex,`),
  m("Sprime-owner", "S'", "trả bút toán refund theo kênh", E, `if (raw.type !== "refund" || this.refundSigning.get(id) !== p) return;`, `if (raw.type !== "refund") return;`),
  m("Sprime-nonce", "S', đọc cũ", "xóa P khi nonce bằng nhau", E, `if (onChain <= BigInt(r.nonce)) continue;`, `if (onChain < BigInt(r.nonce)) continue;`),
  // (R)
  m("R-floor", "R", "bỏ tc khỏi sàn phục hồi", E, `(this.syncedTc.get(id) ?? 0n) : oc.tc;`, `(this.syncedTc.get(id) ?? 0n) : 0n;`),
  m("R-quiet", "R", "bỏ cờ phục hồi khi còn claim", E, `} else if (pending.length) {\n        this.recovering = true;`, `} else if (pending.length) {\n        this.recovering = false;`),
  // (V)
  m("V-cap", "V", "đổi so sánh ở biên cap", Q, `if (r.b - c.tc > rules.cap)`, `if (r.b - c.tc >= rules.cap)`),
  m("V-gamma", "V", "đổi so sánh ở biên Γ_X", Q, `if (sumX + (r.b - c.tc) > rules.gammaX)`, `if (sumX + (r.b - c.tc) >= rules.gammaX)`),
  // (A)
  m("A-sign", "A", "tính mọi nguyên nhân lỗi", E, `return failed.filter(f => !signatureOnly || f.kind === "signature").map(f => f.id);`, `return failed.map(f => f.id);`),
  m("A-context", "A", "mô phỏng lại ở latest", E, `const at = this.policy.worker.attribution !== "execution" ? {} :`, `const at = true ? {} :`),
  m("A-kq", "A", "dời ngưỡng cách ly sang k_q + 1", E, `if (n >= (this.policy.worker.quarantineKq ?? Infinity) && !this.quar.has(id)) {`, `if (n >= (this.policy.worker.quarantineKq ?? Infinity) + 1 && !this.quar.has(id)) {`),
  // Verdict: G4, G9, 5-Δ, τ
  m("G4", "G4", "đổi dấu cận trên của L_eff", V, `(e.lEffMs !== null && e.lEffMs > Lmax * 1000)`, `(e.lEffMs !== null && e.lEffMs >= Lmax * 1000)`),
  m("G4-held", "G4", "claim bị giữ thiếu hash vẫn trong giả định", V, `const heldWithoutHash = pxLog.filter(`, `const heldWithoutHash = pxLog.slice(0, 0).filter(`),
  m("G4-outage", "G9", "bỏ điều kiện claim bị chặn trong khoảng ngừng", V, `const g4 = outage && droppedClaims ? false :`, `const g4 = false ? false :`),
  m("G4-idx", "G9", "bỏ ghép received và forward theo thời gian", V, `received.filter(r => r.idx === e.idx && (e.ts === undefined || r.ts <= e.ts)).at(-1)?.ts`, `received.filter(r => r.idx === e.idx).at(-1)?.ts`),
  m("reaction-until", "5-Δ", "tính cả phần rảnh sau mốc sendBy", QT, `maxMs = Math.max(maxMs, Math.min(at, idleUntil) - idleSince);`, `maxMs = Math.max(maxMs, at - idleSince);`),
  m("reaction-restart", "5-Δ", "cộng dồn hai khoảng rảnh", QT, `    intervals++;\n    idleSince = undefined;`, `    intervals++;`),
  m("reaction-bound", "5-Δ", "lấy delta của cổng làm cận", V, `const delta = finite(manifest.policy?.reactionBoundS) ?? finite(manifest.policy?.queue?.delta);`, `const delta = finite(manifest.policy?.queue?.delta) ?? finite(manifest.policy?.reactionBoundS);`),
  m("reaction", "5-Δ", "bỏ điều kiện phản ứng khỏi verdict", V, `: g4 === false || tauOK === false || reactionHolds === false ? "out-of-assumption"`, `: g4 === false || tauOK === false ? "out-of-assumption"`),
  m("tau", "τ", "ép τ đo được thành 0", CW, `tauObsMs: seenAtMs - ev.ts * 1000,`, `tauObsMs: 0,`),
  // (R), đọc cũ, lùi kho
  m("R-intent", "R", "bỏ ghi sổ claim trước khi gửi relay", E, `if (this.recovery) await this.recovery.setClaim(claimId, { sentAtMs });`, ``),
  m("f-hold", "R, đọc cũ", "xóa f khi lời gọi relay lỗi", E, `if (!observed && !tx && res.errorReason === "facilitator_error" && this.recovery && !this.stopped) {`, `if (false) {`),
  m("old-read", "đọc cũ", "đặt lại chiều cao đã lưu về 0", CW, `this.lastBlock = resume ? BigInt(resume.h) :`, `this.lastBlock = resume ? 0n :`),
  m("f3-ledger", "lùi kho", "xóa trạng thái vừa đọc từ sổ khôi phục", RS, `if (saved) this.state = saved;`, `if (saved) this.state = { claims: {}, refunds: {} };`),
  m("L-capture", "đọc cũ, G4", "bỏ chờ h bao phủ khối của receipt", CW, `if (await this.waitForBlock(block)) return { block, blockTs, status: receipt.status };\n        return undefined;`, `return { block, blockTs, status: receipt.status };`),
  { id: "global-worker", rule: "nhận nguyên tử toàn cục", what: "đặt f ngoài vùng tuần tự chọn lô", edits: [
    { file: E, find: `          for (const r of picked) this.inflight.set(r.id, r.target);\n`, replace: `` },
    // Vị trí của v3 (trước PR3-01): f đặt trong submit, sau khi ký, ngoài hàng chờ tuần tự.
    { file: E, find: `    const t0 = Date.now();\n    this.stats.submitted++;`, replace: `    for (const r of rows) this.inflight.set(r.id, r.target);\n    const t0 = Date.now();\n    this.stats.submitted++;` },
  ] },
  // ---- Mã của campaign v5 (07/12/2026) ----
  m("v5-lambda-start", "T, Cor. tight", "λ̂ = s thay cho s + L", Q, `if (markS !== undefined && now <= markS + p.L) return markS + p.L;`, `if (markS !== undefined && now <= markS + p.L) return markS;`),
  m("v5-lambda-fallback", "T, Cor. tight", "bỏ quay về now + slot khi now > s + L", Q, `if (markS !== undefined && now <= markS + p.L) return markS + p.L;`, `if (markS !== undefined) return markS + p.L;`),
  m("v5-lambda-off", "T, Cor. tight", "CM-lambda không chuyển mốc s vào phép kiểm", Q, `rules.lambda ? r.inflightMarkS : undefined`, `undefined`),
  m("v5-lambda-mark", "T, Cor. tight", "engine không ghi mốc s của giao dịch đang bay", E, `this.markS = sMarkMs / 1000;`, ``),
  m("v5-retry-skip", "W, R4", "bỏ qua mọi hàng của lô thất bại", Q, `return !(retryUrgent && c.cls === "F" && !c.quarantined && key({ ...c, ch: c.chc }, "exposed") < INF);`, `return true;`),
  m("v5-retry-class", "W, R4", "chọn lại cả hàng lớp X của lô thất bại", Q, `return !(retryUrgent && c.cls === "F" && !c.quarantined && key({ ...c, ch: c.chc }, "exposed") < INF);`, `return !(retryUrgent && !c.quarantined && key({ ...c, ch: c.chc }, "edf-all") < INF);`),
  m("v5-retry-policy", "W, R4", "cmWorker không bật retryUrgentAfterFailure", P, `attribution: "execution", retryUrgentAfterFailure: true };`, `attribution: "execution" };`),
];
