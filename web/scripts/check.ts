// Cek semua bukti dari terminal, tanpa dompet: npm run check
// Cek satu pembayaran ZEC: npm run check -- 0x<nomor transaksi BSC Testnet>
import { checks, checkZec, zecRounds, type Finding } from "../src/evidence.ts";

const hash = process.argv[2];
const jobs = hash
  ? [{ title: "ZEC payment", run: () => checkZec(hash) }]
  : [...checks.map((c) => ({ title: c.title[0], run: c.run })), ...zecRounds.map((h) => ({ title: `ZEC payment ${h}`, run: () => checkZec(h) }))];

let bad = 0;
for (const { title, run } of jobs) {
  const f: Finding = await run().catch((e) => ({ ok: false, text: [`No answer: ${(e as Error).message.split("\n")[0]}`, ""] }));
  if (!f.ok) bad++;
  console.log(`${f.ok ? "PASS" : "FAIL"}  ${title}\n      ${f.text[0]}`);
  for (const l of f.links ?? []) console.log(`      ${l.name[0]}: ${l.url}`);
}
if (!hash && !zecRounds.length) console.log("NOTE  No test ZEC payment is on record yet.");
console.log(`\n${jobs.length - bad} of ${jobs.length} passed. Read from public nodes, not from Payung's server.`);
process.exitCode = bad ? 1 : 0;
