// Pasang Payung di BSC Testnet, verifikasi kode sumbernya, lalu jalankan satu putaran asli sampai uang tes cair.
// Aman dijalankan ulang: lanjut dari langkah terakhir yang tercatat di bsc-testnet.json.
// Kunci dibaca dari .env, dipakai untuk menandatangani di komputer ini saja, dan tidak pernah dicetak.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Group } from "@semaphore-protocol/group";
import { Identity } from "@semaphore-protocol/identity";
import { generateProof } from "@semaphore-protocol/proof";
import { secp256k1 } from "@noble/curves/secp256k1";
import { buildBn128 } from "ffjavascript";
import {
  createPublicClient, createWalletClient, encodeAbiParameters, formatEther, formatUnits, http, zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, publicKeyToAddress } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
for (const f of [".env", "../.env"]) if (existsSync(here(f))) process.loadEnvFile(here(f));
const key = `0x${(process.env.PROJECT_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY || "").trim().replace(/^0x/i, "")}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) stop("Kunci wallet testnet tidak ketemu di .env (DEPLOYER_PRIVATE_KEY).");

// Kunci publik server yang memantau Zcash Testnet (api/relay.ts). Bukan rahasia.
const zecKey = `0x${(process.env.PAYUNG_WATCHER_PUBKEY ?? "").trim().replace(/^0x/i, "").toLowerCase()}`;
if (!/^0x0[23][0-9a-f]{64}$/.test(zecKey)) stop("PAYUNG_WATCHER_PUBKEY belum diisi: 33 byte kunci publik server.");
const watcher = publicKeyToAddress(`0x${secp256k1.ProjectivePoint.fromHex(zecKey.slice(2)).toHex(false)}`);

const RPCS = process.env.PAYUNG_RPC
  ? [process.env.PAYUNG_RPC]
  : ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet.bnbchain.org", "https://data-seed-prebsc-1-s1.bnbchain.org:8545"];
const LOCAL = Boolean(process.env.PAYUNG_RPC);
const STATE = here(process.env.PAYUNG_STATE ?? "bsc-testnet.json");
const SCAN = "https://testnet.bscscan.com";
const { version, contracts } = JSON.parse(readFileSync(here("contracts.json"), "utf8"));
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { chainId: 97, contracts: {}, verified: {}, round: {} };
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
const say = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function stop(text) {
  console.error(`\n  BERHENTI: ${text}\n`);
  process.exit(1);
}

const account = privateKeyToAccount(key);
let pub, wallet;
for (const url of RPCS) {
  const transport = http(url, { retryCount: 4, timeout: 20_000 });
  const c = createPublicClient({ chain: bscTestnet, transport });
  const id = await c.getChainId().catch(() => 0);
  if (id !== 97) continue;
  [pub, wallet] = [c, createWalletClient({ account, chain: bscTestnet, transport })];
  break;
}
if (!pub) stop("Jaringan BSC Testnet tidak bisa dihubungi. Cek internet lalu jalankan lagi.");

const balance = await pub.getBalance({ address: account.address });
say(`\n  Payung ZEC ke BSC Testnet (uang mainan)\n  Wallet ${account.address}, saldo ${Number(formatEther(balance)).toFixed(4)} tBNB\n`);
if (balance < 5_000_000_000_000_000n) stop("Saldo kurang dari 0,005 tBNB. Isi dulu lewat faucet BNB Chain.");

async function mined(hash, what) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") stop(`${what} gagal di jaringan: ${SCAN}/tx/${hash}`);
  return r;
}
async function deploy(name, args = []) {
  const done = state.contracts[name];
  if (done?.address && (await pub.getCode({ address: done.address }))) return done.address;
  const { abi, bytecode } = contracts[name];
  const hash = done?.tx ?? (await wallet.deployContract({ abi, bytecode, args }));
  state.contracts[name] = { tx: hash };
  save();
  const { contractAddress } = await mined(hash, name);
  state.contracts[name] = { address: contractAddress, tx: hash };
  save();
  say(`  terpasang  ${name.padEnd(18)} ${contractAddress}`);
  return contractAddress;
}
const read = (name, address, functionName, args = []) =>
  pub.readContract({ address, abi: contracts[name].abi, functionName, args });
async function write(name, address, functionName, args) {
  const { request } = await pub.simulateContract({ account, address, abi: contracts[name].abi, functionName, args });
  return mined(await wallet.writeContract(request), functionName);
}

// ------------------------------------------------------------------ 1. pasang
if (!(await pub.getCode({ address: "0x3333333C0A88F9BE4fd23ed0536F9B6c427e3B93" }))) stop("PoseidonT3 tidak ada di jaringan ini.");
const verifier = await deploy("SemaphoreVerifier");
const semaphore = await deploy("Semaphore", [verifier]);
const usdt = await deploy("TestUSDT");
const desk = await deploy("ZecDesk", [usdt, semaphore, watcher, zecKey]);
const pool = await read("ZecDesk", desk, "pool");
const prices = await read("ZecDesk", desk, "prices");
Object.assign(state.contracts, {
  PayungPool: { address: pool, tx: state.contracts.ZecDesk.tx },
  TestnetPriceSource: { address: prices, tx: state.contracts.ZecDesk.tx },
});
state.block ??= String((await pub.getTransactionReceipt({ hash: state.contracts.ZecDesk.tx })).blockNumber);
state.deployer = account.address;
save();

// ------------------------------------------------------------------ 2. verifikasi
const args = {
  Semaphore: [["address"], [verifier]],
  ZecDesk: [["address", "address", "address", "bytes"], [usdt, semaphore, watcher, zecKey]],
  TestnetPriceSource: [["address"], [desk]],
  PayungPool: [["address", "address", "address", "address", "uint64", "uint64"], [usdt, semaphore, prices, desk, 60n, 120n]],
};
const json = async (url, init) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(40_000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
async function sourcify(name, address) {
  const base = "https://sourcify.dev/server/v2";
  const { input, id } = contracts[name];
  const has = await json(`${base}/contract/97/${address}`);
  if (has.body.match) return has.body.match;
  const tx = state.contracts[name].tx;
  const internal = name === "PayungPool" || name === "TestnetPriceSource";
  const sent = await json(`${base}/verify/97/${address}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ stdJsonInput: input, compilerVersion: version, contractIdentifier: id, ...(!internal && { creationTransactionHash: tx }) }),
  });
  if (!sent.body.verificationId) throw new Error(sent.body.message ?? `status ${sent.status}`);
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const { body } = await json(`${base}/verify/${sent.body.verificationId}`);
    if (!body.isJobCompleted) continue;
    if (body.contract?.match) return body.contract.match;
    throw new Error(body.error?.message ?? "tidak cocok");
  }
  throw new Error("belum selesai diproses");
}
async function bscscan(name, address) {
  const apikey = process.env.BSCSCAN_API_KEY || process.env.ETHERSCAN_API_KEY;
  if (!apikey) return "tanpa kunci";
  const api = "https://api.etherscan.io/v2/api?chainid=97";
  const post = (p) => json(api, { method: "POST", body: new URLSearchParams({ module: "contract", apikey, ...p }) });
  const [types, values] = args[name] ?? [[], []];
  const { body } = await post({
    action: "verifysourcecode", contractaddress: address, codeformat: "solidity-standard-json-input",
    sourceCode: JSON.stringify(contracts[name].input), contractname: contracts[name].id, compilerversion: `v${version}`,
    constructorArguements: encodeAbiParameters(types.map((type) => ({ type })), values).slice(2),
  });
  if (/already verified/i.test(body.result)) return "cocok";
  if (body.status !== "1") return `ditolak: ${String(body.result ?? body.message).slice(0, 90)}`;
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const r = await json(`${api}&module=contract&action=checkverifystatus&guid=${body.result}&apikey=${apikey}`);
    if (/pending/i.test(r.body.result)) continue;
    return /pass|already/i.test(r.body.result) ? "cocok" : `ditolak: ${String(r.body.result).slice(0, 90)}`;
  }
  return "belum selesai";
}
if (!LOCAL) {
  say("");
  for (const [name, { address }] of Object.entries(state.contracts)) {
    const v = (state.verified[name] ??= {});
    if (!v.sourcify) v.sourcify = await sourcify(name, address).catch((e) => void say(`  Sourcify ${name}: ${e.message}`)) ?? null;
    if (v.bscscan !== "cocok") v.bscscan = await bscscan(name, address).catch((e) => `gagal: ${e.message.slice(0, 80)}`);
    save();
    say(`  verifikasi ${name.padEnd(18)} Sourcify: ${v.sourcify ?? "belum"}   BscScan: ${v.bscscan}`);
  }
}

// ------------------------------------------------------------------ 3. satu putaran asli
const round = state.round;
if (!round.claims) {
  say("\n  Satu putaran asli: beli 5 + 5 tiket, tunggu 3 menit, lalu ambil uangnya pakai bukti.\n");
  // Uang mainan, jadi rahasia tiket boleh disimpan sampai putaran selesai supaya bisa dilanjutkan kalau terputus.
  round.tickets ??= Array.from({ length: 10 }, () => new Identity().export());
  const mine = round.tickets.map((t) => Identity.import(t));
  const orderOf = (list) => ({
    commitments: list.map((i) => i.commitment), maxPremium: 3n * 10n ** 18n,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86_400), refundKey: privateKeyToAccount(generatePrivateKey()).address,
  });
  if (!round.batch) {
    round.buys = [];
    for (const part of [mine.slice(0, 5), mine.slice(5)]) {
      const r = await write("ZecDesk", desk, "buy", [orderOf(part)]);
      round.batch = Number(await read("PayungPool", pool, "batchCount"));
      round.buys.push(r.transactionHash);
      say(`  beli       5 tiket di rombongan ${round.batch}   ${SCAN}/tx/${r.transactionHash}`);
    }
    save();
  }
  const id = BigInt(round.batch);
  const endsAt = Number((await read("PayungPool", pool, "getBatch", [id])).saleEndsAt) + 120;
  if (LOCAL && !round.finish) {
    await pub.request({ method: "evm_setNextBlockTimestamp", params: [endsAt + 1] });
    await pub.request({ method: "evm_mine", params: [] });
  }
  for (;;) {
    const now = Number((await pub.getBlock()).timestamp);
    if (now >= endsAt) break;
    process.stdout.write(`\r  menunggu   ${endsAt - now} detik lagi, jangan ditutup   `);
    await sleep(Math.min(10_000, (endsAt - now) * 1000));
  }
  if (!round.finish) {
    const f = await write("ZecDesk", desk, "finish", [id, (72_830_000_000n * 43_002n) / 60_969n]); // turun seperti 2 sampai 9 Juni 2026
    round.finish = f.transactionHash;
    save();
  }
  const batch = await read("PayungPool", pool, "getBatch", [id]);
  say(`\r  selesai    cair ${formatUnits(batch.payout, 18)} tUSDT per tiket   ${SCAN}/tx/${round.finish}`);

  const members = await read("PayungPool", pool, "getCommitments", [id]);
  const scope = await read("PayungPool", pool, "claimScope", [id]);
  const claims = [];
  globalThis.curve_bn128 = await buildBn128(true); // satu berkas tunggal tidak bisa membuka worker
  const files = { wasm: here("semaphore-5.wasm"), zkey: here("semaphore-5.zkey") };
  for (const n of round.used?.includes(1) ? [3, 8] : [1, 7]) {
    const to = privateKeyToAccount(generatePrivateKey()).address;
    const message = await read("PayungPool", pool, "claimMessage", [to, zeroAddress, 0n]);
    const p = await generateProof(mine[n], new Group([...members]), message, scope, 5, files);
    const proof = {
      merkleTreeDepth: BigInt(p.merkleTreeDepth), merkleTreeRoot: BigInt(p.merkleTreeRoot), nullifier: BigInt(p.nullifier),
      message: BigInt(p.message), scope: BigInt(p.scope), points: p.points.map(BigInt),
    };
    round.used = [...(round.used ?? []), n];
    save();
    const r = await write("PayungPool", pool, "claim", [id, to, zeroAddress, 0n, proof]);
    const got = await read("TestUSDT", usdt, "balanceOf", [to]);
    if (got !== batch.payout) stop("Uang yang diterima tidak sama dengan ganti rugi.");
    claims.push({ tx: r.transactionHash, to });
    say(`  ambil      ${formatUnits(got, 18)} tUSDT ke alamat baru   ${SCAN}/tx/${r.transactionHash}`);
    // Tiket yang sama tidak boleh laku dua kali.
    const again = await pub
      .simulateContract({ account, address: pool, abi: contracts.PayungPool.abi, functionName: "claim", args: [id, to, zeroAddress, 0n, proof] })
      .then(() => "", (e) => e.message);
    if (!again.includes("TicketAlreadyUsed")) stop("Tiket yang sama seharusnya ditolak, tapi tidak.");
  }
  round.claims = claims;
  delete round.tickets;
  delete round.used;
  round.payout = formatUnits(batch.payout, 18);
  round.at = new Date().toISOString();
  save();
  say("  ditolak    memakai tiket yang sama dua kali, sesuai aturan");
}
const spent = balance - (await pub.getBalance({ address: account.address }));
state.spent = formatEther(BigInt(Math.round(Number(state.spent ?? 0) * 1e18)) + spent);
save();
say(`\n  SELESAI. Terpakai ${Number(formatEther(spent)).toFixed(5)} tBNB. Kabari Claude, webnya gua sambungin ke alamat ini.\n`);
process.exit(0);
