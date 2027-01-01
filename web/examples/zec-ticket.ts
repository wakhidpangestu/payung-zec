// Reusable SPV Bridge SDK example for any BNB Chain dApp:
// Derive a deterministic Zcash P2SH deposit address, verify Equihash(200,9) headers,
// and call ZecProofDesk.checkPayment() / encode buyWithZecProof() trustlessly without a watcher server.
// Run: `cd web && npm run example` (zero private keys, zero watcher server).
import { Identity } from "@semaphore-protocol/identity";
import {
  createPublicClient, decodeFunctionData, encodeFunctionData, fallback, http, parseAbi,
  type Address, type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import proofDeployment from "../src/proof-deployment.json" with { type: "json" };
import { depositAddress, zatsToZec, zcashPaymentUri } from "../src/zec.ts";

const RPC_URLS = [
  "https://bsc-testnet-rpc.publicnode.com",
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  "https://bsc-testnet.drpc.org",
];
const client = createPublicClient({
  chain: bscTestnet,
  transport: fallback(RPC_URLS.map((u) => http(u, { timeout: 12_000, retryCount: 1 }))),
});

const HEADER_CHAIN = proofDeployment.contracts.ZcashHeaderChain.address as Address;
const PROOF_DESK = proofDeployment.contracts.ZecProofDesk.address as Address;
const PROOF_POOL = proofDeployment.contracts.PayungPool.address as Address;

const SPV_ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "function orderSalt(Order order) view returns (bytes32)",
  "function depositHash(Order order) view returns (bytes20)",
  "function zecPrice(uint256 tickets) view returns (uint64)",
  "function tipHeight() view returns (uint256)",
  "function checkpointHeight() view returns (uint32)",
  "function checkProofOfWork(bytes header) view returns (bool)",
  "function submit(bytes raw) returns (uint256 added)",
  "function checkPayment(Order order, ZcashProof proof) view returns (bytes32 zcashTx, uint256 zats, bool shielded)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
]);

export function buildOrder(commitments: bigint[]) {
  return {
    commitments,
    maxPremium: 2_190_000_000_000_000_000n,
    expiresAt: 4_102_444_800n,
    refundKey: "0x000000000000000000000000000000000000dEaD" as Address,
  };
}

/**
 * Step 1: Any BNB dApp can derive a deterministic Zcash P2SH deposit address for an order
 * directly from ZecProofDesk on-chain, with zero server dependency.
 */
async function createTrustlessZecOrder() {
  const identity = new Identity();
  const order = buildOrder([identity.commitment]);
  const [salt, dHash, zats, checkpoint, tip] = await Promise.all([
    client.readContract({ address: PROOF_POOL, abi: SPV_ABI, functionName: "orderSalt", args: [order] }),
    client.readContract({ address: PROOF_DESK, abi: SPV_ABI, functionName: "depositHash", args: [order] }),
    client.readContract({ address: PROOF_DESK, abi: SPV_ABI, functionName: "zecPrice", args: [1n] }),
    client.readContract({ address: HEADER_CHAIN, abi: SPV_ABI, functionName: "checkpointHeight" }),
    client.readContract({ address: HEADER_CHAIN, abi: SPV_ABI, functionName: "tipHeight" }),
  ]);
  const addr = depositAddress(dHash);
  const amount = zatsToZec(zats);
  const uri = zcashPaymentUri(addr, amount, { label: "Payung SPV", message: `Order ${salt.slice(0, 10)}` });
  return { identity, order, salt, addr, amount, uri, checkpoint: Number(checkpoint), tip: Number(tip) };
}

/**
 * Step 2: Once the Zcash transaction has 6 confirmations and headers are submitted to ZcashHeaderChain,
 * any dApp or relayer can call `ZecProofDesk.checkPayment(order, proof)` and encode `buyWithZecProof(order, proof)`
 * without any watcher server signature.
 */
async function verifyAndEncodeProofCall(buyTxHash: Hex) {
  const tx = await client.getTransaction({ hash: buyTxHash });
  const decoded = decodeFunctionData({ abi: SPV_ABI, data: tx.input });
  if (decoded.functionName !== "buyWithZecProof") throw new Error(`Expected buyWithZecProof, got ${decoded.functionName}`);
  const [order, proof] = decoded.args;

  const [powValid, payment] = await Promise.all([
    client.readContract({ address: HEADER_CHAIN, abi: SPV_ABI, functionName: "checkProofOfWork", args: [proof.blockHeader] }),
    client.readContract({ address: PROOF_DESK, abi: SPV_ABI, functionName: "checkPayment", args: [order, proof] }),
  ]);

  const calldata = encodeFunctionData({
    abi: SPV_ABI,
    functionName: "buyWithZecProof",
    args: [order, proof],
  });

  const [zcashTx, zats, shielded] = payment;
  return { powValid, zcashTx, zats, shielded, calldata, orderDeposit: depositAddress(await client.readContract({ address: PROOF_DESK, abi: SPV_ABI, functionName: "depositHash", args: [order] })) };
}

const created = await createTrustlessZecOrder();
console.log("1. New trustless SPV order (no watcher server):");
console.log("   ZecProofDesk:         ", PROOF_DESK);
console.log("   ZcashHeaderChain tip: ", `${created.tip} (checkpoint ${created.checkpoint})`);
console.log("   Order salt:           ", created.salt);
console.log("   Deposit address (t2): ", created.addr);
console.log("   Send exactly:         ", `${created.amount} TAZ`);
console.log("   ZIP-321 URI:          ", created.uri);

const verified = await verifyAndEncodeProofCall(proofDeployment.round.buy as Hex);
console.log("\n2. Live ZecProofDesk.checkPayment() + Equihash(200,9) verification (BSC Testnet eth_call):");
console.log("   Equihash PoW valid:   ", verified.powValid);
console.log("   fromShieldedPool:     ", verified.shielded);
console.log("   Verified Zcash tx:    ", verified.zcashTx);
console.log("   Verified amount:      ", `${zatsToZec(verified.zats)} TAZ -> ${verified.orderDeposit}`);
console.log("   buyWithZecProof data: ", `${verified.calldata.slice(0, 42)}... (${(verified.calldata.length - 2) / 2} bytes)`);
