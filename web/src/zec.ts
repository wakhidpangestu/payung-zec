// Bayar pakai ZEC. Harga tukarnya asli dari NEAR Intents, tapi di testnet yang dikirim cuma TAZ.
import { deployment } from "./deployment.ts";
import { WalletError } from "./wallet-error.ts";

const API = "https://1click.chaindefuser.com/v0/quote";
const ZEC = "nep141:zec.omft.near";
const USDT_BSC = "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near";
// Permintaan harga saja (dry) tetap wajib menyebut alamat. Ini alamat contoh umum, bukan milik pembeli.
const EXAMPLE_REFUND = "t1Hsc1LR8yKnbbe3twRp88p6vFfC5t7DLbs";

export interface Quote {
  zec: string; // desimal, siap dikirim ke dompet
  minutes: number;
}

/** Berapa ZEC supaya kontrak menerima tepat `usd`. Tidak membuat pesanan dan tidak mengirim alamat pembeli. */
export async function quote(usd: number): Promise<Quote> {
  const response = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({
      dry: true,
      swapType: "EXACT_OUTPUT",
      slippageTolerance: 100,
      originAsset: ZEC,
      depositType: "ORIGIN_CHAIN",
      destinationAsset: USDT_BSC,
      amount: String(BigInt(Math.round(usd * 100)) * 10n ** 16n),
      refundTo: EXAMPLE_REFUND,
      refundType: "ORIGIN_CHAIN",
      recipient: deployment!.contracts.PayungPool.address,
      recipientType: "DESTINATION_CHAIN",
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
    }),
  });
  if (!response.ok) throw new Error(`quote ${response.status}`);
  const { quote: q } = (await response.json()) as { quote?: { amountInFormatted?: string; timeEstimate?: number } };
  if (!/^\d+(\.\d{1,8})?$/.test(q?.amountInFormatted ?? "") || !Number(q!.amountInFormatted)) throw new Error("quote format");
  return { zec: q!.amountInFormatted!, minutes: Math.max(1, Math.round((q!.timeEstimate ?? 0) / 60)) };
}

export const isTestAddress = (address: string) => /^(utest1|ztestsapling1)[0-9a-z]+$/.test(address);

type Noir = { zcash: {
  getAccounts(): Promise<{ shielded: string } | null>;
  connect(): Promise<{ shielded: string }>;
  sendTransaction(p: { to: string; amount: string; fundingSource: "shielded" }): Promise<string>;
} };

/**
 * Kirim TAZ dari saldo privat ke alamat privat milik pengguna sendiri.
 * Alamat testnet dicek tepat sebelum kirim, jadi ZEC asli tidak pernah bisa terkirim dari sini.
 */
export async function sendTest(noir: Noir, amount: string): Promise<string> {
  const to = ((await noir.zcash.getAccounts()) ?? (await noir.zcash.connect())).shielded;
  if (!to) throw new WalletError("no-account");
  if (!isTestAddress(to)) throw new WalletError("mainnet");
  const id = await noir.zcash.sendTransaction({ to, amount, fundingSource: "shielded" });
  if (!/^[0-9a-f]{64}$/i.test(id)) throw new WalletError("failed", "txid");
  return id;
}

export const zcashTx = (id: string) => `https://testnet.zcashexplorer.app/transactions/${id}`;
export const TAZ_FAUCETS = ["https://jacknrose.co.uk/faucet-taz", "https://zcash-faucet.vercel.app/"] as const;
