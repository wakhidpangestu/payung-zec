import assert from "node:assert/strict";
import { test } from "node:test";
import { AbiCoder, id, keccak256 } from "ethers";
import { NoirZcashWalletAdapter } from "@rhea-finance/zcash-wallet-adapter/noir-wallet";
import { closes, dateOf, payout, premium, presets, spot, today, year } from "../src/price.ts";
import { dayOf, prices, rounds, summary, worst } from "../scripts/provider.ts";
import { depositAddress, isTestAddress, sendTest, zatsToZec, zcashPaymentUri } from "../src/zec.ts";
import { encodeQr, qrSvg } from "../src/qr.ts";
import { buildSubmitHeadersCalldata, HEADER_BYTES, NO_INPUTS, parseHeaderMeta, reverseHash32 } from "../src/spv.ts";
import { buildHeaderSyncPlan, GET as spvSyncGet, POST as spvSyncPost, validateConsecutiveHeaders } from "../api/spv-sync.ts";
import {
  buildZcash, buildZcashProof, choosePayment, depositAddress as serverAddress, payToKey, pickCoins, publicKey, readHeight, readPayments, tooManyDemos, zcashFee, type Coin,
} from "../api/relay.ts";
import { createHash } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2";
import { firstMessage, paidTo, parseTx, readBlockHeight, readRaw } from "../src/zcash-tx.ts";
import { BackupError, claimMessage, claimScope, keepBest, maybeLeft, pendingZec, pickBatch, readBackup, writeBackup, ZEC_WAIT } from "../src/ticket.ts";

const POOL = "0x00000000000000000000000000000000000000AA";
const abi = AbiCoder.defaultAbiCoder();

test("premi 24 Desember sama dengan dokumen konsep", () => {
  assert.equal(spot, 728.3);
  assert.equal(premium(today), 2.19);
});

test("hitungan penyedia dana memakai harga yang sama dengan web, dan cocok dengan dokumen", () => {
  const from = prices.length - closes.length;
  assert.equal(dayOf(from), dateOf(0).toISOString().slice(0, 10));
  assert.deepEqual(prices.slice(from, -1), closes.slice(0, -1)); // hari terakhir di web belum tutup
  const all = summary(rounds);
  assert.equal(all.premium.toFixed(2), "1.07");
  assert.equal(all.payout.toFixed(2), "0.40");
  assert.equal(worst(1)[0]!.day, "2020-03-04");
  assert.equal(worst(1)[0]!.payout, 30);
});

test("ganti rugi: nol sampai turun 20%, mentok $30", () => {
  assert.equal(payout(100, 120), 0);
  assert.equal(payout(100, 80), 0);
  assert.equal(payout(100, 65), 15);
  assert.equal(payout(100, 50), 30);
  assert.equal(payout(100, 1), 30);
});

test("setahun data lengkap dan contoh minggu sesuai namanya", () => {
  assert.equal(year.length, 365);
  assert.ok(year.every((w) => w.prices.length === 8 && Number.isFinite(premium(w.start))));
  assert.ok(presets.crash.payout > 0);
  assert.equal(presets.rebound.payout, 0);
});

test("pesan dan cakupan klaim sama dengan abi.encode di kontrak", () => {
  const m = keccak256(abi.encode(["address", "address", "uint256"], [POOL, "0x" + "0".repeat(40), 0]));
  assert.equal(claimMessage(POOL), BigInt(m) >> 8n);
  const s = keccak256(abi.encode(["string", "uint256", "address", "uint256"], ["PAYUNG_CLAIM", 97, POOL, 3]));
  assert.equal(claimScope(97n, POOL, 3n), BigInt(s) >> 8n);
});

test("file cadangan: dibuka lagi, sandi salah ditolak, isi rusak ditolak", async () => {
  assert.deepEqual(await readBackup(await writeBackup(["a"], ""), ""), { tickets: ["a"], network: "practice" });
  const locked = await writeBackup(["rahasia"], "hujan", "bsc-testnet");
  assert.ok(!locked.includes("rahasia"));
  assert.deepEqual(await readBackup(locked, "hujan"), { tickets: ["rahasia"], network: "bsc-testnet" });
  await assert.rejects(readBackup(locked, "panas"), (e) => e instanceof BackupError && e.problem === "password");
  for (const bad of ["", "null", "{}", '{"app":"payung-zec","version":1,"tickets":[1]}'])
    await assert.rejects(readBackup(bad, ""), (e) => e instanceof BackupError && e.problem === "format");
});

test("bayar ZEC: cuma dompet dan alamat setor testnet yang boleh", async () => {
  const T2 = "t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v";
  const sent: unknown[] = [];
  // Adapter yang asli dengan dompet tiruan, jadi pesan ke dompetnya ikut teruji.
  const noir = (shielded: string, no = false) => new NoirZcashWalletAdapter({ provider: {
    on() {},
    async request<T>({ method, params }: { method: string; params?: readonly unknown[] }) {
      if (method !== "zcash_sendTransaction") return { transparent: "", shielded } as T;
      if (no) throw Object.assign(new Error("User closed the window"), { code: 4001 });
      sent.push(params![0]);
      return "ab".repeat(32) as T;
    },
  } });
  for (const real of ["u1abc", "zs1abc", "t1abc", "tm1abc", ""]) {
    assert.equal(isTestAddress(real), false);
    await assert.rejects(sendTest(noir(real), T2, "0.003"));
  }
  for (const real of ["t3Vz22vK5z2LcKEdg16Yv4FFneEL1zg9ojd", "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs", "utest1abc", ""])
    await assert.rejects(sendTest(noir("utest1abc"), real, "0.003"));
  assert.equal(sent.length, 0);
  assert.equal(await sendTest(noir("utest1abc"), T2, "0.003"), "ab".repeat(32));
  assert.deepEqual(sent, [{ to: T2, amount: "0.003", fundingSource: "shielded" }]);
  await assert.rejects(sendTest(noir("utest1abc", true), T2, "0.003"), (e: Error) => e.name === "UserRejectedError");
});

test("alamat setor: hash skrip asli menghasilkan alamat t2 yang benar, di web dan di server", async () => {
  // Skrip dan alamat ini dari Zcash Testnet.
  for (const [hash, address] of [
    ["0x0c0bcca02f3cba01a5d7423ac3903d40586399eb", "t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v"],
    ["0xad84b615b30f84099596262976e2800b47bf634a", "t2NNHrgPpE388atmWSF4DxAb3xAoW5Yp45M"],
  ] as const) {
    assert.equal(depositAddress(hash), address);
    assert.equal(await serverAddress(hash), address);
  }
  assert.equal(zatsToZec(300_701n), "0.00300701");
  assert.equal(zatsToZec(150_350_200n), "1.50350200");
});

test("jawaban asli Zcash Testnet terbaca, dan yang rusak atau milik alamat lain ditolak", () => {
  const real = "AAAAANoKawogdLLIyd2XYKH50I2hD8IbRWfOAR7ek4VAZ2MPYJTsoxoQAhoXqRQMC8ygLzy6AaXXQjrDkD1AWGOZ64cg0KzzDiiU4z4yI3QyN2VXRGdqRllKR1ZYbXpyWGVWam5iNUozdVhETTl4SDl2CmsKIM4qAL3NQ/2Hne6SoJoAJEBFGXQ/3PnVPYsRwE3MUaF5EAIaF6kUDAvMoC88ugGl10I6w5A9QFhjmeuHINCs8w4oleM+MiN0MjdlV0RnakZZSkdWWG16clhlVmpuYjVKM3VYRE05eEg5doAAAAAQZ3JwYy1zdGF0dXM6IDANCg==";
  const bytes = new Uint8Array(Buffer.from(real, "base64"));
  const address = "t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v";
  const got = readPayments(bytes, address);
  assert.deepEqual(got.map((p) => p.zats), [31_250_000n, 31_250_000n]);
  assert.equal(got[0]!.txid, "0x1aa3ec94600f6367408593de1e01ce67451bc20fa18dd0f9a16097ddc9c8b274");
  assert.throws(() => readPayments(bytes, "t2NNHrgPpE388atmWSF4DxAb3xAoW5Yp45M"));
  assert.throws(() => readPayments(bytes.slice(0, 200), address));
  assert.throws(() => readPayments(new Uint8Array(), address));
  const refused = new TextEncoder().encode("grpc-status: 2\r\n");
  assert.throws(() => readPayments(Uint8Array.from([128, 0, 0, 0, refused.length, ...refused]), address));
});

test("pembayaran ZEC baru dipakai setelah tiga konfirmasi, dan cicilan tidak dijumlahkan", () => {
  const pay = (zats: bigint, height: number) => ({ txid: "0x01" as const, zats, height });
  assert.equal(choosePayment([], 100, 10n).state, "waiting");
  assert.equal(choosePayment([pay(6n, 90), pay(5n, 90)], 100, 10n).state, "short");
  assert.equal(choosePayment([pay(10n, 100)], 100, 10n).state, "confirming");
  assert.equal(choosePayment([pay(10n, 99)], 100, 10n).state, "confirming");
  assert.equal(choosePayment([pay(10n, 98)], 100, 10n).state, "paid");
  // Tinggi blok yang tidak masuk akal tidak pernah dianggap terkonfirmasi.
  assert.equal(choosePayment([pay(10n, 0)], 100, 10n).state, "confirming");
  assert.equal(choosePayment([pay(10n, 105)], 100, 10n).state, "confirming");
  const both = choosePayment([pay(50n, 100), pay(10n, 90)], 100, 10n);
  assert.deepEqual([both.state, both.state === "paid" && both.payment.zats], ["paid", 10n]);
  assert.equal(readHeight(Uint8Array.from([0, 0, 0, 0, 4, 8, 172, 185, 6, 128, 0, 0, 0, 14, ...new TextEncoder().encode("grpc-status: 0")])), 105_644);
  assert.throws(() => readHeight(Uint8Array.from([0, 0, 0, 0, 4, 8, 172, 185, 6])));
});

test("kode tiket yang disalin ke rombongan lain tidak menyembunyikan tiket aslinya", () => {
  const b = (id: number, phase: "sale" | "term" | "settled", payout: number, left: number) => ({ id, phase, payout, left });
  assert.equal(pickBatch([b(1, "settled", 9, 5), b(2, "settled", 0, 5)]), 1);
  assert.equal(pickBatch([b(1, "settled", 9, 5), b(2, "sale", 0, 5)]), 1);
  assert.equal(pickBatch([b(1, "settled", 0, 5), b(2, "term", 0, 5)]), 2);
  assert.equal(pickBatch([b(1, "settled", 9, 0), b(2, "settled", 4, 5)]), 2);
  assert.equal(pickBatch([]), null);
});

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));

test("transaksi Zcash: contoh asli dari blok 4781422 terbaca", () => {
  // Coinbase versi 7 dari Zcash Testnet, d03f6a55...ee87ab26.
  const tx = parseTx(bytes("0700008020a387879230e1426ef54800020000bea272feffffffff0100425d8d01000000000200005c00010000000000000000256a234250012fdea63e3e97aeef1b27b1bed065e2f87e8b7c18f4c86bb806ad0766965665440001425d8d01000000000001cc16b15270235d948c1e51adb0aaffe3bd1743355cb06de5ab8ad24545fe34150100216ef54800425d8d01000000000012f09f8cb83a2074617a6d696e65722e636f6d0000"));
  assert.equal(tx.shielded, false); // tanpa masukan publik, tapi hadiah penambang
  assert.deepEqual(tx.outputs.map((o) => [o.zats, o.script.length]), [[0n, 74]]);
});

test("pembayaran ZEC dicocokkan dengan alamat setor di semua versi transaksi", () => {
  const hash = "11".repeat(20);
  const out = `01${"9d96040000000000"}17a914${hash}87`; // 300701 zatoshi
  const input = `01${"22".repeat(36)}00ffffffff`;
  const v4 = `0400008085202f89`;
  const v5 = `050000800a27a726${"00".repeat(12)}`;
  const v7 = (inputs: string) => {
    const bundle = `${inputs}${out}0000`;
    return `0700008020a38787${"00".repeat(8)}00010000${(bundle.length / 2).toString(16)}${bundle}00`;
  };
  for (const [raw, inputs] of [[`${v4}00${out}`, 0], [`${v5}00${out}`, 0], [`${v5}${input}${out}`, 1], [v7("00"), 0], [v7(`01${"22".repeat(40)}`), 1]] as const) {
    const tx = parseTx(bytes(raw));
    assert.equal(tx.shielded, inputs === 0);
    assert.equal(paidTo(tx, `0x${hash}`), 300_701n);
    assert.equal(paidTo(tx, "33".repeat(20)), 0n);
  }
  assert.throws(() => parseTx(bytes(`${v5}00${out}`.slice(0, -4))));
  assert.throws(() => parseTx(bytes(`08000080${"00".repeat(40)}`)));
});

test("jawaban node Zcash: tanpa tanda selesai ditolak, tinggi blok aneh dianggap belum masuk", () => {
  const frame = (kind: number, part: number[]) => [kind, 0, 0, 0, part.length, ...part];
  const ok = frame(128, [...new TextEncoder().encode("grpc-status: 0\r\n")]);
  const body = frame(0, [10, 2, 7, 8, 16, 0xac, 2]);
  assert.deepEqual(readRaw(firstMessage(Uint8Array.from([...body, ...ok]))), { data: Uint8Array.from([7, 8]), height: 300 });
  assert.throws(() => firstMessage(Uint8Array.from(body)));
  const never = [10, 0, 16, ...Array(9).fill(255), 1];
  assert.equal(readRaw(Uint8Array.from(never)).height, 0);
});

test("sisa tiket ditebak dari jumlah rombongan, tanpa menanyakan tandanya", () => {
  const keys = ["a", "b"];
  const b = (phase: "settled" | "expired", tickets: number, claimed: number) => ({ phase, tickets, claimed });
  assert.deepEqual(maybeLeft(b("settled", 5, 0), keys), keys);
  assert.deepEqual(maybeLeft(b("settled", 5, 4), keys), keys);
  assert.deepEqual(maybeLeft(b("settled", 5, 5), keys), []);
  assert.deepEqual(maybeLeft(b("expired", 5, 5), keys), keys); // supaya halamannya bilang waktunya habis
});

test("ZEC yang sudah dikirim diingat satu jam, lalu boleh bayar lagi", () => {
  assert.equal(pendingZec({ zec: "ab", sentAt: 1000 }, 1000 + ZEC_WAIT - 1), "ab");
  assert.equal(pendingZec({ zec: "ab", sentAt: 1000 }, 1000 + ZEC_WAIT), "");
  assert.equal(pendingZec({ zec: "ab" }, 1000), "");
  assert.equal(pendingZec(undefined, 1000), "");
});

test("catatan ZEC yang sudah dikirim tidak pernah tergusur tiket lain", () => {
  const open = Array.from({ length: 5 }, (_, i) => ({ batch: i + 1, left: ["k"] }));
  const paid = { batch: 0, left: ["k"], zec: "ab" };
  const unpaid = { batch: 0, left: ["k"] };
  const done = { batch: 9, left: [] };
  assert.deepEqual(keepBest([done, unpaid, ...open, paid], 6), [...open, paid]);
  assert.deepEqual(keepBest([done, unpaid, paid], 2), [unpaid, paid]);
});

const KEY = `0x${"11".repeat(32)}` as const;
const unhex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const coin = (zats: bigint, redeem?: Uint8Array): Coin => ({ txid: new Uint8Array(32), index: 0, zats, script: payToKey(publicKey(KEY)), redeem });

test("transaksi TAZ server sama dengan yang diterima Zcash Testnet", async () => {
  // Pembayaran asli b807b534… yang jadi tiket di rombongan 4. Nomornya tidak bergantung pada tanda tangan.
  const real = "050000800a27a7269230e1420000000046ff48000112b2bd2b3c398486908c4cbab0bc492378336a1c172c8193065b30951996b536000000006b4830450221009a02c59c06e5ade6cd59549db0a946f36699f843fd3d4dc240abfc656d439de602200c35b6dbee15af1c5d6e9c13e09f30c05ca7c356efe59d6ea436dd1c21e5ed1d0121022144d0935992c120947b78310a8d8aa35bc633478b269bff28c9c1262c20b804ffffffff039d9604000000000017a914540ec535176a2edc091390b3dc0bbca05476a18d87c57a1400000000001976a91406482234c570f0c518b71ec03af3e14d974b110b88acc67a1400000000001976a91406482234c570f0c518b71ec03af3e14d974b110b88ac000000";
  const pot = unhex("76a91406482234c570f0c518b71ec03af3e14d974b110b88ac");
  const from: Coin = { txid: unhex(real.slice(42, 106)), index: 0, zats: 3_000_000n, script: pot };
  const outs = [
    { zats: 300_701n, script: unhex("a914540ec535176a2edc091390b3dc0bbca05476a18d87") }, { zats: 1_342_149n, script: pot }, { zats: 1_342_150n, script: pot },
  ];
  const { raw, txid } = await buildZcash(KEY, [from], outs, 0x42e13092, 0x48ff46);
  assert.equal(txid, "0xb807b534ec299714e4efd1f316a908801ed94bc21befb7123899ffae55c7a8c5");
  const mine = Buffer.from(raw).toString("hex");
  assert.equal(mine.slice(0, 114), real.slice(0, 114));
  assert.equal(mine.slice(-216), real.slice(-216));
});

test("uang percobaan: biaya, kembalian, dan batasnya", () => {
  assert.equal(zcashFee([coin(1n)], 1), 10_000n);
  assert.equal(zcashFee([coin(1n)], 3), 15_000n);
  assert.equal(zcashFee([coin(1n, new Uint8Array(69)), coin(1n, new Uint8Array(69))], 1), 15_000n);
  for (const [have, change] of [[[310_701n], 0], [[400_000n], 1], [[3_000_000n], 2], [[200_000n, 200_000n], 1]] as const) {
    const got = pickCoins(have.map((z) => coin(z)), 300_701n)!;
    assert.equal(got.change.length, change);
    const spent = got.coins.reduce((sum, c) => sum + c.zats, 0n) - got.change.reduce((sum, z) => sum + z, 0n) - 300_701n;
    assert.ok(spent >= zcashFee(got.coins, 1 + change) && spent < 45_000n, String(spent));
  }
  assert.equal(pickCoins([coin(310_700n)], 300_701n), null);
  assert.equal(pickCoins([], 300_701n), null);
  assert.equal(tooManyDemos(Array(14).fill(1000), 1000), false);
  assert.equal(tooManyDemos(Array(15).fill(1000), 1000), true);
  assert.equal(tooManyDemos(Array(15).fill(900), 1000), false);
  assert.equal(tooManyDemos(Array(80).fill(900), 1000), true);
});

test("ZIP-321 payment URI dan QR SVG untuk dompet Zcash testnet", () => {
  const T2 = "t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v";
  const uri = zcashPaymentUri(T2, "0.00300701", { label: "Payung ZEC", message: "Order 0x12345678" });
  assert.equal(uri, `zcash:${T2}?amount=0.00300701&label=Payung%20ZEC&message=Order%200x12345678`);
  const qr = encodeQr(uri);
  assert.equal(qr.size, 17 + 4 * qr.version);
  assert.equal(qr.modules.length, qr.size);
  // Check top-left, top-right, bottom-left finder centers and dark module
  for (const [r, c] of [[3, 3], [3, qr.size - 4], [qr.size - 4, 3]] as const) {
    assert.equal(qr.modules[r]![c], true);
  }
  assert.equal(qr.modules[qr.size - 8]![8], true);
  // Timing pattern alternates dark/light
  assert.equal(qr.modules[6]![8], true);
  assert.equal(qr.modules[6]![9], false);
  const svg = qrSvg(uri, "Payung QR");
  assert.ok(svg.startsWith("<svg ") && svg.includes(`viewBox="0 0 ${qr.size + 8} ${qr.size + 8}"`) && svg.includes('aria-label="Payung QR"'));
  assert.throws(() => encodeQr("a".repeat(300)));
});

test("NoirWallet injected window detection, balance, and shielded send flow", async () => {
  const T2 = "t27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v";
  const calls: string[] = [];
  const zcashProvider = {
    on() {},
    removeListener() {},
    async request<T>({ method, params }: { method: string; params?: readonly unknown[] }) {
      calls.push(method);
      if (method === "zcash_requestAccounts" || method === "zcash_getAccounts") {
        return { transparent: "tmTestAddr123", shielded: "utest1shieldedtestaddress0001" } as T;
      }
      if (method === "zcash_getBalance") {
        return { transparent: "0", shielded: "0.25", total: "0.25", spendable: "0.25", available: "0.25", accounts: [] } as T;
      }
      if (method === "zcash_sendTransaction") {
        const req = params?.[0] as { to: string; amount: string; fundingSource: string };
        assert.equal(req.to, T2);
        assert.equal(req.amount, "0.00300701");
        assert.equal(req.fundingSource, "shielded");
        return "cd".repeat(32) as T;
      }
      throw new Error(`Unexpected method ${method}`);
    },
  };
  const fakeWindow = {
    noirwallet: { isNoirWallet: true, version: "2.3.0", zcash: zcashProvider },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Window;

  const adapter = new NoirZcashWalletAdapter({ network: "testnet", window: fakeWindow, detectionTimeout: 100 });
  assert.equal(await adapter.detect(), true);
  assert.equal(adapter.extensionVersion, "2.3.0");
  const acc = await adapter.connect();
  assert.equal(acc.shielded, "utest1shieldedtestaddress0001");
  const bal = await adapter.getBalance();
  assert.equal(bal.shielded, "0.25");
  const txid = await sendTest(adapter, T2, "0.00300701");
  assert.equal(txid, "cd".repeat(32));
  assert.ok(calls.includes("zcash_sendTransaction"));
});

test("reverseHash32 flips Zcash internal block hash to explorer byte order", () => {
  const internal = "0x0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20" as const;
  const explorer = reverseHash32(internal);
  assert.equal(explorer, "201f1e1d1c1b1a191817161514131211100f0e0d0c0b0a090807060504030201");
  assert.equal(`0x${reverseHash32(`0x${explorer}`)}`, internal);
});

test("readBlockHeight parses BlockID protobuf even when hash field is present", () => {
  // field 1 (tag 8) = 4784089 (0xd9 0xff 0xa3 0x02), field 2 (tag 18, len 4) = dummy hash
  const msg = Uint8Array.from([8, 0xd9, 0xff, 0xa3, 0x02, 18, 4, 1, 2, 3, 4]);
  assert.equal(readBlockHeight(msg), 4784089);
  const hashFirst = Uint8Array.from([18, 4, 1, 2, 3, 4, 8, 0xd9, 0xff, 0xa3, 0x02]);
  assert.equal(readBlockHeight(hashFirst), 4784089);
  assert.throws(() => readBlockHeight(Uint8Array.from([18, 2, 1, 2])));
});

test("SPV header parsing, submit calldata encoding, and sync plan helpers", () => {
  // Build a synthetic 1487-byte header: version=5, prevHash=0x11*32, merkle=0x22*32, time=1700000000, bits=0x1f07ffff
  const buf = new Uint8Array(HEADER_BYTES);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 5, true);
  buf.fill(0x11, 4, 36);
  buf.fill(0x22, 36, 68);
  view.setUint32(100, 1700000000, true);
  view.setUint32(104, 0x1f07ffff, true);
  const headerHex = `0x${Buffer.from(buf).toString("hex")}` as const;

  const meta = parseHeaderMeta(headerHex);
  assert.equal(meta.version, 5);
  assert.equal(meta.prevHashInternal, `0x${"11".repeat(32)}`);
  assert.equal(meta.merkleRootInternal, `0x${"22".repeat(32)}`);
  assert.equal(meta.time, 1700000000);
  assert.equal(meta.bits, 0x1f07ffff);
  assert.equal(meta.solutionBytes, 1347);

  const validated = validateConsecutiveHeaders([headerHex], `0x${"11".repeat(32)}`);
  assert.equal(validated.count, 1);
  assert.equal(validated.raw, headerHex);
  assert.throws(() => validateConsecutiveHeaders([headerHex], `0x${"99".repeat(32)}`));
  assert.throws(() => validateConsecutiveHeaders(["0x1234"]));

  const calldata = buildSubmitHeadersCalldata(validated.raw);
  assert.ok(calldata.startsWith("0x"));
  assert.equal(NO_INPUTS, "0xa04b16834dc939ccf632d15dddaa6bcaed253d12068dca169fbd28bc403cf3ba");

  const plan = buildHeaderSyncPlan(4784089, 4784120);
  assert.deepEqual(plan, { fromHeight: 4784090, toHeight: 4784109, count: 20, blocksBehind: 31 });
  assert.equal(buildHeaderSyncPlan(4784120, 4784120).count, 0);

  // Consecutive 2-header prevHash link verification via double SHA-256
  const dsha1 = createHash("sha256").update(createHash("sha256").update(buf).digest()).digest();
  const buf2 = new Uint8Array(HEADER_BYTES);
  new DataView(buf2.buffer).setUint32(0, 5, true);
  buf2.set(dsha1, 4);
  const header2Hex = `0x${Buffer.from(buf2).toString("hex")}` as const;
  const two = validateConsecutiveHeaders([headerHex, header2Hex], `0x${"11".repeat(32)}`);
  assert.equal(two.count, 2);
  assert.throws(() => validateConsecutiveHeaders([headerHex, headerHex], `0x${"11".repeat(32)}`));
});

test("GET and POST /api/spv-sync return HTTP 200 with live tip status and consecutive header calldata", async () => {
  const h1 = new Uint8Array(HEADER_BYTES);
  new DataView(h1.buffer).setUint32(0, 5, true);
  h1.fill(0xaa, 4, 36);
  const h1Hash = createHash("sha256").update(createHash("sha256").update(h1).digest()).digest();
  const h2 = new Uint8Array(HEADER_BYTES);
  new DataView(h2.buffer).setUint32(0, 5, true);
  h2.set(h1Hash, 4);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("GetLatestBlock")) {
      // BlockID height = 4784091 (varint: 0xdb 0xff 0xa3 0x02) + grpc-status: 0 trailer
      const frame0 = [0, 0, 0, 0, 5, 8, 0xdb, 0xff, 0xa3, 0x02];
      const trailer = [...new TextEncoder().encode("grpc-status: 0\r\n")];
      const frame1 = [128, 0, 0, 0, trailer.length, ...trailer];
      return new Response(Uint8Array.from([...frame0, ...frame1]), { status: 200 });
    }
    if (url.includes("tatum.io")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const height = body.params?.[0];
      const raw = height === "4784090" ? Buffer.from(h1).toString("hex") : Buffer.from(h2).toString("hex");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: raw }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const rawBody = JSON.parse(String(init?.body ?? "{}"));
    const calls = Array.isArray(rawBody) ? rawBody : [rawBody];
    const SEL_CP = id("checkpointHeight()").slice(0, 10);
    const SEL_TIP = id("tipHeight()").slice(0, 10);
    const SEL_CANON = id("canonical(uint256)").slice(0, 10);
    const results = calls.map((c: { id: number; params?: [{ data?: string }] }) => {
      const data = c.params?.[0]?.data ?? "";
      let result = `0x${"00".repeat(32)}`;
      if (data.startsWith(SEL_CP)) result = `0x${(4784071).toString(16).padStart(64, "0")}`;
      else if (data.startsWith(SEL_TIP)) result = `0x${(4784089).toString(16).padStart(64, "0")}`;
      else if (data.startsWith(SEL_CANON)) result = `0x${"aa".repeat(32)}`;
      return { jsonrpc: "2.0", id: c.id, result };
    });
    return new Response(JSON.stringify(Array.isArray(rawBody) ? results : results[0]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const getRes = await spvSyncGet();
    assert.equal(getRes.status, 200);
    const statusBody = (await getRes.json()) as Record<string, unknown>;
    assert.equal(statusBody.chainId, 97);
    assert.equal(statusBody.checkpointHeight, 4784071);
    assert.equal(statusBody.onChainTipHeight, 4784089);
    assert.equal(statusBody.zcashNetworkTipHeight, 4784091);
    assert.equal(statusBody.blocksBehind, 2);

    const postRes = await spvSyncPost(new Request("http://localhost/api/spv-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ maxBlocks: 2 }),
    }));
    assert.equal(postRes.status, 200);
    const postBody = (await postRes.json()) as Record<string, unknown>;
    assert.equal(postBody.broadcast, false);
    assert.equal(postBody.count, 2);
    assert.equal(postBody.fromHeight, 4784090);
    assert.equal(postBody.toHeight, 4784091);
    assert.equal(postBody.headersBytes, 2 * HEADER_BYTES);
    assert.ok(String(postBody.calldata).startsWith("0x"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("buildZcashProof constructs valid ZcashTx.Proof matching Merkle root and NO_INPUTS", async () => {
  const outScript = Buffer.from(`17a914${"11".repeat(20)}87`, "hex");
  const zatsLe = Buffer.alloc(8);
  zatsLe.writeBigUInt64LE(300_701n);
  const rawTx = Buffer.concat([
    Buffer.from("050000800a27a7269230e1420000000046ff4800", "hex"), // 20-byte v5 txHeader
    Buffer.from([0]), // 0 transparent inputs -> shielded (NO_INPUTS)
    Buffer.from([1]), zatsLe, outScript, // 1 transparent P2SH output
    Buffer.from([0, 0, 0]), // 0 sapling spends, 0 sapling outs, 0 orchard actions
  ]);
  const b2 = (name: string | Uint8Array, data: Uint8Array) =>
    Buffer.from(blake2b(data, { dkLen: 32, personalization: typeof name === "string" ? Buffer.from(name) : name }));
  const txidInternal = b2(
    Buffer.concat([Buffer.from("ZcashTxHash_"), rawTx.subarray(8, 12)]),
    Buffer.concat([
      b2("ZTxIdHeadersHash", rawTx.subarray(0, 20)),
      b2("ZTxIdTranspaHash", Buffer.concat([
        b2("ZTxIdPrevoutHash", new Uint8Array()),
        b2("ZTxIdSequencHash", new Uint8Array()),
        b2("ZTxIdOutputsHash", Buffer.concat([zatsLe, outScript])),
      ])),
      b2("ZTxIdSaplingHash", new Uint8Array()),
      b2("ZTxIdOrchardHash", new Uint8Array()),
    ]),
  );
  const txidExplorer = Buffer.from(txidInternal).reverse().toString("hex");
  const siblingInternal = Buffer.alloc(32, 0x33);
  const siblingExplorer = Buffer.from(siblingInternal).reverse().toString("hex");
  const dshaPair = createHash("sha256").update(createHash("sha256").update(Buffer.concat([txidInternal, siblingInternal])).digest()).digest();
  const header = new Uint8Array(HEADER_BYTES);
  header.set(dshaPair, 36);

  const built = await buildZcashProof(rawTx, [txidExplorer, siblingExplorer], header);
  assert.equal(built.shielded, true);
  assert.equal(built.txid, `0x${txidExplorer}`);
  assert.equal(built.proof.prevoutsDigest, NO_INPUTS);
  assert.equal(built.proof.merklePath.length, 1);
  assert.equal(built.proof.txIndex, "0");
});
