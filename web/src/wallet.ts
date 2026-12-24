// Dompet BNB Chain (EIP-6963) dan dompet Zcash (NoirWallet). Tanpa tampilan.
import type { EIP1193Provider } from "viem";
import type { Address } from "./deployment.ts";
import { WalletError } from "./wallet-error.ts";
import { isTestAddress, sendTest } from "./zec.ts";

export interface Found {
  id: string;
  name: string;
  icon?: string;
  provider: EIP1193Provider;
}
export interface Account {
  address: Address;
  chainId?: number;
  from: Found;
}
export interface ZcashAccount {
  address: string;
  shielded: boolean;
  test: boolean; // NoirWallet sedang di Testnet Mode
  balance?: string;
}

export const CHAIN_ID = 97;
const CHAIN = {
  chainId: "0x61",
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: ["https://bsc-testnet-rpc.publicnode.com"],
  blockExplorerUrls: ["https://testnet.bscscan.com"],
};
const LAST = "payung-wallet";

export let found: readonly Found[] = [];
export let account: Account | null = null;
export let zcash: ZcashAccount | null = null;

const watchers = new Set<() => void>();
export const onWallet = (fn: () => void) => void watchers.add(fn);
const changed = () => watchers.forEach((fn) => fn());

type Loose = { request(a: { method: string; params?: unknown }): Promise<unknown>; on?: (e: string, f: (v: never) => void) => void; removeListener?: (e: string, f: (v: never) => void) => void };
const loose = (p: EIP1193Provider) => p as unknown as Loose;

function store(id?: string) {
  try {
    if (id) localStorage.setItem(LAST, id);
    else localStorage.removeItem(LAST);
  } catch {
    // Penyimpanan diblokir: dompet dipilih lagi di kunjungan berikutnya.
  }
}
function stored() {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

let returning = false;
function add(w: Found) {
  if (found.some((x) => x.id === w.id || x.provider === w.provider)) return;
  found = [...found.filter((x) => x.id !== "injected"), w];
  changed();
  // Kembali ke dompet terakhir tanpa bertanya. Ia hanya menjawab kalau masih percaya situs ini.
  if (!account && !returning && w.id === stored()) {
    returning = true;
    loose(w.provider).request({ method: "eth_accounts" }).then((a) => {
      const first = evmAccount(a);
      if (first) return enter(w, first);
    }).catch(() => undefined);
  }
}

export function lookForWallets() {
  dispatchEvent(new Event("eip6963:requestProvider"));
  const old = (window as { ethereum?: EIP1193Provider }).ethereum;
  if (!found.length && old) add({ id: "injected", name: "Browser wallet", provider: old });
}
addEventListener("eip6963:announceProvider", (e) => {
  const x = (e as CustomEvent<{ info: { rdns: string; name: string; icon: string }; provider: EIP1193Provider }>).detail;
  if (!x?.info?.rdns || !x.provider) return;
  add({
    id: x.info.rdns,
    name: String(x.info.name).slice(0, 40),
    // Hanya gambar yang tertanam. Alamat luar akan memberi tahu pihak lain siapa yang membuka halaman ini.
    icon: /^data:image\//.test(x.info.icon) ? x.info.icon : undefined,
    provider: x.provider,
  });
});

/** Dompet multi-jaringan bisa menyebut alamat yang bukan alamat BNB Chain. */
const evmAccount = (list: unknown) =>
  (Array.isArray(list) ? list : []).find((x): x is Address => typeof x === "string" && /^0x[0-9a-fA-F]{40}$/.test(x));

let leave = () => {};
async function enter(w: Found, address: Address) {
  leave();
  // Sebagian dompet belum punya jaringan sebelum dipilih. Akunnya tetap sah.
  const chainId = await loose(w.provider).request({ method: "eth_chainId" }).then(Number, () => undefined);
  account = { address, chainId, from: w };
  const accounts = (a: never) => {
    const next = evmAccount(a);
    account = next && account ? { ...account, address: next } : null;
    changed();
  };
  const chain = (c: never) => {
    if (account) account = { ...account, chainId: Number(c) };
    changed();
  };
  const p = loose(w.provider);
  p.on?.("accountsChanged", accounts);
  p.on?.("chainChanged", chain);
  leave = () => {
    p.removeListener?.("accountsChanged", accounts);
    p.removeListener?.("chainChanged", chain);
  };
  changed();
}

export { WalletError };

/** Kata dompet yang sebenarnya, digali dari bungkus-bungkusnya. */
export function detail(e: unknown): { code?: number; text: string } {
  type Raw = { code?: number; message?: string; data?: Raw; cause?: Raw; originalError?: Raw };
  let at = e as Raw | undefined;
  let code: number | undefined;
  let text = "";
  for (let i = 0; at && typeof at === "object" && i < 6; i++) {
    code ??= typeof at.code === "number" ? at.code : undefined;
    if (at.message && !/^internal (json-rpc )?error\.?$/i.test(at.message)) text ||= at.message;
    at = at.data ?? at.originalError ?? at.cause;
  }
  return { code, text: text.split("\n")[0]!.slice(0, 160) };
}
export const isNo = (e: unknown) => {
  const { code, text } = detail(e);
  return code === 4001 || /reject|denied|declin|cancel/i.test(text);
};

export async function connect(w: Found, waiting: () => void, signal: AbortSignal) {
  const p = loose(w.provider);
  let why: unknown;
  for (const ask of [
    () => p.request({ method: "eth_requestAccounts" }),
    async () => {
      await p.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      return p.request({ method: "eth_accounts" });
    },
  ])
    try {
      const first = evmAccount(await ask());
      if (signal.aborted) throw new WalletError("stopped");
      if (!first) throw new WalletError("no-account");
      await enter(w, first);
      store(w.id);
      return;
    } catch (e) {
      if (e instanceof WalletError) throw e;
      if (isNo(e)) throw new WalletError("rejected");
      const { code, text } = detail(e);
      if (code === -32002 || /already pending/i.test(text)) {
        // Pertanyaan sebelumnya masih terbuka di dompet. Tunggu jawabannya.
        waiting();
        while (!signal.aborted) {
          await new Promise((r) => setTimeout(r, 700));
          const first = evmAccount(await p.request({ method: "eth_accounts" }).catch(() => []));
          if (first) {
            await enter(w, first);
            store(w.id);
            return;
          }
        }
        throw new WalletError("stopped");
      }
      why ??= e;
    }
  console.warn("dompet", w.id, why);
  throw new WalletError("failed", detail(why).text);
}

export function disconnect() {
  leave();
  leave = () => {};
  account = null;
  store();
  changed();
}

export async function useTestnet() {
  if (!account) throw new WalletError("no-account");
  const p = loose(account.from.provider);
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.chainId }] });
  } catch (e) {
    if (isNo(e)) throw new WalletError("rejected");
    try {
      await p.request({ method: "wallet_addEthereumChain", params: [CHAIN] });
      await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN.chainId }] });
    } catch (again) {
      throw new WalletError(isNo(again) ? "rejected" : "chain", detail(again).text);
    }
  }
  const id = Number(await p.request({ method: "eth_chainId" }));
  if (account) account = { ...account, chainId: id };
  changed();
  if (id !== CHAIN_ID) throw new WalletError("chain");
}

// ---------------------------------------------------------------- Zcash

export async function connectZcash() {
  const { getNoirWallet } = await import("@noir-wallet/sdk");
  const noir = getNoirWallet();
  if (!noir) throw new WalletError("missing");
  try {
    const got = await noir.zcash.connect();
    const address = got.shielded || got.transparent;
    if (!address) throw new WalletError("no-account");
    zcash = { address, shielded: Boolean(got.shielded), test: isTestAddress(got.shielded) };
    changed();
    const balance = await noir.zcash.getBalance().catch(() => null);
    // Belum sinkron berarti belum tahu, bukan nol.
    if (balance?.accounts?.[0]?.synced) zcash = { ...zcash, balance: balance.shielded };
    changed();
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError(isNo(e) ? "rejected" : "failed", detail(e).text);
  }
}
/** Bayar TAZ dari NoirWallet. Mengembalikan nomor transaksinya. */
export async function payTestZec(amount: string): Promise<string> {
  await connectZcash();
  const { getNoirWallet } = await import("@noir-wallet/sdk");
  try {
    return await sendTest(getNoirWallet()!, amount);
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError(isNo(e) ? "rejected" : "failed", detail(e).text);
  }
}
export async function disconnectZcash() {
  zcash = null;
  changed();
  const { getNoirWallet } = await import("@noir-wallet/sdk");
  await getNoirWallet()?.zcash.disconnect().catch(() => undefined);
}

lookForWallets();
