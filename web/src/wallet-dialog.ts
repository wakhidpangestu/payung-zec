// Dialog dompet: BNB Chain untuk jalan di testnet, Zcash untuk melihat dompet ZEC lu.
import { deployment, SCAN, short } from "./deployment.ts";
import { $, el, keepFocus, num, render, say, segmented } from "./ui.ts";
import * as wallets from "./wallet.ts";
import { WalletError, type Found } from "./wallet.ts";
import { NOIR_INSTALL_URL } from "./zec.ts";

/** id, nama, logo, unduhan, dan alamat pembuka di aplikasi HP. */
const KNOWN: { id: string; name: string; logo: string; get: string; phone?: (host: string, url: string) => string }[] = [
  { id: "io.metamask", name: "MetaMask", logo: "metamask", get: "https://metamask.io/download", phone: (h) => `https://link.metamask.io/dapp/${h}` },
  { id: "com.binance.wallet", name: "Binance Wallet", logo: "binance", get: "https://www.binance.com/en/download" },
  { id: "com.trustwallet.app", name: "Trust Wallet", logo: "trust", get: "https://trustwallet.com/download", phone: (_, u) => `https://link.trustwallet.com/open_url?coin_id=20000714&url=${encodeURIComponent(u)}` },
  { id: "com.okex.wallet", name: "OKX Wallet", logo: "okx", get: "https://okx.com/download", phone: (_, u) => `https://web3.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(u)}`)}` },
  { id: "io.rabby", name: "Rabby", logo: "rabby", get: "https://rabby.io" },
  { id: "com.bitget.web3", name: "Bitget Wallet", logo: "bitget", get: "https://web3.bitget.com/en/wallet-download" },
  { id: "pro.tokenpocket", name: "TokenPocket", logo: "tokenpocket", get: "https://tokenpocket.pro/en/download/app" },
  { id: "com.safepal", name: "SafePal", logo: "safepal", get: "https://www.safepal.com/en/download" },
  { id: "com.coinbase.wallet", name: "Base (Coinbase)", logo: "coinbase", get: "https://coinbase.com/wallet/downloads" },
  { id: "so.onekey.app.wallet", name: "OneKey", logo: "onekey", get: "https://www.onekey.so/download/" },
  { id: "com.bybit", name: "Bybit Wallet", logo: "bybit", get: "https://www.bybit.com/en/web3" },
  { id: "io.zerion.wallet", name: "Zerion", logo: "zerion", get: "https://zerion.io/extension" },
  { id: "im.token.app", name: "imToken", logo: "imtoken", get: "https://token.im/download" },
  { id: "xyz.talisman", name: "Talisman", logo: "talisman", get: "https://talisman.xyz/download" },
];
const ZCASH: { name: string; logo: string; get: string; how: [string, string] }[] = [
  { name: "Zodl", logo: "zodl", get: "https://zodl.com", how: ["Phone wallet, formerly Zashi", "Dompet HP, dulu bernama Zashi"] },
  { name: "Zingo", logo: "zingo", get: "https://zingolabs.org", how: ["Phone and desktop wallet", "Dompet HP dan komputer"] },
  { name: "Zkool", logo: "zkool", get: "https://github.com/hhanh00/zkool2", how: ["Phone and desktop wallet", "Dompet HP dan komputer"] },
];
/** Di bawah ini akun dianggap kekurangan gas. Satu pembelian makan sekitar 0,0001 tBNB. */
export const LOW_GAS = 0.0005;
export const FAUCET = "https://www.bnbchain.org/en/testnet-faucet";

const dialog = $<HTMLDialogElement>("wallet");
let tab = 0;
let after: (() => void) | null = null;
type View = { at: "list" } | { at: "asking"; name: string; icon?: string; waiting?: boolean } | { at: "get"; name: string } | { at: "problem"; name: string; icon?: string; text: string; retry: () => void };
let view: View = { at: "list" };
let stop = new AbortController();
let gas: { address: string; value: number } | null = null;

const logo = (file: string) => new URL(`/wallets/${file}`, location.origin).href;
const iconOf = (w: Found) => w.icon ?? (KNOWN.find((k) => k.id === w.id) ? logo(`${KNOWN.find((k) => k.id === w.id)!.logo}.svg`) : undefined);

export function explain(e: unknown, name: string): string {
  const problem = e instanceof WalletError ? e.problem : "failed";
  const said = e instanceof WalletError && e.message !== e.problem ? ` (${e.message})` : "";
  switch (problem) {
    case "rejected": return say("You declined it in the wallet. Nothing was sent.", "Lu tolak di dompet. Nggak ada yang terkirim.");
    case "no-account": return say(`${name} has no account for this page. Add or pick one there, then try again.`, `${name} belum punya akun buat halaman ini. Tambah atau pilih dulu di sana, lalu coba lagi.`);
    case "chain": return say(`${name} did not switch to BNB Smart Chain Testnet. Switch it there, then try again.`, `${name} belum pindah ke BNB Smart Chain Testnet. Pindahkan dari dompetnya, lalu coba lagi.`);
    case "missing": return say("NoirWallet is not in this browser yet.", "NoirWallet belum ada di browser ini.");
    case "mainnet": return say("NoirWallet is on Mainnet, so nothing was sent. In NoirWallet open Settings, Developer Settings, turn on Testnet Mode, then unlock it again.", "NoirWallet lagi di Mainnet, jadi nggak ada yang dikirim. Di NoirWallet buka Settings, Developer Settings, nyalakan Testnet Mode, lalu buka kuncinya lagi.");
    default: return say(`${name} did not answer${said}. Open it from the browser toolbar, unlock it, then try again.`, `${name} nggak menjawab${said}. Buka dari pojok browser, masukkan sandinya, lalu coba lagi.`);
  }
}

/** Buka dialog. `then` dijalankan setelah dompet BNB Chain siap di jaringan yang benar. */
export function openWallet(then?: () => void, startTab = 0) {
  after = then ?? null;
  tab = startTab;
  view = { at: "list" };
  wallets.lookForWallets();
  void wallets.detectNoir();
  tabs?.show(tab);
  draw();
  if (!dialog.open) dialog.showModal();
}
export const ready = () => wallets.account?.chainId === wallets.CHAIN_ID;

function proceed() {
  if (!after || !ready()) return;
  const run = after;
  after = null;
  dialog.close();
  setTimeout(run); // setelah kejadian "close" selesai diurus
}

async function pick(w: Found) {
  stop.abort();
  const mine = (stop = new AbortController());
  const icon = iconOf(w);
  view = { at: "asking", name: w.name, icon };
  draw();
  try {
    await wallets.connect(w, () => {
      view = { at: "asking", name: w.name, icon, waiting: true };
      draw();
    }, mine.signal);
    if (!ready()) await wallets.useTestnet();
    view = { at: "list" };
    draw();
    proceed();
  } catch (e) {
    if (mine.signal.aborted) return;
    if (wallets.account && e instanceof WalletError && (e.problem === "rejected" || e.problem === "chain")) {
      view = { at: "list" }; // akunnya sudah masuk, tinggal jaringannya
      return draw();
    }
    view = { at: "problem", name: w.name, icon, text: explain(e, w.name), retry: () => pick(w) };
    draw();
  }
}

async function pickNoir() {
  const icon = logo("noir.webp");
  view = { at: "asking", name: "NoirWallet", icon };
  draw();
  try {
    await wallets.connectZcash();
    view = { at: "list" };
  } catch (e) {
    view = e instanceof WalletError && e.problem === "missing"
      ? { at: "get", name: "NoirWallet" }
      : { at: "problem", name: "NoirWallet", icon, text: explain(e, "NoirWallet"), retry: pickNoir };
  }
  draw();
}

// ---------------------------------------------------------------- tampilan

const pic = (src: string | undefined, size = "") =>
  el("span", { className: `mk ${size}` }, src ? el("img", { src, alt: "", width: 48, height: 48, draggable: false }) : el("b", {}, "◆"));
const button = (text: string, onclick: () => void, main = true) => el("button", { type: "button", className: `pill ${main ? "white" : "glass"}`, onclick }, text);
const danger = (text: string, onclick: () => void) => el("button", { type: "button", className: "pill danger", onclick }, text);
const link = (text: string, href: string, main = true) => el("a", { className: `pill ${main ? "white" : "glass"}`, href, target: "_blank", rel: "noopener noreferrer" }, text);
const back = () => button(say("Back", "Kembali"), () => {
  stop.abort();
  view = { at: "list" };
  draw();
}, false);
const mobile = () => matchMedia("(pointer: coarse)").matches && location.protocol === "https:";

function tile(name: string, src: string | undefined, note: string, onclick: () => void, on = false) {
  return el("button", { type: "button", className: `tile${on ? " on" : ""}`, onclick }, pic(src), el("span", {}, el("b", {}, name), ...(note ? [el("small", {}, note)] : [])));
}

function bnbList(): HTMLElement[] {
  const here = wallets.found;
  const others = KNOWN.filter((k) => !here.some((w) => w.id === k.id || w.name === k.name));
  const out: HTMLElement[] = [];
  if (here.length)
    out.push(el("h4", {}, say("In this browser", "Ada di browser ini")),
      el("div", { className: "tiles mine" }, ...here.map((w) => tile(w.name, iconOf(w), say("Ready", "Siap dipakai"), () => pick(w), true))));
  out.push(el("h4", {}, here.length ? say("Get another", "Pasang yang lain") : say("Choose a wallet", "Pilih dompet")),
    el("div", { className: "tiles" }, ...others.map((k) => tile(k.name, logo(`${k.logo}.svg`), "", () => {
      const host = location.host + location.pathname + location.hash;
      if (mobile() && k.phone) location.href = k.phone(host, location.href);
      else {
        view = { at: "get", name: k.name };
        draw();
      }
    }))));
  return out;
}

const redraw = () => dialog.open && view.at === "list" && keepFocus(body, draw);

async function readGas() {
  const at = wallets.account?.address;
  if (!at || !deployment) return;
  const value = await import("./chain.ts").then((c) => c.gasBalance(at)).catch(() => null);
  // Kalau jaringannya diam, angka terakhir tetap tampil.
  if (value === null || wallets.account?.address !== at || (gas?.address === at && gas.value === value)) return;
  gas = { address: at, value };
  redraw();
}

function connected(): HTMLElement[] {
  const a = wallets.account!;
  if (gas?.address !== a.address) void readGas();
  const known = gas?.address === a.address ? gas.value : null;
  const copy = button(say("Copy address", "Salin alamat"), () => {
    navigator.clipboard.writeText(a.address).then(() => (copy.textContent = say("Copied", "Tersalin")), () => (copy.textContent = say("Copying was blocked", "Salin diblokir")));
  }, false);
  const right = ready();
  return [
    el("div", { className: "who" }, pic(iconOf(a.from), "big"), el("div", {}, el("b", {}, short(a.address)), el("small", {}, a.from.name))),
    el("dl", { className: "facts small" },
      el("div", {}, el("dt", {}, say("Network", "Jaringan")), el("dd", { className: right ? "good" : "bad" }, right ? "BSC Testnet" : say("Wrong network", "Jaringan salah"))),
      el("div", {}, el("dt", {}, say("Gas money", "Uang gas")), el("dd", {}, known === null ? "…" : `${num(known, 4)} tBNB`))),
    ...(right ? [] : [button(say("Switch to BSC Testnet", "Pindah ke BSC Testnet"), async () => {
      try {
        await wallets.useTestnet();
        draw();
        proceed();
      } catch (e) {
        view = { at: "problem", name: a.from.name, icon: iconOf(a.from), text: explain(e, a.from.name), retry: () => { view = { at: "list" }; draw(); } };
        draw();
      }
    })]),
    ...(known !== null && known < LOW_GAS ? [el("p", {}, say("This account needs a little test BNB to pay for gas. It is free.", "Akun ini butuh sedikit tBNB buat bayar gas. Gratis.")), link(say("Open the faucet", "Buka keran tBNB"), FAUCET)] : []),
    el("div", { className: "actions" }, copy, link("BscScan", `${SCAN}/address/${a.address}`, false), danger(say("Disconnect", "Putuskan"), () => wallets.disconnect())),
  ];
}

/** Penjelasan pendek kalau saldonya belum bisa dipercaya. */
function zcashNote(z: wallets.ZcashAccount): HTMLElement[] {
  if (z.state === "silent")
    return [el("p", {}, say("NoirWallet stopped answering this page. That happens after it restarts. Reload the page.", "NoirWallet berhenti menjawab halaman ini. Biasanya habis dia mulai ulang. Muat ulang halamannya.")),
      button(say("Reload the page", "Muat ulang halaman"), () => location.reload())];
  if (z.state === "locked") return [el("p", {}, say("Unlock NoirWallet and the balance comes back by itself.", "Buka kunci NoirWallet, nanti saldonya muncul lagi sendiri."))];
  if (z.state === "waiting" || !Number(z.balance)) return [el("p", {}, say("NoirWallet can show 0 while it is still syncing. This number updates by itself.", "Selama masih sinkron, NoirWallet bisa bilang 0. Angka ini berubah sendiri."))];
  return [];
}

function zcashList(): HTMLElement[] {
  const z = wallets.zcash;
  if (z)
    return [
      el("div", { className: "who" }, pic(logo("noir.webp"), "big"), el("div", {}, el("b", {}, short(z.address)), el("small", {}, wallets.noirVersion ? `NoirWallet v${wallets.noirVersion}` : "NoirWallet"))),
      el("dl", { className: "facts small" },
        el("div", {}, el("dt", {}, say("Network", "Jaringan")), el("dd", { className: z.test ? "good" : "bad" }, z.test ? "Zcash Testnet" : "Zcash Mainnet")),
        el("div", {}, el("dt", {}, say("Address type", "Jenis alamat")), el("dd", {}, z.shielded ? say("Shielded", "Privat") : say("Transparent", "Transparan"))),
        el("div", {}, el("dt", {}, say("Shielded balance", "Saldo privat")), el("dd", {}, z.balance ? `${z.balance} ${z.test ? "TAZ" : "ZEC"}` : z.state === "locked" ? say("Locked", "Terkunci") : z.state === "silent" ? say("No answer", "Nggak menjawab") : say("Not synced yet", "Belum sinkron")))),
      ...zcashNote(z),
      el("p", {}, z.test
        ? say("Only shown to you, on this page. You can pay directly from your shielded TAZ balance when you buy a ticket.", "Cuma kelihatan sama lu, di halaman ini. Pas beli tiket, lu bisa langsung bayar dari saldo TAZ privat.")
        : say("Only shown to you, on this page. This wallet is on Mainnet. To try the payment without real money, turn on Testnet Mode in its Developer Settings.", "Cuma kelihatan sama lu, di halaman ini. Dompet ini lagi di Mainnet. Buat nyoba bayar tanpa uang asli, nyalakan Testnet Mode di Developer Settings-nya.")),
      el("div", { className: "actions" }, danger(say("Disconnect", "Putuskan"), () => void wallets.disconnectZcash())),
    ];
  const detected = wallets.noirPresence === "detected";
  const checking = wallets.noirPresence === "checking";
  const statusNote = detected
    ? say(wallets.noirVersion ? `Detected in this browser (v${wallets.noirVersion})` : "Detected in this browser · Ready", wallets.noirVersion ? `Terdeteksi di browser ini (v${wallets.noirVersion})` : "Terdeteksi di browser ini · Siap")
    : checking
      ? say("Checking browser extension…", "Memeriksa ekstensi browser…")
      : say("Not installed · Click to install", "Belum terpasang · Klik untuk pasang");
  return [
    el("p", {}, say("NoirWallet pays directly from a shielded ZEC balance in the browser. Any other Zcash testnet wallet can scan the QR or pay the order address.", "NoirWallet bayar langsung dari saldo ZEC privat di browser. Dompet Zcash testnet lain bisa pindai QR atau kirim ke alamat pesanan.")),
    el("div", { className: "tiles mine" }, tile("NoirWallet", logo("noir.webp"), statusNote, pickNoir, detected)),
    el("h4", {}, say("Other Zcash testnet wallets (scan QR or copy address)", "Dompet Zcash testnet lain (pindai QR atau salin alamat)")),
    el("div", { className: "tiles mine" }, ...ZCASH.map((z) => {
      const t = el("a", { className: "tile", href: z.get, target: "_blank", rel: "noopener noreferrer" }, pic(logo(`${z.logo}.webp`)), el("span", {}, el("b", {}, z.name), el("small", {}, say(...z.how))));
      return t;
    })),
  ];
}

function getIt(name: string): HTMLElement[] {
  const k = KNOWN.find((x) => x.name === name);
  return [
    el("div", { className: "stage" }, pic(logo(k ? `${k.logo}.svg` : "noir.webp"), "huge")),
    el("h3", {}, say(`${name} is not in this browser.`, `${name} belum ada di browser ini.`)),
    el("p", {}, say("Install it from its own site, then come back and reload this page.", "Pasang dari situs resminya, lalu balik ke sini dan muat ulang halaman.")),
    el("div", { className: "actions" }, link(say(`Get ${name}`, `Pasang ${name}`), k?.get ?? NOIR_INSTALL_URL), back()),
  ];
}

let tabs: ReturnType<typeof segmented> | undefined;
const seg = el("div", { className: "seg", role: "radiogroup" });
const title = el("h3", { id: "wallet-title" });
const close = el("button", { type: "button", className: "round glass close", onclick: () => dialog.close() }, "×");
const body = el("div", { className: "wallet-body" });

export function draw() {
  title.textContent = view.at === "list" && (tab ? wallets.zcash : wallets.account) ? say("Your wallet", "Dompet lu") : say("Connect a wallet", "Sambungkan dompet");
  close.ariaLabel = say("Close", "Tutup");
  seg.ariaLabel = say("Network", "Jaringan");
  seg.hidden = view.at !== "list";
  body.dataset.view = view.at;
  if (view.at === "asking")
    body.replaceChildren(
      el("div", { className: "stage asking" }, pic(view.icon, "huge")),
      el("h3", {}, view.waiting ? say(`${view.name} is already asking.`, `${view.name} masih nunggu jawaban.`) : say(`Answer in ${view.name}.`, `Jawab di ${view.name}.`)),
      el("p", { role: "status" }, view.waiting
        ? say("Click its icon next to the address bar, then approve. This page notices by itself.", "Klik ikonnya di samping kolom alamat, lalu setujui. Halaman ini tahu sendiri.")
        : say("It asks to show your address. That moves no money.", "Dia minta izin nunjukin alamat lu. Nggak ada uang yang pindah.")),
      el("div", { className: "actions" }, back()));
  else if (view.at === "problem") {
    const { retry, icon, text } = view;
    body.replaceChildren(el("div", { className: "stage" }, pic(icon, "huge")), el("p", { className: "status bad", role: "alert" }, text), el("div", { className: "actions" }, button(say("Try again", "Coba lagi"), retry), back()));
  } else if (view.at === "get") body.replaceChildren(...getIt(view.name));
  else body.replaceChildren(...(tab ? zcashList() : wallets.account ? connected() : bnbList()));
}

export function startWalletUi() {
  dialog.append(el("div", { className: "row between" }, title, close), seg, body);
  tabs = segmented(seg, () => ["BNB Chain", "Zcash"], (i) => {
    tab = i;
    draw();
  });
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  dialog.addEventListener("close", () => {
    stop.abort();
    after = null;
  });
  const chips = [...document.querySelectorAll<HTMLButtonElement>("[data-wallet]")];
  chips.forEach((b) => b.addEventListener("click", () => openWallet(undefined, !wallets.account && wallets.zcash ? 1 : 0)));
  const chip = () => chips.forEach((b) => {
    const a = wallets.account;
    const z = wallets.zcash;
    b.classList.toggle("on", Boolean(a || z));
    b.classList.toggle("wrong", Boolean(a) ? !ready() : Boolean(z && !z.test));
    b.title = a ? short(a.address) : z ? short(z.address) : "";
    b.replaceChildren(...(a
      ? [pic(iconOf(a.from), "tiny"), el("span", {}, ready() ? short(a.address) : say("Wrong network", "Jaringan salah"))]
      : z
        ? [pic(logo("noir.webp"), "tiny"), el("span", {}, z.test ? short(z.address) : say("Noir Mainnet", "Noir Mainnet"))]
        : [el("span", {}, say("Connect", "Sambungkan"), el("i", {}, say(" wallet", " dompet")))]));
  });
  render(chip);
  render(() => dialog.open && draw());
  wallets.onWallet(() => {
    chip();
    redraw();
  });
  const fresh = () => dialog.open && !document.hidden && view.at === "list" && tab === 0 && void readGas();
  setInterval(fresh, 8000);
  addEventListener("focus", fresh);
}
