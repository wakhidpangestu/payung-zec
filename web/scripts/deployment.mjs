// Menyalin hasil pemasangan testnet ke web: npm run deployment -- <bsc-testnet.json>
// Kunci tiket percobaan (round.tickets) sengaja dibuang, jangan sampai ikut ke situs.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) throw new Error("Pakai: npm run deployment -- <bsc-testnet.json>");
const { chainId, block, contracts, verified, round } = JSON.parse(readFileSync(file, "utf8"));
if (chainId !== 97) throw new Error(`Bukan BSC Testnet: chainId ${chainId}`);
const { batch, buys, finish, claims, payout, at, zec } = round ?? {};
const out = { chainId, block, contracts, verified, round: { batch, buys, finish, claims, payout, at, zec } };
writeFileSync(new URL("../src/deployment.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`Tersimpan: ${Object.keys(contracts).length} kontrak, blok ${block}`);
