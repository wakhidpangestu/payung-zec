import assert from "node:assert/strict";
import { test } from "node:test";
import { AbiCoder, keccak256 } from "ethers";
import { payout, premium, presets, spot, today, year } from "../src/price.ts";
import { isTestAddress, sendTest } from "../src/zec.ts";
import { BackupError, claimMessage, claimScope, readBackup, writeBackup } from "../src/ticket.ts";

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

test("langkah ZEC: cuma alamat testnet yang boleh, dan balik ke pemiliknya", async () => {
  const sent: unknown[] = [];
  const noir = (shielded: string) => ({ zcash: {
    getAccounts: async () => ({ shielded }),
    connect: async () => ({ shielded }),
    sendTransaction: async (p: unknown) => (sent.push(p), "ab".repeat(32)),
  } });
  for (const real of ["u1abc", "zs1abc", "t1abc", "tm1abc", ""]) {
    assert.equal(isTestAddress(real), false);
    await assert.rejects(sendTest(noir(real), "0.003"));
  }
  assert.equal(sent.length, 0);
  assert.equal(await sendTest(noir("utest1abc"), "0.003"), "ab".repeat(32));
  assert.deepEqual(sent, [{ to: "utest1abc", amount: "0.003", fundingSource: "shielded" }]);
});
