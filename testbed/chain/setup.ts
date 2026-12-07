// Khởi tạo chain cục bộ sau khi Anvil đã chạy từ fixture (docs/research/08_sdk_and_environment.md,
// đúng thứ tự 2.1.3 → 2.1.7), rồi in JSON trạng thái để harness chép vào env.json:
//  - ensureCode: CREATE2 deployer, Permit2 giả, Multicall3 từ testbed/fixtures/multicall3.runtime.hex
//  - clearDelegations: xóa mã ủy quyền EIP-7702 mà fixture mang theo trên các tài khoản Anvil #0–#9
//  - fundAccounts: ETH cho các vai trò gửi giao dịch, USDC cho payer (ghi thẳng slot của FiatTokenV2_2)
//  - syncChainTime: kéo timestamp của chuỗi lên giờ máy
//  - deployContracts: script deploy của repo x402 qua CREATE2; dự phòng: CREATE thường rồi chép runtime
//  - assertCanonical: ba địa chỉ chuẩn có mã, MIN_WITHDRAW_DELAY = 900, collector trỏ đúng hợp đồng batch
// setUsdcBalance và syncChainTime lấy lại từ 5d156ee3:testbed/chain/setup.ts; bỏ ensureMulticall3 cũ (đọc RPC công khai).
import { createTestClient, http, publicActions, encodeAbiParameters, keccak256, parseEther, pad, toHex, parseAbi, type Hex } from "viem";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { accounts, chain, CONTRACTS, DEPLOYER_KEY, MIN_WITHDRAW_DELAY, RPC_URL, seededKey, USDC, USDC_BALANCE_SLOT } from "../shared/config.js";

const client = createTestClient({ chain, mode: "anvil", transport: http(RPC_URL) }).extend(publicActions);
const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function name() view returns (string)",
  "function version() view returns (string)",
]);

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CONTRACTS_DIR = fileURLToPath(new URL("../../third_party/x402/contracts/evm/", import.meta.url));
const MULTICALL3_HEX = fileURLToPath(new URL("../fixtures/multicall3.runtime.hex", import.meta.url));
const FORGE = process.env.FORGE ?? "forge";

// Runtime của deployer Arachnid: hằng CREATE2_DEPLOYER_CODE trong third_party/x402/contracts/evm/test/Deploy.t.sol.
const CREATE2_DEPLOYER_CODE: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
// Permit2 giả: script deploy chỉ đòi "có mã" ở địa chỉ Permit2 (cùng mẹo Deploy.t.sol dòng 30).
const PERMIT2_STUB: Hex = "0x60006000fd";

// Tài khoản Anvil #0–#9 (mnemonic mặc định). Fixture gán mã ủy quyền EIP-7702 cho cả mười tài khoản.
const ANVIL_ACCOUNTS = [
  "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
  "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
  "0x976EA74026E726554dB657fA54763abd0C3a0aa9", "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
  "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f", "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720",
] as const;

const hasCode = async (address: Hex) => {
  const code = await client.getCode({ address });
  return !!code && code !== "0x";
};

export async function setUsdcBalance(addr: Hex, amount: bigint) {
  const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [addr, USDC_BALANCE_SLOT]));
  // Bit cao nhất của slot là cờ blacklist; giữ bằng 0.
  await client.setStorageAt({ address: USDC, index: slot, value: pad(toHex(amount), { size: 32 }) });
}

// Anvil nạp fixture giữ timestamp của khối cuối, chậm hơn giờ thực. Đặt timestamp khối kế tiếp bằng giờ máy
// rồi mine một khối để mọi kiểm tra validAfter/validBefore on-chain khớp với đồng hồ mà client/facilitator dùng.
export async function syncChainTime() {
  await client.setNextBlockTimestamp({ timestamp: BigInt(Math.floor(Date.now() / 1000)) });
  await client.mine({ blocks: 1 });
}

export async function ensureCode() {
  const done: Record<string, string> = {};
  const deployer = await client.getCode({ address: CONTRACTS.create2Deployer });
  if (!deployer || deployer === "0x") {
    await client.setCode({ address: CONTRACTS.create2Deployer, bytecode: CREATE2_DEPLOYER_CODE });
    done.create2Deployer = "set";
  } else if (deployer.toLowerCase() !== CREATE2_DEPLOYER_CODE.toLowerCase()) {
    throw new Error(`mã ở ${CONTRACTS.create2Deployer} khác hằng CREATE2_DEPLOYER_CODE`);
  } else done.create2Deployer = "present";
  if (!(await hasCode(CONTRACTS.permit2))) {
    await client.setCode({ address: CONTRACTS.permit2, bytecode: PERMIT2_STUB });
    done.permit2 = "stub";
  } else done.permit2 = "present";
  const mc3 = readFileSync(MULTICALL3_HEX, "utf8").trim() as Hex;
  if (!(await hasCode(CONTRACTS.multicall3))) {
    await client.setCode({ address: CONTRACTS.multicall3, bytecode: mc3 });
    done.multicall3 = "set";
  } else done.multicall3 = "present";
  done.multicall3Sha256 = createHash("sha256").update(readFileSync(MULTICALL3_HEX)).digest("hex");
  return done;
}

export async function clearDelegations() {
  for (const address of ANVIL_ACCOUNTS) await client.setCode({ address, bytecode: "0x" });
  const left = [];
  for (const address of ANVIL_ACCOUNTS) if (await hasCode(address)) left.push(address);
  if (left.length) throw new Error(`Anvil không xóa được mã của: ${left.join(", ")}`);
  return ANVIL_ACCOUNTS.length;
}

export async function fundAccounts() {
  for (const who of ["facilitator", "facilitator2", "payer", "payer2", "walletOwner"] as const) {
    await client.setBalance({ address: accounts[who].address, value: parseEther("1000") });
  }
  const usdcEach = BigInt(process.env.USDC_EACH ?? 1_000_000_000n); // 1000 USDC (6 decimals)
  for (const who of ["payer", "payer2"] as const) await setUsdcBalance(accounts[who].address, usdcEach);
  // Đặt balance merchant về 0 để kiểm tra dòng tiền dễ hơn (như bản cũ).
  await setUsdcBalance(accounts.merchant.address, 0n);
}

// Tài khoản sinh từ seed (kênh trung thực hàng loạt, kênh đối thủ): 10 ETH và usdcEach USDC mỗi tài khoản.
export async function fundSeeded(seed: string, count: number, usdcEach = 1_000_000_000n) {
  const addresses: Hex[] = [];
  for (let i = 0; i < count; i++) {
    const { address } = privateKeyToAccount(seededKey(seed, i));
    await client.setBalance({ address, value: parseEther("10") });
    await setUsdcBalance(address, usdcEach);
    addresses.push(address);
  }
  return addresses;
}

const batchAbi = parseAbi(["function MIN_WITHDRAW_DELAY() view returns (uint40)"]);
const collectorAbi = parseAbi(["function x402BatchSettlement() view returns (address)"]);

export async function deployContracts(): Promise<{ deployMethod: string; initCodeHash?: string }> {
  if (await hasCode(CONTRACTS.batchSettlement)) return { deployMethod: "present" };
  // forge script --broadcast chờ biên nhận, nên chuỗi phải đang tạo khối (2.1.3).
  await client.setIntervalMining({ interval: 2 });
  try {
    execFileSync(FORGE, ["script", "script/DeployBatchSettlement.s.sol", "--rpc-url", RPC_URL, "--broadcast",
      "--private-key", DEPLOYER_KEY], { cwd: CONTRACTS_DIR, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
    return { deployMethod: "create2" };
  } catch (e) {
    console.error("[setup] forge script thất bại, dùng phương án dự phòng (2.1.7):", (e as Error).message.split("\n")[0]);
  }
  // Dự phòng: CREATE thường rồi chép runtime sang địa chỉ chuẩn. Collector giữ địa chỉ batch trong biến immutable,
  // nên constructor nhận địa chỉ chuẩn; EIP712 của OZ 5.5.0 tính lại domain khi address(this) khác địa chỉ đã cache.
  const create = (target: string, args: string[] = []) => {
    const out = execFileSync(FORGE, ["create", target, ...args, "--rpc-url", RPC_URL, "--private-key", DEPLOYER_KEY, "--broadcast"],
      { cwd: CONTRACTS_DIR, encoding: "utf8" });
    const m = out.match(/Deployed to: (0x[0-9a-fA-F]{40})/);
    if (!m) throw new Error(`forge create ${target}: không thấy địa chỉ`);
    return m[1] as Hex;
  };
  const tmpBatch = create("src/x402BatchSettlement.sol:x402BatchSettlement");
  const tmpCollector = create("src/periphery/ERC3009DepositCollector.sol:ERC3009DepositCollector",
    ["--constructor-args", CONTRACTS.batchSettlement]);
  await client.setCode({ address: CONTRACTS.batchSettlement, bytecode: (await client.getCode({ address: tmpBatch }))! });
  await client.setCode({ address: CONTRACTS.erc3009DepositCollector, bytecode: (await client.getCode({ address: tmpCollector }))! });
  return { deployMethod: "setcode-fallback" };
}

export async function assertCanonical() {
  for (const address of [CONTRACTS.batchSettlement, CONTRACTS.erc3009DepositCollector]) {
    if (!(await hasCode(address))) throw new Error(`không có mã ở địa chỉ chuẩn ${address}`);
  }
  const delay = await client.readContract({ address: CONTRACTS.batchSettlement, abi: batchAbi, functionName: "MIN_WITHDRAW_DELAY" });
  if (Number(delay) !== MIN_WITHDRAW_DELAY) throw new Error(`MIN_WITHDRAW_DELAY = ${delay}, mong ${MIN_WITHDRAW_DELAY}`);
  const target = await client.readContract({ address: CONTRACTS.erc3009DepositCollector, abi: collectorAbi, functionName: "x402BatchSettlement" });
  if (target.toLowerCase() !== CONTRACTS.batchSettlement.toLowerCase()) throw new Error(`collector trỏ ${target}`);
  return { minWithdrawDelay: Number(delay), permit2CollectorHasCode: await hasCode(CONTRACTS.permit2DepositCollector) };
}

async function main() {
  const code = await ensureCode();
  const cleared = await clearDelegations();
  await fundAccounts();
  // SEEDED="<seed>:<số tài khoản>[,<seed>:<số tài khoản>]", ví dụ "honest:40,adv:8".
  const seeded: Record<string, Hex[]> = {};
  for (const part of (process.env.SEEDED ?? "").split(",").filter(Boolean)) {
    const [seed, count] = part.split(":");
    seeded[seed] = await fundSeeded(seed, Number(count));
  }
  await syncChainTime();
  const deploy = await deployContracts();
  await client.setIntervalMining({ interval: Number(process.env.BLOCK_INTERVAL_S ?? 2) });
  const canonical = await assertCanonical();

  const [name, version, block, nodeInfo] = await Promise.all([
    client.readContract({ address: USDC, abi: erc20, functionName: "name" }),
    client.readContract({ address: USDC, abi: erc20, functionName: "version" }),
    client.getBlockNumber(),
    client.request({ method: "anvil_nodeInfo" as never }) as Promise<{ hardFork?: string }>,
  ]);
  const latest = await client.getBlock();
  const wallClock = Math.floor(Date.now() / 1000);
  const state: Record<string, unknown> = {
    chainId: await client.getChainId(), hardFork: nodeInfo?.hardFork, block, blockTimestamp: latest.timestamp, wallClock,
    clockSkewSeconds: wallClock - Number(latest.timestamp), code, delegationsCleared: cleared, ...deploy, ...canonical,
    usdc: { address: USDC, name, version }, root: ROOT, seeded,
  };
  for (const [k, a] of Object.entries(accounts)) {
    state[k] = {
      address: a.address,
      usdc: await client.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [a.address] }),
      eth: await client.getBalance({ address: a.address }),
    };
  }
  if (name !== "USDC" || version !== "2") throw new Error(`USDC name/version = ${name}/${version}`);
  if (Math.abs(Number(state.clockSkewSeconds)) > 3) throw new Error(`lệch giờ ${state.clockSkewSeconds} s > 3 s`);
  console.log(JSON.stringify(state, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

const entry = process.argv[1] ?? "";
if (import.meta.url === `file:///${entry.replace(/\\/g, "/")}` || entry.endsWith("setup.ts")) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
