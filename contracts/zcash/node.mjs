// Data Zcash Testnet dari dua server publik. Hash dan waktu blok dari lightwalletd, kepala blok utuh dari Tatum.
// Tatum tanpa daftar dibatasi 5 permintaan per menit, jadi kalau ditolak skrip ini menunggu.
const LIGHT = "https://zcash-testnet.chainsafe.dev/cash.z.wallet.sdk.rpc.CompactTxStreamer/";
const NODE = "https://zcash-testnet.gateway.tatum.io";

const varint = (n) => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
function fields(b) {
  const out = new Map();
  let i = 0;
  const number = () => {
    for (let s = 0n, k = 0n; ; k += 7n) {
      const x = b[i++];
      s |= BigInt(x & 127) << k;
      if (!(x & 128)) return s;
    }
  };
  while (i < b.length) {
    const tag = Number(number()), id = tag >> 3;
    if ((tag & 7) === 0) out.set(id, number());
    else if ((tag & 7) === 2) {
      const n = Number(number());
      out.set(id, b.subarray(i, (i += n)));
    } else throw new Error("jawaban Zcash tidak terbaca");
  }
  return out;
}
async function light(method, ask) {
  const r = await fetch(LIGHT + method, {
    method: "POST", headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
    body: Uint8Array.from([0, 0, 0, ask.length >> 8, ask.length & 255, ...ask]),
  });
  const b = Buffer.from(await r.arrayBuffer()), out = [];
  for (let i = 0; i + 5 <= b.length; ) {
    const n = b.readUInt32BE(i + 1);
    if (!(b[i] & 128)) out.push(fields(b.subarray(i + 5, i + 5 + n)));
    i += 5 + n;
  }
  if (!out.length) throw new Error(`${method}: server Zcash tidak menjawab`);
  return out;
}
export const tipHeight = async () => Number((await light("GetLatestBlock", []))[0].get(1));

/** Hash (urutan di dalam blok), induk, dan waktu blok `from` sampai `to`. */
export async function blocks(from, to) {
  const id = (h) => [varint(h).length + 1, 8, ...varint(h)];
  const list = await light("GetBlockRange", [10, ...id(from), 18, ...id(to)]);
  return list.map((f) => ({ height: Number(f.get(2)), hash: `0x${f.get(3).toString("hex")}`, parent: `0x${f.get(4).toString("hex")}`, time: Number(f.get(5)) }));
}
/** Transaksi mentah dan tinggi bloknya. Tinggi 0 berarti belum masuk blok. */
export async function transaction(txid) {
  const [f] = await light("GetTransaction", [26, 32, ...Buffer.from(txid, "hex").reverse()]);
  const height = Number(f.get(2) ?? 0n);
  return { raw: f.get(1), height: height > 1e9 ? 0 : height };
}
async function node(method, params) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(NODE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (r.status === 429) {
      await new Promise((ok) => setTimeout(ok, (Number(r.headers.get("retry-after")) || 60) * 1000));
      continue;
    }
    const { result, error } = await r.json();
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  }
  throw new Error("server Zcash terus menolak");
}
/** Kepala blok utuh, 1487 byte. */
export const header = async (height) => Buffer.from(await node("getblockheader", [String(height), false]), "hex");
/** Nomor semua transaksi di satu blok. */
export const txids = async (height) => (await node("getblock", [String(height), 1])).tx;
