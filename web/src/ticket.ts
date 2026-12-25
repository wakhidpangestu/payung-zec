// Data tiket: file cadangan, pesan klaim, dan jembatan ke worker.
import { keccak_256 } from "@noble/hashes/sha3";
import type { Phase } from "./chain.ts";
import type { Jobs } from "./ticket-worker.ts";

export type Network = "practice" | "bsc-testnet";

export interface Backup {
  app: "payung-zec";
  version: 1;
  network: Network;
  tickets: string[];
}

interface Locked {
  app: "payung-zec";
  version: 1;
  locked: { salt: string; iv: string; data: string };
}

const ROUNDS = 600_000;
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const how = { name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS };
  return crypto.subtle.deriveKey(how, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function writeBackup(tickets: string[], password: string, network: Network = "practice"): Promise<string> {
  const backup: Backup = { app: "payung-zec", version: 1, network, tickets };
  if (!password) return JSON.stringify(backup, null, 2);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(backup));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await passwordKey(password, salt), plain);
  const locked: Locked = {
    app: "payung-zec",
    version: 1,
    locked: { salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(data)) },
  };
  return JSON.stringify(locked, null, 2);
}

export type BackupProblem = "format" | "password";
export class BackupError extends Error {
  problem: BackupProblem;
  constructor(problem: BackupProblem) {
    super(problem);
    this.problem = problem;
  }
}

export async function readBackup(text: string, password: string): Promise<{ tickets: string[]; network: Network }> {
  let file: Partial<Backup & Locked>;
  try {
    file = JSON.parse(text);
  } catch {
    throw new BackupError("format");
  }
  if (file?.app !== "payung-zec" || file.version !== 1) throw new BackupError("format");
  if (file.locked) {
    try {
      const key = await passwordKey(password, fromBase64(file.locked.salt));
      const iv = fromBase64(file.locked.iv);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, fromBase64(file.locked.data));
      file = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw new BackupError("password");
    }
  }
  const { tickets } = file;
  if (!Array.isArray(tickets) || ![1, 5, 10].includes(tickets.length) || tickets.some((t) => typeof t !== "string"))
    throw new BackupError("format");
  return { tickets, network: file.network === "bsc-testnet" ? "bsc-testnet" : "practice" };
}

const word = (value: bigint) => value.toString(16).padStart(64, "0");
const hash = (hex: string) =>
  BigInt("0x" + Array.from(keccak_256(Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16))), (b) => b.toString(16).padStart(2, "0")).join(""));

/** Sama dengan claimMessage di PayungPool: bukti terikat ke alamat penerima. */
export const claimMessage = (to: string, relayer = 0n, fee = 0n) => hash(word(BigInt(to)) + word(relayer) + word(fee)) >> 8n;

/** Sama dengan claimScope di PayungPool: satu tiket hanya bisa dipakai sekali per rombongan. */
export function claimScope(chain: bigint, pool: string, batch: bigint): bigint {
  const name = Array.from(new TextEncoder().encode("PAYUNG_CLAIM"), (b) => b.toString(16)).join("");
  return hash(word(128n) + word(chain) + word(BigInt(pool)) + word(batch) + word(12n) + name.padEnd(64, "0")) >> 8n;
}

/** Dari beberapa rombongan berisi tiket yang sama: yang bisa dicairkan, lalu yang masih berjalan, lalu yang terlama. */
export function pickBatch(all: { id: number; phase: Phase; payout: number; left: number }[]): number | null {
  const pays = all.filter((b) => (b.phase === "settled" || b.phase === "refunded") && b.payout > 0 && b.left > 0);
  const running = all.filter((b) => b.phase === "sale" || b.phase === "term" || b.phase === "ready");
  return (pays.sort((a, b) => b.payout - a.payout)[0] ?? running[0] ?? all[0])?.id ?? null;
}

/**
 * Tiket yang mungkin belum diambil, tanpa menanyakan tandanya ke jaringan. Satu pertanyaan berisi semua tanda
 * memberi tahu simpul jaringan bahwa tiket-tiket itu milik satu orang, walau nanti diambil satu-satu.
 * Tiket yang ternyata sudah diambil baru ketahuan saat gilirannya.
 */
export const maybeLeft = (b: { phase: Phase; tickets: number; claimed: number }, keys: string[]) =>
  b.phase !== "expired" && b.claimed >= b.tickets ? [] : keys;

/** Pembayaran Zcash yang belum masuk blok selama ini dianggap batal. Umumnya kedaluwarsa setelah 40 blok, sekitar 50 menit. */
export const ZEC_WAIT = 60 * 60_000;
/** Pembayaran terkirim yang masih mungkin masuk. Selama itu ada, jangan tawarkan bayar lagi. */
export const pendingZec = (s: { zec?: string; sentAt?: number } | undefined, now: number) =>
  s?.zec && s.sentAt && now - s.sentAt < ZEC_WAIT ? s.zec : "";

/**
 * Simpan paling banyak `max` catatan, urutannya tetap. Yang boleh terlupa duluan: tiket yang sudah habis diambil,
 * lalu pesanan yang belum dibayar. ZEC yang sudah dikirim tapi belum jadi tiket paling dijaga.
 */
export function keepBest<T extends { batch: number; left: string[]; zec?: string }>(list: T[], max: number): T[] {
  const rank = (s: T) => (!s.left.length ? 3 : s.batch ? 1 : s.zec ? 0 : 2);
  const kept = new Set([...list].sort((a, b) => rank(a) - rank(b)).slice(0, max));
  return list.filter((s) => kept.has(s));
}

export const randomAddress = () =>
  "0x" + Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, "0")).join("");

let worker: Worker | undefined;
let nextId = 0;
const waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();

export function work<K extends keyof Jobs>(job: K, input: Jobs[K]["in"]): Promise<Jobs[K]["out"]> {
  if (!worker) {
    worker = new Worker(new URL("./ticket-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      const wait = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) wait?.reject(new Error(data.error));
      else wait?.resolve(data.out as never);
    };
    worker.onerror = (e) => {
      for (const wait of waiting.values()) wait.reject(new Error(e.message || "worker"));
      waiting.clear();
      worker = undefined;
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, job, input });
  });
}

let files: Promise<{ wasm: Uint8Array; zkey: Uint8Array }> | undefined;
const PROOF_BYTES = 1_806_499 + 2_602_386;

/** Unduh berkas pembuat bukti dari situs sendiri, sekali saja. */
export function proofFiles(onProgress: (part: number) => void) {
  let done = 0;
  let failed = false;
  async function get(name: string) {
    const response = await fetch(new URL(`/zk/${name}`, location.origin));
    if (!response.ok || !response.body) throw new Error(`${name}: ${response.status}`);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    for (const reader = response.body.getReader(); ; ) {
      const { value } = await reader.read();
      if (!value) break;
      chunks.push(value);
      done += value.length;
      if (!failed) onProgress(Math.min(1, done / PROOF_BYTES));
    }
    return new Blob(chunks);
  }
  files ??= Promise.all([get("semaphore-5.wasm"), get("semaphore-5.zkey.json")]).then(async ([wasm, zkey]) => ({
    wasm: new Uint8Array(await wasm.arrayBuffer()),
    zkey: fromBase64(JSON.parse(await zkey.text())),
  }));
  files.catch(() => {
    failed = true;
    files = undefined;
  });
  return files;
}
