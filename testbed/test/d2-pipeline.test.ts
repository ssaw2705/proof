// T3-01 (docs/research/08_sdk_and_environment.md): tái hiện Đ2 (ii)–(iii) bằng pipeline claim của SDK gốc
// với facilitator giả, không cần chuỗi hay mạng. Kỳ vọng theo đọc mã (08 mục 1.5): channelManager gộp mọi kênh
// theo thứ tự list(), dừng ở lô lỗi đầu tiên và chọn lại đúng các hàng đó ở chu kỳ sau, nên khi lô chứa kênh A
// luôn thất bại thì B và C không bao giờ nằm trong một lần settle thành công.
// Kết quả khác kỳ vọng thì ghi kết quả âm vào results/ và 07, không sửa test cho khớp.
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements, SettleResponse, SupportedResponse, VerifyResponse } from "@x402/core/types";
import { BatchSettlementEvmScheme, InMemoryChannelStorage, type Channel } from "@x402/evm/batch-settlement/server";
import { computeChannelId } from "@x402/evm/batch-settlement/client";
import { accounts, NETWORK, USDC } from "../shared/config.js";

type Hex = `0x${string}`;
type ClaimRow = { voucher: { channel: { salt: Hex } }; totalClaimed: string };

const merchant = accounts.merchant.address;
const ra = privateKeyToAccount("0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"); // Anvil #6
const fakeSignature = `0x${"11".repeat(65)}` as Hex;
const names = ["A", "B", "C"] as const;
const salts = { A: pad32(0xa), B: pad32(0xb), C: pad32(0xc) } as const;

function pad32(n: number): Hex {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function channelOf(name: (typeof names)[number], payer: Hex): Channel {
  const channelConfig = {
    payer, payerAuthorizer: payer, receiver: merchant, receiverAuthorizer: ra.address,
    token: USDC as Hex, withdrawDelay: 900, salt: salts[name],
  };
  return {
    channelId: computeChannelId(channelConfig, NETWORK),
    channelConfig,
    chargedCumulativeAmount: "3000",
    signedMaxClaimable: "3000",
    signature: fakeSignature,
    balance: "100000",
    totalClaimed: "0",
    withdrawRequestedAt: 0,
    refundNonce: 0,
    lastRequestTimestamp: 0,
  };
}

// Facilitator giả: claim chứa A thì trả lỗi mô phỏng của facilitator SDK, ngược lại thành công; ghi lại mọi lần gọi.
class FakeFacilitator implements FacilitatorClient {
  aHealthy = false;
  calls: { type: string; channels: string[]; success: boolean }[] = [];
  async verify(_p: PaymentPayload, _r: PaymentRequirements): Promise<VerifyResponse> {
    return { isValid: true } as VerifyResponse;
  }
  async settle(payload: PaymentPayload, _r: PaymentRequirements): Promise<SettleResponse> {
    const body = payload.payload as { type: string; claims?: ClaimRow[] };
    const channels = (body.claims ?? []).map(c => names.find(n => salts[n] === c.voucher.channel.salt) ?? "?");
    const success = body.type !== "claim" || this.aHealthy || !channels.includes("A");
    this.calls.push({ type: body.type, channels, success });
    return success
      ? { success: true, transaction: `0x${"ab".repeat(32)}`, network: NETWORK }
      : { success: false, errorReason: "invalid_batch_settlement_evm_claim_simulation_failed", transaction: "", network: NETWORK };
  }
  async getSupported(): Promise<SupportedResponse> {
    return { kinds: [], extensions: [], signers: {} } as unknown as SupportedResponse;
  }
}

async function setup() {
  const storage = new InMemoryChannelStorage();
  const scheme = new BatchSettlementEvmScheme(merchant, { receiverAuthorizerSigner: ra, withdrawDelay: 900, storage });
  // InMemoryChannelStorage.list() trả theo thứ tự chèn: chèn A trước để A đứng đầu.
  const payers = { A: accounts.payer.address, B: accounts.payer2.address, C: accounts.walletOwner.address };
  for (const n of names) {
    const ch = channelOf(n, payers[n]);
    await storage.updateChannel(ch.channelId, () => ch);
  }
  assert.deepEqual((await storage.list()).map(c => c.channelConfig.salt), names.map(n => salts[n]));
  const facilitator = new FakeFacilitator();
  const manager = scheme.createChannelManager(facilitator, NETWORK, USDC);
  return { storage, facilitator, manager };
}

const succeededWith = (f: FakeFacilitator, n: string) => f.calls.some(c => c.type === "claim" && c.success && c.channels.includes(n));

test("Đ2 (ii): lô chung chứa A lỗi thì B, C không được claim qua ba chu kỳ (maxClaimsPerBatch = 100)", async () => {
  const { storage, facilitator, manager } = await setup();
  for (let cycle = 0; cycle < 3; cycle++) {
    await assert.rejects(manager.claim({ maxClaimsPerBatch: 100 }), /claim_simulation_failed/);
  }
  console.log("[d2] B=100 calls:", JSON.stringify(facilitator.calls));
  assert.equal(facilitator.calls.length, 3);
  assert.ok(facilitator.calls.every(c => c.channels.join() === "A,B,C"), "mỗi chu kỳ gửi lại đúng ba hàng");
  assert.ok(!succeededWith(facilitator, "B") && !succeededWith(facilitator, "C"));
  for (const c of await storage.list()) assert.equal(c.totalClaimed, "0");
});

test("Đ2 (iii), B3a: maxClaimsPerBatch = 1 dừng ở lô lỗi đầu, B và C không được gửi", async () => {
  const { facilitator, manager } = await setup();
  for (let cycle = 0; cycle < 3; cycle++) {
    await assert.rejects(manager.claim({ maxClaimsPerBatch: 1 }), /claim_simulation_failed/);
  }
  console.log("[d2] B=1 calls:", JSON.stringify(facilitator.calls));
  assert.equal(facilitator.calls.length, 3);
  assert.ok(facilitator.calls.every(c => c.channels.join() === "A"), "chỉ lô đầu (A) được gửi, mỗi chu kỳ một lần");
  assert.ok(!facilitator.calls.some(c => c.channels.includes("B") || c.channels.includes("C")));
});

test("khi A lành, một lần claim claim cả ba và kho cập nhật totalClaimed", async () => {
  const { storage, facilitator, manager } = await setup();
  await assert.rejects(manager.claim({ maxClaimsPerBatch: 100 }));
  facilitator.aHealthy = true;
  const results = await manager.claim({ maxClaimsPerBatch: 100 });
  console.log("[d2] healthy calls:", JSON.stringify(facilitator.calls));
  assert.deepEqual(results.map(r => r.vouchers), [3]);
  for (const c of await storage.list()) assert.equal(c.totalClaimed, "3000");
  assert.deepEqual(await manager.claim({ maxClaimsPerBatch: 100 }), [], "không còn gì để claim");
});
