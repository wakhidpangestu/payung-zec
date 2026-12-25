// Susun kontrak testnet dengan solc dan simpan masukan persisnya, supaya kodenya bisa diverifikasi di Sourcify dan BscScan.
//   SOLC=/lokasi/solc node deploy/build.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

process.chdir(new URL("..", import.meta.url).pathname);
export const POSEIDON = "0x3333333C0A88F9BE4fd23ed0536F9B6c427e3B93"; // alamat resmi poseidon-solidity
const POSEIDON_FILE = "node_modules/poseidon-solidity/PoseidonT3.sol";
const solc = process.env.SOLC ?? "solc";
const TARGETS = {
  SemaphoreVerifier: "node_modules/@semaphore-protocol/contracts/base/SemaphoreVerifier.sol",
  Semaphore: "node_modules/@semaphore-protocol/contracts/Semaphore.sol",
  TestUSDT: "src/TestnetDesk.sol",
  ZecDesk: "src/ZecDesk.sol",
  PayungPool: "src/PayungPool.sol",
  TestnetPriceSource: "src/TestnetPriceSource.sol",
  ZcashHeaderChain: "src/zcash/ZcashHeaderChain.sol",
  ZecProofDesk: "src/ZecProofDesk.sol",
};
// Pembaca Zcash butuh pengaturan sendiri, sama dengan foundry.toml.
const ZCASH = { optimizer: { enabled: true, runs: 20000 }, viaIR: true };
const remappings = ["@openzeppelin", "@semaphore-protocol", "@zk-kit", "@pythnetwork", "poseidon-solidity"].map(
  (p) => `${p}/=node_modules/${p}/`,
);

function closure(entry) {
  const sources = {};
  const visit = (file) => {
    if (sources[file]) return;
    const content = readFileSync(file, "utf8");
    sources[file] = { content };
    for (const [, path] of content.matchAll(/^\s*import\s[^;]*?["']([^"']+)["']\s*;/gms))
      visit(path.startsWith(".") ? normalize(join(dirname(file), path)) : `node_modules/${path}`);
  };
  visit(entry);
  return sources;
}

const out = {};
for (const [name, file] of Object.entries(TARGETS)) {
  const sources = closure(file);
  const input = {
    language: "Solidity",
    sources,
    settings: {
      remappings,
      optimizer: { enabled: true, runs: 200 },
      ...(sources["src/zcash/ZcashTx.sol"] || sources["src/zcash/Equihash.sol"] ? ZCASH : {}),
      evmVersion: "shanghai",
      libraries: sources[POSEIDON_FILE] ? { [POSEIDON_FILE]: { PoseidonT3: POSEIDON } } : {},
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
    },
  };
  const result = JSON.parse(execFileSync(solc, ["--standard-json"], { input: JSON.stringify(input), maxBuffer: 1 << 28 }));
  const errors = (result.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  const c = result.contracts[file][name];
  if (c.evm.bytecode.object.includes("__$")) throw new Error(`${name} belum tertaut`);
  out[name] = { id: `${file}:${name}`, abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, input };
  console.log(name, c.evm.deployedBytecode.object.length / 2, "byte,", Object.keys(sources).length, "berkas");
}
const version = execFileSync(solc, ["--version"], { encoding: "utf8" }).match(/Version: ([\d.]+\+commit\.[0-9a-f]+)/)[1];
writeFileSync("deploy/contracts.json", JSON.stringify({ version, contracts: out }));
