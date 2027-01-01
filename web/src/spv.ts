// Live wallet-free reader and on-chain verifier for ZcashHeaderChain and ZecProofDesk on BSC Testnet.
import {
  createPublicClient, decodeFunctionData, encodeFunctionData, getAddress, http, parseAbi, parseEventLogs,
  type Hex, type PublicClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import { deployment, proofDeployment, type Address } from "./deployment.ts";
import { depositAddress, zatsToZec } from "./zec.ts";

export const HEADER_BYTES = 1487;
export const NO_INPUTS: Hex = "0xa04b16834dc939ccf632d15dddaa6bcaed253d12068dca169fbd28bc403cf3ba";
export const NO_PQ: Hex = "0x454212529eb8d49edf5fe3c9fcb451054459502ccf3f5b9cc94a9129ddb33740";

const SPV_ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "event BatchSettled(uint256 indexed id, uint256 endPrice, uint256 payout)",
  "event TicketClaimed(uint256 indexed id, uint256 nullifier, address to, uint256 amount)",
  "function checkpointHeight() view returns (uint32)",
  "function tipHeight() view returns (uint256)",
  "function tip() view returns (bytes32)",
  "function window() view returns (uint32)",
  "function spacing() view returns (uint32)",
  "function canonical(uint256 height) view returns (bytes32)",
  "function headers(bytes32 blockHash) view returns (uint128 chainWork, uint32 height, uint32 time, uint32 bits)",
  "function confirmations(bytes32 blockHash) view returns (uint256)",
  "function checkProofOfWork(bytes header) view returns (bool)",
  "function submit(bytes raw) returns (uint256 added)",
  "function CONFIRMATIONS() view returns (uint256)",
  "function depositHash(Order order) view returns (bytes20)",
  "function checkPayment(Order order, ZcashProof proof) view returns (bytes32 zcashTx, uint256 zats, bool shielded)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
  "function ticketUsed(uint256 id, uint256 nullifier) view returns (bool)",
]);

const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";
const urls = deployment?.rpc
  ? [deployment.rpc]
  : ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org", "https://bsc-testnet-rpc.publicnode.com"];
const nodes = urls.map((u) => createPublicClient({ chain: bscTestnet, batch: { multicall: true }, transport: http(u, { timeout: 12_000, retryCount: 1 }) }));

const headerCache = new Map<number, SpvHeaderInfo>();
let summaryCache: SpvSummary | null = null;
let claimCache: SpvClaimVerification | null = null;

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

const le32 = (hexBytes: string, byteOffset: number) => {
  const o = byteOffset * 2;
  const b0 = parseInt(hexBytes.slice(o, o + 2), 16);
  const b1 = parseInt(hexBytes.slice(o + 2, o + 4), 16);
  const b2 = parseInt(hexBytes.slice(o + 4, o + 6), 16);
  const b3 = parseInt(hexBytes.slice(o + 6, o + 8), 16);
  return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
};

export interface HeaderMeta {
  version: number;
  prevHashInternal: Hex;
  merkleRootInternal: Hex;
  time: number;
  bits: number;
  solutionBytes: number;
}

/** Parse key fields from a serialized 1487-byte Zcash block header. */
export function parseHeaderMeta(headerHex: Hex): HeaderMeta {
  const clean = headerHex.replace(/^0x/, "");
  if (clean.length !== HEADER_BYTES * 2) throw new Error(`Expected ${HEADER_BYTES}-byte header, got ${clean.length / 2}`);
  return {
    version: le32(clean, 0),
    prevHashInternal: `0x${clean.slice(8, 72)}`,
    merkleRootInternal: `0x${clean.slice(72, 136)}`,
    time: le32(clean, 100),
    bits: le32(clean, 104),
    solutionBytes: clean.length / 2 - 140,
  };
}

/** Encode permissionless calldata for `ZcashHeaderChain.submit(bytes)`. */
export function buildSubmitHeadersCalldata(rawHeadersHex: Hex): Hex {
  const clean = rawHeadersHex.replace(/^0x/, "");
  if (!clean.length || clean.length % (HEADER_BYTES * 2) !== 0) {
    throw new Error(`Headers payload must be a non-empty multiple of ${HEADER_BYTES} bytes`);
  }
  return encodeFunctionData({
    abi: SPV_ABI,
    functionName: "submit",
    args: [`0x${clean}`],
  });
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
  headerVersion: number;
  headerPrevHash: Hex;
  headerMerkleRoot: Hex;
  headerTime: number;
  headerBits: number;
  merkleDepth: number;
  txIndex: number;
  txVersionLabel: string;
  prevoutsDigest: Hex;
  matchesNoInputs: boolean;
  sequenceDigest: Hex;
  outputsBytes: number;
  saplingDigest: Hex;
  orchardDigest: Hex;
  equihashValid: boolean;
  blockConfirmations: number;
  blockHeight: number;
}

export interface SpvClaimVerification {
  batch: number;
  finishTx: Hex;
  claimTx: Hex;
  recipient: Address;
  recipientNonce: number;
  payoutUsd: string;
  nullifier: string;
  nullifierSpent: boolean;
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
export async function readSpvSummary(refresh = false): Promise<SpvSummary> {
  if (summaryCache && !refresh) return summaryCache;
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
  const meta = parseHeaderMeta(proof.blockHeader);
  const [payment, equihashValid, dHash, paymentBlock] = await Promise.all([
    ask((n) => n.readContract({ ...desk, functionName: "checkPayment", args: [order, proof] })),
    ask((n) => n.readContract({ ...chain, functionName: "checkProofOfWork", args: [proof.blockHeader] })),
    ask((n) => n.readContract({ ...desk, functionName: "depositHash", args: [order] })),
    readCanonicalHeader(pd.round.zcashBlock),
  ]);
  const [zcashTxRaw, zats, shielded] = payment;
  const restClean = proof.rest.replace(/^0x/, "");
  const txVer = parseInt(proof.txHeader.slice(2, 4), 16);
  return {
    buyTx: pd.round.buy,
    zcashTx: zcashTxRaw.slice(2),
    zats,
    zec: zatsToZec(zats),
    shielded,
    depositAddress: depositAddress(dHash),
    depositHash: dHash,
    headerBytes: (proof.blockHeader.length - 2) / 2,
    headerVersion: meta.version,
    headerPrevHash: meta.prevHashInternal,
    headerMerkleRoot: meta.merkleRootInternal,
    headerTime: meta.time,
    headerBits: meta.bits,
    merkleDepth: proof.merklePath.length,
    txIndex: Number(proof.txIndex),
    txVersionLabel: `v${txVer} (${txVer === 5 ? "ZIP-244" : txVer === 6 ? "ZIP-229" : "ZIP-248"})`,
    prevoutsDigest: proof.prevoutsDigest,
    matchesNoInputs: proof.prevoutsDigest.toLowerCase() === NO_INPUTS.toLowerCase(),
    sequenceDigest: proof.sequenceDigest,
    outputsBytes: (proof.outputs.length - 2) / 2,
    saplingDigest: (`0x${restClean.slice(0, 64)}`) as Hex,
    orchardDigest: (`0x${restClean.slice(64, 128)}`) as Hex,
    equihashValid,
    blockConfirmations: paymentBlock.confirmations,
    blockHeight: pd.round.zcashBlock,
  };
}

/** Verify Step 3 of the Judge Tour: live settlement + Semaphore ZK claim to a fresh address on BSC Testnet. */
export async function verifyJudgeClaimOnChain(): Promise<SpvClaimVerification> {
  if (claimCache) return claimCache;
  const pd = proofDeployment;
  if (!pd) throw new Error("ZecProofDesk deployment missing");
  const poolAddr = getAddress(pd.contracts.PayungPool.address);
  const [finishReceipt, claimReceipt] = await Promise.all([
    ask((n) => n.getTransactionReceipt({ hash: pd.round.finish })),
    ask((n) => n.getTransactionReceipt({ hash: pd.round.claim })),
  ]);
  const [settled] = parseEventLogs({
    abi: SPV_ABI,
    eventName: "BatchSettled",
    logs: finishReceipt.logs.filter((l) => getAddress(l.address) === poolAddr),
  });
  const [claimed] = parseEventLogs({
    abi: SPV_ABI,
    eventName: "TicketClaimed",
    logs: claimReceipt.logs.filter((l) => getAddress(l.address) === poolAddr),
  });
  if (!settled || !claimed) throw new Error("SPV settlement or claim event missing");
  const [recipientNonce, nullifierSpent] = await Promise.all([
    ask((n) => n.getTransactionCount({ address: claimed.args.to })),
    ask((n) => n.readContract({
      address: poolAddr,
      abi: SPV_ABI,
      functionName: "ticketUsed",
      args: [claimed.args.id, claimed.args.nullifier],
    })),
  ]);
  claimCache = {
    batch: Number(claimed.args.id),
    finishTx: pd.round.finish,
    claimTx: pd.round.claim,
    recipient: claimed.args.to,
    recipientNonce,
    payoutUsd: (Number(claimed.args.amount) / 1e18).toFixed(2),
    nullifier: claimed.args.nullifier.toString(),
    nullifierSpent,
  };
  return claimCache;
}
