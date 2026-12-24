// Satu-satunya server Payung. Tidak menyimpan apa pun. Tugasnya tiga, semuanya di BSC Testnet:
//   ticket  melihat pembayaran TAZ di Zcash Testnet, menandatanganinya, lalu membuat tiketnya
//   claim   mengirim bukti klaim, supaya dompet pembeli tidak muncul saat uangnya diambil
//   finish  menyelesaikan rombongan uji
// Kuncinya hanya memegang tBNB. Tiket dan uang pemegang tiket tidak bisa disentuh dari sini.
import {
  createPublicClient, createWalletClient, encodeFunctionData, fallback, http, isAddress, parseAbi, parseEventLogs, zeroAddress,
  BaseError, ContractFunctionRevertedError, type Address, type Hex, type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import data from "../src/deployment.json" with { type: "json" };

const ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct SemaphoreProof { uint256 merkleTreeDepth; uint256 merkleTreeRoot; uint256 nullifier; uint256 message; uint256 scope; uint256[8] points; }",
  "function depositHash(Order order) view returns (bytes20)",
  "function paymentDigest(bytes32 salt, bytes32 zcashTx, uint64 zats) view returns (bytes32)",
  "function zecPrice(uint256 tickets) view returns (uint64)",
  "function orderSalt(Order order) view returns (bytes32)",
  "function orderUsed(bytes32 salt) view returns (bool)",
  "function buyWithZec(Order order, bytes32 zcashTx, uint64 zats, bytes signature) returns (uint256 id)",
  "event PaidWithZec(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint64 zats)",
  "function finish(uint256 id, uint256 endPrice)",
  "function claim(uint256 id, address to, address relayer, uint256 fee, SemaphoreProof proof)",
  "error WrongState()", "error TooEarly()", "error TooLate()", "error SoldOut()", "error TicketAlreadyUsed()",
  "error InvalidProof()", "error WrongProofTarget()", "error NothingToPay()", "error BadPack()",
  "error OrderAlreadyUsed()", "error NotEnoughZec()", "error NotFromWatcher()",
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
const rpc = process.env.PAYUNG_RPC;
const urls = rpc ? [rpc] : ["https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org"];
const transport = fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 })));
const pub = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 1000 });

function signer() {
  const key = `0x${(process.env.PAYUNG_SERVER_KEY ?? "").trim().replace(/^0x/, "")}`;
  return /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex) : null;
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
export async function depositAddress(hash: Hex): Promise<string> {
  const body = Buffer.from(`1cba${hash.slice(2)}`, "hex");
  const all = Buffer.concat([body, (await sha256(await sha256(body))).slice(0, 4)]);
  let n = BigInt(`0x${all.toString("hex")}`);
  let out = "";
  for (; n; n /= 58n) out = DIGITS[Number(n % 58n)] + out;
  return out;
}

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
  if (!/grpc-status:\s*0\b/i.test(trailer)) throw new Error("Zcash Testnet menolak");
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
export function choosePayment(list: Payment[], tip: number, price: bigint) {
  const deep = (p: Payment) => (p.height > 0 ? Math.max(0, tip - p.height + 1) : 0);
  // Satu tiket menunjuk satu transaksi, jadi pembayaran yang dicicil tidak dijumlahkan.
  const best = list.reduce<Payment | null>((a, b) => (!a || b.zats > a.zats ? b : a), null);
  if (!best) return { state: "waiting" as const };
  const enough = list.filter((p) => p.zats >= price).sort((a, b) => deep(b) - deep(a))[0];
  if (!enough) return { state: "short" as const, payment: best };
  return { state: deep(enough) >= CONFIRMATIONS ? "paid" as const : "confirming" as const, payment: enough, confirmations: deep(enough) };
}

async function zcash(method: string, ask: Uint8Array): Promise<Uint8Array> {
  const response = await fetch(`${ZCASH}/cash.z.wallet.sdk.rpc.CompactTxStreamer/${method}`, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, 0, ask.length, ...ask]),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Zcash Testnet ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
/** Pembayaran yang sudah masuk blok. */
async function payments(address: string): Promise<Payment[]> {
  const name = new TextEncoder().encode(address);
  const ask = Uint8Array.from([10, name.length, ...name, 16, ...varint(FROM_BLOCK), 24, 20]);
  return readPayments(await zcash("GetAddressUtxos", ask), address);
}
const tip = async () => readHeight(await zcash("GetLatestBlock", new Uint8Array()));

// ------------------------------------------------------------------ tugas

async function ticket(body: Record<string, unknown>) {
  if (!desk) throw new Refused("Off", 503);
  const commitments = list(body.commitments, 10).map(number);
  if (![1, 5, 10].includes(commitments.length)) throw new Refused("BadRequest");
  const order = zecOrder(commitments);
  const read = (address: Address, functionName: string, args: unknown[]) =>
    pub.readContract({ address, abi: ABI, functionName, args } as never) as Promise<never>;
  const [salt, hash, price]: [Hex, Hex, bigint] = await Promise.all([
    read(pool, "orderSalt", [order]), read(desk, "depositHash", [order]), read(desk, "zecPrice", [BigInt(commitments.length)]),
  ]);
  if (await read(pool, "orderUsed", [salt])) return { state: "ticket" };
  const address = await depositAddress(hash);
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
  return { state: "ticket", tx: receipt.transactionHash, zcashTx: best.txid.slice(2), batch: paid && Number(paid.args.id) };
}

async function claim(body: Record<string, unknown>) {
  const id = batchId(body.batch);
  const to = body.to as Address;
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
  for (const a of args) await pub.simulateContract({ address: pool, abi: ABI, functionName: "claim", args: a as never, account: signer()! });
  if (args.length === 1) return { tx: (await send({ address: pool, abi: ABI, functionName: "claim", args: args[0] })).transactionHash };
  const calls = args.map((a) => ({ target: pool, allowFailure: false, callData: encodeFunctionData({ abi: ABI, functionName: "claim", args: a as never }) }));
  return { tx: (await send({ address: MULTICALL, abi: MULTI, functionName: "aggregate3", args: [calls] })).transactionHash };
}

async function finish(body: Record<string, unknown>) {
  const ratio = body.ratio;
  if (typeof ratio !== "number" || !(ratio > 0 && ratio <= 3)) throw new Refused("BadRequest");
  const target = desk ?? (contracts.TestnetDesk!.address as Address);
  return { tx: (await send({ address: target, abi: ABI, functionName: "finish", args: [batchId(body.batch), (START_PRICE * BigInt(Math.round(ratio * 1e6))) / 1_000_000n] })).transactionHash };
}

// ------------------------------------------------------------------ pintu masuk

const JOBS = { ticket, claim, finish };
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Rem kasar per alamat internet, hanya di ingatan. Batas sebenarnya adalah saldo tBNB server yang kecil.
const hits = new Map<string, { n: number; until: number }>();
function tooMany(request: Request) {
  const who = request.headers.get("x-real-ip") ?? "?";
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
  return reply({ on, zec: on && Boolean(desk), address: signer()?.address ?? null });
}

export async function POST(request: Request): Promise<Response> {
  try {
    if (tooMany(request)) throw new Refused("TooMany", 429);
    if (!signer()) throw new Refused("Off", 503);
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
    return reply(await job(body));
  } catch (e) {
    if (e instanceof Refused) return reply({ error: e.message }, e.status);
    const revert = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (revert) return reply({ error: (revert as ContractFunctionRevertedError).data?.errorName ?? "Reverted" }, 409);
    console.error((e as { shortMessage?: string }).shortMessage ?? (e as Error).message);
    return reply({ error: "ServerDown" }, 502);
  }
}
