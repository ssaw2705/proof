// Facilitator batch-settlement của SDK gốc (docs/research/08_sdk_and_environment.md).
// Dựng theo phần EVM của examples/typescript/facilitator/batch-settlement/index.ts (x402 e95b0666, dòng 91–153 và ba
// route Express); không vá SDK. Khác biệt, đều nằm ngoài SDK:
//  - chuỗi cục bộ (shared/config.ts) thay vì baseSepolia của viem; transport đếm RPC (shared/instrument.ts);
//  - writeContract được bọc để có điểm crash "after-broadcast" (process.exit(137)), waitForTransactionReceipt có
//    timeout FAC_RECEIPT_TIMEOUT_MS: cách wrapSigner của 5d156ee3:testbed/recovery/fac-ext.ts; bỏ guard và AAR;
//  - GET /health, POST /_fault (khi FAC_FAULTS=1), log JSONL mỗi request;
//  - ví relay không dùng nonceManager của viem: chuẩn bị phí và gas trước, rồi phát qua một hàng chờ tuần tự tự đọc nonce
//    pending lúc phát, nên giao dịch hỏng ở estimateGas không để lại khe nonce (sửa TB-1);
//  - claim mang claimId của engine (extensions.x402guard) được ghi kèm mốc phát (claim-send, claim-broadcast,
//    claim-receipt), để verdict đo thời gian và sổ khôi phục của engine tìm lại được giao dịch.
// Env: PORT_FAC (4301), RPC_URL, FACILITATOR_ACCOUNT (facilitator | facilitator2), FAC_AUTHORIZER_KEY,
//      FAC_RECEIPT_TIMEOUT_MS, FAC_FAULTS, LOG_DIR.
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements, SettleResponse, VerifyResponse } from "@x402/core/types";
import { type AuthorizerSigner, toFacilitatorEvmSigner } from "@x402/evm";
import { BatchSettlementEvmScheme } from "@x402/evm/batch-settlement/facilitator";
import express from "express";
import { AsyncLocalStorage } from "node:async_hooks";
import { concat, createWalletClient, keccak256, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { writeContract } from "viem/actions";
import { chain, KEYS, NETWORK, PORTS } from "../shared/config.js";
import { countingTransport, createLogger, withScope } from "../shared/instrument.js";

type Fault = { point: string; action: string; times: number };

const role = (process.env.FACILITATOR_ACCOUNT ?? "facilitator") as "facilitator" | "facilitator2";
if (role !== "facilitator" && role !== "facilitator2") throw new Error(`FACILITATOR_ACCOUNT không hợp lệ: ${role}`);
const port = PORTS.facilitator;
const receiptTimeout = process.env.FAC_RECEIPT_TIMEOUT_MS ? Number(process.env.FAC_RECEIPT_TIMEOUT_MS) : undefined;
const faultsOn = process.env.FAC_FAULTS === "1";
const log = createLogger(`facilitator-${port}`);

const faults: Fault[] = [];
const fire = (point: string) => {
  const f = faults.find(x => x.point === point && x.times > 0);
  if (!f) return undefined;
  f.times--;
  return f.action;
};

const evmAccount = privateKeyToAccount(KEYS[role]);

// receiverAuthorizer phía facilitator chỉ có ở biến thể "facilitator giữ RA" (khóa #7); mặc định server giữ RA.
let authorizerSigner: AuthorizerSigner | undefined;
if (process.env.FAC_AUTHORIZER_KEY?.trim()) {
  const authorizerAccount = privateKeyToAccount(process.env.FAC_AUTHORIZER_KEY.trim() as `0x${string}`);
  authorizerSigner = {
    address: authorizerAccount.address,
    signTypedData: params => authorizerAccount.signTypedData(params as Parameters<typeof authorizerAccount.signTypedData>[0]),
  };
}

const claimTrace = new AsyncLocalStorage<{ claimId: string | null }>();
const transport = countingTransport(undefined, (raw, sSendMs) => {
  const trace = claimTrace.getStore();
  if (trace) log({ event: "claim-send", ...trace, tx: keccak256(raw), sSendMs });
});
const viemClient = createWalletClient({ account: evmAccount, chain, transport }).extend(publicActions);
type RelayRequest = Parameters<typeof viemClient.sendTransaction>[0];
let relayQueue: Promise<unknown> = Promise.resolve();

async function sendRelayTransaction({ data, dataSuffix, ...request }: RelayRequest) {
  // Chuẩn bị phí và estimateGas trước khi vào hàng chờ phát. Nonce pending chỉ được đọc ở bước phát.
  const prepared = await viemClient.prepareTransactionRequest({ ...request,
    data: dataSuffix ? concat([data ?? "0x", dataSuffix]) : data,
    parameters: ["chainId", "fees", "gas", "type"],
  });
  const sent = relayQueue.then(async () => {
    const nonce = await viemClient.getTransactionCount({ address: evmAccount.address, blockTag: "pending" });
    return viemClient.sendTransaction({ ...prepared, nonce });
  });
  relayQueue = sent.catch(() => undefined);
  return sent;
}

const relay = { ...viemClient, sendTransaction: sendRelayTransaction };

const evmSigner = toFacilitatorEvmSigner({
  address: evmAccount.address,
  getCode: args => viemClient.getCode(args),
  readContract: args =>
    viemClient.readContract({ ...args, args: args.args ?? [] } as Parameters<typeof viemClient.readContract>[0]),
  verifyTypedData: args => viemClient.verifyTypedData(args as Parameters<typeof viemClient.verifyTypedData>[0]),
  writeContract: async args => {
    const functionName = (args as { functionName?: string }).functionName;
    const write = () => writeContract(relay, args as Parameters<typeof viemClient.writeContract>[0]);
    const trace = functionName === "claimWithSignature" ? (claimTrace.getStore() ?? { claimId: null }) : undefined;
    const tx = await (trace ? claimTrace.run(trace, write) : write());
    if (trace) log({ event: "claim-broadcast", ...trace, tx });
    // Điểm crash: ngay sau khi giao dịch đã gửi (vào mempool), trước khi facilitator ghi hay trả gì.
    if (fire("after-broadcast") === "crash") {
      log({ event: "fault", point: "after-broadcast", action: "crash", tx });
      process.exit(137);
    }
    log({ event: "broadcast", tx, functionName });
    return tx;
  },
  sendTransaction: args => relay.sendTransaction(args as RelayRequest),
  waitForTransactionReceipt: async args => {
    const receipt = await viemClient.waitForTransactionReceipt(receiptTimeout ? { ...args, timeout: receiptTimeout } : args);
    const trace = claimTrace.getStore();
    if (trace) log({ event: "claim-receipt", ...trace, tx: receipt.transactionHash, block: receipt.blockNumber,
      status: receipt.status, gasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice });
    return receipt;
  },
});

const facilitator = new x402Facilitator();
facilitator.register(NETWORK, new BatchSettlementEvmScheme(evmSigner, authorizerSigner));

const app = express();
app.use(express.json({ limit: "2mb" }));

const payloadType = (p?: PaymentPayload) => (p?.payload as { type?: string } | undefined)?.type;

app.post("/verify", async (req, res) => {
  const { paymentPayload, paymentRequirements } = req.body as { paymentPayload: PaymentPayload; paymentRequirements: PaymentRequirements };
  if (!paymentPayload || !paymentRequirements) return res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
  const t0 = performance.now();
  try {
    const { value, rpc } = await withScope(() => facilitator.verify(paymentPayload, paymentRequirements));
    const response: VerifyResponse = value;
    log({ event: "verify", type: payloadType(paymentPayload), isValid: response.isValid, invalidReason: response.invalidReason,
      rpcCalls: rpc.rpcCalls, rpcMethods: rpc.rpcMethods, ms: Number((performance.now() - t0).toFixed(1)) });
    res.json(response);
  } catch (error) {
    log({ event: "verify-error", type: payloadType(paymentPayload), error: error instanceof Error ? error.message : String(error) });
    res.status(500).json({ error: error instanceof Error ? error.message : "Unknown error" });
  }
});

app.post("/settle", async (req, res) => {
  const { paymentPayload, paymentRequirements } = req.body as { paymentPayload: PaymentPayload; paymentRequirements: PaymentRequirements };
  if (!paymentPayload || !paymentRequirements) return res.status(400).json({ error: "Missing paymentPayload or paymentRequirements" });
  const ext = paymentPayload.extensions?.x402guard as { claimId?: unknown } | undefined;
  const claimId = payloadType(paymentPayload) === "claim" && typeof ext?.claimId === "string" ? ext.claimId : null;
  const t0 = performance.now();
  try {
    const settle = () => withScope(() => facilitator.settle(paymentPayload, paymentRequirements));
    const { value, rpc } = await (payloadType(paymentPayload) === "claim" ? claimTrace.run({ claimId }, settle) : settle());
    const response: SettleResponse = value;
    log({ event: "settle", type: payloadType(paymentPayload), claimId, success: response.success, errorReason: response.errorReason,
      errorMessage: response.errorMessage, transaction: response.transaction,
      rows: ((paymentPayload.payload as { claims?: unknown[] }).claims ?? []).length,
      rpcCalls: rpc.rpcCalls, rpcMethods: rpc.rpcMethods, ms: Number((performance.now() - t0).toFixed(1)) });
    res.json(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log({ event: "settle-error", type: payloadType(paymentPayload), claimId, error: message });
    // Như ví dụ: hook abort trả SettleResponse thay vì 500.
    if (message.includes("Settlement aborted:")) {
      return res.json({ success: false, errorReason: message.replace("Settlement aborted: ", ""),
        network: paymentPayload?.accepted?.network ?? "unknown" } as SettleResponse);
    }
    res.status(500).json({ error: message });
  }
});

app.get("/supported", (_req, res) => {
  try {
    res.json(facilitator.getSupported());
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Unknown error" });
  }
});

app.get("/health", (_req, res) => res.json({ ok: true, role, address: evmAccount.address, port, pid: process.pid }));

if (faultsOn) {
  app.post("/_fault", (req, res) => {
    const { point, action, times } = req.body ?? {};
    if (point === "clear") faults.length = 0;
    else faults.push({ point: String(point), action: String(action), times: Number(times ?? 1) });
    log({ event: "fault-set", faults });
    res.json({ faults });
  });
}

app.listen(port, "127.0.0.1", () => {
  log({ event: "start", role, address: evmAccount.address, authorizer: authorizerSigner?.address ?? null, receiptTimeout, faultsOn });
  console.log(`facilitator ${role} ${evmAccount.address} listening on http://127.0.0.1:${port}`);
});
