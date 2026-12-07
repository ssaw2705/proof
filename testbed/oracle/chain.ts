// Đọc trạng thái chuỗi cho oracle (docs/research/08_sdk_and_environment.md). ABI viết tay từ
// third_party/x402/contracts/evm/src/x402BatchSettlement.sol (sự kiện dòng 129–150, các hàm public), không dùng
// mã hay ABI của SDK. Chỉ đọc qua eth_getLogs, eth_call, eth_getBlockByNumber, eth_getTransactionReceipt.
import { createPublicClient, decodeFunctionData, http, parseAbi, parseAbiItem, toEventSelector, type Hex } from "viem";
import type { BalanceEvent, ChannelAtH, ClaimDelta } from "./label.js";

const CONFIG = "(address payer, address payerAuthorizer, address receiver, address receiverAuthorizer, address token, uint40 withdrawDelay, bytes32 salt)";
export const EVENTS = {
  Deposited: parseAbiItem("event Deposited(bytes32 indexed channelId, address indexed sender, uint128 amount, uint128 newBalance)"),
  Claimed: parseAbiItem("event Claimed(bytes32 indexed channelId, address indexed sender, uint128 claimAmount, uint128 newTotalClaimed)"),
  Settled: parseAbiItem("event Settled(address indexed receiver, address indexed token, address indexed sender, uint128 amount)"),
  Refunded: parseAbiItem("event Refunded(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
  WithdrawInitiated: parseAbiItem("event WithdrawInitiated(bytes32 indexed channelId, uint128 amount, uint40 finalizeAfter)"),
  WithdrawFinalized: parseAbiItem("event WithdrawFinalized(bytes32 indexed channelId, address indexed sender, uint128 amount)"),
} as const;
const CLAIMED_TOPIC = toEventSelector(EVENTS.Claimed);
const VOUCHER_CLAIM = `((${CONFIG} channel, uint128 maxClaimableAmount) voucher, bytes signature, uint128 totalClaimed)`;
export const FUNCTIONS = parseAbi([
  `function deposit(${CONFIG} config, uint128 amount, address collector, bytes collectorData)`,
  `function claim(${VOUCHER_CLAIM}[] voucherClaims)`,
  `function claimWithSignature(${VOUCHER_CLAIM}[] voucherClaims, bytes authorizerSignature)`,
  "function settle(address receiver, address token)",
  `function initiateWithdraw(${CONFIG} config, uint128 amount)`,
  `function finalizeWithdraw(${CONFIG} config)`,
  `function refund(${CONFIG} config, uint128 amount)`,
  `function refundWithSignature(${CONFIG} config, uint128 amount, uint256 nonce, bytes receiverAuthorizerSignature)`,
  "function channels(bytes32) view returns (uint128 balance, uint128 totalClaimed)",
  "function pendingWithdrawals(bytes32) view returns (uint128 amount, uint40 initiatedAt)",
]);

export type ChainEvent = { name: keyof typeof EVENTS; channelId?: Hex; args: Record<string, unknown>; block: bigint; t: number; tx: Hex; logIndex: number };
export type TxRecord = {
  hash: Hex; from: Hex | null; type: string; rows: number | null; status: "success" | "reverted"; gasUsed: bigint | null; effectiveGasPrice: bigint | null;
  block: bigint; t: number; claimedRows: number; receiptAvailable?: boolean;
};

export function chainReader(rpcUrl: string, batch: Hex) {
  // The local Anvil chain can take longer than viem's 10 s default when the oracle scans
  // a full campaign's blocks and receipts. Keep the request local, but allow that work to finish.
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 120_000 }) });
  const logChunk = 64n;
  const blockTime = new Map<bigint, number>();
  const timeOf = async (block: bigint) => {
    if (!blockTime.has(block)) blockTime.set(block, Number((await client.getBlock({ blockNumber: block })).timestamp) * 1000);
    return blockTime.get(block)!;
  };

  async function events(fromBlock: bigint, toBlock: bigint): Promise<ChainEvent[]> {
    const out: ChainEvent[] = [];
    for (const [name, event] of Object.entries(EVENTS) as [keyof typeof EVENTS, (typeof EVENTS)[keyof typeof EVENTS]][]) {
      for (let start = fromBlock; start <= toBlock; start += logChunk) {
        const end = start + logChunk - 1n < toBlock ? start + logChunk - 1n : toBlock;
        const logs = await client.getLogs({ address: batch, event, fromBlock: start, toBlock: end });
        for (const l of logs) {
          const args = l.args as Record<string, unknown>;
          out.push({ name, channelId: args.channelId as Hex | undefined, args, block: l.blockNumber!, t: await timeOf(l.blockNumber!),
            tx: l.transactionHash!, logIndex: l.logIndex! });
        }
      }
    }
    return out.sort((u, v) => (u.block === v.block ? u.logIndex - v.logIndex : u.block < v.block ? -1 : 1));
  }

  // Claim delta theo kênh: (newTotalClaimed − claimAmount, newTotalClaimed].
  const claimDeltas = (evs: ChainEvent[]): ClaimDelta[] => evs.filter(e => e.name === "Claimed").map(e => {
    const y = e.args.newTotalClaimed as bigint;
    return { channelId: e.channelId!.toLowerCase(), x: y - (e.args.claimAmount as bigint), y, t: e.t, tx: e.tx };
  });

  // Balance sau mỗi sự kiện đổi balance. Deposited mang newBalance; WithdrawFinalized và Refunded trừ amount.
  function balanceEvents(evs: ChainEvent[]): BalanceEvent[] {
    const bal = new Map<string, bigint>();
    const out: BalanceEvent[] = [];
    for (const e of evs) {
      const c = e.channelId?.toLowerCase();
      if (!c) continue;
      if (e.name === "Deposited") bal.set(c, e.args.newBalance as bigint);
      else if (e.name === "WithdrawFinalized" || e.name === "Refunded") bal.set(c, (bal.get(c) ?? 0n) - (e.args.amount as bigint));
      else continue;
      out.push({ channelId: c, t: e.t, kind: e.name, balanceAfter: bal.get(c)!, tx: e.tx });
    }
    return out;
  }

  async function stateAt(channelIds: string[], block: bigint): Promise<ChannelAtH[]> {
    return Promise.all(channelIds.map(async c => {
      try {
        const [balance, totalClaimed] = await client.readContract({ address: batch, abi: FUNCTIONS, functionName: "channels", args: [c as Hex], blockNumber: block });
        return { channelId: c, known: true, balance, totalClaimed };
      } catch {
        return { channelId: c, known: false, balance: 0n, totalClaimed: 0n };
      }
    }));
  }

  // Mọi giao dịch gửi tới hợp đồng batch trong [fromBlock, toBlock], kể cả giao dịch revert (không có sự kiện).
  async function txs(fromBlock: bigint, toBlock: bigint): Promise<TxRecord[]> {
    const out: TxRecord[] = [];
    for (let n = fromBlock; n <= toBlock; n++) {
      const block = await client.getBlock({ blockNumber: n, includeTransactions: true });
      const targetTxs = block.transactions.filter((tx): tx is Exclude<typeof tx, string> =>
        typeof tx !== "string" && tx.to?.toLowerCase() === batch.toLowerCase());
      if (!targetTxs.length) continue;
      // Fetch receipts once per active block instead of issuing one RPC request per transaction.
      const receipts = await client.getBlockReceipts({ blockNumber: n });
      const byHash = new Map(receipts.map(r => [r.transactionHash.toLowerCase(), r]));
      for (const tx of targetTxs) {
        const r = byHash.get(tx.hash.toLowerCase());
        if (!r) throw new Error(`receipt missing for ${tx.hash} in block ${n}`);
        let type = "unknown", rows: number | null = null;
        try {
          const d = decodeFunctionData({ abi: FUNCTIONS, data: tx.input });
          type = d.functionName;
          if (type === "claim" || type === "claimWithSignature") rows = (d.args![0] as unknown[]).length;
        } catch { /* calldata lạ */ }
        const claimedRows = r.logs.filter(l => l.topics[0] === CLAIMED_TOPIC).length;
        out.push({ hash: tx.hash, from: tx.from, type, rows, status: r.status, gasUsed: r.gasUsed, effectiveGasPrice: r.effectiveGasPrice,
          block: n, t: Number(block.timestamp) * 1000, claimedRows });
      }
    }
    return out;
  }

  return { client, events, claimDeltas, balanceEvents, stateAt, txs };
}
