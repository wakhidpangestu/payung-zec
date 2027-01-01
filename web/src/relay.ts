// Pembicaraan dengan server kecil Payung (api/relay.ts). Kalau servernya mati, dompet pengguna tetap bisa dipakai.
import type { DeskMode, ZcashProofInput } from "./chain.ts";

export interface Relay {
  on: boolean;
  zec: boolean;
  spv: boolean;
  address: string | null;
}
export class RelayError extends Error {}

const URL_ = "/api/relay";
let known: Relay = { on: false, zec: false, spv: false, address: null };
export const relay = () => known;

export async function checkRelay(): Promise<Relay> {
  try {
    const r = await fetch(URL_, { signal: AbortSignal.timeout(10_000) });
    const body = (await r.json()) as Partial<Relay>;
    known = {
      on: r.ok && body.on === true,
      zec: r.ok && body.zec === true,
      spv: r.ok && body.spv === true,
      address: body.address ?? null,
    };
  } catch {
    known = { on: false, zec: false, spv: false, address: null };
  }
  return known;
}

export async function ask<T>(job: "ticket" | "spv_ticket" | "claim" | "finish" | "demo", input: Record<string, unknown>): Promise<T> {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ job, ...input }),
    signal: AbortSignal.timeout(70_000),
  });
  const body = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new RelayError(body.error ?? "ServerDown");
  return body;
}

export interface SpvSyncStatus {
  chainId: number;
  headerChain: string;
  proofDesk: string;
  checkpointHeight: number;
  onChainTipHeight: number;
  onChainTipExplorerHash: string;
  zcashNetworkTipHeight: number;
  blocksBehind: number;
  nextBatch: { fromHeight: number; toHeight: number; count: number; blocksBehind: number };
  estimatedGasPerHeader: number;
  relayerConfigured: boolean;
}

export async function fetchSpvSyncStatus(): Promise<SpvSyncStatus | null> {
  try {
    const r = await fetch("/api/spv-sync", { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    return (await r.json()) as SpvSyncStatus;
  } catch {
    return null;
  }
}

export async function requestSpvHeaderBatch(opts: { fromHeight?: number; maxBlocks?: number; broadcast?: boolean } = {}) {
  const r = await fetch("/api/spv-sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(opts),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await r.json().catch(() => ({}))) as {
    upToDate?: boolean;
    broadcast?: boolean;
    tx?: string;
    to?: string;
    calldata?: string;
    count?: number;
    fromHeight?: number;
    toHeight?: number;
    headersBytes?: number;
    error?: string;
  };
  if (!r.ok) throw new RelayError(body.error ?? "HeaderSyncFailed");
  return body;
}

export type TicketState =
  | { state: "waiting"; desk?: DeskMode }
  | { state: "short"; zcashTx: string; zats: string; desk?: DeskMode }
  | { state: "confirming"; zcashTx: string; confirmations: number; needed: number; desk?: DeskMode }
  | {
      state: "needs_headers";
      desk: "spv";
      zcashTx: string;
      blockHeight: number;
      headerConfirmations: number;
      needed: number;
      proof: ZcashProofInput;
      to: string;
    }
  | {
      state: "proof_ready";
      desk: "spv";
      zcashTx: string;
      blockHeight: number;
      proof: ZcashProofInput;
      calldata: string;
      to: string;
    }
  | { state: "ticket"; tx?: string; zcashTx?: string; batch?: number; desk?: DeskMode };
