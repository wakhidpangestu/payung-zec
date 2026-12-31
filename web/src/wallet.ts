// Dompet BNB Chain (EIP-6963) dan dompet Zcash (NoirWallet, lewat Zcash Wallet Adapter). Tanpa tampilan.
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
  transparent?: string;
  shielded: boolean;
  test: boolean; // NoirWallet sedang di Testnet Mode
  balance?: string; // kosong berarti belum tahu, bukan nol
  state: "ok" | "waiting" | "locked" | "silent";
}
export type NoirPresence = "checking" | "detected" | "missing";

export const CHAIN_ID = 97;
const CHAIN = {
  chainId: "0x61",
  chainName: "BNB Smart Chain Testnet",
  nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: ["https://bsc-testnet-rpc.publicnode.com"],
  blockExplorerUrls: ["https://testnet.bscscan.com"],
};
const LAST = "payung-wallet";
const NOIR = "payung-noir"; // pernah disambungkan, jadi boleh ditanya diam-diam

export let found: readonly Found[] = [];
export let account: Account | null = null;
export let zcash: ZcashAccount | null = null;
export let noirPresence: NoirPresence = "checking";
export let noirVersion: string | null = null;

const watchers = new Set<() => void>();
export const onWallet = (fn: () => void) => void watchers.add(fn);
const changed = () => watchers.forEach((fn) => fn());

type Loose = { request(a: { method: string; params?: unknown }): Promise<unknown>; on?: (e: string, f: (v: never) => void) => void; removeListener?: (e: string, f: (v: never) => void) => void };
const loose = (p: EIP1193Provider) => p as unknown as Loose;

function store(id?: string, key = LAST) {
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
  } catch {
    // Penyimpanan diblokir: dompet dipilih lagi di kunjungan berikutnya.
  }
}
function stored(key = LAST) {
  try {
    return localStorage.getItem(key);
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
  syncInjectedNoir();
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
let recheck = async () => {};
async function enter(w: Found, address: Address) {
  leave();
  const p = loose(w.provider);
  // Sebagian dompet belum punya jaringan sebelum dipilih. Akunnya tetap sah.
  let chainId = await p.request({ method: "eth_chainId" }).then(Number, () => undefined);
  const set = (next: Address | undefined) => {
    if (next === account?.address && (!next || chainId === account?.chainId)) return;
    // Dompet yang dikunci menyebut daftar kosong. Begitu dibuka lagi, akunnya kembali sendiri.
    account = next ? { address: next, chainId, from: w } : null;
    changed();
  };
  const accounts = (a: never) => set(evmAccount(a));
  const chain = (c: never) => {
    chainId = Number(c);
    set(account?.address);
  };
  let here = true;
  p.on?.("accountsChanged", accounts);
  p.on?.("chainChanged", chain);
  leave = () => {
    here = false;
    p.removeListener?.("accountsChanged", accounts);
    p.removeListener?.("chainChanged", chain);
  };
  // Tidak semua dompet mengabari tiap perubahan, jadi sesekali ditanya langsung.
  recheck = async () => {
    try {
      const [list, id] = await Promise.all([p.request({ method: "eth_accounts" }), p.request({ method: "eth_chainId" })]);
      if (!here) return;
      chainId = Number(id);
      set(evmAccount(list));
    } catch {
      // Dompetnya sedang diam. Yang terakhir diketahui tetap dipakai.
    }
  };
  account = { address, chainId, from: w };
  changed();
}

export { WalletError };

/** Kata dompet yang sebenarnya, digali dari bungkus-bungkusnya. */
export function detail(e: unknown): { code?: number; text: string } {
  type Raw = { code?: number | string; message?: string; data?: Raw; cause?: Raw; originalError?: Raw };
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
  const rawCode = (e as { code?: unknown } | null)?.code;
  return code === 4001 || rawCode === "USER_REJECTED" || /reject|denied|declin|cancel/i.test(text);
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
  recheck = async () => {};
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

type Noir = import("@rhea-finance/zcash-wallet-adapter/noir-wallet").NoirZcashWalletAdapter;
type InjectedNoir = { isNoirWallet?: boolean; version?: string; zcash?: unknown };
type Shown = { shielded: string; transparent: string };
let noirTurn = 0; // naik tiap sambung atau putus, supaya jawaban lama tidak menimpa yang baru
let asking = false; // jendela izin NoirWallet sedang terbuka
let misses = 0;

function readInjectedNoir(): InjectedNoir | null {
  if (typeof window === "undefined") return null;
  const w = (window as { noirwallet?: InjectedNoir }).noirwallet;
  return w?.isNoirWallet && w.zcash ? w : null;
}

function setNoirPresence(next: NoirPresence, version: string | null) {
  if (noirPresence === next && noirVersion === version) return;
  noirPresence = next;
  noirVersion = version;
  changed();
}

function syncInjectedNoir(): boolean {
  const injected = readInjectedNoir();
  if (injected) {
    setNoirPresence("detected", typeof injected.version === "string" && injected.version ? injected.version : noirVersion);
    return true;
  }
  return false;
}

let adapter: Promise<Noir> | null = null;
/** Adapter NoirWallet, atau null kalau dompetnya tidak terpasang di browser ini. */
async function getNoir(): Promise<Noir | null> {
  adapter ??= import("@rhea-finance/zcash-wallet-adapter/noir-wallet").then(({ NoirZcashWalletAdapter }) => {
    const noir = new NoirZcashWalletAdapter({ network: "testnet", detectionTimeout: 1000 });
    hear(noir);
    return noir;
  }).catch((e) => {
    adapter = null; // gagal diunduh: boleh dicoba lagi
    throw e;
  });
  const noir = await adapter;
  const detected = await noir.detect();
  setNoirPresence(detected ? "detected" : "missing", detected ? (noir.extensionVersion ?? readInjectedNoir()?.version ?? null) : null);
  return detected ? noir : null;
}

let detecting: Promise<boolean> | null = null;
/** Proactively probe for the NoirWallet extension in the browser (without opening a popup). */
export async function detectNoir(force = false): Promise<boolean> {
  if (syncInjectedNoir()) {
    void getNoir().catch(() => undefined);
    return true;
  }
  if (!force && noirPresence === "missing") return false;
  if (detecting) return detecting;
  if (force || noirPresence === "checking") setNoirPresence("checking", null);
  detecting = getNoir()
    .then((noir) => {
      if (!noir) setNoirPresence("missing", null);
      return Boolean(noir);
    })
    .catch(() => {
      setNoirPresence("missing", null);
      return false;
    })
    .finally(() => {
      detecting = null;
    });
  return detecting;
}

const within = <T>(p: Promise<T>, ms = 8000) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("no answer")), ms))]);

function setZcash(next: ZcashAccount | null) {
  if (JSON.stringify(next) === JSON.stringify(zcash)) return;
  zcash = next;
  changed();
}
function showZcash(got: Shown) {
  const address = got.shielded || got.transparent;
  if (!address) throw new WalletError("no-account");
  const same = zcash?.address === address;
  setZcash({
    address,
    transparent: got.transparent || undefined,
    shielded: Boolean(got.shielded),
    test: isTestAddress(got.shielded),
    balance: same ? zcash!.balance : undefined,
    state: same ? zcash!.state : "waiting",
  });
}

function forgetZcash() {
  noirTurn++;
  store(undefined, NOIR);
  setZcash(null);
}

/** Kabar dari NoirWallet: akun atau jaringan berganti, terkunci, atau izinnya dicabut. */
function hear(noir: Noir) {
  noir.on("accountChanged", () => void refreshZcash());
  noir.on("chainChanged", () => void refreshZcash());
  // Saat dikunci, NoirWallet mengirim daftar akun kosong. Adapter melaporkannya sebagai galat dengan daftar itu di `cause`.
  noir.on("error", (e) => {
    if (zcash && Array.isArray(e.cause) && !e.cause.length) setZcash({ ...zcash, balance: undefined, state: "locked" });
  });
  // Selama kita sendiri yang membaca, hasil bacaannya yang menentukan: terkunci juga dilaporkan sebagai putus.
  noir.on("disconnect", () => {
    if (!reading && !asking) forgetZcash();
  });
}

/** Belum tersambung berarti terkunci atau belum diizinkan, bukan galat. */
const notConnected = (e: unknown) => {
  if ((e as { code?: unknown }).code === "WALLET_NOT_CONNECTED") return null;
  throw e;
};

let reading: Promise<void> | null = null;
/** Baca ulang akun dan saldo NoirWallet tanpa memunculkan jendela apa pun. */
export const refreshZcash = () => (reading ??= readZcash().finally(() => (reading = null)));
async function readZcash() {
  if (asking) return;
  if (!stored(NOIR) && !zcash) {
    if (!syncInjectedNoir() && noirPresence === "checking") setNoirPresence("missing", null);
    return;
  }
  const turn = noirTurn;
  const noir = await getNoir();
  if (!noir || asking) return;
  try {
    // Sambungan diam-diam tidak pernah membuka jendela izin, dan sekaligus menyalakan kabar dari dompet.
    const got = await within(noir.isConnected ? noir.getAccounts() : noir.connect({ silent: true }).catch(notConnected));
    if (turn !== noirTurn) return;
    misses = 0;
    if (!got) return void (zcash && setZcash({ ...zcash, balance: undefined, state: "locked" }));
    showZcash(got);
  } catch {
    // Sekali diam itu wajar. Dua kali berarti NoirWallet memulai ulang dan halaman ini kehilangan sambungannya.
    if (turn === noirTurn && ++misses > 1 && zcash) setZcash({ ...zcash, balance: undefined, state: "silent" });
    return;
  }
  const balance = await within(noir.getBalance(), 20_000).catch((e) => (/lock/i.test(detail(e).text) ? "locked" as const : null));
  if (turn !== noirTurn || !zcash) return;
  if (balance === "locked") return setZcash({ ...zcash, balance: undefined, state: "locked" });
  // Belum sinkron berarti belum tahu, bukan nol. Handles both populated and empty `accounts` arrays.
  const synced = balance ? (balance.accounts?.length ? balance.accounts[0]?.synced !== false : true) : false;
  const known = synced ? (balance?.spendable ?? balance?.available ?? balance?.shielded) : undefined;
  setZcash({ ...zcash, balance: known, state: known === undefined ? "waiting" : "ok" });
}

export async function connectZcash() {
  const noir = await getNoir();
  if (!noir) throw new WalletError("missing");
  asking = true;
  try {
    const got = await noir.connect();
    noirTurn++;
    misses = 0;
    showZcash(got);
    store("1", NOIR);
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError(isNo(e) ? "rejected" : "failed", detail(e).text);
  } finally {
    asking = false;
  }
  await reading;
  void refreshZcash();
}
/** Bayar TAZ dari NoirWallet ke alamat setor. Mengembalikan nomor transaksinya. */
export async function payTestZec(to: string, amount: string): Promise<string> {
  await connectZcash();
  try {
    return await sendTest((await getNoir())!, to, amount);
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError(isNo(e) ? "rejected" : "failed", detail(e).text);
  }
}
export async function disconnectZcash() {
  forgetZcash();
  await (await getNoir())?.disconnect().catch(() => undefined);
}

// ---------------------------------------------------------------- selalu terbaru

if (typeof addEventListener === "function") {
  addEventListener("noirwallet#initialized", () => {
    syncInjectedNoir();
    void refreshZcash();
  });
}

const refresh = () => {
  if (document.hidden) return;
  if (account || stored()) void recheck();
  void refreshZcash();
};
setInterval(refresh, 10_000);
addEventListener("focus", refresh);
document.addEventListener("visibilitychange", refresh);
// NoirWallet memasang dirinya sesaat setelah halaman terbuka.
setTimeout(() => {
  if (!syncInjectedNoir() && noirPresence === "checking") setNoirPresence("missing", null);
  refresh();
}, 800);

lookForWallets();
