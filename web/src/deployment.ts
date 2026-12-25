// Alamat kontrak di BSC Testnet, disalin dari hasil pemasangan (npm run deployment -- <berkas>).
import data from "./deployment.json" with { type: "json" };

export type Address = `0x${string}`;
export type ContractName = "PayungPool" | "ZecDesk" | "TestnetDesk" | "TestUSDT" | "TestnetPriceSource" | "Semaphore" | "SemaphoreVerifier";
export interface Deployment {
  chainId: 97;
  rpc?: string; // hanya untuk uji lokal
  block: string;
  /** Meja uji: ZecDesk menerima ZEC mainan, TestnetDesk versi sebelumnya. Hanya salah satu yang terpasang. */
  contracts: Record<Exclude<ContractName, "ZecDesk" | "TestnetDesk">, { address: Address; tx: Address }> & Partial<Record<"ZecDesk" | "TestnetDesk", { address: Address; tx: Address }>>;
  verified: Partial<Record<ContractName, { sourcify: string | null; bscscan: string }>>;
  /** `zec`: putaran di BSC Testnet yang dibayar ZEC mainan, dicatat dengan tangan setelah dicek. */
  round: { batch?: number; buys?: string[]; finish?: string; claims?: { tx: string; to: string }[]; payout?: string; at?: string; zec?: { buy: string; finish: string; claim: string }[] };
}

/** Kosong kalau kontraknya belum dipasang. Halaman tetap jalan dengan mode latihan. */
export const deployment = (data as { contracts?: unknown }).contracts ? (data as unknown as Deployment) : null;
export const SCAN = "https://testnet.bscscan.com";
export const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;
/** Kode sumber yang sudah cocok: BscScan kalau sudah selesai di sana, kalau belum Sourcify. */
export const sourceLink = (name: ContractName) => {
  const at = deployment?.contracts[name];
  if (!at) return null;
  return deployment!.verified[name]?.bscscan === "cocok" ? `${SCAN}/address/${at.address}#code` : `https://repo.sourcify.dev/97/${at.address}`;
};
