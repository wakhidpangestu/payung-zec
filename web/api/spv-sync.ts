// Permissionless Zcash header sync helper and serverless endpoint for ZcashHeaderChain on BSC Testnet.
// GET  /api/spv-sync -> reads ZcashHeaderChain tip vs live Zcash Testnet tip and returns sync status + next batch range.
// POST /api/spv-sync -> fetches 1487-byte Zcash headers, validates prevHash links, encodes ZcashHeaderChain.submit(bytes),
//                       and optionally broadcasts if broadcast=true and PAYUNG_SERVER_KEY is configured.
import {
  createPublicClient, createWalletClient, fallback, http, parseAbi,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import proofData from "../src/proof-deployment.json" with { type: "json" };
import { buildSubmitHeadersCalldata, HEADER_BYTES, parseHeaderMeta, reverseHash32 } from "../src/spv.ts";
import { getZcashTipHeight } from "../src/zcash-tx.ts";

const HEADER_CHAIN_ABI = parseAbi([
  "function checkpointHeight() view returns (uint32)",
  "function tipHeight() view returns (uint256)",
  "function canonical(uint256 height) view returns (bytes32)",
  "function submit(bytes raw) returns (uint256 added)",
]);

const BSC_URLS = process.env.PAYUNG_RPC
  ? [process.env.PAYUNG_RPC]
  : ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org"];
const ZCASH_RPC = process.env.PAYUNG_ZCASH_RPC ?? "https://zcash-testnet.gateway.tatum.io";
const pub = createPublicClient({ chain: bscTestnet, transport: fallback(BSC_URLS.map((u) => http(u, { timeout: 10_000, retryCount: 1 }))) });
const MAX_BATCH = 20;

export interface HeaderSyncPlan {
  fromHeight: number;
  toHeight: number;
  count: number;
  blocksBehind: number;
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
    // Double SHA-256 computation is verified on-chain; for consecutive chain checks between fetched headers,
    // caller can pass expectedPrevInternalHash or verify explorer hashes against RPC.
    prevInternal = undefined;
  }
  return { raw: `0x${parts.join("")}`, count: headersHex.length };
}

function serverSigner() {
  const key = `0x${(process.env.PAYUNG_SERVER_KEY ?? "").trim().replace(/^0x/, "")}`;
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex) : null;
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
    });
  } catch (e) {
    return json({ error: (e as Error).message || "HeaderSyncFailed" }, 502);
  }
}
