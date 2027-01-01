// Satu-satunya server Payung. Tidak menyimpan apa pun. Tugasnya empat, semuanya dengan uang mainan:
//   ticket  melihat pembayaran TAZ di Zcash Testnet, menandatanganinya, lalu membuat tiketnya
//   claim   mengirim bukti klaim, supaya dompet pembeli tidak muncul saat uangnya diambil
//   finish  menyelesaikan rombongan uji
//   demo    membayar satu tiket dengan TAZ milik Payung, buat orang yang tidak punya dompet Zcash
// Kuncinya hanya memegang tBNB dan TAZ. Tiket dan uang pemegang tiket tidak bisa disentuh dari sini.
import { blake2b } from "@noble/hashes/blake2";
import { ripemd160 } from "@noble/hashes/legacy";
import { sha256 as sha } from "@noble/hashes/sha2";
import {
  createPublicClient, createWalletClient, encodeFunctionData, fallback, http, isAddress, parseAbi, parseEventLogs, zeroAddress,
  BaseError, ContractFunctionRevertedError, type Address, type Hex, type TransactionReceipt,
} from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import data from "../src/deployment.json" with { type: "json" };

import proofData from "../src/proof-deployment.json" with { type: "json" };

const ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct SemaphoreProof { uint256 merkleTreeDepth; uint256 merkleTreeRoot; uint256 nullifier; uint256 message; uint256 scope; uint256[8] points; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "function depositHash(Order order) view returns (bytes20)",
  "function paymentDigest(bytes32 salt, bytes32 zcashTx, uint64 zats) view returns (bytes32)",
  "function zecPrice(uint256 tickets) view returns (uint64)",
  "function orderSalt(Order order) view returns (bytes32)",
  "function orderUsed(bytes32 salt) view returns (bool)",
  "function buyWithZec(Order order, bytes32 zcashTx, uint64 zats, bytes signature) returns (uint256 id)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
  "function checkPayment(Order order, ZcashProof proof) view returns (bytes32 zcashTx, uint256 zats, bool shielded)",
  "function batchCount() view returns (uint256)",
  "function confirmations(bytes32 blockHash) view returns (uint256)",
  "function hashHeader(bytes header) pure returns (bytes32)",
  "event PaidWithZec(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint64 zats)",
  "event PaidWithZecProof(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint256 zats, bool shielded)",
  "function finish(uint256 id, uint256 endPrice)",
  "function claim(uint256 id, address to, address relayer, uint256 fee, SemaphoreProof proof)",
  "error WrongState()", "error TooEarly()", "error TooLate()", "error SoldOut()", "error TicketAlreadyUsed()",
  "error InvalidProof()", "error WrongProofTarget()", "error NothingToPay()", "error BadPack()",
  "error OrderAlreadyUsed()", "error NotEnoughZec()", "error NotFromWatcher()",
  "error NotConfirmed(uint256 confirmations)", "error NotInBlock()",
]);
const MULTI = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[])",
]);
const MULTICALL: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const START_PRICE = 72_830_000_000n; // sama dengan TestnetDesk.START_PRICE
const LOW = 1_000_000_000_000_000n; // 0,001 tBNB

const contracts = data.contracts as Partial<Record<string, { address: string }>>;
const desk = contracts.ZecDesk?.address as Address | undefined;
const pool = contracts.PayungPool!.address as Address;
const proofDesk = proofData.contracts.ZecProofDesk.address as Address;
const proofPool = proofData.contracts.PayungPool.address as Address;
const headerChain = proofData.contracts.ZcashHeaderChain.address as Address;
const rpc = (process.env.PAYUNG_RPC ?? "").trim();
const defaultUrls = ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org"];
const urls = rpc ? [rpc, ...defaultUrls] : defaultUrls;
const ZCASH_RPC = (process.env.PAYUNG_ZCASH_RPC ?? "").trim() || "https://zcash-testnet.gateway.tatum.io";
const transport = fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 })));
const pub = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });

function secret(): Hex | null {
  const key = `0x${(process.env.PAYUNG_SERVER_KEY ?? "").trim().replace(/^0x/, "")}`;
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? (key as Hex) : null;
}
function signer() {
  const key = secret();
  return key ? privateKeyToAccount(key) : null;
}

class Refused extends Error {
  status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.status = status;
  }
}

// Dua pengiriman bersamaan bisa memakai nomor urut transaksi yang sama, jadi dikirim bergantian.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = line.then(run);
  line = mine.catch(() => undefined);
  return mine;
}

/** Kirim setelah dicoba dulu tanpa biaya, jadi permintaan ngawur tidak menghabiskan gas. */
async function send(call: Record<string, unknown>): Promise<TransactionReceipt> {
  const account = signer()!;
  const { request } = await pub.simulateContract({ ...call, account } as never);
  // Rombongan bisa berganti di antara hitungan dan pengiriman, dan membuka yang baru butuh gas lebih banyak.
  const gas = (await pub.estimateContractGas({ ...call, account } as never)) * 5n / 4n + 200_000n;
  const wallet = createWalletClient({ account, chain: bscTestnet, transport });
  const hash = await inTurn(async () => {
    for (let left = 3; ; left--)
      try {
        return await wallet.writeContract({ ...(request as object), gas } as never);
      } catch (e) {
        // Server lain memakai nomor urut yang sama. Ambil nomor berikutnya.
        if (!left || !/nonce|replacement transaction|already known/i.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 700));
      }
  });
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 45_000 });
  if (receipt.status !== "success") throw new Refused("Reverted", 502);
  return receipt;
}

// ------------------------------------------------------------------ isi permintaan

const number = (v: unknown): bigint => {
  if (typeof v !== "string" || !/^\d{1,78}$/.test(v)) throw new Refused("BadRequest");
  const n = BigInt(v);
  if (n >> 256n) throw new Refused("BadRequest");
  return n;
};
const batchId = (v: unknown): bigint => {
  if (!Number.isSafeInteger(v) || (v as number) < 1) throw new Refused("BadRequest");
  return BigInt(v as number);
};
const list = (v: unknown, max: number): unknown[] => {
  if (!Array.isArray(v) || !v.length || v.length > max) throw new Refused("BadRequest");
  return v;
};

/** Isi pesanan ZEC hanya bergantung pada tiketnya, jadi bisa disusun ulang dari file tiket. Sama dengan web. */
export const zecOrder = (commitments: bigint[]) => ({
  commitments,
  maxPremium: 2_190_000_000_000_000_000n,
  expiresAt: 4_102_444_800n,
  refundKey: "0x000000000000000000000000000000000000dEaD" as Address,
});

// ------------------------------------------------------------------ Zcash Testnet

const ZCASH = process.env.PAYUNG_ZCASH ?? "https://zcash-testnet.chainsafe.dev";
const FROM_BLOCK = 4_300_000;
const CONFIRMATIONS = 3; // blok yang baru masuk masih bisa batal
const DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}
/** Alamat setor testnet (t2…) dari hash skrip di kontrak. */
export const depositAddress = (hash: Hex) => base58(`1cba${hash.slice(2)}`);
async function base58(hex: string): Promise<string> {
  const body = Buffer.from(hex, "hex");
  const all = Buffer.concat([body, (await sha256(await sha256(body))).slice(0, 4)]);
  let n = BigInt(`0x${all.toString("hex")}`);
  let out = "";
  for (; n; n /= 58n) out = DIGITS[Number(n % 58n)] + out;
  return out;
}

const text = (column: number, value: string | Uint8Array): number[] => {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [column * 8 + 2, ...varint(bytes.length), ...bytes];
};
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
/** Baca pesan protobuf: nomor kolom ke daftar isinya. */
function fields(b: Uint8Array): Map<number, (Uint8Array | bigint)[]> {
  const out = new Map<number, (Uint8Array | bigint)[]>();
  let i = 0;
  const read = () => {
    let n = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const at = b[i++];
      if (at === undefined || shift > 63n) throw new Error("protobuf");
      n |= BigInt(at & 127) << shift;
      if (at < 128) return n;
    }
  };
  while (i < b.length) {
    const tag = Number(read());
    let value: Uint8Array | bigint;
    if ((tag & 7) === 0) value = read();
    else if ((tag & 7) === 2) {
      const size = Number(read());
      if (i + size > b.length) throw new Error("protobuf");
      value = b.slice(i, (i += size));
    } else throw new Error("protobuf");
    out.set(tag >> 3, [...(out.get(tag >> 3) ?? []), value]);
  }
  return out;
}

export interface Payment {
  txid: Hex; // urutan yang dipakai penjelajah blok
  zats: bigint;
  height: number;
}
/** Isi pesan di dalam satu jawaban gRPC-web. Jawaban tanpa tanda selesai ditolak. */
function messages(body: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let trailer = "";
  for (let i = 0; i + 5 <= body.length; ) {
    const size = new DataView(body.buffer, body.byteOffset + i + 1).getUint32(0);
    const part = body.slice(i + 5, i + 5 + size);
    if (body[i]! & 128) trailer += new TextDecoder().decode(part);
    else out.push(part);
    i += 5 + size;
  }
  if (!/grpc-status:\s*0\b/i.test(trailer)) throw new Error(`Zcash Testnet menolak: ${trailer.match(/grpc-message:\s*(.*)/i)?.[1] ?? ""}`);
  return out;
}
export function readPayments(body: Uint8Array, address: string): Payment[] {
  return messages(body).flatMap((part) => fields(part).get(1) ?? []).map((u) => {
    const f = fields(u as Uint8Array);
    const id = f.get(1)?.[0] as Uint8Array | undefined;
    const at = f.get(6)?.[0] as Uint8Array | undefined;
    if (id?.length !== 32 || !at || new TextDecoder().decode(at) !== address) throw new Error("jawaban Zcash tidak cocok");
    return {
      txid: `0x${Buffer.from(id).reverse().toString("hex")}`,
      zats: (f.get(4)?.[0] as bigint | undefined) ?? 0n,
      height: Number(f.get(5)?.[0] ?? 0),
    };
  });
}
export function readHeight(body: Uint8Array): number {
  const height = Number(messages(body).map((part) => fields(part).get(1)?.[0])[0] ?? 0);
  if (!height) throw new Error("tinggi blok Zcash kosong");
  return height;
}
/** Pembayaran yang dipakai: yang jumlahnya cukup dan paling lama di dalam blok. */
export function choosePayment(list: Payment[], tip: number, price: bigint, needed = CONFIRMATIONS) {
  const deep = (p: Payment) => (p.height > 0 ? Math.max(0, tip - p.height + 1) : 0);
  // Satu tiket menunjuk satu transaksi, jadi pembayaran yang dicicil tidak dijumlahkan.
  const best = list.reduce<Payment | null>((a, b) => (!a || b.zats > a.zats ? b : a), null);
  if (!best) return { state: "waiting" as const };
  const enough = list.filter((p) => p.zats >= price).sort((a, b) => deep(b) - deep(a))[0];
  if (!enough) return { state: "short" as const, payment: best };
  return { state: deep(enough) >= needed ? "paid" as const : "confirming" as const, payment: enough, confirmations: deep(enough) };
}

async function zcash(method: string, ask: Uint8Array): Promise<Uint8Array> {
  const response = await fetch(`${ZCASH}/cash.z.wallet.sdk.rpc.CompactTxStreamer/${method}`, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, ask.length >> 8, ask.length & 255, ...ask]),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Zcash Testnet ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
const unspent = (address: string, most: number) =>
  zcash("GetAddressUtxos", Uint8Array.from([...text(1, address), 16, ...varint(FROM_BLOCK), 24, ...varint(most)]));
/** Pembayaran yang sudah masuk blok. */
const payments = async (address: string) => readPayments(await unspent(address, 20), address);
const tip = async () => readHeight(await zcash("GetLatestBlock", new Uint8Array()));

async function zcashJsonRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(ZCASH_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`Zcash RPC ${res.status}`);
  const payload = (await res.json()) as { result?: T; error?: { message?: string } };
  if (payload.error || payload.result === undefined) throw new Error(payload.error?.message ?? `Missing ${method}`);
  return payload.result;
}

async function fetchRawTxById(txidHex: string): Promise<Uint8Array> {
  const hash = hex(txidHex.replace(/^0x/, "")).reverse();
  const res = await zcash("GetTransaction", Uint8Array.from([26, 32, ...hash]));
  const [msg] = messages(res);
  const data = fields(msg!).get(1)?.[0] as Uint8Array | undefined;
  if (!data?.length) throw new Error("Missing raw Zcash transaction");
  return data;
}

function byteReader(b: Uint8Array) {
  let at = 0;
  const take = (n: number) => {
    if (at + n > b.length) throw new Error("Truncated Zcash transaction");
    return b.subarray(at, (at += n));
  };
  const count = () => {
    const n = take(1)[0]!;
    if (n < 0xfd) return n;
    if (n === 0xfd) {
      const p = take(2);
      return p[0]! | (p[1]! << 8);
    }
    if (n === 0xfe) {
      const p = take(4);
      return (p[0]! | (p[1]! << 8) | (p[2]! << 16) | (p[3]! << 24)) >>> 0;
    }
    throw new Error("Varint too large");
  };
  return { take, count, done: () => at === b.length, at: () => at, from: (a: number) => b.subarray(a, at) };
}

function orchardDigest(r: ReturnType<typeof byteReader>, names: [string, string, string, string], withAnchor: boolean) {
  const n = r.count();
  if (!n) return digest(names[0]);
  const list = Array.from({ length: n }, () => ({
    cv: r.take(32), nf: r.take(32), rk: r.take(32), cmx: r.take(32), epk: r.take(32), enc: r.take(580), out: r.take(80),
  }));
  const flags = r.take(1);
  const balance = r.take(8);
  const anchor = r.take(32);
  r.take(r.count());
  r.take(64 * n + 64);
  return digest(
    names[0],
    digest(names[1], ...list.flatMap((a) => [a.nf, a.cmx, a.epk, a.enc.subarray(0, 52)])),
    digest(names[2], ...list.map((a) => a.enc.subarray(52, 564))),
    digest(names[3], ...list.flatMap((a) => [a.cv, a.rk, a.enc.subarray(564), a.out])),
    flags,
    balance,
    ...(withAnchor ? [anchor] : []),
  );
}

const dsha = (...parts: Uint8Array[]) => sha256(join(...parts)).then((b) => sha256(b));

export async function buildZcashProof(raw: Uint8Array, txids: string[], headerBytes: Uint8Array) {
  const r = byteReader(raw);
  const txHeader = r.take(20);
  const ver = (txHeader[0]! | (txHeader[1]! << 8) | (txHeader[2]! << 16) | (txHeader[3]! << 24)) & 0x7fffffff;
  if (ver !== 5 && ver !== 6) throw new Error(`Unsupported Zcash tx version ${ver}`);
  const points: Uint8Array[] = [];
  const sequences: Uint8Array[] = [];
  for (let n = r.count(); n; n--) {
    points.push(r.take(36));
    r.take(r.count());
    sequences.push(r.take(4));
  }
  const outs = r.count();
  const outStart = r.at();
  for (let n = outs; n; n--) {
    r.take(8);
    r.take(r.count());
  }
  const outputs = r.from(outStart);
  if (r.count() || r.count()) throw new Error("Sapling proof builder not supported");
  const six = ver === 6;
  const restParts = [
    digest("ZTxIdSaplingHash"),
    orchardDigest(r, [six ? "ZTxIdOrchardH_v6" : "ZTxIdOrchardHash", "ZTxIdOrcActCHash", "ZTxIdOrcActMHash", "ZTxIdOrcActNHash"], !six),
  ];
  if (six) restParts.push(orchardDigest(r, ["ZTxIdIronwd_H_v6", "ZTxIdIrnActCH_v6", "ZTxIdIrnActMH_v6", "ZTxIdIrnActNH_v6"], false));
  if (!r.done()) throw new Error("Trailing bytes in Zcash tx");

  const prevoutsDigest = digest("ZTxIdPrevoutHash", ...points);
  const sequenceDigest = digest("ZTxIdSequencHash", ...sequences);
  const transparent = digest("ZTxIdTranspaHash", prevoutsDigest, sequenceDigest, digest("ZTxIdOutputsHash", outputs));
  const id = blake2b(join(digest("ZTxIdHeadersHash", txHeader), transparent, ...restParts), {
    dkLen: 32,
    personalization: join(new TextEncoder().encode("ZcashTxHash_"), txHeader.subarray(8, 12)),
  });

  const ids = txids.map((x) => hex(x.replace(/^0x/, "")).reverse());
  const index = ids.findIndex((x) => Buffer.from(x).equals(id));
  if (index < 0) throw new Error("Transaction missing from Zcash block");
  const merklePath: Hex[] = [];
  let row: Uint8Array[] = ids;
  for (let i = index; row.length > 1; i >>= 1) {
    if (row.length % 2) row = [...row, row.at(-1)!];
    merklePath.push(`0x${Buffer.from(row[i ^ 1]!).toString("hex")}`);
    row = await Promise.all(Array.from({ length: row.length / 2 }, (_, k) => dsha(row[2 * k]!, row[2 * k + 1]!)));
  }
  if (!Buffer.from(row[0]!).equals(headerBytes.subarray(36, 68))) throw new Error("Merkle root mismatch");

  const asHex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString("hex")}`;
  return {
    txid: `0x${Buffer.from(id).reverse().toString("hex")}` as Hex,
    shielded: !points.length,
    proof: {
      blockHeader: asHex(headerBytes),
      txIndex: String(index),
      merklePath,
      txHeader: asHex(txHeader),
      prevoutsDigest: asHex(prevoutsDigest),
      sequenceDigest: asHex(sequenceDigest),
      outputs: asHex(outputs),
      transparentTail: "0x" as Hex,
      rest: asHex(join(...restParts)),
    },
  };
}

// ------------------------------------------------------------------ mengirim TAZ milik Payung
//
// Hanya transaksi publik versi 5 (ZIP 225), ditandatangani menurut ZIP 244. Uangnya berputar: TAZ yang membayar
// tiket kembali ke dompet server setelah tiketnya jadi, jadi yang habis cuma biaya jaringannya.

const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const join = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(Buffer.concat(parts.map((p) => Uint8Array.from(p))));
const little = (n: bigint | number, size: number) => Uint8Array.from({ length: size }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 255n));
/** Panjang di depan isinya. Semua isi di sini di bawah 253 byte. */
const sized = (b: Uint8Array) => join([b.length], b);
const digest = (name: string | Uint8Array, ...parts: (Uint8Array | number[])[]) =>
  blake2b(join(...parts), { dkLen: 32, personalization: typeof name === "string" ? new TextEncoder().encode(name) : name });

export interface Coin {
  txid: Uint8Array; // urutan di dalam transaksi, kebalikan dari penjelajah blok
  index: number;
  zats: bigint;
  script: Uint8Array;
  redeem?: Uint8Array; // skrip asli kalau alamatnya t2
}
export interface Out {
  zats: bigint;
  script: Uint8Array;
}
/** Kunci publik 33 byte. */
export function publicKey(key: Hex): Uint8Array {
  const full = hex(privateKeyToAccount(key).publicKey.slice(4));
  return join([2 + (full[63]! & 1)], full.slice(0, 32));
}
export const payToKey = (pub: Uint8Array) => join([0x76, 0xa9, 20], ripemd160(sha(pub)), [0x88, 0xac]);
export const payToScript = (hash: Uint8Array) => join([0xa9, 20], hash, [0x87]);
/** Skrip setor satu pesanan. Sama dengan ZecDesk.depositHash. */
export const depositScript = (salt: Hex, pub: Uint8Array) => join([32], hex(salt.slice(2)), [0x75, 33], pub, [0xac]);

/** Biaya menurut ZIP 317: 5000 zatoshi per langkah, paling sedikit dua langkah. */
export const zcashFee = (coins: Coin[], outs: number) => {
  const size = coins.reduce((sum, c) => sum + (c.redeem ? 190 : 148), 0);
  return BigInt(5000 * Math.max(2, Math.ceil(size / 150), outs));
};

const der = (n: Hex) => {
  const bytes = hex(n.slice(2).replace(/^(00)+(?=.)/, ""));
  return bytes[0]! & 128 ? join([2, bytes.length + 1, 0], bytes) : join([2, bytes.length], bytes);
};
export async function buildZcash(key: Hex, coins: Coin[], outs: Out[], branch: number, expiry: number): Promise<{ raw: Uint8Array; txid: Hex }> {
  const pub = publicKey(key);
  const header = join(little(0x80000005, 4), little(0x26a7270a, 4), little(branch, 4), little(0, 4), little(expiry, 4));
  const point = (c: Coin) => join(c.txid, little(c.index, 4));
  const last = little(0xffffffff, 4);
  const out = outs.map((o) => join(little(o.zats, 8), sized(o.script)));
  const prevouts = digest("ZTxIdPrevoutHash", ...coins.map(point));
  const sequence = digest("ZTxIdSequencHash", ...coins.map(() => last));
  const outputs = digest("ZTxIdOutputsHash", ...out);
  const whole = (transparent: Uint8Array) =>
    digest(join(new TextEncoder().encode("ZcashTxHash_"), little(branch, 4)),
      digest("ZTxIdHeadersHash", header), transparent, digest("ZTxIdSaplingHash"), digest("ZTxIdOrchardHash"));
  const amounts = digest("ZTxTrAmountsHash", ...coins.map((c) => little(c.zats, 8)));
  const scripts = digest("ZTxTrScriptsHash", ...coins.map((c) => sized(c.script)));

  const inputs = await Promise.all(coins.map(async (c) => {
    const mine = digest("Zcash___TxInHash", point(c), little(c.zats, 8), sized(c.script), last);
    const hash = whole(digest("ZTxIdTranspaHash", [1], prevouts, amounts, scripts, sequence, outputs, mine));
    const { r: a, s: b } = await sign({ hash: `0x${Buffer.from(hash).toString("hex")}`, privateKey: key });
    const pair = join(der(a), der(b));
    const signature = sized(join([0x30, pair.length], pair, [1]));
    const unlock = c.redeem ? join(signature, sized(c.redeem)) : join(signature, sized(pub));
    return join(point(c), sized(unlock), last);
  }));
  return {
    raw: join(header, [coins.length], ...inputs, [outs.length], ...out, [0, 0, 0]),
    txid: `0x${Buffer.from(whole(digest("ZTxIdTranspaHash", prevouts, sequence, outputs))).reverse().toString("hex")}`,
  };
}

export function readCoins(body: Uint8Array, script: Uint8Array, redeem?: Uint8Array): Coin[] {
  return messages(body).flatMap((part) => fields(part).get(1) ?? []).map((u) => {
    const f = fields(u as Uint8Array);
    const found = f.get(3)?.[0] as Uint8Array | undefined;
    if (!found || Buffer.compare(found, script)) throw new Error("jawaban Zcash tidak cocok");
    return { txid: f.get(1)![0] as Uint8Array, index: Number(f.get(2)?.[0] ?? 0), zats: f.get(4)![0] as bigint, script, redeem };
  });
}
async function sendZcash(coins: Coin[], outs: Out[]): Promise<Hex> {
  const [info] = messages(await zcash("GetLightdInfo", new Uint8Array()));
  const f = fields(info!);
  if (new TextDecoder().decode(f.get(4)?.[0] as Uint8Array) !== "test") throw new Error("bukan Zcash Testnet");
  const branch = parseInt(new TextDecoder().decode(f.get(6)?.[0] as Uint8Array), 16);
  const { raw, txid } = await buildZcash(secret()!, coins, outs, branch, Number(f.get(7)?.[0]) + 40);
  const [answer] = messages(await zcash("SendTransaction", Uint8Array.from(text(1, raw))));
  const said = fields(answer ?? new Uint8Array());
  if (said.get(1)?.[0]) throw new Error(`Zcash menolak: ${new TextDecoder().decode(said.get(2)?.[0] as Uint8Array)}`);
  return txid;
}
const wallet = () => payToKey(publicKey(secret()!));
const walletAddress = (script: Uint8Array) => base58(`1d25${Buffer.from(script.slice(3, 23)).toString("hex")}`);

/** TAZ dari pesanan yang tiketnya sudah jadi dikembalikan ke dompet server, buat membayar percobaan berikutnya. */
async function recycle(salt: Hex, address: string) {
  const redeem = depositScript(salt, publicKey(secret()!));
  const coins = readCoins(await unspent(address, 20), payToScript(ripemd160(sha(redeem))), redeem);
  const left = coins.reduce((sum, c) => sum + c.zats, 0n) - zcashFee(coins, 1);
  if (coins.length && left > 0n) await sendZcash(coins, [{ zats: left, script: wallet() }]);
}

// Batas percobaan gratis untuk semua orang, dihitung dari jaringan Zcash sendiri karena server ini tidak punya ingatan.
// Yang belum masuk blok belum terhitung, jadi bisa lewat sedikit. Paling banyak sejumlah koin di dompet server.
const HOUR = 48; // blok
const DAY = 1152;
const PER_HOUR = 15;
const PER_DAY = 80;
const KEEP = 20_000_000_000_000_000n; // 0,02 tBNB disisakan buat yang membayar sendiri
/** Tinggi blok tiap transaksi yang membayar alamat setor. Yang isinya cuma pengembalian ke dompet server tidak dihitung. */
export const readSpending = (body: Uint8Array): number[] =>
  messages(body).map(fields).filter((f) => Buffer.from(f.get(1)![0] as Uint8Array).toString("hex").includes("17a914")).map((f) => Number(f.get(2)?.[0] ?? 0));
export const tooManyDemos = (heights: number[], tip: number) =>
  heights.filter((h) => h > tip - HOUR).length >= PER_HOUR || heights.filter((h) => h > tip - DAY).length >= PER_DAY;

/** Pilih koin acak sampai cukup, supaya dua orang yang datang bersamaan jarang memakai koin yang sama. */
export function pickCoins(coins: Coin[], price: bigint, random = Math.random) {
  const rest = [...coins];
  const chosen: Coin[] = [];
  while (rest.length && chosen.length < 8) {
    chosen.push(...rest.splice(Math.floor(random() * rest.length), 1));
    const left = chosen.reduce((sum, c) => sum + c.zats, 0n) - price;
    // Kembalian besar dipecah dua, supaya percobaan berikutnya tidak menunggu satu koin yang sama.
    const pieces = left > 2_000_000n ? 2 : left > zcashFee(chosen, 2) + 10_000n ? 1 : 0;
    const change = left - zcashFee(chosen, 1 + pieces);
    if (change < 0n) continue;
    return { coins: chosen, change: pieces === 2 ? [change / 2n, change - change / 2n] : pieces ? [change] : [] };
  }
  return null;
}

// ------------------------------------------------------------------ tugas

/** Pesanan ZEC untuk tiket-tiket ini, dibaca dari kontrak. */
async function readOrder(commitments: bigint[], targetDesk: Address = desk!, targetPool: Address = pool) {
  const order = zecOrder(commitments);
  const read = (address: Address, functionName: string, args: unknown[]) =>
    pub.readContract({ address, abi: ABI, functionName, args } as never) as Promise<never>;
  const [salt, hash, price]: [Hex, Hex, bigint] = await Promise.all([
    read(targetPool, "orderSalt", [order]), read(targetDesk, "depositHash", [order]), read(targetDesk, "zecPrice", [BigInt(commitments.length)]),
  ]);
  return { order, salt, price, read, hash, used: (await read(targetPool, "orderUsed", [salt])) as boolean, address: await depositAddress(hash) };
}

const SPV_CONFIRMATIONS = 6;

async function spvTicket(body: Record<string, unknown>) {
  const commitments = list(body.commitments, 10).map(number);
  if (![1, 5, 10].includes(commitments.length) || commitments.some((c) => !c || c >= FIELD)) throw new Refused("BadRequest");
  const { order, salt, price, used, address } = await readOrder(commitments, proofDesk, proofPool);
  if (used) return { state: "ticket", desk: "spv" };
  const [seen, height] = await Promise.all([payments(address), tip()]).catch((e) => {
    console.warn("zcash", (e as Error).message);
    throw new Refused("ZcashDown", 502);
  });
  const pick = choosePayment(seen, height, price, SPV_CONFIRMATIONS);
  if (pick.state === "waiting") return { state: "waiting", desk: "spv" };
  const best = pick.payment;
  if (pick.state === "short") return { state: "short", desk: "spv", zcashTx: best.txid.slice(2), zats: String(best.zats) };
  if (pick.state === "confirming") {
    return { state: "confirming", desk: "spv", zcashTx: best.txid.slice(2), confirmations: pick.confirmations, needed: SPV_CONFIRMATIONS };
  }

  const [rawTx, blockHeaderHex, blockInfo] = await Promise.all([
    fetchRawTxById(best.txid),
    zcashJsonRpc<string>("getblockheader", [String(best.height), false]),
    zcashJsonRpc<{ tx: string[] }>("getblock", [String(best.height), 1]),
  ]).catch((e) => {
    console.warn("spv-proof", (e as Error).message);
    throw new Refused("ZcashDown", 502);
  });
  const headerBytes = hex(blockHeaderHex.replace(/^0x/, ""));
  const built = await buildZcashProof(rawTx, blockInfo.tx, headerBytes);
  const contractProof = { ...built.proof, txIndex: BigInt(built.proof.txIndex) };

  const headerHash = await pub.readContract({ address: headerChain, abi: ABI, functionName: "hashHeader", args: [built.proof.blockHeader] });
  const headerConfs = Number(await pub.readContract({ address: headerChain, abi: ABI, functionName: "confirmations", args: [headerHash] }));
  if (headerConfs < SPV_CONFIRMATIONS) {
    return {
      state: "needs_headers",
      desk: "spv",
      zcashTx: best.txid.slice(2),
      blockHeight: best.height,
      headerConfirmations: headerConfs,
      needed: SPV_CONFIRMATIONS,
      proof: built.proof,
      to: proofDesk,
    };
  }

  await pub.readContract({ address: proofDesk, abi: ABI, functionName: "checkPayment", args: [order, contractProof] });
  const calldata = encodeFunctionData({ address: proofDesk, abi: ABI, functionName: "buyWithZecProof", args: [order, contractProof] } as never);
  if (body.broadcast === false || !signer()) {
    return {
      state: "proof_ready",
      desk: "spv",
      zcashTx: best.txid.slice(2),
      blockHeight: best.height,
      proof: built.proof,
      calldata,
      to: proofDesk,
    };
  }

  const receipt = await send({ address: proofDesk, abi: ABI, functionName: "buyWithZecProof", args: [order, contractProof] });
  const [paid] = parseEventLogs({ abi: ABI, eventName: "PaidWithZecProof", logs: receipt.logs });
  await recycle(salt, address).catch((e) => console.warn("daur ulang", (e as Error).message));
  return { state: "ticket", desk: "spv", tx: receipt.transactionHash, zcashTx: best.txid.slice(2), batch: paid && Number(paid.args.id) };
}

async function ticket(body: Record<string, unknown>) {
  if (body.desk === "spv") return spvTicket(body);
  if (!signer()) throw new Refused("Off", 503);
  if (!desk) throw new Refused("Off", 503);
  const commitments = list(body.commitments, 10).map(number);
  if (![1, 5, 10].includes(commitments.length) || commitments.some((c) => !c || c >= FIELD)) throw new Refused("BadRequest");
  const { order, salt, price, read, used, address } = await readOrder(commitments);
  if (used) return { state: "ticket", desk: "zecdesk" };
  const [seen, height] = await Promise.all([payments(address), tip()]).catch((e) => {
    console.warn("zcash", (e as Error).message);
    throw new Refused("ZcashDown", 502);
  });
  const pick = choosePayment(seen, height, price);
  if (pick.state === "waiting") return { state: "waiting" };
  const best = pick.payment;
  if (pick.state === "short") return { state: "short", zcashTx: best.txid.slice(2), zats: String(best.zats) };
  if (pick.state === "confirming")
    return { state: "confirming", zcashTx: best.txid.slice(2), confirmations: pick.confirmations, needed: CONFIRMATIONS };
  const digest = await read(desk, "paymentDigest", [salt, best.txid, best.zats]);
  const signature = await signer()!.sign({ hash: digest });
  const receipt = await send({ address: desk, abi: ABI, functionName: "buyWithZec", args: [order, best.txid, best.zats, signature] });
  const [paid] = parseEventLogs({ abi: ABI, eventName: "PaidWithZec", logs: receipt.logs });
  await recycle(salt, address).catch((e) => console.warn("daur ulang", (e as Error).message)); // tiketnya sudah jadi, jadi ini boleh gagal
  return { state: "ticket", tx: receipt.transactionHash, zcashTx: best.txid.slice(2), batch: paid && Number(paid.args.id) };
}

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const paying = new Map<string, Promise<Hex>>(); // supaya klik ganda tidak membayar dua kali

/** Bayar satu tiket dengan TAZ milik Payung. Sesudah ini jalurnya sama persis dengan pembayaran orang lain. */
async function demo(body: Record<string, unknown>) {
  if (!desk) throw new Refused("Off", 503);
  const commitments = list(body.commitments, 1).map(number);
  if (!commitments[0] || commitments[0] >= FIELD) throw new Refused("BadRequest");
  const { salt, price, hash, used, address } = await readOrder(commitments);
  if (used) throw new Refused("OrderAlreadyUsed", 409);
  const script = wallet();
  const pay = async (): Promise<Hex> => {
    const mine = await walletAddress(script);
    const height = await tip();
    const block = (h: number) => text(1, Uint8Array.from([8, ...varint(h)]));
    const since = Uint8Array.from([...block(height - DAY), ...text(2, Uint8Array.from([8, ...varint(height)]))]);
    const [before, spent, coins, gas] = await Promise.all([
      payments(address), zcash("GetTaddressTxids", Uint8Array.from([...text(1, mine), ...text(2, since)])),
      unspent(mine, 50), pub.getBalance({ address: signer()!.address }),
    ]);
    const enough = before.find((p) => p.zats >= price); // kiriman kecil dari orang lain tidak dihitung sebagai bayar
    if (enough) return enough.txid;
    if (gas < KEEP || tooManyDemos(readSpending(spent), height)) throw new Refused("DemoLimit", 429);
    for (let left = 2; ; left--) {
      const pick = pickCoins(readCoins(coins, script), price);
      if (!pick) throw new Refused("DemoLimit", 429);
      try {
        return await sendZcash(pick.coins, [{ zats: price, script: payToScript(hex(hash.slice(2))) }, ...pick.change.map((zats) => ({ zats, script }))]);
      } catch (e) {
        // Koinnya baru saja dipakai orang lain dan belum masuk blok. Coba koin lain.
        if (!/already spent/.test((e as Error).message)) throw e;
        if (!left) throw new Refused("DemoBusy", 429);
      }
    }
  };
  const job = paying.get(salt) ?? pay();
  if (paying.size > 1000) paying.clear();
  paying.set(salt, job);
  try {
    return { zcashTx: (await job).slice(2) };
  } catch (e) {
    paying.delete(salt);
    if (e instanceof Refused) throw e;
    console.warn("zcash", (e as Error).message);
    throw new Refused("ZcashDown", 502);
  }
}

async function claim(body: Record<string, unknown>) {
  if (!signer()) throw new Refused("Off", 503);
  const id = batchId(body.batch);
  const to = body.to as Address;
  const targetPool = body.desk === "spv" ? proofPool : pool;
  if (typeof to !== "string" || !isAddress(to, { strict: false }) || to === zeroAddress) throw new Refused("BadRequest");
  const args = list(body.proofs, 10).map((x) => {
    const p = (x ?? {}) as Record<string, unknown>;
    const points = list(p.points, 8).map(number);
    if (points.length !== 8 || !Number.isInteger(p.depth)) throw new Refused("BadRequest");
    return [id, to, zeroAddress, 0n, {
      merkleTreeDepth: BigInt(p.depth as number), merkleTreeRoot: number(p.root), nullifier: number(p.nullifier),
      message: number(p.message), scope: number(p.scope), points,
    }] as const;
  });
  // Dicoba satu per satu dulu, supaya sebab penolakannya jelas.
  for (const a of args) await pub.simulateContract({ address: targetPool, abi: ABI, functionName: "claim", args: a as never, account: signer()! });
  if (args.length === 1) return { tx: (await send({ address: targetPool, abi: ABI, functionName: "claim", args: args[0] })).transactionHash };
  const calls = args.map((a) => ({ target: targetPool, allowFailure: false, callData: encodeFunctionData({ abi: ABI, functionName: "claim", args: a as never }) }));
  return { tx: (await send({ address: MULTICALL, abi: MULTI, functionName: "aggregate3", args: [calls] })).transactionHash };
}

async function finish(body: Record<string, unknown>) {
  if (!signer()) throw new Refused("Off", 503);
  const ratio = body.ratio;
  if (typeof ratio !== "number" || !(ratio > 0 && ratio <= 3)) throw new Refused("BadRequest");
  const target = body.desk === "spv" ? proofDesk : (desk ?? (contracts.TestnetDesk!.address as Address));
  return { tx: (await send({ address: target, abi: ABI, functionName: "finish", args: [batchId(body.batch), (START_PRICE * BigInt(Math.round(ratio * 1e6))) / 1_000_000n] })).transactionHash };
}

// ------------------------------------------------------------------ pintu masuk

const JOBS = { ticket, spv_ticket: spvTicket, claim, finish, demo };
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });

// Rem kasar per alamat internet, hanya di ingatan. Batas sebenarnya adalah saldo tBNB server yang kecil.
const hits = new Map<string, { n: number; until: number }>();
function tooMany(request: Request) {
  const who = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "?";
  const now = Date.now();
  if (hits.size > 5000) hits.clear();
  const h = hits.get(who);
  if (!h || h.until < now) return hits.set(who, { n: 1, until: now + 60_000 }), false;
  return ++h.n > 40;
}

const alive = async () => {
  const account = signer();
  return Boolean(account) && (await pub.getBalance({ address: account!.address })) >= LOW;
};

/** Apakah server siap, dan alamat mana yang mengirim transaksinya. */
export async function GET(): Promise<Response> {
  const on = await alive().catch(() => false);
  return reply({ on, zec: on && Boolean(desk), spv: Boolean(proofDesk), address: signer()?.address ?? null });
}

export async function POST(request: Request): Promise<Response> {
  try {
    if (tooMany(request)) throw new Refused("TooMany", 429);
    const text = await request.text();
    if (text.length > 20_000) throw new Refused("BadRequest", 413);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Refused("BadRequest");
    }
    const job = typeof body?.job === "string" && Object.hasOwn(JOBS, body.job) ? JOBS[body.job as keyof typeof JOBS] : null;
    if (!job) throw new Refused("BadRequest");
    if (body.job === "demo" && !signer()) throw new Refused("Off", 503);
    return reply(await job(body));
  } catch (e) {
    if (e instanceof Refused) return reply({ error: e.message }, e.status);
    const revert = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert) return reply({ error: (revert as ContractFunctionRevertedError).data?.errorName ?? "Reverted" }, 409);
    console.error((e as { shortMessage?: string }).shortMessage ?? (e as Error).message);
    return reply({ error: "ServerDown" }, 502);
  }
}
