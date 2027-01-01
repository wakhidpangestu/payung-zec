// Permissionless Zcash header sync helper and serverless endpoint for ZcashHeaderChain on BSC Testnet.
// Self-contained (no relative .ts imports) so Vercel Node ESM bundling matches api/relay.ts cleanly.
// GET  /api/spv-sync -> reads ZcashHeaderChain tip vs live Zcash Testnet tip and returns sync status + next batch range.
// POST /api/spv-sync -> fetches 1487-byte Zcash headers, validates prevHash links, encodes ZcashHeaderChain.submit(bytes),
//                       and optionally broadcasts if broadcast=true and PAYUNG_SERVER_KEY is configured.
import { sha256 } from "@noble/hashes/sha2";
import {
  createPublicClient, createWalletClient, encodeFunctionData, fallback, http, parseAbi,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import proofData from "../src/proof-deployment.json" with { type: "json" };

export const HEADER_BYTES = 1487;
const MAX_BATCH = 20;

const HEADER_CHAIN_ABI = parseAbi([
  "function checkpointHeight() view returns (uint32)",
  "function tipHeight() view returns (uint256)",
  "function canonical(uint256 height) view returns (bytes32)",
  "function submit(bytes raw) returns (uint256 added)",
]);

const DEFAULT_BSC_URLS = [
  "https://bsc-testnet-rpc.publicnode.com",
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  "https://bsc-testnet.drpc.org",
];
const customBscRpc = (process.env.PAYUNG_RPC ?? "").trim();
const BSC_URLS = customBscRpc ? [customBscRpc, ...DEFAULT_BSC_URLS] : DEFAULT_BSC_URLS;
const ZCASH_RPC = (process.env.PAYUNG_ZCASH_RPC ?? "").trim() || "https://zcash-testnet.gateway.tatum.io";
const ZCASH_LIGHT = ((process.env.PAYUNG_ZCASH ?? "").trim() || "https://zcash-testnet.chainsafe.dev").replace(/\/$/, "");

function bscClient() {
  return createPublicClient({
    chain: bscTestnet,
    transport: fallback(BSC_URLS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))),
  });
}

export interface HeaderSyncPlan {
  fromHeight: number;
  toHeight: number;
  count: number;
  blocksBehind: number;
}

export interface HeaderMeta {
  version: number;
  prevHashInternal: Hex;
  merkleRootInternal: Hex;
  time: number;
  bits: number;
  solutionBytes: number;
}

const le32 = (hexBytes: string, byteOffset: number) => {
  const o = byteOffset * 2;
  const b0 = parseInt(hexBytes.slice(o, o + 2), 16);
  const b1 = parseInt(hexBytes.slice(o + 2, o + 4), 16);
  const b2 = parseInt(hexBytes.slice(o + 4, o + 6), 16);
  const b3 = parseInt(hexBytes.slice(o + 6, o + 8), 16);
  return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
};

/** Reverse a 32-byte hex hash from Zcash internal byte order to block-explorer byte order. */
export function reverseHash32(hash: Hex): string {
  const clean = hash.replace(/^0x/, "");
  if (clean.length !== 64) return clean;
  let out = "";
  for (let i = 62; i >= 0; i -= 2) out += clean.slice(i, i + 2);
  return out;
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
    abi: HEADER_CHAIN_ABI,
    functionName: "submit",
    args: [`0x${clean}`],
  });
}

/** Compute the next consecutive header batch range to sync into ZcashHeaderChain. */
export function buildHeaderSyncPlan(onChainTip: number, networkTip: number, requestedFrom?: number, maxBlocks = MAX_BATCH): HeaderSyncPlan {
  const capped = Math.max(1, Math.min(MAX_BATCH, Math.trunc(maxBlocks || MAX_BATCH)));
  const fromHeight = requestedFrom && requestedFrom > 0 ? Math.trunc(requestedFrom) : onChainTip + 1;
  const blocksBehind = Math.max(0, networkTip - onChainTip);
  const toHeight = Math.min(networkTip, fromHeight + capped - 1);
  const count = toHeight >= fromHeight ? toHeight - fromHeight + 1 : 0;
  return { fromHeight, toHeight, count, blocksBehind };
}

function headerDoubleSha256(cleanHex: string): string {
  const bytes = Uint8Array.from(cleanHex.match(/../g)!, (h) => parseInt(h, 16));
  const digest = sha256(sha256(bytes));
  return `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Validate a sequence of raw 1487-byte hex headers: verifies exact length, consecutive prevHash links,
 * and returns concatenated bytes ready for `ZcashHeaderChain.submit(bytes)`.
 */
export function validateConsecutiveHeaders(headersHex: string[], expectedPrevInternalHash?: Hex): { raw: Hex; count: number } {
  if (!headersHex.length || headersHex.length > MAX_BATCH) {
    throw new Error(`Expected 1 to ${MAX_BATCH} headers, got ${headersHex.length}`);
  }
  let prevInternal = expectedPrevInternalHash?.toLowerCase();
  const parts: string[] = [];
  for (let i = 0; i < headersHex.length; i++) {
    const clean = headersHex[i]!.replace(/^0x/, "").toLowerCase();
    if (clean.length !== HEADER_BYTES * 2) {
      throw new Error(`Header ${i} must be ${HEADER_BYTES} bytes, got ${clean.length / 2}`);
    }
    const meta = parseHeaderMeta(`0x${clean}`);
    if (prevInternal && meta.prevHashInternal.toLowerCase() !== prevInternal) {
      throw new Error(`Header ${i} prevHash ${meta.prevHashInternal} does not match expected ${prevInternal}`);
    }
    parts.push(clean);
    prevInternal = headerDoubleSha256(clean);
  }
  return { raw: `0x${parts.join("")}`, count: headersHex.length };
}

function serverSigner() {
  const key = `0x${(process.env.PAYUNG_SERVER_KEY ?? "").trim().replace(/^0x/, "")}`;
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex) : null;
}

function readBlockHeight(message: Uint8Array): number {
  let i = 0;
  const varint = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      const b = message[i++];
      if (b === undefined) throw new Error("protobuf");
      n += (b & 127) * scale;
      if (b < 128) return n;
    }
  };
  while (i < message.length) {
    const tag = varint();
    const wire = tag & 7;
    if (tag === 8) return varint();
    if (wire === 0) varint();
    else if (wire === 2) i += varint();
    else throw new Error("protobuf");
  }
  throw new Error("Zcash tip height missing");
}

function firstGrpcMessage(body: Uint8Array): Uint8Array {
  let message: Uint8Array | null = null;
  let done = false;
  for (let i = 0; i + 5 <= body.length; ) {
    const size = new DataView(body.buffer, body.byteOffset + i + 1).getUint32(0);
    const part = body.subarray(i + 5, i + 5 + size);
    if (part.length !== size) break;
    if (body[i]! & 128) done = /grpc-status:\s*0\b/i.test(new TextDecoder().decode(part));
    else message ??= part;
    i += 5 + size;
  }
  if (!message || !done) throw new Error("Zcash lightwalletd missing BlockID");
  return message;
}

async function fetchTipViaLightwalletd(): Promise<number> {
  const res = await fetch(`${ZCASH_LIGHT}/cash.z.wallet.sdk.rpc.CompactTxStreamer/GetLatestBlock`, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, 0, 0]),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Zcash lightwalletd ${res.status}`);
  return readBlockHeight(firstGrpcMessage(new Uint8Array(await res.arrayBuffer())));
}

async function fetchTipViaJsonRpc(): Promise<number> {
  const res = await fetch(ZCASH_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getblockcount", params: [] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Zcash RPC ${res.status}`);
  const payload = (await res.json()) as { result?: number; error?: { message?: string } };
  if (payload.error || typeof payload.result !== "number") {
    throw new Error(payload.error?.message ?? "Missing block count");
  }
  return payload.result;
}

export async function getZcashTipHeight(): Promise<number> {
  try {
    return await fetchTipViaLightwalletd();
  } catch {
    return await fetchTipViaJsonRpc();
  }
}

async function fetchRawZcashHeader(height: number): Promise<string> {
  const res = await fetch(ZCASH_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getblockheader", params: [String(height), false] }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`Zcash RPC ${res.status}`);
  const payload = (await res.json()) as { result?: string; error?: { message?: string } };
  if (payload.error || typeof payload.result !== "string") {
    throw new Error(payload.error?.message ?? "Missing block header");
  }
  return payload.result;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

export async function GET(): Promise<Response> {
  try {
    const pub = bscClient();
    const headerChain = proofData.contracts.ZcashHeaderChain.address as Address;
    const [checkpoint, tip, networkTip] = await Promise.all([
      pub.readContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "checkpointHeight" }),
      pub.readContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "tipHeight" }),
      getZcashTipHeight(),
    ]);
    const onChainTip = Number(tip);
    const plan = buildHeaderSyncPlan(onChainTip, networkTip);
    const tipHash = await pub.readContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "canonical", args: [tip] });
    return json({
      chainId: proofData.chainId,
      headerChain,
      proofDesk: proofData.contracts.ZecProofDesk.address,
      checkpointHeight: Number(checkpoint),
      onChainTipHeight: onChainTip,
      onChainTipExplorerHash: reverseHash32(tipHash),
      zcashNetworkTipHeight: networkTip,
      blocksBehind: plan.blocksBehind,
      nextBatch: plan,
      estimatedGasPerHeader: 413_000,
      relayerConfigured: Boolean(serverSigner()),
    });
  } catch (e) {
    return json({ error: (e as Error).message || "SyncStatusUnavailable" }, 502);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const pub = bscClient();
    const body = (await request.json().catch(() => ({}))) as { fromHeight?: number; maxBlocks?: number; broadcast?: boolean };
    const headerChain = proofData.contracts.ZcashHeaderChain.address as Address;
    const [tip, networkTip] = await Promise.all([
      pub.readContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "tipHeight" }),
      getZcashTipHeight(),
    ]);
    const onChainTip = Number(tip);
    const maxBlocks = Math.max(1, Math.min(5, Number(body.maxBlocks ?? 5))); // Tatum free tier allows 5 req/min
    const plan = buildHeaderSyncPlan(onChainTip, networkTip, body.fromHeight, maxBlocks);
    if (!plan.count) return json({ upToDate: true, onChainTipHeight: onChainTip, zcashNetworkTipHeight: networkTip });

    const parentHash = await pub.readContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "canonical", args: [BigInt(plan.fromHeight - 1)] });
    const headersHex: string[] = [];
    for (let h = plan.fromHeight; h <= plan.toHeight; h++) {
      headersHex.push(await fetchRawZcashHeader(h));
    }
    const { raw, count } = validateConsecutiveHeaders(headersHex, parentHash);
    const calldata = buildSubmitHeadersCalldata(raw);

    const account = body.broadcast ? serverSigner() : null;
    if (body.broadcast && !account) return json({ error: "RelayerKeyNotConfigured", calldata, to: headerChain, plan }, 503);
    if (account) {
      await pub.simulateContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "submit", args: [raw], account });
      const wallet = createWalletClient({ account, chain: bscTestnet, transport: fallback(BSC_URLS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))) });
      const tx = await wallet.writeContract({ address: headerChain, abi: HEADER_CHAIN_ABI, functionName: "submit", args: [raw] });
      return json({ broadcast: true, tx, count, fromHeight: plan.fromHeight, toHeight: plan.toHeight, to: headerChain });
    }
    return json({
      broadcast: false,
      to: headerChain,
      calldata,
      count,
      fromHeight: plan.fromHeight,
      toHeight: plan.toHeight,
      headersBytes: count * HEADER_BYTES,
      onChainTipHeight: onChainTip,
      zcashNetworkTipHeight: networkTip,
    });
  } catch (e) {
    return json({ error: (e as Error).message || "HeaderSyncFailed" }, 502);
  }
}
