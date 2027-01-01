// Membaca satu transaksi Zcash Testnet langsung dari node publik, tanpa server Payung.
const LIGHT = "https://zcash-testnet.chainsafe.dev/cash.z.wallet.sdk.rpc.CompactTxStreamer/";
const NODE = `${LIGHT}GetTransaction`;

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** Read the block height (field 1 varint) from a lightwalletd BlockID protobuf message. */
export function readBlockHeight(message: Uint8Array): number {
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
    else if (wire === 2) {
      const size = varint();
      i += size;
    } else throw new Error("protobuf");
  }
  throw new Error("Zcash tip height missing");
}

/** Read the current Zcash Testnet tip height directly from public lightwalletd (no server). */
export async function getZcashTipHeight(): Promise<number> {
  const response = await fetch(`${LIGHT}GetLatestBlock`, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, 0, 0]),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Zcash Testnet ${response.status}`);
  return readBlockHeight(firstMessage(new Uint8Array(await response.arrayBuffer())));
}

/** Isi pesan pertama dari jawaban gRPC-web. */
export function firstMessage(body: Uint8Array): Uint8Array {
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
  if (!message || !done) throw new Error("Zcash Testnet tidak mengenal transaksi ini");
  return message;
}

/** RawTransaction dari lightwalletd: kolom 1 isi transaksi, kolom 2 tinggi blok. */
export function readRaw(message: Uint8Array): { data: Uint8Array; height: number } {
  let i = 0;
  const number = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      const b = message[i++];
      if (b === undefined) throw new Error("protobuf");
      n += (b & 127) * scale;
      if (b < 128) return n;
    }
  };
  let data = new Uint8Array();
  let height = 0;
  while (i < message.length) {
    const tag = number();
    if (tag === 10) {
      const size = number();
      data = message.slice(i, (i += size));
    } else if (tag === 16) height = number();
    else throw new Error("protobuf");
  }
  // Transaksi yang belum masuk blok datang dengan tinggi 0 atau 2^64-1.
  return { data, height: height > 0 && height < 1e9 ? height : 0 };
}

export interface ZcashTx {
  /** Benar kalau dananya keluar dari saldo privat: tanpa masukan publik, dan bukan hadiah penambang. */
  shielded: boolean;
  outputs: { script: string; zats: bigint }[];
}
class Reader {
  at = 0;
  private bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  take(n: number): Uint8Array {
    const part = this.bytes.subarray(this.at, (this.at += n));
    if (part.length !== n) throw new Error("transaksi Zcash terpotong");
    return part;
  }
  number(size: number): bigint {
    return this.take(size).reduceRight((n, b) => n * 256n + BigInt(b), 0n);
  }
  size(): number {
    const first = Number(this.number(1));
    return first < 253 ? first : Number(this.number(first === 253 ? 2 : first === 254 ? 4 : 8));
  }
}
function transparent(r: Reader): ZcashTx {
  const inputs = r.size();
  for (let n = 0; n < inputs; n++) {
    r.take(36);
    r.take(r.size() + 4);
  }
  return { shielded: inputs === 0, outputs: outputs(r) };
}
const outputs = (r: Reader) => {
  const list: ZcashTx["outputs"] = [];
  for (let n = r.size(); n > 0; n--) list.push({ zats: r.number(8), script: toHex(r.take(r.size())) });
  return list;
};
/** Bagian publik transaksi Zcash versi 4 sampai 7. Versi lain ditolak, bukan ditebak. */
export function parseTx(tx: Uint8Array): ZcashTx {
  const r = new Reader(tx);
  const version = `${r.number(4).toString(16)}:${r.number(4).toString(16)}`;
  if (version === "80000004:892f2085") return transparent(r);
  if (version === "80000005:26a7270a" || version === "80000006:d884b698") {
    r.take(12); // cabang aturan, waktu kunci, batas blok
    return transparent(r);
  }
  if (version !== "80000007:8787a320") throw new Error("versi transaksi Zcash belum dikenal");
  // Versi 7 (ZIP 248): perubahan nilai, lalu bungkusan bernomor. Bungkusan 0 adalah bagian publik.
  r.take(8); // cabang aturan, batas blok
  const found: ZcashTx = { shielded: true, outputs: [] };
  for (let n = r.size(); n > 0; n--) r.size(), r.size(), r.take(8);
  for (let n = r.size(); n > 0; n--) {
    const kind = r.size();
    const variant = r.size();
    const bundle = new Reader(r.take(r.size()));
    if (kind === 1) found.shielded = false; // hadiah penambang juga tidak punya masukan
    if (kind !== 0) continue;
    if (variant !== 0) throw new Error("bungkusan publik belum dikenal");
    const inputs = bundle.size();
    bundle.take(inputs * 40);
    found.outputs = outputs(bundle);
    if (inputs + bundle.size() > 0) found.shielded = false; // ditambah masukan publik pascakuantum
  }
  return found;
}

/** Jumlah yang diterima satu alamat P2SH dalam transaksi ini. `hash` 20 byte dari kontrak. */
export const paidTo = (tx: ZcashTx, hash: string) =>
  tx.outputs.filter((o) => o.script === `a914${hash.replace(/^0x/, "").toLowerCase()}87`).reduce((sum, o) => sum + o.zats, 0n);

/** `id` dalam urutan penjelajah blok. */
export async function getZcashTx(id: string): Promise<ZcashTx & { height: number }> {
  const hash = fromHex(id.replace(/^0x/, "")).reverse();
  const ask = Uint8Array.from([26, 32, ...hash]);
  const response = await fetch(NODE, {
    method: "POST",
    headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, 0, ask.length, ...ask]),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Zcash Testnet ${response.status}`);
  const { data, height } = readRaw(firstMessage(new Uint8Array(await response.arrayBuffer())));
  return { ...parseTx(data), height };
}
