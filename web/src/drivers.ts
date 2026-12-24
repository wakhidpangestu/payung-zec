// Dua cara menjalankan satu tiket: latihan di dalam halaman, atau kontrak asli di BSC Testnet.
import type { Batch, Phase } from "./chain.ts";
import { deployment, type Address } from "./deployment.ts";
import { payout } from "./price.ts";
import { ask, relay } from "./relay.ts";
import { claimMessage, claimScope, pickBatch, proofFiles, work, type Network } from "./ticket.ts";
import { num, say } from "./ui.ts";
import { account } from "./wallet.ts";

export type Told = (text: string) => void;
export interface Status {
  id: number;
  phase: Phase;
  until: number;
  tickets: number;
  payout: number;
}
export interface Paid {
  tx?: string;
  nullifier: string;
}
export interface Driver {
  network: Network;
  buy(commitments: string[], told: Told): Promise<{ batch: number; tx?: string }>;
  status(batch: number): Promise<Status>;
  /** `ratio`: harga akhir dibagi harga awal. */
  finish(batch: number, ratio: number, told: Told): Promise<void>;
  /** Buktikan dan ambil dalam satu transaksi. `paid` dipanggil setiap ada tiket yang sudah cair. */
  collect(batch: number, keys: string[], to: string, viaServer: boolean, told: Told, paid: (keys: string[], p: Paid[]) => void): Promise<void>;
  /** Rombongan tiket ini. Kalau kodenya pernah disalin orang, yang masih bisa dicairkan didahulukan. */
  find(commitments: string[], keys: string[]): Promise<number | null>;
  /** Tiket yang belum pernah diambil, menurut kontrak. */
  unused(batch: number, keys: string[]): Promise<string[]>;
  now(): number;
}

async function prove(key: string, members: string[], to: string, chain: bigint, pool: string, batch: number, told: Told) {
  const files = await proofFiles((part) => told(say(`Loading the proof tool, ${num(part * 100)}%`, `Memuat pembuat bukti, ${num(part * 100)}%`)));
  const message = String(claimMessage(to));
  const scope = String(claimScope(chain, pool, BigInt(batch)));
  const proof = await work("prove", { key, members, message, scope, ...files });
  if (!proof.valid) throw new Error("bukti tidak lolos pemeriksaan");
  return { ...proof, message, scope };
}
const making = (i: number, of: number) => say(`Making proof ${i} of ${of}`, `Bikin bukti ${i} dari ${of}`);

// ---------------------------------------------------------------- latihan

const GROUP = 32;
const EXAMPLE = "0x00000000000000000000000000000000000000AA";

export function practiceDriver(): Driver {
  let members: string[] = [];
  let ratio: number | null = null;
  async function fill(mine: string[]) {
    // Tiket pengguna dicampur tiket lain buatan halaman ini.
    const others = await work("create", { count: GROUP - mine.length });
    members = [...others.commitments, ...mine].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    ratio = null;
  }
  return {
    network: "practice",
    async buy(commitments, told) {
      told(say("Pretending to pay", "Pura-pura bayar"));
      await Promise.all([fill(commitments), new Promise((r) => setTimeout(r, 700))]);
      return { batch: 1 };
    },
    async status() {
      const paid = ratio === null ? 0 : payout(1, ratio);
      return { id: 1, phase: ratio === null ? "ready" : "settled", until: 0, tickets: GROUP, payout: paid };
    },
    async finish(_, r) {
      ratio = r;
    },
    async collect(batch, keys, to, _viaServer, told, paid) {
      for (const [i, key] of keys.entries()) {
        told(making(i + 1, keys.length));
        const proof = await prove(key, members, to, 97n, EXAMPLE, batch, told);
        paid([key], [{ nullifier: proof.nullifier }]);
      }
    },
    async find(commitments) {
      await fill(commitments);
      return 1;
    },
    unused: async (_, keys) => keys,
    now: () => Date.now() / 1000,
  };
}

// ---------------------------------------------------------------- BSC Testnet

export async function testnetDriver(): Promise<Driver> {
  const chain = await import("./chain.ts");
  const pool = deployment!.contracts.PayungPool.address;
  const signer = () => {
    if (!account) throw new Error("no wallet");
    return { address: account.address, provider: account.from.provider };
  };
  const steps = (told: Told) => (stage: "sign" | "mine") =>
    told(stage === "sign" ? say("Confirm once in your wallet", "Klik Confirm sekali di dompet lu") : say("Sent. Waiting for the network", "Terkirim. Nunggu jaringan"));
  async function unused(batch: number, keys: string[]) {
    const { nullifiers } = await work("marks", { keys, scope: String(claimScope(97n, pool, BigInt(batch))) });
    const used = await Promise.all(nullifiers.map((n) => chain.isUsed(batch, n)));
    return keys.filter((_, i) => !used[i]);
  }
  const shape = (b: Batch): Status => ({ id: b.id, phase: b.phase, until: b.until, tickets: b.tickets, payout: b.payout });
  return {
    network: "bsc-testnet",
    async buy(commitments, told) {
      told(say("Checking the purchase", "Ngecek pembelian"));
      return chain.buy(signer(), commitments, steps(told));
    },
    status: async (batch) => shape(await chain.getBatch(batch)),
    async finish(batch, ratio, told) {
      if (relay().on) {
        told(say("Sending the final price", "Ngirim harga akhir"));
        await ask("finish", { batch, ratio });
        return;
      }
      told(say("Checking the final price", "Ngecek harga akhir"));
      await chain.finish(signer(), batch, ratio, steps(told));
    },
    async collect(batch, keys, to, viaServer, told, paid) {
      const members = await chain.getMembers(batch);
      const all: { key: string; proof: Awaited<ReturnType<typeof prove>> }[] = [];
      for (const [i, key] of keys.entries()) {
        told(making(i + 1, keys.length));
        const proof = await prove(key, members, to, 97n, pool, batch, told);
        if (await chain.isUsed(batch, proof.nullifier)) paid([key], [{ nullifier: proof.nullifier }]); // sudah diambil sebelumnya, dari perangkat lain misalnya
        else all.push({ key, proof });
      }
      if (!all.length) return;
      if (viaServer) {
        told(say("Payung's server is sending it", "Server Payung lagi ngirim"));
        const sent = await ask<{ tx: string }>("claim", { batch, to, proofs: all.map((x) => x.proof) });
        paid(all.map((x) => x.key), all.map((x) => ({ tx: sent.tx, nullifier: x.proof.nullifier })));
        return;
      }
      const tx = await chain.claim(signer(), batch, to as Address, all.map((x) => x.proof), steps(told));
      paid(all.map((x) => x.key), all.map((x) => ({ tx, nullifier: x.proof.nullifier })));
    },
    async find(commitments, keys) {
      const ids = await chain.findBatches(commitments);
      if (ids.length < 2) return ids[0] ?? null;
      const all = await Promise.all(ids.map(async (id) => ({ ...(await chain.getBatch(id)), left: (await unused(id, keys)).length })));
      return pickBatch(all);
    },
    unused,
    now: chain.chainNow,
  };
}
