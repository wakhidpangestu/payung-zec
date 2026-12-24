import assert from "node:assert/strict";
import { test } from "node:test";
import { AbiCoder, keccak256 } from "ethers";
import { payout, premium, presets, spot, today, year } from "../src/price.ts";
import { depositAddress, isTestAddress, sendTest, zatsToZec } from "../src/zec.ts";
import { choosePayment, depositAddress as serverAddress, readHeight, readPayments } from "../api/relay.ts";
import { BackupError, claimMessage, claimScope, pickBatch, readBackup, writeBackup } from "../src/ticket.ts";

const POOL = "0x00000000000000000000000000000000000000AA";
const abi = AbiCoder.defaultAbiCoder();

test("premi 24 Desember sama dengan dokumen konsep", () => {
  assert.equal(spot, 728.3);
  assert.equal(premium(today), 2.19);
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
  const noir = (shielded: string) => ({ zcash: {
    getAccounts: async () => ({ shielded }),
    connect: async () => ({ shielded }),
    sendTransaction: async (p: unknown) => (sent.push(p), "ab".repeat(32)),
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
