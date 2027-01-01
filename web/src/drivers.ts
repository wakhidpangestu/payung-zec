// Dua cara menjalankan satu tiket: latihan di dalam halaman, atau kontrak asli di BSC Testnet.
import type { Batch, DeskMode, Phase } from "./chain.ts";
import { deployment, proofDeployment, type Address } from "./deployment.ts";
import { payout } from "./price.ts";
import { ask, relay, RelayError } from "./relay.ts";
import { claimMessage, claimScope, maybeLeft, pickBatch, proofFiles, work, type Network } from "./ticket.ts";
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
  desk?: DeskMode;
  setDesk?(mode: DeskMode): void;
  buy(commitments: string[], told: Told): Promise<{ batch: number; tx?: string }>;
  status(batch: number): Promise<Status>;
  /** `ratio`: harga akhir dibagi harga awal. */
  finish(batch: number, ratio: number, told: Told): Promise<void>;
  /** Buktikan dan ambil dalam satu transaksi. `paid` dipanggil setiap ada tiket yang sudah cair. */
  collect(batch: number, keys: string[], to: string, viaServer: boolean, told: Told, paid: (keys: string[], p: Paid[]) => void): Promise<void>;
  /** Rombongan tiket ini. Kalau kodenya pernah disalin orang, yang masih bisa dicairkan didahulukan. */
  find(commitments: string[], keys: string[]): Promise<number | null>;
  /** Tiket yang mungkin belum diambil. Sengaja tidak menanyakan tandanya, lihat maybeLeft. */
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

export async function testnetDriver(initialMode: DeskMode = "zecdesk"): Promise<Driver> {
  const chain = await import("./chain.ts");
  let mode: DeskMode = initialMode;
  const poolOf = () => (mode === "spv" && proofDeployment ? proofDeployment.contracts.PayungPool.address : deployment!.contracts.PayungPool.address);
  const signer = () => {
    if (!account) throw new Error("no wallet");
    return { address: account.address, provider: account.from.provider };
  };
  const steps = (told: Told) => (stage: "sign" | "mine") =>
    told(stage === "sign" ? say("Confirm once in your wallet", "Klik Confirm sekali di dompet lu") : say("Sent. Waiting for the network", "Terkirim. Nunggu jaringan"));
  const unused = async (batch: number, keys: string[]) => maybeLeft(await chain.getBatch(batch, mode), keys);
  /** Tiket diambil dari depan, jadi kalau yang terakhir sudah terpakai, semuanya sudah. Cukup satu tanda yang ditanyakan. */
  async function lastUsed(batch: number, keys: string[]) {
    const { nullifiers } = await work("marks", { keys: keys.slice(-1), scope: String(claimScope(97n, poolOf(), BigInt(batch))) });
    return chain.isUsed(batch, nullifiers[0]!, mode);
  }
  const shape = (b: Batch): Status => ({ id: b.id, phase: b.phase, until: b.until, tickets: b.tickets, payout: b.payout });
  return {
    network: "bsc-testnet",
    get desk() {
      return mode;
    },
    setDesk(next: DeskMode) {
      mode = next;
    },
    async buy(commitments, told) {
      told(say("Checking the purchase", "Ngecek pembelian"));
      return chain.buy(signer(), commitments, steps(told), mode);
    },
    status: async (batch) => shape(await chain.getBatch(batch, mode)),
    async finish(batch, ratio, told) {
      if (relay().on) {
        told(say("Sending the final price", "Ngirim harga akhir"));
        await ask("finish", { batch, ratio, desk: mode });
        return;
      }
      told(say("Checking the final price", "Ngecek harga akhir"));
      await chain.finish(signer(), batch, ratio, steps(told), mode);
    },
    async collect(batch, keys, to, viaServer, told, paid) {
      const pool = poolOf();
      const members = await chain.getMembers(batch, mode);
      let all: { key: string; proof: Awaited<ReturnType<typeof prove>> }[] = [];
      /** Sisihkan yang sudah diambil sebelumnya, dari perangkat lain misalnya. */
      const dropUsed = async () => {
        const used = await Promise.all(all.map((x) => chain.isUsed(batch, x.proof.nullifier, mode)));
        all.forEach((x, i) => used[i] && paid([x.key], [{ nullifier: x.proof.nullifier }]));
        all = all.filter((_, i) => !used[i]);
      };
      for (const [i, key] of keys.entries()) {
        told(making(i + 1, keys.length));
        all.push({ key, proof: await prove(key, members, to, 97n, pool, batch, told) });
      }
      if (viaServer) {
        told(say("Payung's server is sending it", "Server Payung lagi ngirim"));
        // Servernya sudah mengecek tanda tiket. Simpul jaringan tidak ditanya dari sini, supaya ia tidak
        // bisa memasangkan alamat internet yang dulu membeli dengan tanda tiket yang sekarang cair.
        const send = () => ask<{ tx: string }>("claim", { batch, to, desk: mode, proofs: all.map((x) => x.proof) });
        const sent = await send().catch(async (e) => {
          if (!(e instanceof RelayError) || e.message !== "TicketAlreadyUsed") throw e;
          if (all.length === 1) {
            paid([all[0]!.key], [{ nullifier: all[0]!.proof.nullifier }]);
            return null;
          }
          await dropUsed();
          return all.length ? send() : null;
        });
        if (!sent) return;
        paid(all.map((x) => x.key), all.map((x) => ({ tx: sent.tx, nullifier: x.proof.nullifier })));
        return;
      }
      await dropUsed();
      if (!all.length) return;
      const tx = await chain.claim(signer(), batch, to as Address, all.map((x) => x.proof), steps(told), mode);
      paid(all.map((x) => x.key), all.map((x) => ({ tx, nullifier: x.proof.nullifier })));
    },
    async find(commitments, keys) {
      const ids = await chain.findBatches(commitments, mode);
      if (ids.length < 2) return ids[0] ?? null;
      const all = await Promise.all(ids.map(async (id) => {
        const b = await chain.getBatch(id, mode);
        return { ...b, left: b.claimed && (await lastUsed(id, keys)) ? 0 : keys.length };
      }));
      return pickBatch(all);
    },
    unused,
    now: chain.chainNow,
  };
}
