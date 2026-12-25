// Titik awal untuk ZcashHeaderChain: 113 blok terakhir sampai `tinggi`.
//   node zcash/checkpoint.mjs [tinggi]
// lightwalletd tidak memberi tingkat kesulitan (bits), jadi dihitung ulang dari blok di test/zcash/fixtures/live_testnet.json
// dengan aturan Zcash yang sama dengan Difficulty.sol. Hash setiap blok lalu harus memenuhi kesulitan hasil hitungan itu.
import { readFileSync, writeFileSync } from "node:fs";
import { blocks, header, tipHeight } from "./node.mjs";

const here = (f) => new URL(f, import.meta.url);
const start = JSON.parse(readFileSync(here("../test/zcash/fixtures/live_testnet.json"), "utf8"));
const LIMIT = BigInt(start.powLimit), W = start.window, SPAN = W + 11;

const target = (bits) => {
  const size = bits >>> 24, word = BigInt(bits & 0x7fffff);
  return size <= 3 ? word >> BigInt(8 * (3 - size)) : word << BigInt(8 * (size - 3));
};
const compact = (t) => {
  let size = Math.ceil(t.toString(16).length / 2);
  let word = size <= 3 ? t << BigInt(8 * (3 - size)) : t >> BigInt(8 * (size - 3));
  if (word & 0x800000n) [word, size] = [word >> 8n, size + 1];
  return Number((BigInt(size) << 24n) | word);
};
const median = (list) => list.map((b) => b.time).sort((a, b) => a - b)[5];
function nextBits(chain, time) {
  const n = chain.length;
  if (time > chain[n - 1].time + start.minDifficultyGap) return compact(LIMIT);
  const mean = chain.slice(-W).reduce((sum, b) => sum + target(b.bits), 0n) / BigInt(W);
  const span = W * start.spacing;
  let actual = span + Math.trunc((median(chain.slice(-11)) - median(chain.slice(n - W - 11, n - W)) - span) / 4);
  actual = Math.min(Math.trunc((span * 132) / 100), Math.max(Math.trunc((span * 84) / 100), actual));
  const each = mean / BigInt(span);
  return compact(each > LIMIT / BigInt(actual) ? LIMIT : each * BigInt(actual));
}

const chain = start.checkpointHashes.map((hash, i) => {
  const both = BigInt(start.checkpointTimeBits[i]);
  return { height: start.checkpointHeight - SPAN + 1 + i, hash, time: Number(both >> 32n), bits: Number(both & 0xffffffffn) };
});
const end = Number(process.argv[2] ?? (await tipHeight()) - 10);
for (let from = chain.at(-1).height + 1; from <= end; from += 1000)
  for (const b of await blocks(from, Math.min(end, from + 999))) {
    const last = chain.at(-1);
    if (b.parent !== last.hash || b.height !== last.height + 1) throw new Error(`rantai putus di blok ${b.height}`);
    const bits = nextBits(chain, b.time);
    if (BigInt(`0x${Buffer.from(b.hash.slice(2), "hex").reverse().toString("hex")}`) > target(bits)) throw new Error(`blok ${b.height} tidak memenuhi kesulitannya`);
    chain.push({ height: b.height, hash: b.hash, time: b.time, bits });
  }
const real = (await header(end)).readUInt32LE(104);
if (real !== chain.at(-1).bits) throw new Error("bits tidak sama dengan kepala blok asli");
const last = chain.slice(-SPAN);
writeFileSync(here("checkpoint.json"), JSON.stringify({
  params: { powLimit: start.powLimit, window: W, spacing: start.spacing, minDifficultyGap: start.minDifficultyGap },
  height: end, hashes: last.map((b) => b.hash), timeBits: last.map((b) => String((BigInt(b.time) << 32n) | BigInt(b.bits))),
}, null, 1) + "\n");
console.log(`titik awal blok ${end}, bits ${real.toString(16)} cocok dengan blok asli`);
