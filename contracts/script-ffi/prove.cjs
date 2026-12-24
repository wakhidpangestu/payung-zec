// Dipanggil tes Foundry. Membuat identitas dari benih tetap dan bukti Semaphore asli.
//   node prove.cjs commitments <benih> <jumlah>
//   node prove.cjs proof <benih> <indeks> <pesan> <cakupan> <commitment,...>
const path = require("path");
const { AbiCoder } = require("ethers");
const { Identity } = require("@semaphore-protocol/identity");
const { Group } = require("@semaphore-protocol/group");
const { generateProof } = require("@semaphore-protocol/proof");

const identity = (seed, i) => new Identity(`payung-test-${seed}-${i}`);
const print = (types, values) => process.stdout.write(AbiCoder.defaultAbiCoder().encode(types, values));

async function main([mode, seed, ...args]) {
  if (mode === "commitments") {
    const list = Array.from({ length: Number(args[0]) }, (_, i) => identity(seed, i).commitment);
    return print(["uint256[]"], [list]);
  }
  const [index, message, scope, members] = args;
  const group = new Group(members.split(",").map(BigInt));
  const depth = group.depth || 1;
  const file = (ext) => path.join(__dirname, `../node_modules/@zk-kit/semaphore-artifacts/semaphore-${depth}.${ext}`);
  const p = await generateProof(identity(seed, index), group, BigInt(message), BigInt(scope), depth, {
    wasm: file("wasm"),
    zkey: file("zkey"),
  });
  print(
    ["tuple(uint256,uint256,uint256,uint256,uint256,uint256[8])"],
    [[p.merkleTreeDepth, p.merkleTreeRoot, p.nullifier, p.message, p.scope, p.points]]
  );
}

main(process.argv.slice(2)).then(() => process.exit(0), (e) => {
  console.error(e);
  process.exit(1);
});
