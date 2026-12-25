// Hanya tes kontrak yang dipakai situs. Meja ZecProofDesk terpasang tapi belum dipakai situs, jadi tidak ikut dihitung.
// Menulis nama tes kontrak yang lulus ke src/tests.json: npm run tests-list -- <folder kontrak>
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const cwd = process.argv[2] ?? "../contracts";
const report = JSON.parse(execFileSync("forge", ["test", "--json", "--no-match-path", "{test/zcash/*,test/ZecProof*.t.sol}"], { cwd, encoding: "utf8", maxBuffer: 1 << 28 }));
const tests = Object.values(report).flatMap((suite) => Object.entries(suite.test_results));
const failed = tests.filter(([, t]) => t.status !== "Success");
if (failed.length) throw new Error(`Ada tes yang gagal: ${failed.map(([name]) => name).join(", ")}`);
const names = tests.map(([name]) => name.replace(/\(.*$/, "")).sort();
writeFileSync(new URL("../src/tests.json", import.meta.url), JSON.stringify(names) + "\n");
console.log(`${names.length} tes lulus`);
