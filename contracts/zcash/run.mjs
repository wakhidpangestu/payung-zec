// Pasang ZcashHeaderChain dan ZecProofDesk, lalu ubah satu pembayaran ZEC testnet menjadi tiket tanpa server Payung.
//   SOLC=/lokasi/solc node deploy/build.mjs && node zcash/checkpoint.mjs
//   node zcash/run.mjs deploy          pasang dua kontrak dan verifikasi di Sourcify
//   node zcash/run.mjs order           bikin satu tiket, cetak alamat setor dan jumlahnya
//   node zcash/run.mjs buy <txid>      kirim kepala blok sampai 6 konfirmasi, lalu buktikan pembayarannya
//   node zcash/run.mjs finish | claim  selesaikan rombongan, lalu cairkan ke alamat baru
// Butuh DEPLOYER_KEY_FILE (kunci dompet testnet) dan ZEC_PUBKEY (33 byte). Rahasia tiket ada di TICKET_FILE.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Group } from "@semaphore-protocol/group";
import { Identity } from "@semaphore-protocol/identity";
import { generateProof } from "@semaphore-protocol/proof";
import { createPublicClient, createWalletClient, formatEther, formatUnits, http, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { header, tipHeight, transaction, txids } from "./node.mjs";
import { buildProof, readTx } from "./proof.mjs";

const here = (f) => new URL(f, import.meta.url);
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const { version, contracts } = read(here("../deploy/contracts.json"));
const main = read(here("../../deployments/bsc-testnet.json")).contracts;
const STATE = process.env.STATE_FILE ?? here("../../deployments/bsc-testnet-zec-proof.json");
const TICKET = process.env.TICKET_FILE;
const state = existsSync(STATE) ? read(STATE) : { chainId: 97, contracts: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");

const transport = http(process.env.PAYUNG_RPC ?? "https://bsc-testnet-rpc.publicnode.com", { retryCount: 4, timeout: 30_000 });
const account = privateKeyToAccount(readFileSync(process.env.DEPLOYER_KEY_FILE, "utf8").trim());
const pub = createPublicClient({ chain: bscTestnet, transport });
const wallet = createWalletClient({ account, chain: bscTestnet, transport });
if ((await pub.getChainId()) !== 97) throw new Error("bukan BSC Testnet");

const gasPrice = await pub.getGasPrice(); // tanpa ini viem menawar sepuluh kali lebih mahal

async function mined(hash, what) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${what} gagal: ${hash}`);
  console.log(`${what.padEnd(18)} ${hash}  gas ${r.gasUsed}`);
  return r;
}
const get = (name, functionName, args = []) => pub.readContract({ address: state.contracts[name].address, abi: contracts[name].abi, functionName, args });
async function write(name, functionName, args) {
  const { request } = await pub.simulateContract({ account, address: state.contracts[name].address, abi: contracts[name].abi, functionName, args, type: "legacy" });
  return mined(await wallet.writeContract({ ...request, gasPrice }), functionName);
}
async function deploy(name, args) {
  if (state.contracts[name]) return state.contracts[name].address;
  const { abi, bytecode } = contracts[name];
  const r = await mined(await wallet.deployContract({ abi, bytecode, args, gasPrice }), name);
  state.contracts[name] = { address: r.contractAddress, tx: r.transactionHash, gas: String(r.gasUsed) };
  save();
  return r.contractAddress;
}
async function sourcify(name) {
  const { address, tx } = state.contracts[name];
  const api = "https://sourcify.dev/server/v2";
  const inside = name === "PayungPool"; // dibuat oleh ZecProofDesk, jadi disusun dengan pengaturannya
  const { input } = contracts[inside ? "ZecProofDesk" : name], { id } = contracts[name];
  const sent = await (await fetch(`${api}/verify/97/${address}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ stdJsonInput: input, compilerVersion: version, contractIdentifier: id, ...(!inside && { creationTransactionHash: tx }) }),
  })).json();
  for (let i = 0; sent.verificationId && i < 12; i++) {
    await new Promise((ok) => setTimeout(ok, 4000));
    const job = await (await fetch(`${api}/verify/${sent.verificationId}`)).json();
    if (job.isJobCompleted) return job.contract?.match ?? job.error?.message;
  }
  return sent.message ?? "belum selesai";
}

/** Sama dengan pesanan ZEC di web: isinya hanya bergantung pada tiketnya. */
const orderOf = (id) => ({ commitments: [id.commitment], maxPremium: 2_190_000_000_000_000_000n, expiresAt: 4_102_444_800n, refundKey: "0x000000000000000000000000000000000000dEaD" });
const ticket = () => Identity.import(read(TICKET).key);
const sha = (b) => createHash("sha256").update(b).digest();
function base58(b) {
  const all = Buffer.concat([b, sha(sha(b)).subarray(0, 4)]);
  let n = BigInt(`0x${all.toString("hex")}`), out = "";
  for (; n; n /= 58n) out = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[Number(n % 58n)] + out;
  return out;
}

const jobs = {
  async deploy() {
    const c = read(here("checkpoint.json")), p = c.params;
    state.checkpoint ??= c.height;
    const chain = await deploy("ZcashHeaderChain", [{ powLimit: BigInt(p.powLimit), window: p.window, spacing: p.spacing, minDifficultyGap: p.minDifficultyGap }, c.height, c.hashes, c.timeBits.map(BigInt)]);
    const desk = await deploy("ZecProofDesk", [main.TestUSDT.address, main.Semaphore.address, chain, process.env.ZEC_PUBKEY]);
    state.contracts.PayungPool = { address: await get("ZecProofDesk", "pool"), tx: state.contracts.ZecProofDesk.tx };
    save();
    console.log("meja", desk);
    if (process.env.PAYUNG_RPC) return;
    state.verified ??= {};
    for (const name of ["ZcashHeaderChain", "ZecProofDesk", "PayungPool"]) {
      if (!/match/.test(state.verified[name])) state.verified[name] = await sourcify(name);
      console.log("Sourcify", name, state.verified[name]);
    }
    save();
  },
  async order() {
    if (!existsSync(TICKET)) writeFileSync(TICKET, JSON.stringify({ key: new Identity().export() }), { mode: 0o600 });
    const hash = await get("ZecProofDesk", "depositHash", [orderOf(ticket())]);
    console.log(base58(Buffer.from(`1cba${hash.slice(2)}`, "hex")), String(await get("ZecProofDesk", "zecPrice", [1n])));
  },
  async buy(txid) {
    const { raw, height } = await transaction(txid);
    if (!height) throw new Error("transaksinya belum masuk blok");
    const known = Number(await get("ZcashHeaderChain", "tipHeight")), need = height + 5;
    if ((await tipHeight()) < need) throw new Error(`tunggu blok Zcash ${need}`);
    const list = [];
    let block;
    for (let h = Math.min(known + 1, height); h <= need; h++) {
      const b = await header(h);
      if (h === height) block = b;
      if (h > known) list.push(b);
    }
    state.headers ??= [];
    for (let i = 0; i < list.length; i += 20) {
      const part = list.slice(i, i + 20);
      const r = await write("ZcashHeaderChain", "submit", [`0x${Buffer.concat(part).toString("hex")}`]);
      state.headers.push({ tx: r.transactionHash, blocks: part.length, gas: String(r.gasUsed) });
      save();
    }
    if (readTx(raw).id.reverse().toString("hex") !== txid) throw new Error("nomor transaksi tidak cocok");
    const { proof, shielded } = buildProof(raw, await txids(height), block);
    const order = orderOf(ticket());
    if (process.env.SAVE_PROOF) writeFileSync(process.env.SAVE_PROOF, JSON.stringify({
      checkpoint: read(here("checkpoint.json")), headers: `0x${Buffer.concat(list).toString("hex")}`, tipTime: list.at(-1)?.readUInt32LE(100),
      zecKey: process.env.ZEC_PUBKEY, commitment: String(order.commitments[0]), txid: `0x${txid}`, proof: { ...proof, txIndex: Number(proof.txIndex) },
    }, null, 1) + "\n");
    const r = await write("ZecProofDesk", "buyWithZecProof", [order, proof]);
    state.round = { zcashTx: txid, zcashBlock: height, shielded, buy: r.transactionHash, gas: String(r.gasUsed), batch: Number(await get("PayungPool", "batchCount")) };
    save();
    // Pembayaran yang sama tidak boleh laku dua kali.
    const again = await pub.simulateContract({ account, address: state.contracts.ZecProofDesk.address, abi: [...contracts.ZecProofDesk.abi, ...contracts.PayungPool.abi.filter((x) => x.type === "error")], functionName: "buyWithZecProof", args: [order, proof] }).then(() => "diterima", (e) => e.message);
    if (!/OrderAlreadyUsed/.test(again)) throw new Error("pembayaran yang sama seharusnya ditolak");
    console.log("rombongan", state.round.batch, "dari saldo privat:", shielded);
  },
  async finish() {
    state.round.finish = (await write("ZecProofDesk", "finish", [BigInt(state.round.batch), (72_830_000_000n * 43_002n) / 60_969n])).transactionHash; // turun seperti 2 sampai 9 Juni 2026
    save();
  },
  async claim() {
    const id = BigInt(state.round.batch), to = privateKeyToAccount(generatePrivateKey()).address;
    const [members, scope, message] = await Promise.all([
      get("PayungPool", "getCommitments", [id]), get("PayungPool", "claimScope", [id]), get("PayungPool", "claimMessage", [to, zeroAddress, 0n]),
    ]);
    const files = here("../node_modules/@zk-kit/semaphore-artifacts/").pathname;
    const p = await generateProof(ticket(), new Group([...members]), message, scope, 5, { wasm: `${files}semaphore-5.wasm`, zkey: `${files}semaphore-5.zkey` });
    const r = await write("PayungPool", "claim", [id, to, zeroAddress, 0n, {
      merkleTreeDepth: BigInt(p.merkleTreeDepth), merkleTreeRoot: BigInt(p.merkleTreeRoot), nullifier: BigInt(p.nullifier), message: BigInt(p.message), scope: BigInt(p.scope), points: p.points.map(BigInt),
    }]);
    const got = await pub.readContract({ address: main.TestUSDT.address, abi: contracts.TestUSDT.abi, functionName: "balanceOf", args: [to] });
    Object.assign(state.round, { claim: r.transactionHash, to, payout: formatUnits(got, 18) });
    save();
    console.log("cair", state.round.payout, "tUSDT ke", to);
  },
};
const [job, arg] = process.argv.slice(2);
if (!jobs[job]) throw new Error(`pilih salah satu: ${Object.keys(jobs).join(", ")}`);
await jobs[job](arg);
console.log("sisa tBNB", formatEther(await pub.getBalance({ address: account.address })));
process.exit(0); // snarkjs meninggalkan worker yang masih hidup
