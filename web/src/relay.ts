// Pembicaraan dengan server kecil Payung (api/relay.ts). Kalau servernya mati, dompet pengguna tetap bisa dipakai.
export interface Relay {
  on: boolean;
  zec: boolean;
  address: string | null;
}
export class RelayError extends Error {}

const URL_ = "/api/relay";
let known: Relay = { on: false, zec: false, address: null };
export const relay = () => known;

export async function checkRelay(): Promise<Relay> {
  try {
    const r = await fetch(URL_, { signal: AbortSignal.timeout(10_000) });
    const body = (await r.json()) as Partial<Relay>;
    known = { on: r.ok && body.on === true, zec: r.ok && body.zec === true, address: body.address ?? null };
  } catch {
    known = { on: false, zec: false, address: null };
  }
  return known;
}

export async function ask<T>(job: "ticket" | "claim" | "finish" | "demo", input: Record<string, unknown>): Promise<T> {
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

export type TicketState =
  | { state: "waiting" }
  | { state: "short"; zcashTx: string; zats: string }
  | { state: "confirming"; zcashTx: string; confirmations: number; needed: number }
  | { state: "ticket"; tx?: string; zcashTx?: string; batch?: number };
