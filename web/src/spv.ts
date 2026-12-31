// Live wallet-free reader and on-chain verifier for ZcashHeaderChain and ZecProofDesk on BSC Testnet.
import {
  createPublicClient, decodeFunctionData, http, parseAbi,
  type Hex, type PublicClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import { deployment, proofDeployment, type Address } from "./deployment.ts";
import { depositAddress, zatsToZec } from "./zec.ts";

const SPV_ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "function checkpointHeight() view returns (uint32)",
  "function tipHeight() view returns (uint256)",
  "function tip() view returns (bytes32)",
  "function window() view returns (uint32)",
  "function spacing() view returns (uint32)",
  "function canonical(uint256 height) view returns (bytes32)",
  "function headers(bytes32 blockHash) view returns (uint128 chainWork, uint32 height, uint32 time, uint32 bits)",
  "function confirmations(bytes32 blockHash) view returns (uint256)",
  "function checkProofOfWork(bytes header) view returns (bool)",
  "function CONFIRMATIONS() view returns (uint256)",
  "function depositHash(Order order) view returns (bytes20)",
  "function checkPayment(Order order, ZcashProof proof) view returns (bytes32 zcashTx, uint256 zats, bool shielded)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
]);

const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const urls = deployment?.rpc
  ? [deployment.rpc]
  : ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org", "https://bsc-testnet-rpc.publicnode.com"];
const nodes = urls.map((u) => createPublicClient({ chain: bscTestnet, batch: { multicall: true }, transport: http(u, { timeout: 12_000, retryCount: 1 }) }));

const headerCache = new Map<number, SpvHeaderInfo>();
let summaryCache: SpvSummary | null = null;

async function ask<T>(run: (node: PublicClient) => Promise<T>): Promise<T> {
  let last: unknown;
  for (const node of nodes) {
    try {
      return await run(node as PublicClient);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Reverse a 32-byte hex hash from Zcash internal byte order to block-explorer byte order. */
export function reverseHash32(hash: Hex): string {
  const clean = hash.replace(/^0x/, "");
  if (clean.length !== 64) return clean;
  let out = "";
  for (let i = 62; i >= 0; i -= 2) out += clean.slice(i, i + 2);
  return out;
}

export interface SpvHeaderInfo {
  height: number;
  known: boolean;
  internalHash: Hex;
  explorerHash: string;
  chainWork: bigint;
  time: number;
  bits: number;
  confirmations: number;
}

export interface SpvSummary {
  headerChain: Address;
  proofDesk: Address;
  proofPool: Address;
  checkpointHeight: number;
  tipHeight: number;
  verifiedHeaders: number;
  requiredConfirmations: number;
  window: number;
  spacing: number;
  tip: SpvHeaderInfo;
  paymentBlock: SpvHeaderInfo;
}

export interface SpvLiveVerification {
  buyTx: Hex;
  zcashTx: string;
  zats: bigint;
  zec: string;
  shielded: boolean;
  depositAddress: string;
  depositHash: Hex;
  headerBytes: number;
  merkleDepth: number;
  txIndex: number;
  equihashValid: boolean;
  blockConfirmations: number;
  blockHeight: number;
}

/** Read one canonical block header from ZcashHeaderChain on BSC Testnet. */
export async function readCanonicalHeader(height: number): Promise<SpvHeaderInfo> {
  const cached = headerCache.get(height);
  if (cached) return cached;
  const pd = proofDeployment;
  if (!pd) throw new Error("ZecProofDesk deployment missing");
  const chain = { address: pd.contracts.ZcashHeaderChain.address, abi: SPV_ABI } as const;
  const internalHash = await ask((n) => n.readContract({ ...chain, functionName: "canonical", args: [BigInt(height)] }));
  if (internalHash === ZERO_HASH) {
    return { height, known: false, internalHash, explorerHash: "", chainWork: 0n, time: 0, bits: 0, confirmations: 0 };
  }
  const [header, confs] = await Promise.all([
    ask((n) => n.readContract({ ...chain, functionName: "headers", args: [internalHash] })),
    ask((n) => n.readContract({ ...chain, functionName: "confirmations", args: [internalHash] })),
  ]);
  const [chainWork, storedHeight, time, bits] = header;
  const info: SpvHeaderInfo = {
    height: Number(storedHeight),
    known: true,
    internalHash,
    explorerHash: reverseHash32(internalHash),
    chainWork,
    time: Number(time),
    bits: Number(bits),
    confirmations: Number(confs),
  };
  headerCache.set(height, info);
  return info;
}

/** Read live ZcashHeaderChain & ZecProofDesk state directly from BSC Testnet RPC. */
export async function readSpvSummary(): Promise<SpvSummary> {
  if (summaryCache) return summaryCache;
  const pd = proofDeployment;
  if (!pd) throw new Error("ZecProofDesk deployment missing");
  const chain = { address: pd.contracts.ZcashHeaderChain.address, abi: SPV_ABI } as const;
  const desk = { address: pd.contracts.ZecProofDesk.address, abi: SPV_ABI } as const;
  const [checkpointHeight, tipHeight, requiredConfirmations, windowSize, spacing] = await Promise.all([
    ask((n) => n.readContract({ ...chain, functionName: "checkpointHeight" })),
    ask((n) => n.readContract({ ...chain, functionName: "tipHeight" })),
    ask((n) => n.readContract({ ...desk, functionName: "CONFIRMATIONS" })),
    ask((n) => n.readContract({ ...chain, functionName: "window" })),
    ask((n) => n.readContract({ ...chain, functionName: "spacing" })),
  ]);
  const tipNum = Number(tipHeight);
  const cpNum = Number(checkpointHeight);
  const [tip, paymentBlock] = await Promise.all([
    readCanonicalHeader(tipNum),
    readCanonicalHeader(pd.round.zcashBlock),
  ]);
  summaryCache = {
    headerChain: pd.contracts.ZcashHeaderChain.address,
    proofDesk: pd.contracts.ZecProofDesk.address,
    proofPool: pd.contracts.PayungPool.address,
    checkpointHeight: cpNum,
    tipHeight: tipNum,
    verifiedHeaders: Math.max(0, tipNum - cpNum),
    requiredConfirmations: Number(requiredConfirmations),
    window: Number(windowSize),
    spacing: Number(spacing),
    tip,
    paymentBlock,
  };
  return summaryCache;
}

/**
 * Decode the real on-chain `buyWithZecProof` transaction from BSC Testnet and re-verify both
 * `ZcashHeaderChain.checkProofOfWork(blockHeader)` (Equihash(200,9) via EIP-152 BLAKE2F) and
 * `ZecProofDesk.checkPayment(order, proof)` (6 confs + Merkle root + P2SH depositHash + shielded pool)
 * live inside the BSC Testnet EVM via read-only eth_call.
 */
export async function verifyLiveSpvProof(): Promise<SpvLiveVerification> {
  const pd = proofDeployment;
  if (!pd) throw new Error("ZecProofDesk deployment missing");
  const chain = { address: pd.contracts.ZcashHeaderChain.address, abi: SPV_ABI } as const;
  const desk = { address: pd.contracts.ZecProofDesk.address, abi: SPV_ABI } as const;
  const tx = await ask((n) => n.getTransaction({ hash: pd.round.buy }));
  const decoded = decodeFunctionData({ abi: SPV_ABI, data: tx.input });
  if (decoded.functionName !== "buyWithZecProof") throw new Error("Unexpected transaction calldata");
  const [order, proof] = decoded.args;
  const [payment, equihashValid, dHash, paymentBlock] = await Promise.all([
    ask((n) => n.readContract({ ...desk, functionName: "checkPayment", args: [order, proof] })),
    ask((n) => n.readContract({ ...chain, functionName: "checkProofOfWork", args: [proof.blockHeader] })),
    ask((n) => n.readContract({ ...desk, functionName: "depositHash", args: [order] })),
    readCanonicalHeader(pd.round.zcashBlock),
  ]);
  const [zcashTxRaw, zats, shielded] = payment;
  return {
    buyTx: pd.round.buy,
    zcashTx: zcashTxRaw.slice(2),
    zats,
    zec: zatsToZec(zats),
    shielded,
    depositAddress: depositAddress(dHash),
    depositHash: dHash,
    headerBytes: (proof.blockHeader.length - 2) / 2,
    merkleDepth: proof.merklePath.length,
    txIndex: Number(proof.txIndex),
    equihashValid,
    blockConfirmations: paymentBlock.confirmations,
    blockHeight: pd.round.zcashBlock,
  };
}
