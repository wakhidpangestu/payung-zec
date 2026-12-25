// Bayar tiket pakai ZEC mainan (TAZ) di Zcash Testnet. Alamat setornya dihitung kontrak dari isi pesanan.
import { sha256 } from "@noble/hashes/sha2";
import { WalletError } from "./wallet-error.ts";

const DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Alamat P2SH testnet (t2…) dari hash 20 byte milik kontrak. */
export function depositAddress(hash: string): string {
  const body = Uint8Array.from(`1cba${hash.replace(/^0x/, "")}`.match(/../g)!, (h) => parseInt(h, 16));
  if (body.length !== 22) throw new Error("hash setor");
  const all = [...body, ...sha256(sha256(body)).slice(0, 4)];
  let n = all.reduce((sum, b) => sum * 256n + BigInt(b), 0n);
  let out = "";
  for (; n; n /= 58n) out = DIGITS[Number(n % 58n)] + out;
  return out;
}
/** 300701 zatoshi menjadi "0.00300701". */
export const zatsToZec = (zats: bigint) => `${zats / 100_000_000n}.${String(zats % 100_000_000n).padStart(8, "0")}`;

export const isTestAddress = (address: string) => /^(utest1|ztestsapling1)[0-9a-z]+$/.test(address);

/** Bagian Zcash Wallet Adapter yang dipakai buat membayar. */
type Payer = {
  getAccounts(): Promise<{ shielded: string } | null>;
  connect(): Promise<{ shielded: string }>;
  signAndSendTransaction(p: { to: string; amount: string; fundingSource: "shielded" }): Promise<string>;
};

/**
 * Kirim TAZ dari saldo privat ke alamat setor pesanan. Dompet dan tujuannya dicek testnet
 * tepat sebelum kirim, jadi ZEC asli tidak pernah bisa terkirim dari sini.
 */
export async function sendTest(noir: Payer, to: string, amount: string): Promise<string> {
  const mine = ((await noir.getAccounts()) ?? (await noir.connect())).shielded;
  if (!mine) throw new WalletError("no-account");
  if (!isTestAddress(mine) || !/^t2[1-9A-HJ-NP-Za-km-z]{33}$/.test(to)) throw new WalletError("mainnet");
  const id = await noir.signAndSendTransaction({ to, amount, fundingSource: "shielded" });
  if (!/^[0-9a-f]{64}$/i.test(id)) throw new WalletError("failed", "txid");
  return id;
}

export const zcashTx = (id: string) => `https://testnet.zcashexplorer.app/transactions/${id}`;
export const TAZ_FAUCETS = ["https://jacknrose.co.uk/faucet-taz"] as const;
