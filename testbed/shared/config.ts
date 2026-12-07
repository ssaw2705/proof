// Cấu hình chung của testbed. Lấy lại từ 5d156ee3:testbed/shared/config.ts; bỏ FORK_URL (testbed mức A
// không gọi RPC công khai), thêm RA của server (#6), authorizer của facilitator (#7), địa chỉ hợp đồng
// chuẩn và cổng theo docs/research/08_sdk_and_environment.md
// Mọi khóa dưới đây là khóa mặc định công khai của Anvil, chỉ dùng trên chain cục bộ, không bao giờ dùng trên mạng thật.
import { privateKeyToAccount } from "viem/accounts";
import { defineChain, encodePacked, keccak256, type Hex } from "viem";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";

// Gốc repository. LOG_DIR tương đối được tính từ gốc (npm --prefix testbed đổi cwd sang testbed/).
export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const LOG_DIR = resolve(
  isAbsolute(process.env.LOG_DIR ?? "") ? process.env.LOG_DIR! : resolve(REPO_ROOT, process.env.LOG_DIR ?? "results/manual"),
);

// Base Sepolia, giữ nguyên chainId để network "eip155:84532" khớp với SDK và script deploy đi đường CREATE2.
export const CHAIN_ID = 84532;
export const NETWORK = `eip155:${CHAIN_ID}` as const;
export const chain = defineChain({
  id: CHAIN_ID,
  name: "base-sepolia-local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  // blockTime giống Base (2s) như chain baseSepolia của viem trong ví dụ chính thức → viem polling ~1s.
  blockTime: 2_000,
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

// USDC (FiatTokenV2_2) trên Base Sepolia; EIP-712 domain: name "USDC", version "2".
export const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const;
export const USDC_DOMAIN = { name: "USDC", version: "2" } as const;
// FiatTokenV2_2 lưu balance và cờ blacklist chung trong mapping ở slot 9.
export const USDC_BALANCE_SLOT = 9n;

// Địa chỉ chuẩn mà SDK hard-code (DeployBatchSettlement.s.sol tại x402 e95b0666).
export const CONTRACTS = {
  batchSettlement: "0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003",
  erc3009DepositCollector: "0x4020806089470a89826cB9fB1f4059150b550004",
  permit2DepositCollector: "0x4020425FAf3B746C082C2f942b4E5159887B0005",
  create2Deployer: "0x4e59b44847b379578588920cA78FbF26c0B4956C",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
} as const;
export const MIN_WITHDRAW_DELAY = 900;

export const KEYS = {
  facilitator: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",          // #0
  payer: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",                // #1
  merchant: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",             // #2
  payer2: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",               // #3
  facilitator2: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",         // #4
  walletOwner: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",          // #5
  receiverAuthorizer: "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",   // #6
  facilitatorAuthorizer: "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356", // #7
} as const;

export const accounts = {
  facilitator: privateKeyToAccount(KEYS.facilitator),
  payer: privateKeyToAccount(KEYS.payer),
  merchant: privateKeyToAccount(KEYS.merchant),
  payer2: privateKeyToAccount(KEYS.payer2),
  facilitator2: privateKeyToAccount(KEYS.facilitator2),
  walletOwner: privateKeyToAccount(KEYS.walletOwner),
  receiverAuthorizer: privateKeyToAccount(KEYS.receiverAuthorizer),
  facilitatorAuthorizer: privateKeyToAccount(KEYS.facilitatorAuthorizer),
};
export const DEPLOYER_KEY = KEYS.facilitator;

// Khóa sinh từ seed cho kênh trung thực hàng loạt và kênh đối thủ (08_sdk_and_environment.md): keccak256(seed ‖ i),
// seed là chuỗi UTF-8, i là uint256. Chỉ dùng trên chain cục bộ.
export const seededKey = (seed: string, i: number): Hex => keccak256(encodePacked(["string", "uint256"], [seed, BigInt(i)]));

export const PORTS = {
  anvil: 8545,
  merchantFacilitatorProxy: 4300,
  facilitator: Number(process.env.PORT_FAC ?? 4301),
  facilitator2: 4302,
  merchant: Number(process.env.PORT_MERCHANT ?? 4310),
  clientMerchantProxy: 4311,
  redis: 6379,
};
