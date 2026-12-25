// Susun bukti pembayaran Zcash untuk ZecProofDesk dari transaksi mentahnya (versi 5 dan 6, ZIP 244 dan ZIP 229).
import { createHash } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2b";

const h2 = (name, ...parts) => Buffer.from(blake2b(Buffer.concat(parts), { dkLen: 32, personalization: Buffer.from(name) }));
const sha = (b) => createHash("sha256").update(b).digest();
const dsha = (...parts) => sha(sha(Buffer.concat(parts)));
const hex = (b) => `0x${b.toString("hex")}`;
export const flip = (id) => Buffer.from(id.replace(/^0x/, ""), "hex").reverse();

function reader(b) {
  let at = 0;
  const take = (n) => {
    if (at + n > b.length) throw new Error("transaksi terpotong");
    return b.subarray(at, (at += n));
  };
  const count = () => {
    const n = take(1)[0];
    if (n < 0xfd) return n;
    if (n === 0xfd) return take(2).readUInt16LE();
    if (n === 0xfe) return take(4).readUInt32LE();
    throw new Error("jumlah terlalu besar");
  };
  return { take, count, done: () => at === b.length, at: () => at, from: (a) => b.subarray(a, at) };
}

/** Bagian Orchard atau Ironwood. Yang masuk nomor transaksi hanya isinya, bukan bukti dan tanda tangannya. */
function actions(r, names, withAnchor) {
  const n = r.count();
  if (!n) return h2(names[0]);
  const list = Array.from({ length: n }, () => ({ cv: r.take(32), nf: r.take(32), rk: r.take(32), cmx: r.take(32), epk: r.take(32), enc: r.take(580), out: r.take(80) }));
  const flags = r.take(1), balance = r.take(8), anchor = r.take(32);
  r.take(r.count()); // bukti
  r.take(64 * n + 64); // tanda tangan
  return h2(names[0],
    h2(names[1], ...list.flatMap((a) => [a.nf, a.cmx, a.epk, a.enc.subarray(0, 52)])),
    h2(names[2], ...list.map((a) => a.enc.subarray(52, 564))),
    h2(names[3], ...list.flatMap((a) => [a.cv, a.rk, a.enc.subarray(564), a.out])),
    flags, balance, ...(withAnchor ? [anchor] : []));
}

/** Pecah transaksi menjadi bagian yang dibutuhkan kontrak, plus nomornya (urutan di dalam blok). */
export function readTx(raw) {
  const r = reader(raw);
  const txHeader = r.take(20);
  const version = txHeader.readUInt32LE() & 0x7fffffff;
  if (version !== 5 && version !== 6) throw new Error(`transaksi versi ${version} belum didukung`);
  const points = [], sequences = [];
  for (let n = r.count(); n; n--) {
    points.push(r.take(36));
    r.take(r.count());
    sequences.push(r.take(4));
  }
  const outs = r.count(), start = r.at();
  for (let n = outs; n; n--) { r.take(8); r.take(r.count()); }
  const outputs = r.from(start);
  if (r.count() || r.count()) throw new Error("transaksi Sapling belum didukung");
  const six = version === 6;
  const rest = [h2("ZTxIdSaplingHash"), actions(r, [six ? "ZTxIdOrchardH_v6" : "ZTxIdOrchardHash", "ZTxIdOrcActCHash", "ZTxIdOrcActMHash", "ZTxIdOrcActNHash"], !six)];
  if (six) rest.push(actions(r, ["ZTxIdIronwd_H_v6", "ZTxIdIrnActCH_v6", "ZTxIdIrnActMH_v6", "ZTxIdIrnActNH_v6"], false));
  if (!r.done()) throw new Error("ada sisa data di transaksi");
  const prevoutsDigest = h2("ZTxIdPrevoutHash", ...points), sequenceDigest = h2("ZTxIdSequencHash", ...sequences);
  const transparent = h2("ZTxIdTranspaHash", prevoutsDigest, sequenceDigest, h2("ZTxIdOutputsHash", outputs));
  const id = Buffer.from(blake2b(Buffer.concat([h2("ZTxIdHeadersHash", txHeader), transparent, ...rest]), {
    dkLen: 32, personalization: Buffer.concat([Buffer.from("ZcashTxHash_"), txHeader.subarray(8, 12)]),
  }));
  return { id, shielded: !points.length, parts: { txHeader: hex(txHeader), prevoutsDigest: hex(prevoutsDigest), sequenceDigest: hex(sequenceDigest), outputs: hex(outputs), transparentTail: "0x", rest: hex(Buffer.concat(rest)) } };
}

/** Jalur dari satu transaksi ke akar Merkle bloknya. `ids` memakai urutan di dalam blok. */
export function merkle(ids, index) {
  const path = [];
  let row = ids;
  for (let i = index; row.length > 1; i >>= 1) {
    if (row.length % 2) row = [...row, row.at(-1)];
    path.push(hex(row[i ^ 1]));
    row = Array.from({ length: row.length / 2 }, (_, k) => dsha(row[2 * k], row[2 * k + 1]));
  }
  return { path, root: row[0] };
}

/**
 * @param raw transaksi mentah
 * @param txids nomor semua transaksi di bloknya, seperti yang ditulis penjelajah blok
 * @param header kepala blok utuh, 1487 byte
 */
export function buildProof(raw, txids, header) {
  const tx = readTx(raw);
  const ids = txids.map(flip);
  const index = ids.findIndex((x) => x.equals(tx.id));
  if (index < 0) throw new Error("nomor transaksi tidak ada di blok ini");
  const { path, root } = merkle(ids, index);
  if (!root.equals(header.subarray(36, 68))) throw new Error("akar Merkle tidak cocok dengan kepala blok");
  return { txid: hex(Buffer.from(tx.id).reverse()), shielded: tx.shielded, proof: { blockHeader: hex(header), txIndex: BigInt(index), merklePath: path, ...tx.parts } };
}
