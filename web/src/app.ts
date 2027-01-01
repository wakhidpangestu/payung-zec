// Halaman aplikasi: satu tiket dari beli sampai cair, di BSC Testnet atau sebagai latihan.
import type { Board, Batch, DeskMode, ZcashProofInput } from "./chain.ts";
import { deployment, proofDeployment, proofSourceLink, SCAN, short } from "./deployment.ts";
import { practiceDriver, testnetDriver, type Driver, type Paid, type Status } from "./drivers.ts";
import { COVER, payout, premium, presets, spot, today } from "./price.ts";
import { qrSvg } from "./qr.ts";
import { readSpvSummary, verifyLiveSpvProof, type SpvLiveVerification, type SpvSummary } from "./spv.ts";
import { createSpvBreakdownView } from "./spv-ui.ts";
import { mountJudgeTour } from "./judge-tour.ts";
import { BackupError, keepBest, pendingZec, randomAddress, readBackup, work, writeBackup } from "./ticket.ts";
import { $, el, keepFocus, num, percent, render, say, segmented, usd } from "./ui.ts";
import { account, connectZcash, detectNoir, detail, isNo, noirPresence, noirVersion, onWallet, payTestZec, zcash } from "./wallet.ts";
import { WalletError } from "./wallet-error.ts";
import { explain, FAUCET, LOW_GAS, openWallet, ready } from "./wallet-dialog.ts";
import { ask, checkRelay, fetchSpvSyncStatus, relay, RelayError, requestSpvHeaderBatch, type SpvSyncStatus, type TicketState } from "./relay.ts";
import { depositAddress, NOIR_INSTALL_URL, TAZ_FAUCETS, zatsToZec, zcashPaymentUri, zcashTx } from "./zec.ts";
import { getZcashTipHeight } from "./zcash-tx.ts";

type Step = "choose" | "save" | "check" | "pay" | "wait" | "collect" | "done";
const PACKS = [1, 5, 10];
const STORE = "payung-testnet-tickets";

/** Tiket testnet yang diingat browser ini. Uangnya mainan, jadi boleh. Di jaringan utama cuma file yang menyimpan. */
interface Saved {
  pool: string;
  desk?: DeskMode;
  batch: number; // 0: alamat ZEC-nya sudah tampil, tiketnya belum jadi
  keys: string[];
  left: string[]; // belum diambil
  buyer?: string;
  tx?: string;
  zec?: string; // transaksi Zcash Testnet yang membayar tiket ini
  sentAt?: number; // kapan ZEC-nya dikirim, supaya tidak ditawari bayar dua kali
}
function load(): Saved[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) ?? "[]") as Saved[];
    const mainPool = deployment?.contracts.PayungPool.address;
    const spvPool = proofDeployment?.contracts.PayungPool.address;
    return list.filter((s) => s.pool === mainPool || (spvPool && s.pool === spvPool));
  } catch {
    return [];
  }
}
function keep(list: Saved[]) {
  try {
    localStorage.setItem(STORE, JSON.stringify(keepBest(list, 100)));
  } catch {
    // Penyimpanan diblokir: file cadangan tetap jadi satu-satunya simpanan.
  }
}

const seconds = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const tx = (hash: string, text: string) => el("a", { className: "tx", href: `${SCAN}/tx/${hash}`, target: "_blank", rel: "noopener noreferrer" }, text);

export function startApp() {
  const root = $("work");
  let driver: Driver = practiceDriver();
  let live = Boolean(deployment);
  let step: Step = "choose";
  let pack = 0;
  let keys: string[] = [];
  let mine: string[] = [];
  let ticket: Saved | null = null;
  let status: Status | null = null;
  let locked = false;
  let crash = true;
  let together = false; // sekaligus memperlihatkan bahwa semua tiketnya milik satu orang
  let to = "";
  let busy = "";
  let problem = "";
  let collected: Paid[] = [];
  let sentTo = new Set<string>();
  let news = ""; // kabar baik di bawah tombol
  let withZec = false; // bayar lewat langkah ZEC
  let checkoutDesk: DeskMode = "zecdesk";
  let deposit: { address: string; zec: string; salt: string; proofAddress?: string } | "asking" | "none" | null = null; // alamat setor pesanan ini
  let spvSyncInfo: SpvSyncStatus | null = null;
  let spvHeaderCalldata: { calldata: string; fromHeight: number; toHeight: number; count: number; to: string } | null = null;
  let spvReadyProof: { proof: ZcashProofInput; zcashTx: string; blockHeight: number; calldata?: string; to: string } | null = null;
  let spvCheckFeedback: { ok: boolean; text: string } | null = null;
  let ownWallet = false; // kirim klaim dari dompet sendiri, bukan lewat server
  let zecTx = "";
  let reopened = false; // pesanan ZEC lama yang dibuka lagi, mungkin sudah dibayar
  let saved = load();
  let open = false; // halaman aplikasi sedang terlihat

  function setCheckoutDesk(next: DeskMode) {
    if (checkoutDesk === next) return;
    checkoutDesk = next;
    driver.setDesk?.(next);
    deposit = null;
    spvHeaderCalldata = null;
    spvReadyProof = null;
    spvCheckFeedback = null;
    seen = "";
    problem = "";
    void board();
  }

  const ratio = () => {
    const w = crash ? presets.crash : presets.calm;
    return w.prices[7]! / w.prices[0]!;
  };

  function go(next: Step) {
    step = next;
    busy = problem = news = seen = "";
    draw();
    root.focus({ preventScroll: true });
    if (root.getBoundingClientRect().top < 80) root.scrollIntoView({ block: "start" });
  }
  function told(text: string) {
    busy = text;
    draw();
  }
  function fail(e: unknown, text: string) {
    console.warn(e);
    busy = "";
    problem = text;
    draw();
    root.querySelector(".status")!.scrollIntoView({ block: "nearest" });
  }
  /** Kalimat yang berguna buat pengguna dari kesalahan kontrak atau dompet. */
  function why(e: unknown, otherwise: string) {
    const all = `${(e as Error)?.message ?? ""} ${detail(e).text}`;
    if (isNo(e)) return say("You declined it in the wallet. Nothing was sent.", "Lu tolak di dompet. Nggak ada yang terkirim.");
    if (/insufficient (funds|balance)|exceeds the balance|balance does not cover|gas required exceeds/i.test(all)) {
      void readGas();
      return say("Not enough test BNB for gas in this account. Nothing was sent.", "tBNB buat gas di akun ini kurang. Nggak ada yang terkirim.");
    }
    if (e instanceof RelayError && /TooMany/.test(all)) return say("Too many requests from here. Wait a minute.", "Kebanyakan permintaan dari sini. Tunggu semenit.");
    if (e instanceof RelayError && /Off|ServerDown|Reverted/.test(all)) return say("Payung’s server could not send it. Try again, or send it from your own wallet.", "Server Payung gagal ngirim. Coba lagi, atau kirim dari dompet lu sendiri.");
    if (/SoldOut/.test(all)) return say("This batch is full. The next one opens in under a minute.", "Rombongan ini penuh. Yang berikutnya dibuka kurang dari semenit lagi.");
    if (/TicketAlreadyUsed/.test(all)) return say("That ticket was already collected.", "Tiket itu sudah pernah diambil.");
    if (/WrongState/.test(all)) return say("Someone else just finished this batch. Updating.", "Orang lain barusan menyelesaikan rombongan ini. Diperbarui dulu.");
    if (/chain|network.*mismatch/i.test(all) && !ready()) return say("Your wallet is on another network. Click it at the top to switch.", "Dompet lu ada di jaringan lain. Klik di atas buat pindah.");
    if (/fetch|timed? ?out|HTTP request|network/i.test(all)) return say("The testnet did not answer. Check your connection and try again.", "Jaringan testnet nggak menjawab. Cek internet lu, lalu coba lagi.");
    // Sebab yang belum dikenal ikut ditampilkan, supaya bisa ditelusuri.
    const said = ((e as { details?: string })?.details || detail(e).text).split("\n")[0]!.slice(0, 160); // `details` dari viem adalah kata-kata dompetnya
    return said ? `${otherwise} (${said})` : otherwise;
  }

  // Gas dibaca sebelum tombolnya diklik, jadi akun kosong ketahuan duluan.
  let gas: { address: string; value: number } | null = null;
  /** Setelah tiket jadi, server Payung bisa mengirim transaksinya, jadi dompet BNB Chain tidak perlu muncul. */
  const viaServer = () => live && relay().on && !ownWallet && step !== "pay";
  const signs = () => live && ready() && !viaServer() && (step === "pay" || step === "wait" || step === "collect");
  async function readGas() {
    const at = account?.address;
    if (!at || !signs()) return;
    const value = await import("./chain.ts").then((c) => c.gasBalance(at)).catch(() => null);
    if (value === null || account?.address !== at || (gas?.address === at && gas.value === value)) return;
    if (gas?.address === at && value > gas.value) problem = "";
    gas = { address: at, value };
    if (!busy && signs()) keepFocus(root, draw);
  }
  const freshGas = () => open && !document.hidden && void readGas();
  setInterval(freshGas, 8000);
  addEventListener("focus", freshGas);
  /** Tombol yang butuh tanda tangan. Kalau gasnya kosong, yang tampil cara mengisinya. */
  function signing(main: HTMLElement, ...rest: HTMLElement[]): HTMLElement[] {
    if (!signs()) return [actions(main, ...rest)];
    if (gas?.address !== account!.address) {
      void readGas();
      return [actions(main, ...rest)];
    }
    if (gas.value >= LOW_GAS) return [actions(main, ...rest)];
    const at = account!.address;
    const copy = button(say("Copy address", "Salin alamat"), () => {
      navigator.clipboard.writeText(at).then(() => (copy.textContent = say("Copied", "Tersalin")), () => (copy.textContent = say("Copying was blocked", "Salin diblokir")));
    }, false);
    return [
      p(say(`This account (${short(at)}) has ${num(gas.value, 4)} tBNB, too little for gas. Send it about 0.001 test BNB. This page notices by itself.`,
        `Akun ini (${short(at)}) isinya ${num(gas.value, 4)} tBNB, kurang buat gas. Kirim sekitar 0,001 tBNB ke sini. Halaman ini tahu sendiri kalau sudah masuk.`), "bad"),
      actions(...(gas.value > 0 ? [main] : []), copy,
        el("a", { className: "pill glass", href: FAUCET, target: "_blank", rel: "noopener noreferrer" }, say("Open the faucet", "Buka keran tBNB")), ...rest),
    ];
  }

  /** Jalankan setelah dompet tersambung di jaringan yang benar. */
  const withWallet = (run: () => void) => (!live || viaServer() || ready() ? run() : openWallet(run));

  async function makeTickets() {
    told(say("Making your secret codes", "Bikin kode rahasia lu"));
    try {
      const made = await work("create", { count: PACKS[pack]! });
      keys = made.keys;
      mine = made.commitments;
      ticket = null;
      deposit = null;
      zecTx = "";
      reopened = false;
      collected = [];
      sentTo = new Set();
      go("save");
    } catch (e) {
      fail(e, say("Your browser could not make the codes. Try a newer browser.", "Browser lu nggak bisa bikin kodenya. Coba browser yang lebih baru."));
    }
  }

  const fileName = () => (live ? "payung-testnet.json" : "payung-latihan.json");
  async function save(password: string) {
    told(say("Preparing the file", "Nyiapin filenya"));
    try {
      const data = await writeBackup(keys, password, driver.network);
      locked = Boolean(password);
      const host = (window as { claude?: { use(name: string): Promise<{ save(f: { filename: string; data: string }): Promise<unknown> } | null> } }).claude;
      if (host) {
        const saver = await Promise.race([host.use("downloads"), new Promise<null>((r) => setTimeout(r, 4000, null))]);
        if (!saver) throw new Error("downloads unavailable");
        await saver.save({ filename: fileName(), data });
      } else {
        const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
        el("a", { href: url, download: fileName() }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      go("check");
    } catch (e) {
      fail(e, say("The file was not saved. Try again, or copy it as text.", "Filenya belum kesimpan. Coba lagi, atau salin sebagai teks."));
    }
  }
  async function copy(password: string) {
    try {
      await navigator.clipboard.writeText(await writeBackup(keys, password, driver.network));
      locked = Boolean(password);
      go("check");
    } catch (e) {
      fail(e, say("Copying was blocked. Save the file instead.", "Salin diblokir browser. Simpan filenya saja."));
    }
  }

  async function openFile(text: string, password: string) {
    if (busy) return; // satu tempelan bisa memicu lebih dari satu kejadian
    told(say("Reading the file", "Baca filenya"));
    try {
      const file = await readBackup(text, password);
      const { commitments } = await work("open", { keys: file.tickets });
      if (step === "check") {
        if (commitments.join() !== mine.join())
          return fail("beda file", say("That file holds other tickets. Choose the one you just saved.", "Itu file tiket lain. Pilih file yang barusan disimpan."));
        return go("pay");
      }
      if (file.network !== driver.network)
        return fail("beda jaringan", file.network === "practice"
          ? say("That is a practice ticket. Switch to Practice at the top.", "Itu tiket latihan. Pindah ke Latihan di atas.")
          : say("That is a testnet ticket. Switch to BSC Testnet at the top.", "Itu tiket testnet. Pindah ke BSC Testnet di atas."));
      told(say("Looking for your batch", "Nyari rombongan lu"));
      const knownSaved = saved.find((s) => s.keys[0] === file.tickets[0]);
      if (knownSaved?.desk) setCheckoutDesk(knownSaved.desk);
      let batch = await driver.find(commitments, file.tickets);
      if (!batch && proofDeployment && live) {
        const altDesk: DeskMode = checkoutDesk === "spv" ? "zecdesk" : "spv";
        driver.setDesk?.(altDesk);
        const altBatch = await driver.find(commitments, file.tickets);
        if (altBatch) {
          setCheckoutDesk(altDesk);
          batch = altBatch;
        } else {
          driver.setDesk?.(checkoutDesk);
        }
      }
      if (!batch && !relay().zec && !relay().spv) return fail("belum dibeli", say("These tickets were never paid for.", "Tiket ini belum pernah dibayar."));
      keys = file.tickets;
      mine = commitments;
      if (!batch) {
        // Bisa jadi ZEC-nya sudah dikirim tapi tiketnya belum sempat dibuat.
        return awaitZec();
      }
      // Catatan browser ini lebih tahu mana yang sudah diambil dari sini.
      const known = saved.find((s) => s.keys[0] === keys[0] && s.batch === batch);
      const left = (await driver.unused(batch, file.tickets)).filter((k) => !known || known.left.includes(k));
      remember({ batch, left });
      resume();
    } catch (e) {
      const wrong = e instanceof BackupError && e.problem === "password";
      fail(e, wrong ? say("Wrong password, or the file is damaged.", "Sandinya salah, atau filenya rusak.")
        : e instanceof BackupError ? say("That is not a Payung ticket file.", "Itu bukan file tiket Payung.")
        : why(e, say("The tickets could not be opened. Try again.", "Tiketnya gagal dibuka. Coba lagi.")));
    }
  }

  function remember(x: Pick<Saved, "batch" | "left" | "buyer" | "tx" | "zec" | "sentAt" | "desk">) {
    const before = saved.find((s) => s.keys[0] === keys[0]);
    const activeDesk = x.desk ?? before?.desk ?? checkoutDesk;
    const activePool = (activeDesk === "spv" && proofDeployment
      ? proofDeployment.contracts.PayungPool.address
      : deployment?.contracts.PayungPool.address) ?? "";
    ticket = { pool: activePool, desk: activeDesk, keys, ...before, ...x };
    if (!live) return;
    saved = [ticket, ...saved.filter((s) => s.keys[0] !== keys[0])];
    keep(saved);
    drawSaved();
  }
  /** Buka lagi langkah bayar ZEC untuk tiket yang sudah punya alamat setor. */
  function awaitZec() {
    ticket = deposit = null;
    const prev = saved.find((s) => s.keys[0] === keys[0]);
    if (prev?.desk) setCheckoutDesk(prev.desk);
    zecTx = pendingZec(prev, Date.now());
    reopened = true;
    withZec = true;
    pack = Math.max(0, PACKS.indexOf(keys.length));
    go("pay");
  }
  function resume() {
    status = null;
    collected = [];
    sentTo = new Set();
    go("wait");
    void poll();
  }

  async function pay() {
    try {
      told(say("Preparing", "Nyiapin"));
      const { batch, tx: hash } = await driver.buy(mine, told);
      remember({ batch, left: keys, buyer: account?.address, tx: hash });
      resume();
      void board();
    } catch (e) {
      fail(e, why(e, say("The purchase did not go through. Nothing was taken. Try again.", "Pembeliannya gagal. Nggak ada yang kepotong. Coba lagi.")));
    }
  }

  /** Minta alamat setor pesanan ini langsung ke kontrak, bukan ke server. */
  async function askDeposit() {
    if (deposit && typeof deposit === "object") {
      if (checkoutDesk === "spv" ? (relay().spv || Boolean(proofDeployment)) : relay().zec) void watchZec();
      return;
    }
    if (deposit) return;
    deposit = "asking";
    const asked = mine;
    const mode = checkoutDesk;
    const got = await import("./chain.ts").then((c) => c.zecDeposit(asked, mode)).then(
      (d) => ({
        address: depositAddress(d.hash),
        zec: zatsToZec(d.zats),
        salt: d.salt,
        proofAddress: d.proofHash ? depositAddress(d.proofHash) : undefined,
      }),
      (e) => (console.warn(e), "none" as const),
    );
    if (mine !== asked || checkoutDesk !== mode) return;
    deposit = got;
    if (mode === "spv") {
      void fetchSpvSyncStatus().then((s) => {
        if (s && checkoutDesk === "spv") {
          spvSyncInfo = s;
          if (step === "pay" && !busy) keepFocus(root, draw);
        }
      });
    }
    if (step === "pay" && !busy) keepFocus(root, draw);
    if (got === "none") return;
    // Dicatat sebelum dibayar, supaya kodenya masih ada kalau halamannya tertutup setelah ZEC dikirim.
    if (step === "pay" && withZec && !ticket) remember({ batch: 0, left: keys, desk: mode });
    if (mode === "spv" ? (relay().spv || relay().zec) : relay().zec) void watchZec();
  }

  async function syncSpvHeaders() {
    told(say("Fetching 1,487-byte Zcash headers via /api/spv-sync...", "Mengambil header Zcash 1.487 byte lewat /api/spv-sync..."));
    try {
      const res = await requestSpvHeaderBatch({ maxBlocks: 5 });
      if (res.upToDate) {
        spvSyncInfo = await fetchSpvSyncStatus();
        busy = problem = "";
        news = say("ZcashHeaderChain is already up to date with the Zcash Testnet tip.", "ZcashHeaderChain sudah sama dengan ujung Zcash Testnet.");
        draw();
        return;
      }
      if (res.calldata && res.to && res.fromHeight && res.toHeight) {
        spvHeaderCalldata = {
          calldata: res.calldata,
          fromHeight: res.fromHeight,
          toHeight: res.toHeight,
          count: res.count ?? 1,
          to: res.to,
        };
        if (ready() && account) {
          told(say(`Submitting ${spvHeaderCalldata.count} headers (${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight}) to ZcashHeaderChain...`, `Mengirim ${spvHeaderCalldata.count} header (${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight}) ke ZcashHeaderChain...`));
          const rawHex = `0x${res.calldata.slice(10 + 128).slice(0, spvHeaderCalldata.count * 1487 * 2)}` as `0x${string}`;
          const chainMod = await import("./chain.ts");
          const txHash = await chainMod.submitZcashHeaders({ address: account.address, provider: account.from.provider }, rawHex, (stage) =>
            told(stage === "sign" ? say("Confirm ZcashHeaderChain.submit in your wallet", "Konfirmasi ZcashHeaderChain.submit di dompet lu") : say("Header batch sent. Waiting for confirmation...", "Batch header terkirim. Menunggu konfirmasi...")));
          spvSyncInfo = await fetchSpvSyncStatus();
          busy = problem = "";
          news = say(`Synced headers ${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight} (${short(txHash)}).`, `Header ${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight} tersinkron (${short(txHash)}).`);
          draw();
          return;
        }
      }
      busy = problem = "";
      news = say("Header batch calldata ready. Connect a BSC Testnet wallet to submit permissionlessly.", "Calldata batch header siap. Sambungkan dompet BSC Testnet untuk mengirim tanpa izin.");
      draw();
    } catch (e) {
      fail(e, why(e, say("Could not fetch or submit Zcash headers. Try again.", "Gagal mengambil atau mengirim header Zcash. Coba lagi.")));
    }
  }

  async function submitSpvBuyFromWallet() {
    if (!spvReadyProof) return;
    if (!ready() || !account) return openWallet(() => void submitSpvBuyFromWallet());
    told(say("Checking proof and submitting ZecProofDesk.buyWithZecProof...", "Memeriksa bukti dan mengirim ZecProofDesk.buyWithZecProof..."));
    try {
      const chainMod = await import("./chain.ts");
      const res = await chainMod.buyWithZecProof(
        { address: account.address, provider: account.from.provider },
        mine,
        spvReadyProof.proof,
        (stage) => told(stage === "sign" ? say("Confirm buyWithZecProof in your wallet", "Konfirmasi buyWithZecProof di dompet lu") : say("Submitted buyWithZecProof. Waiting for BSC Testnet...", "buyWithZecProof terkirim. Menunggu BSC Testnet...")),
      );
      remember({ batch: res.batch, left: keys, tx: res.tx, zec: (res.zcashTx?.slice(2) || spvReadyProof.zcashTx || zecTx) || undefined, desk: "spv" });
      resume();
      void board();
    } catch (e) {
      fail(e, why(e, say("buyWithZecProof failed. Check header confirmations and payment amount.", "buyWithZecProof gagal. Cek konfirmasi header dan jumlah pembayaran.")));
    }
  }

  async function testSpvCheckPaymentLive() {
    told(say("Running ZecProofDesk.checkPayment() & Equihash PoW check via eth_call...", "Menjalankan ZecProofDesk.checkPayment() & cek PoW Equihash lewat eth_call..."));
    try {
      const res = await verifyLiveSpvProof();
      spvCheckFeedback = {
        ok: res.equihashValid && res.shielded,
        text: say(
          `Verified live on ZecProofDesk: Equihash(${res.headerBytes}B) = ${res.equihashValid}, fromShieldedPool(NO_INPUTS) = ${res.matchesNoInputs}, ${res.zec} TAZ in block ${num(res.blockHeight)} (${res.blockConfirmations} confs).`,
          `Terverifikasi di ZecProofDesk: Equihash(${res.headerBytes}B) = ${res.equihashValid}, fromShieldedPool(NO_INPUTS) = ${res.matchesNoInputs}, ${res.zec} TAZ di blok ${num(res.blockHeight)} (${res.blockConfirmations} konf).`,
        ),
      };
      busy = problem = "";
      draw();
    } catch (e) {
      spvCheckFeedback = { ok: false, text: say("BSC Testnet RPC did not answer. Try again.", "RPC BSC Testnet tidak menjawab. Coba lagi.") };
      fail(e, spvCheckFeedback.text);
    }
  }
  /** Payung yang membayar, buat orang yang tidak punya dompet Zcash. Sesudah ini jalurnya sama dengan pembayaran sendiri. */
  async function payDemo() {
    if (!deposit || typeof deposit !== "object") return;
    told(say("Payung is sending the test ZEC.", "Payung lagi kirim ZEC mainannya."));
    try {
      ({ zcashTx: zecTx } = await ask<{ zcashTx: string }>("demo", { commitments: mine }));
      remember({ batch: 0, left: keys, zec: zecTx, sentAt: Date.now() });
      busy = problem = "";
      draw();
    } catch (e) {
      fail(e, /DemoLimit|TooMany/.test(String(e))
        ? say("The free tries are used up for now. Try again in an hour, or pay from your own wallet.", "Jatah coba gratisnya lagi habis. Coba lagi sejam lagi, atau bayar dari dompet lu sendiri.")
        : /DemoBusy/.test(String(e))
        ? say("Someone else is trying it right now. Try again in two minutes.", "Lagi ada orang lain yang nyoba. Coba lagi dua menit lagi.")
        : say("Payung could not send it. No ticket was made. Try again.", "Payung gagal mengirimnya. Tiketnya belum jadi. Coba lagi."));
    }
  }
  let lowTaz = false; // terakhir kali ditolak karena TAZ kurang
  let helpOpen = false;
  async function linkNoir() {
    told(say("Approve the connection in NoirWallet.", "Setujui sambungan di NoirWallet."));
    try {
      await connectZcash();
      busy = problem = "";
      draw();
    } catch (e) {
      fail(e, explain(e, "NoirWallet"));
    }
  }
  async function payZec() {
    if (!deposit || typeof deposit !== "object") return;
    lowTaz = false;
    told(say("Approve it in NoirWallet. Making the private payment can take a minute.", "Setujui di NoirWallet. Bikin pembayaran privatnya bisa sampai semenit."));
    try {
      zecTx = await payTestZec(deposit.address, deposit.zec);
      remember({ batch: 0, left: keys, zec: zecTx, sentAt: Date.now() });
      busy = problem = "";
      draw();
    } catch (e) {
      const what = e instanceof WalletError ? e.problem : "failed";
      lowTaz = /insufficient|not enough|balance/i.test(detail(e).text);
      fail(e, lowTaz
        ? say("Not enough spendable test ZEC. Get some from a faucet below, then wait until NoirWallet shows it as spendable.", "TAZ yang siap dipakai belum cukup. Ambil di keran di bawah, lalu tunggu sampai NoirWallet bilang bisa dipakai.")
        : what === "failed" && !/lock/i.test(detail(e).text)
          ? say(`NoirWallet did not confirm it (${detail(e).text}). Check its activity list before you try again.`, `NoirWallet belum memastikan pembayarannya (${detail(e).text}). Cek daftar aktivitasnya dulu sebelum coba lagi.`)
          : explain(e, "NoirWallet"));
    }
  }

  /** Tanya server apakah ZEC-nya sudah masuk blok. Begitu masuk, servernya langsung membuat tiketnya. */
  let watched: string[] | null = null; // pesanan yang sedang dipantau, supaya tidak dobel
  let seen = ""; // kabar terakhir, ditulis di layar bayar
  async function watchZec() {
    const asked = mine;
    const mode = checkoutDesk;
    if (watched === asked) return;
    watched = asked;
    const still = () => live && step === "pay" && withZec && mine === asked && checkoutDesk === mode;
    while (still()) {
      if (await lookForZec(asked, still, mode)) break;
      await new Promise((r) => setTimeout(r, document.hidden ? 20_000 : 8000));
    }
    if (watched === asked) watched = null;
  }
  /** Satu kali tanya. Benar kalau tiketnya sudah jadi. */
  async function lookForZec(asked: string[], still: () => boolean, mode: DeskMode = checkoutDesk): Promise<boolean> {
    try {
      const r = await ask<TicketState>("ticket", { commitments: asked, desk: mode, broadcast: mode === "zecdesk" ? true : !ready() });
      if (!still()) return false;
      if (r.state === "ticket") {
        driver.setDesk?.(mode);
        const batch = r.batch ?? (await driver.find(asked, keys));
        if (!still()) return false;
        if (batch) {
          remember({ batch, left: keys, tx: r.tx, zec: r.zcashTx || zecTx || undefined, desk: mode });
          resume();
          void board();
          return true;
        }
      }
      if (r.state === "needs_headers") {
        if (!zecTx) zecTx = r.zcashTx;
        spvReadyProof = { proof: r.proof, zcashTx: r.zcashTx, blockHeight: r.blockHeight, to: r.to };
        note(say(
          `Shielded ZEC confirmed at block ${num(r.blockHeight)}. ZcashHeaderChain has ${r.headerConfirmations}/${r.needed} confirmations; sync headers below to mint via buyWithZecProof.`,
          `ZEC privat terkonfirmasi di blok ${num(r.blockHeight)}. ZcashHeaderChain baru punya ${r.headerConfirmations}/${r.needed} konfirmasi; sinkronkan header di bawah untuk mint lewat buyWithZecProof.`,
        ));
        if (!busy) keepFocus(root, draw);
        return false;
      }
      if (r.state === "proof_ready") {
        if (!zecTx) zecTx = r.zcashTx;
        spvReadyProof = { proof: r.proof, zcashTx: r.zcashTx, blockHeight: r.blockHeight, calldata: r.calldata, to: r.to };
        note(say(
          `SPV proof ready for Zcash block ${num(r.blockHeight)}. Submit ZecProofDesk.buyWithZecProof from your wallet below.`,
          `Bukti SPV siap untuk blok Zcash ${num(r.blockHeight)}. Kirim ZecProofDesk.buyWithZecProof dari dompet lu di bawah.`,
        ));
        if (!busy) keepFocus(root, draw);
        return false;
      }
      // Sudah dibayar, jadi tombol bayarnya tidak ditawarkan lagi.
      if (r.state === "confirming" && !zecTx) (zecTx = r.zcashTx), !busy && keepFocus(root, draw);
      note(r.state === "confirming"
        ? say(`Payment seen. Zcash has confirmed it ${r.confirmations} of ${r.needed} times. About ${Math.ceil((r.needed - r.confirmations) * 1.25)} more minutes.`, `Pembayarannya kelihatan. Baru ${r.confirmations} dari ${r.needed} konfirmasi Zcash. Sekitar ${Math.ceil((r.needed - r.confirmations) * 1.25)} menit lagi.`)
        : r.state === "short"
        ? say(`${zatsToZec(BigInt(r.zats))} TAZ arrived, which is less than the price. Send the full amount in one payment.`, `Yang masuk ${zatsToZec(BigInt(r.zats))} TAZ, kurang dari harganya. Kirim jumlah penuhnya dalam satu pembayaran.`)
        : "");
    } catch (e) {
      console.warn(e);
      if (!still()) return false;
      note(/SoldOut/.test(String(e)) ? say("The payment is in, but this batch is full. Your ticket goes into the next one within a minute.", "Pembayarannya sudah masuk, tapi rombongan ini penuh. Tiket lu masuk ke yang berikutnya, kurang dari semenit.")
        : say("The network check did not answer. Trying again by itself.", "Pengecekan jaringannya nggak menjawab. Dicoba lagi sendiri."));
    }
    return false;
  }
  function note(text: string) {
    if (seen === text) return;
    seen = text;
    const line = document.getElementById("zec-state");
    if (line) line.textContent = zecState();
  }
  const zecState = () => seen || (zecTx ? say("Sent. Zcash needs a few minutes to confirm it.", "Terkirim. Zcash butuh beberapa menit buat konfirmasi.") : say("Waiting for your payment. This page notices by itself.", "Nunggu pembayaran lu. Halaman ini tahu sendiri kalau sudah masuk."));

  async function finish() {
    try {
      await driver.finish(ticket!.batch, ratio(), told);
    } catch (e) {
      const text = why(e, say("The week could not be finished. Try again.", "Minggunya gagal diselesaikan. Coba lagi."));
      if (!/WrongState/.test(String((e as Error)?.message))) return fail(e, text);
    }
    busy = "";
    await poll();
    void board();
  }

  let polling = 0;
  async function poll() {
    clearTimeout(polling);
    if (!ticket || (step !== "wait" && step !== "collect")) return;
    try {
      const next = await driver.status(ticket.batch);
      if (step !== "wait" || busy) return void (status = next);
      const moved = next.phase !== status?.phase || next.tickets !== status?.tickets;
      status = next;
      problem = "";
      if (next.phase === "settled" || next.phase === "refunded" || next.phase === "expired") return go("collect");
      if (moved) draw();
    } catch (e) {
      if (!status) fail(e, why(e, say("The batch could not be read. Trying again.", "Rombongannya gagal dibaca. Dicoba lagi.")));
    }
    if (live) polling = window.setTimeout(poll, 4000);
  }

  async function collect() {
    const goal = live ? to.trim() : randomAddress();
    if (!/^0x[0-9a-fA-F]{40}$/.test(goal)) return fail("alamat", say("That is not a BNB Chain address. It starts with 0x and has 42 characters.", "Itu bukan alamat BNB Chain. Depannya 0x dan panjangnya 42 karakter."));
    news = "";
    let paidNow = false;
    try {
      // Satu-satu berarti satu tiket per klik, supaya alamat dan akunnya bisa diganti di antaranya.
      const now = live && !together ? ticket!.left.slice(0, 1) : ticket!.left;
      await driver.collect(ticket!.batch, now, goal, viaServer(), told, (done, list) => {
        if (!live || list.some((x) => x.tx)) sentTo.add(goal);
        collected.push(...list);
        paidNow ||= list.some((x) => x.tx);
        remember({ batch: ticket!.batch, left: ticket!.left.filter((k) => !done.includes(k)) });
      });
      void board();
      const more = ticket!.left.length;
      if (!live || !more) return go("done");
      to = "";
      go("collect");
      news = paidNow ? say(`Paid. ${more} ${more > 1 ? "tickets" : "ticket"} left.`, `Cair. Sisa ${more} tiket.`)
        : say(`That ticket was already collected. ${more} left to try.`, `Tiket itu sudah pernah diambil. Sisa ${more} buat dicoba.`);
      draw();
    } catch (e) {
      fail(e, why(e, say("Not everything was collected. Your tickets are still safe. Try again.", "Belum semuanya keambil. Tiket lu masih aman. Coba lagi.")));
    }
  }

  function reset() {
    keys = [];
    mine = [];
    ticket = status = null;
    collected = [];
    sentTo = new Set();
    to = "";
    go("choose");
  }

  // -------------------------------------------------------------- tampilan

  const button = (text: string, onclick: () => void, main = true) =>
    el("button", { type: "button", className: `pill ${main ? "white" : "glass"}`, onclick, disabled: Boolean(busy) }, text);
  const title = (text: string) => el("h3", {}, text);
  const p = (text: string, cls = "") => el("p", { className: cls }, text);
  const actions = (...items: HTMLElement[]) => el("div", { className: "actions" }, ...items);
  const field = (id: string, label: string, props: Record<string, unknown>) =>
    el("label", { className: "field" }, el("span", {}, label), el("input", { id, ...props }));
  const row = (k: string, v: Node | string, cls = "") => el("div", {}, el("dt", {}, k), el("dd", { className: cls }, v));

  let chosen = ""; // isi file yang dipilih, menunggu sandi
  let chosenName = "";
  async function take(f: File | undefined) {
    if (!f || busy) return;
    chosen = f.size < 20_000 ? await f.text().catch(() => "") : "";
    chosenName = f.name;
    if (chosen.includes('"locked"')) {
      locked = true;
      problem = "";
      draw();
      $("backup-open").focus();
    } else void openFile(chosen, "");
  }
  // File boleh dijatuhkan di mana saja di halaman. Tanpa ini browser membuka filenya
  // dan meninggalkan halaman, padahal tiket yang belum dibayar cuma ada di sini.
  const zone = () => (open && !busy ? root.querySelector<HTMLElement>(".dropzone") : null);
  const over = (on: boolean) => root.querySelector(".dropzone")?.classList.toggle("over", on);
  let leaving = 0;
  const hasFile = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
  addEventListener("dragover", (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = zone() ? "copy" : "none";
    if (!zone()) return;
    over(true);
    clearTimeout(leaving); // dragover terus berdatangan selama file masih di atas halaman
    leaving = window.setTimeout(over, 600, false);
  });
  addEventListener("drop", (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    over(false);
    if (zone()) void take(e.dataTransfer!.files[0]);
  });
  const canDrag = matchMedia("(hover: hover) and (pointer: fine)");
  function opener() {
    const file = el("input", { type: "file", id: "backup-file", accept: ".json,application/json", className: "visually-hidden" });
    file.addEventListener("change", () => void take(file.files?.[0]));
    const parts: HTMLElement[] = [
      el("label", { className: "dropzone" }, file, el("b", {}, chosenName || (canDrag.matches ? say("Drop the file here, or click to choose", "Taruh filenya di sini, atau klik buat pilih") : say("Choose the file", "Pilih filenya"))), el("span", {}, fileName())),
    ];
    if (chosen.includes('"locked"'))
      parts.push(el("form", { className: "inline", onsubmit: (e: Event) => {
        e.preventDefault();
        void openFile(chosen, $<HTMLInputElement>("backup-open").value);
      } },
        field("backup-open", say("File password", "Sandi file"), { type: "password", autocomplete: "off" }),
        el("button", { className: "pill white", type: "submit", disabled: Boolean(busy) }, say("Open", "Buka"))));
    const paste = el("textarea", { id: "backup-text", rows: 2, spellcheck: false });
    paste.addEventListener("input", () => {
      const text = paste.value.trim();
      if (!text.endsWith("}")) return;
      chosen = text;
      chosenName = say("Pasted text", "Teks tempelan");
      if (text.includes('"locked"')) draw();
      else void openFile(text, "");
    });
    parts.push(el("label", { className: "field" }, el("span", {}, say("Or paste the copied text", "Atau tempel teks salinannya")), paste));
    return parts;
  }

  function ending(info: HTMLElement) {
    const seg = el("div", { className: "seg", role: "radiogroup", ariaLabel: say("How the week goes", "Jalannya minggu ini") });
    queueMicrotask(() => segmented(seg, () => [say("ZEC crashes", "ZEC jatuh"), say("ZEC stays calm", "ZEC tenang")], (i) => {
      crash = !i;
      info.textContent = endingText();
    }, crash ? 0 : 1));
    return seg;
  }
  const endingText = () => {
    const c = percent(Math.round((ratio() - 1) * 1000) / 10);
    return say(`From a real past week: ZEC ${c}. Each ticket would pay ${usd(payout(1, ratio()), 2)}.`, `Dari minggu asli: ZEC ${c}. Tiap tiket bakal cair ${usd(payout(1, ratio()), 2)}.`);
  };

  const cost = () => PACKS[pack]! * premium(today);
  const payPlain = (): (Node | string)[] => [
    title(live ? say("Live Testnet mint, or switch to zero-wallet mode.", "Mint Live Testnet, atau pindah ke mode tanpa dompet.") : say("File works. Time to pay.", "Filenya aman. Tinggal bayar.")),
    p(live
      ? say(`${PACKS[pack]} ${pack ? "tickets" : "ticket"} for ${usd(cost(), 2)} in test dollars. Only the public codes go on-chain. No wallet or tBNB? Try the Zero-Wallet Tour above or switch to Practice mode.`, `${PACKS[pack]} tiket seharga ${usd(cost(), 2)} dolar mainan. Yang masuk ke jaringan cuma kode publiknya. Belum punya dompet atau tBNB? Coba Tur Tanpa Dompet di atas atau pindah ke mode Latihan.`)
      : say(`${usd(cost(), 2)}, about ${num(cost() / spot, 5)} ZEC. In practice mode nothing leaves your wallet.`, `${usd(cost(), 2)}, sekitar ${num(cost() / spot, 5)} ZEC. Di mode latihan nggak ada yang keluar dari dompet.`)),
    ...signing(button(live ? (ready() ? say("Buy on testnet", "Beli di testnet") : say("Connect Wallet for Live Testnet", "Sambungkan Dompet untuk Live Testnet")) : say("Pretend to pay", "Pura-pura bayar"), () => withWallet(pay))),
  ];
  const views: Record<Step, () => (Node | string)[]> = {
    choose: () => {
      const seg = el("div", { className: "seg", role: "radiogroup", ariaLabel: say("Tickets", "Tiket") });
      queueMicrotask(() => segmented(seg, () => PACKS.map((n) => usd(n * COVER)), (i) => {
        pack = i;
        draw();
        root.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
      }, pack));
      return [
        title(say("Live Testnet Ticket Builder", "Buat Tiket Live Testnet")),
        seg,
        p(say(`${usd(cost(), 2)} today. Pays up to ${usd(PACKS[pack]! * 30)}.`, `${usd(cost(), 2)} hari ini. Cair paling banyak ${usd(PACKS[pack]! * 30)}.`)),
        p(live ? say("Dual-path options: connect MetaMask for test dollars (only free test BNB for gas), choose Test ZEC (NoirWallet / ZIP-321 QR), or explore the Zero-Wallet Judge Tour above.", "Dua jalur pilihan: sambungkan MetaMask untuk dolar mainan (gas tBNB gratis), pilih ZEC mainan (NoirWallet / QR ZIP-321), atau jelajahi Tur Juri Tanpa Dompet di atas.")
          : say("Practice mode runs inside this page. No wallet needed.", "Mode latihan jalan di dalam halaman ini. Nggak perlu dompet."), "note"),
        actions(button(say("Make my tickets", "Bikin tiket gua"), makeTickets)),
        el("details", { open: Boolean(chosen) }, el("summary", {}, say("I already have a ticket file", "Gua sudah punya file tiket")), ...opener()),
      ];
    },
    save: () => {
      const pass = field("backup-pass", say("Password for the file (optional)", "Sandi file (boleh kosong)"), { type: "password", autocomplete: "new-password" });
      const value = () => pass.querySelector("input")!.value;
      return [
        title(say("Save this before you pay.", "Simpan ini sebelum bayar.")),
        p(say("Whoever holds this file can collect the money. If you lose it, nobody can get it back for you.", "Siapa pun yang pegang file ini bisa ambil uangnya. Kalau hilang, nggak ada yang bisa balikin.")),
        pass,
        actions(button(say("Save ticket file", "Simpan file tiket"), () => save(value())), button(say("Copy as text", "Salin teksnya"), () => copy(value()), false),
          ...(live ? [button(say("Skip, it’s test money", "Lewati, ini uang mainan"), () => go("pay"), false)] : [])),
      ];
    },
    check: () => [
      title(say("Now open it again.", "Sekarang buka lagi filenya.")),
      p(locked ? say("This checks that the file and the password really work.", "Biar yakin file dan sandinya beneran bisa dipakai.")
        : say("This checks that the file is really on your device.", "Biar yakin filenya beneran ada di perangkat lu.")),
      ...opener(),
      actions(button(say("Save it again", "Simpan ulang"), () => go("save"), false)),
    ],
    pay: () => {
      if (!live) return payPlain();
      const seg = el("div", { className: "seg", role: "radiogroup", ariaLabel: say("Pay with", "Bayar pakai") });
      queueMicrotask(() => segmented(seg, () => [say("Test dollars", "Dolar mainan"), say("Test ZEC", "ZEC mainan")], (i) => {
        withZec = i === 1;
        problem = seen = "";
        draw();
        root.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
      }, withZec ? 1 : 0));
      if (!withZec) {
        const [head, ...rest] = payPlain();
        return [head!, seg, ...rest, ...(!ready() && relay().zec && PACKS[pack] === 1
          ? [p(say("No wallet? Switch to test ZEC above and Payung can pay for this ticket.", "Nggak punya dompet? Pindah ke ZEC mainan di atas, nanti tiket ini bisa dibayarin Payung."), "note")] : [])];
      }
      void askDeposit();
      const to_ = deposit && typeof deposit === "object" ? deposit : null;
      const copyButton = (text: string, value: string) => {
        const b = button(text, () => {
          navigator.clipboard.writeText(value).then(() => (b.textContent = say("Copied", "Tersalin")), () => (b.textContent = say("Copying was blocked", "Salin diblokir")));
        }, false);
        return b;
      };
      const noirInstalled = noirPresence === "detected" || Boolean(zcash);
      const noirChecking = noirPresence === "checking" && !zcash;
      const noirMainnet = Boolean(zcash && !zcash.test);
      const relayOn = relay().zec;
      const free = PACKS[pack] === 1;
      const uri = to_ ? zcashPaymentUri(to_.address, to_.zec, { label: "Payung ZEC", message: `Order ${to_.salt.slice(0, 10)}` }) : "";

      const noirBadge = zcash
        ? el("span", { className: `badge ${zcash.test ? "good" : "bad"}` }, zcash.test ? say("Connected · Testnet", "Tersambung · Testnet") : say("Connected · Mainnet", "Tersambung · Mainnet"))
        : noirInstalled
          ? el("span", { className: "badge good" }, say(noirVersion ? `Detected v${noirVersion}` : "Detected", noirVersion ? `Terdeteksi v${noirVersion}` : "Terdeteksi"))
          : noirChecking
            ? el("span", { className: "badge" }, say("Checking…", "Memeriksa…"))
            : el("span", { className: "badge" }, say("Not installed", "Belum terpasang"));

      const noirDetail = zcash
        ? say(
            `${short(zcash.address)}${zcash.balance ? ` · ${zcash.balance} ${zcash.test ? "TAZ" : "ZEC"}` : zcash.state === "locked" ? " · Locked" : zcash.state === "silent" ? " · No answer" : " · Syncing"}`,
            `${short(zcash.address)}${zcash.balance ? ` · ${zcash.balance} ${zcash.test ? "TAZ" : "ZEC"}` : zcash.state === "locked" ? " · Terkunci" : zcash.state === "silent" ? " · Nggak menjawab" : " · Sinkron"}`,
          )
        : noirInstalled
          ? say("Browser extension ready for shielded TAZ payment.", "Ekstensi browser siap buat pembayaran TAZ privat.")
          : noirChecking
            ? say("Looking for window.noirwallet in this browser.", "Mencari window.noirwallet di browser ini.")
            : say("Install NoirWallet, scan the QR with Zodl/Zingo/Zkool, or let Payung pay.", "Pasang NoirWallet, pindai QR pakai Zodl/Zingo/Zkool, atau biar Payung yang bayar.");

      const noirActions: HTMLElement[] = zcash
        ? [button(say("Wallet details", "Detail dompet"), () => openWallet(undefined, 1), false)]
        : noirInstalled
          ? [button(say("Connect NoirWallet", "Sambungkan NoirWallet"), () => void linkNoir(), false)]
          : [
              el("a", { className: "pill glass", href: NOIR_INSTALL_URL, target: "_blank", rel: "noopener noreferrer" }, say("Get NoirWallet", "Pasang NoirWallet")),
              button(say("Re-check", "Cek lagi"), () => void detectNoir(true).then(() => !busy && step === "pay" && keepFocus(root, draw)), false),
            ];

      const noirCard = el("div", { className: "noir-card", "data-noir-state": zcash ? (zcash.test ? "connected-testnet" : "connected-mainnet") : noirPresence },
        el("div", { className: "noir-head" },
          el("span", { className: "mk" }, el("img", { src: "/wallets/noir.webp", alt: "", width: 44, height: 44, draggable: false })),
          el("div", { className: "noir-meta" }, el("div", { className: "row" }, el("b", {}, "NoirWallet"), noirBadge), el("small", {}, noirDetail))),
        el("div", { className: "actions" }, ...noirActions));

      const deskSeg = proofDeployment
        ? el("div", { className: "seg", role: "radiogroup", ariaLabel: say("ZEC checkout path", "Jalur checkout ZEC") })
        : null;
      if (deskSeg) {
        queueMicrotask(() => segmented(deskSeg, () => [
          say("ZecDesk (3-block)", "ZecDesk (3 blok)"),
          say("ZecProofDesk (SPV)", "ZecProofDesk (SPV)"),
        ], (i) => {
          setCheckoutDesk(i === 1 ? "spv" : "zecdesk");
          draw();
          root.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
        }, checkoutDesk === "spv" ? 1 : 0));
      }

      const noirBtn = (main: boolean) => {
        const b = button(say("Pay with NoirWallet", "Bayar pakai NoirWallet"), payZec, main);
        if (noirMainnet) b.disabled = true;
        return b;
      };
      const demoBtn = (main: boolean) => button(say("No wallet? Payung pays", "Dibayarin Payung aja"), payDemo, main);

      const isSpv = checkoutDesk === "spv" && Boolean(proofDeployment);
      const allowDemo = !isSpv && free && relayOn;
      const payButtons: HTMLElement[] = noirInstalled
        ? [noirBtn(true), ...(allowDemo ? [demoBtn(false)] : [])]
        : (allowDemo ? [demoBtn(true)] : []);

      const spvCheckoutCard = isSpv ? el("div", { className: "noir-card spv-checkout-card", "data-spv-checkout": "true" },
        el("div", { className: "row between" },
          el("b", {}, say("Trustless SPV Path: ZecProofDesk.buyWithZecProof", "Jalur SPV Tanpa Server: ZecProofDesk.buyWithZecProof")),
          el("span", { className: "badge good" }, say("6 Zcash confs · Zero Server Sig", "6 konf Zcash · Tanpa Tanda Tangan Server"))),
        el("p", { className: "note" }, say(
          "Your payment targets ZecProofDesk's deterministic P2SH address. After 6 Zcash confirmations and header sync on ZcashHeaderChain, anyone (or your connected BNB wallet) can call buyWithZecProof(order, proof) trustlessly.",
          "Pembayaran menuju alamat P2SH deterministik ZecProofDesk. Setelah 6 konfirmasi Zcash dan sinkron header di ZcashHeaderChain, siapa pun (atau dompet BNB lu) dapat memanggil buyWithZecProof(order, proof) tanpa server.",
        )),
        el("dl", { className: "facts small" },
          row(say("ZcashHeaderChain tip", "Ujung ZcashHeaderChain"), spvSyncInfo ? num(spvSyncInfo.onChainTipHeight) : "…"),
          row(say("Live Zcash Testnet tip", "Ujung Zcash Testnet langsung"), spvSyncInfo ? num(spvSyncInfo.zcashNetworkTipHeight) : "…"),
          row(say("Blocks behind", "Blok tertinggal"), spvSyncInfo ? num(spvSyncInfo.blocksBehind) : "…")),
        el("div", { className: "actions" },
          ...(spvReadyProof?.calldata ? [button(say("Submit buyWithZecProof (Wallet)", "Kirim buyWithZecProof (Dompet)"), () => void submitSpvBuyFromWallet(), true)] : []),
          button(say("Sync header batch (/api/spv-sync)", "Sinkron batch header (/api/spv-sync)"), () => void syncSpvHeaders(), false),
          button(say("Check ZecProofDesk.checkPayment live", "Cek ZecProofDesk.checkPayment langsung"), () => void testSpvCheckPaymentLive(), false)),
        ...(spvHeaderCalldata ? [el("p", { className: "note" }, say(
          `Prepared ${spvHeaderCalldata.count} headers (${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight}) -> ${short(spvHeaderCalldata.to)}.`,
          `Siap ${spvHeaderCalldata.count} header (${spvHeaderCalldata.fromHeight}..${spvHeaderCalldata.toHeight}) -> ${short(spvHeaderCalldata.to)}.`,
        ))] : []),
        ...(spvCheckFeedback ? [el("p", { className: spvCheckFeedback.ok ? "note good" : "note bad", role: "status" }, spvCheckFeedback.text)] : []),
      ) : null;

      const qrBox = !zecTx && to_ ? (() => {
        const wrap = el("div", { className: "qr-row", "data-zcash-uri": uri });
        const img = el("div", { className: "qr-svg" });
        img.innerHTML = qrSvg(uri, say("Zcash Testnet payment QR code", "Kode QR pembayaran Zcash Testnet"));
        wrap.append(
          img,
          el("div", { className: "qr-meta" },
            el("b", {}, say("Scan or pay from any Zcash Testnet wallet", "Pindai atau bayar dari dompet Zcash Testnet mana pun")),
            el("p", { className: "note" }, say("ZIP-321 URI pre-fills the exact amount and on-chain P2SH order address. No memo is needed because the script hash binds your order.", "URI ZIP-321 mengisi jumlah persis dan alamat P2SH pesanan dari kontrak. Memo tidak perlu karena hash skripnya sudah mengikat pesanan lu.")),
            el("div", { className: "actions" },
              copyButton(say("Copy address", "Salin alamat"), to_.address),
              copyButton(say("Copy amount", "Salin jumlah"), to_.zec),
              copyButton(say("Copy URI", "Salin URI"), uri))));
        return wrap;
      })() : null;

      return [
        title(zecTx ? say("Test ZEC sent.", "ZEC mainan terkirim.") : noirInstalled ? say("Pay from your shielded ZEC.", "Bayar dari ZEC privat lu.") : say("Pay with test ZEC.", "Bayar pakai ZEC mainan.")),
        ...(zecTx ? [] : [seg, ...(deskSeg ? [deskSeg] : [])]),
        noirCard,
        ...(spvCheckoutCard ? [spvCheckoutCard] : []),
        ...(noirMainnet ? [p(say("NoirWallet is on Mainnet, so sending is disabled. Open NoirWallet Settings, Developer Settings, enable Testnet Mode, then unlock again.", "NoirWallet lagi di Mainnet, jadi kirim dimatikan. Buka Settings NoirWallet, Developer Settings, nyalakan Testnet Mode, lalu buka kunci lagi."), "bad")] : []),
        el("dl", { className: "facts small" },
          row(say("Checkout contract", "Kontrak checkout"), isSpv ? say("ZecProofDesk (Trustless SPV)", "ZecProofDesk (SPV Tanpa Server)") : say("ZecDesk (3-block fast-demo)", "ZecDesk (demo cepat 3 blok)")),
          row(say("Ticket price", "Harga tiket"), usd(cost(), 2)),
          row(say("Send exactly", "Kirim persis"), to_ ? `${to_.zec} TAZ` : "…"),
          row(say("Order deposit address", "Alamat setor pesanan"), to_ ? el("code", { title: to_.address }, short(to_.address)) : "…"),
          row(say("On-chain order binding", "Pengikat pesanan on-chain"), to_ ? el("code", { title: to_.salt }, short(to_.salt)) : "…"),
          ...(!isSpv && to_?.proofAddress ? [row(say("Trustless SPV address (ZecProofDesk)", "Alamat SPV tanpa server (ZecProofDesk)"), el("code", { title: to_.proofAddress }, short(to_.proofAddress)))] : []),
          ...(zcash?.test && zcash.balance ? [row(say("Your shielded balance", "Saldo privat lu"), `${zcash.balance} TAZ`)] : [])),
        ...(deposit === "none" ? [p(say("The contract could not be read, so there is no address yet.", "Kontraknya gagal dibaca, jadi alamatnya belum ada."), "bad"), actions(button(say("Try again", "Coba lagi"), () => { deposit = null; draw(); }))]
          : [
            el("p", { id: "zec-state", role: "status" }, to_
              ? (relayOn ? zecState() : zecTx ? say("Broadcast to Zcash Testnet. Payung's auto-watcher is offline on this host.", "Terkirim ke Zcash Testnet. Pemantau otomatis Payung sedang offline di host ini.") : say("Order address read straight from BSC Testnet. Ready for NoirWallet or QR scan.", "Alamat pesanan dibaca langsung dari BSC Testnet. Siap buat NoirWallet atau pindai QR."))
              : say("Asking the contract for the address.", "Minta alamatnya ke kontrak.")),
            ...(!relayOn ? [p(say("Automatic relay watcher and wallet-free Payung demo tries are offline on this host. NoirWallet direct broadcast and Test dollars still work.", "Pemantau otomatis dan coba gratis tanpa dompet sedang offline di host ini. Kirim langsung lewat NoirWallet dan Dolar mainan tetap jalan."), "note")] : []),
            ...(reopened && !zecTx && to_ ? [p(say("Already paid for these tickets? Don’t pay again. A payment shows here a few minutes after it is sent, and a second one can’t be returned.", "Sudah pernah bayar tiket ini? Jangan bayar lagi. Pembayaran baru kelihatan di sini beberapa menit setelah dikirim, dan pembayaran kedua nggak bisa dikembalikan."), "bad")] : []),
            ...(zecTx ? [el("a", { className: "tx", href: zcashTx(zecTx), target: "_blank", rel: "noopener noreferrer" }, say("See the payment on Zcash Testnet", "Lihat pembayarannya di Zcash Testnet"))]
              : to_ && payButtons.length ? [actions(...payButtons)] : []),
            ...(qrBox ? [qrBox] : []),
            ...(!zecTx && !zcash && to_ && relayOn ? [p(free
              ? say("If Payung pays, it sends real test ZEC from its own public address. The rest works the same. Your own shielded ZEC is what hides the buyer.", "Kalau Payung yang bayar, dia kirim ZEC mainan sungguhan dari alamat publiknya sendiri. Sisanya sama persis. Yang bikin pembelinya nggak kelihatan itu ZEC privat punya lu sendiri.")
              : say("No wallet? Choose one ticket and Payung can pay for it.", "Nggak punya dompet? Pilih satu tiket, nanti bisa dibayarin Payung."), "note")] : []),
            p(say("Each order gets its own Zcash address derived on-chain from your ticket codes, so anyone can match the payment to your tickets without BNB. The optional technical proof section below uses a separate Zcash key so one payment can never mint twice.", "Tiap pesanan dapat alamat Zcash sendiri yang diturunkan kontrak dari kode tiket lu, jadi siapa pun bisa mencocokkan pembayaran dengan tiket tanpa BNB. Bagian bukti teknis di bawah memakai kunci Zcash terpisah supaya satu pembayaran tidak bisa mencetak tiket dua kali."), "note"),
          ]),
        ...(zecTx ? [] : [el("details", { open: Boolean(problem) || helpOpen, ontoggle: (e: Event) => (helpOpen = (e.target as HTMLDetailsElement).open) }, el("summary", {}, say("How to get test ZEC", "Cara dapat ZEC mainan")),
          el("ol", { className: "how-to" },
            el("li", {}, say("In NoirWallet open the menu (☰), Settings, Developer Settings. Turn on Testnet Mode, press Enable & Restart, then unlock it.", "Di NoirWallet buka menu (☰), Settings, Developer Settings. Nyalakan Testnet Mode, tekan Enable & Restart, lalu buka kuncinya.")),
            el("li", {}, say("Copy your shielded address. It starts with utest1.", "Salin alamat privat lu. Depannya utest1.")),
            el("li", {}, say("Ask for 1 TAZ here: ", "Minta 1 TAZ di sini: "), ...TAZ_FAUCETS.flatMap((u, i) => [...(i ? [say(" or ", " atau ")] : []), el("a", { className: "tx", href: u, target: "_blank", rel: "noopener noreferrer" }, new URL(u).hostname)]), "."),
            el("li", {}, say("Any other Zcash testnet wallet works too. Scan the QR above or send the exact amount to the order address.", "Dompet Zcash testnet lain juga bisa. Pindai QR di atas atau kirim jumlah persisnya ke alamat pesanan."))))]),
      ];
    },
    wait: () => {
      if (!status) return [title(say("Finding your batch.", "Nyari rombongan lu.")), p(say("Reading it from the network.", "Dibaca langsung dari jaringan."))];
      const count = keys.length;
      const among = status.tickets > count
        ? say(`Your ${count} sit among ${status.tickets} tickets in this batch.${live ? "" : " This page made the rest."}`, `${count} tiket lu ada di antara ${status.tickets} tiket rombongan ini.${live ? "" : " Sisanya dibuat halaman ini."}`)
        : say(`Yours ${count > 1 ? "are the only ones" : "is the only one"} in this batch so far, so there is no crowd to hide in yet.`, `Baru tiket lu yang ada di rombongan ini, jadi belum ada keramaian buat sembunyi.`);
      if (status.phase === "ready") {
        const info = p(endingText());
        return [
          title(live ? say("Seven days are over. How did it end?", "Tujuh hari lewat. Akhirnya gimana?") : say("Umbrella up. Pick how the week goes.", "Payung kebuka. Pilih jalannya minggu ini.")),
          p(among), ending(info), info,
          ...(live ? [p(say("Only on testnet: whoever finishes the batch picks the price. On mainnet it comes from Pyth.", "Khusus testnet: yang menyelesaikan rombongan boleh pilih harganya. Di jaringan utama harganya dari Pyth."), "note")] : []),
          ...signing(button(live ? say("Finish the week", "Selesaikan minggunya") : say("Skip to day 7", "Lompat ke hari ke-7"), () => withWallet(finish))),
        ];
      }
      const ring = el("div", { className: "ring", id: "ring" }, el("b", { id: "ring-time" }, "–:––"));
      return [
        el("div", { className: "row waiting" }, ring, el("div", {},
          title(status.phase === "sale" ? say("Sale still open.", "Penjualan masih buka.") : say("Your umbrella is up.", "Payung lu sudah kebuka.")),
          p(status.phase === "sale" ? say("Then the start price locks for everyone.", "Habis itu harga awalnya dikunci buat semua orang.") : say("On testnet, seven days pass in two minutes.", "Di testnet, tujuh hari cuma dua menit.")))),
        p(among),
        p(say("You can close this page. The tickets stay in this browser and in your file.", "Halaman ini boleh ditutup. Tiketnya tetap ada di browser ini dan di file lu."), "note"),
        ...(ticket?.zec ? [el("a", { className: "tx", href: zcashTx(ticket.zec), target: "_blank", rel: "noopener noreferrer" }, say("See the ZEC payment", "Lihat pembayaran ZEC-nya"))] : []),
        ...(ticket?.tx ? [tx(ticket.tx, say("See the purchase on BscScan", "Lihat pembeliannya di BscScan"))] : []),
      ];
    },
    collect: () => {
      const each = status?.payout ?? 0;
      const left = ticket!.left.length;
      if (status?.phase === "expired" || !left)
        return [title(left ? say("The 30 days are over.", "Waktu 30 harinya habis.") : say("These tickets were already collected.", "Tiket ini sudah diambil semua.")), actions(button(say("New tickets", "Tiket baru"), reset))];
      if (!each)
        return [
          title(say("The week was calm. Nothing to collect.", "Minggunya tenang. Nggak ada yang cair.")),
          p(say("The ticket price is gone, like any insurance you didn’t need.", "Harga tiketnya hangus, kayak asuransi yang nggak kepakai.")),
          actions(button(say("Start over", "Ulang dari awal"), () => { crash = true; reset(); })),
        ];
      const head = [
        title(status?.phase === "refunded" ? say(`Batch cancelled. ${usd(each, 2)} back per ticket.`, `Rombongan batal. ${usd(each, 2)} balik per tiket.`) : say(`Each ticket pays ${usd(each, 2)}.`, `Tiap tiket cair ${usd(each, 2)}.`)),
        p(say("Your browser proves you hold a ticket in this batch, without saying which one.", "Browser lu membuktikan lu punya tiket di rombongan ini, tanpa bilang yang mana.")),
      ];
      if (!live) return [...head, actions(button(say(`Collect ${usd(each * left, 2)}`, `Ambil ${usd(each * left, 2)}`), collect))];
      const goal = field("to", say("Send the money to", "Kirim uangnya ke"), { type: "text", value: to, placeholder: "0x…", spellcheck: false, autocomplete: "off", inputMode: "text" });
      const input = goal.querySelector("input")!;
      const hint = p("", "note");
      const check = () => {
        to = input.value;
        const same = (a?: string) => Boolean(a) && a!.toLowerCase() === to.trim().toLowerCase();
        hint.textContent = same(ticket!.buyer) || same(account?.address)
          ? say("That address is already tied to you. A fresh one keeps the purchase and the payout apart.", "Alamat itu sudah nyambung ke lu. Alamat baru bikin pembelian dan pencairannya kepisah.")
          : viaServer()
            ? say("Payung’s server sends this and pays the gas, so your wallet does not appear. The server does see your internet address.", "Server Payung yang ngirim dan bayar gasnya, jadi dompet lu nggak kelihatan. Server itu tetap bisa lihat alamat internet lu.")
          : ticket!.buyer && account?.address.toLowerCase() === ticket!.buyer.toLowerCase()
            ? say("The wallet that signs is public. It is the one that bought these tickets, so switch to another account first if you want them apart.", "Dompet yang tanda tangan kelihatan umum. Itu dompet yang tadi beli, jadi ganti akun dulu kalau mau kepisah.")
            : say("Use an address nobody knows is yours.", "Pakai alamat yang orang nggak tahu itu punya lu.");
      };
      input.addEventListener("input", check);
      check();
      const how = el("div", { className: "seg", role: "radiogroup", ariaLabel: say("How to collect", "Cara ambil") });
      if (left > 1) queueMicrotask(() => segmented(how, () => [say("All at once", "Sekaligus"), say("One by one", "Satu-satu")], (i) => {
        together = i === 0;
        news = "";
        keepFocus(root, draw);
      }, together ? 0 : 1));
      const now = together ? left : 1;
      const howText = () => together
        ? say(`All ${left} in one transaction. Everyone can see that these tickets have one owner.`, `${left} tiket dalam satu transaksi. Semua orang bisa lihat tiket ini punya satu orang.`)
        : viaServer() ? say("One ticket per click. Use a new address for each, with some time in between.", "Satu tiket tiap klik. Tiap tiket pakai alamat baru, kasih jeda juga.")
        : say("One ticket per click. To keep them apart, use a new address and another account for each, with some time in between.", "Satu tiket tiap klik. Biar nggak nyambung, tiap tiket pakai alamat baru dan akun lain, kasih jeda juga.");
      const note = p(howText(), "note");
      return [
        ...head,
        ...(status && status.tickets <= ticket!.keys.length ? [p(say("Every ticket in this batch is yours, so anyone can match this payout to your purchase. The proof can’t hide you without other buyers.", "Semua tiket di rombongan ini punya lu, jadi siapa pun bisa mencocokkan pencairan ini dengan pembelian lu. Tanpa pembeli lain, buktinya nggak bisa nyembunyiin lu."), "bad")] : []),
        goal, hint,
        ...(left > 1 ? [how, note] : []),
        ...signing(button(say(`Collect ${usd(each * now, 2)}`, `Ambil ${usd(each * now, 2)}`), () => withWallet(collect)),
          button(say("Use an example address", "Pakai alamat contoh"), () => { input.value = randomAddress(); check(); }, false),
          ...(relay().on ? [button(ownWallet ? say("Let Payung send it", "Biar Payung yang ngirim") : say("Send from my wallet", "Kirim dari dompet gua"), () => { ownWallet = !ownWallet; problem = ""; draw(); }, false)] : [])),
      ];
    },
    done: () => {
      const each = status?.payout ?? 0;
      const paidNow = collected.filter((c) => c.tx || !live);
      const first = collected.at(-1);
      const links = [...new Set(paidNow.map((c) => c.tx).filter((x): x is string => Boolean(x)))];
      if (!paidNow.length)
        return [title(say("These tickets were already collected.", "Tiket ini sudah pernah diambil.")), p(say("The contract remembers every used ticket, so nothing was sent again.", "Kontrak mengingat tiap tiket yang sudah dipakai, jadi nggak ada yang dikirim lagi.")), actions(button(say("New tickets", "Tiket baru"), reset))];
      return [
        title(say(`${usd(each * paidNow.length, 2)} collected${live ? "" : ", in practice"}.`, `${usd(each * paidNow.length, 2)} cair${live ? "" : ", versi latihan"}.`)),
        p(live ? say("The contract checked the proofs and paid. This is all it learned:", "Kontraknya sudah ngecek buktinya dan bayar. Yang dia tahu cuma ini:")
          : say("The proofs are real and were checked in your browser. This is all the contract would learn:", "Buktinya asli dan sudah dicek di browser. Yang bakal diketahui kontrak cuma ini:")),
        el("dl", { className: "facts small" },
          row(say("Sent to", "Dikirim ke"), sentTo.size > 1 ? say(`${sentTo.size} addresses`, `${sentTo.size} alamat`) : live ? el("a", { href: `${SCAN}/address/${[...sentTo][0]}`, target: "_blank", rel: "noopener noreferrer" }, short([...sentTo][0]!)) : short([...sentTo][0]!)),
          row(say("Per ticket", "Per tiket"), usd(each, 2)),
          ...(first ? [row(say("Used-ticket mark", "Tanda sudah dipakai"), short(first.nullifier))] : []),
          row(say("Which ticket", "Tiket yang mana"), say(`One of ${status?.tickets}`, `Satu dari ${status?.tickets}`), "hidden")),
        ...(links.length ? [el("div", { className: "actions" }, el("span", { className: "label" }, say("On BscScan", "Di BscScan")),
          ...links.map((h, i) => tx(h, say(`payout ${i + 1}`, `pencairan ${i + 1}`))))] : []),
        ...(live && ticket && ticket.keys.length > collected.length ? [p(say(`Your other ${ticket.keys.length - collected.length} from this batch were collected earlier.`, `${ticket.keys.length - collected.length} tiket lu yang lain di rombongan ini sudah diambil sebelumnya.`), "note")] : []),
        actions(button(say("Start over", "Ulang dari awal"), reset)),
      ];
    },
  };

  const TRACK: [Step[], string, string][] = [
    [["choose"], "Choose", "Pilih"],
    [["save", "check"], "Save file", "Simpan file"],
    [["pay"], "Pay", "Bayar"],
    [["wait"], "Seven days", "Tujuh hari"],
    [["collect", "done"], "Collect", "Ambil"],
  ];
  let lastStep: Step = step;
  function draw() {
    const at = step === "done" ? TRACK.length : TRACK.findIndex((t) => t[0].includes(step));
    $("track").replaceChildren(...TRACK.map(([, en, id], i) =>
      el("li", { className: i < at ? "past" : i === at ? "now" : "", ...(i === at && { "aria-current": "step" }) }, say(en, id))));
    if (!busy) {
      if (lastStep !== step) chosen = chosenName = "";
      lastStep = step;
    }
    root.classList.toggle("busy", Boolean(busy));
    if (busy && root.children.length) {
      const line = root.querySelector(".status")!;
      line.textContent = busy;
      line.className = "status";
      root.querySelectorAll("button, input, textarea").forEach((b) => b.toggleAttribute("disabled", true));
    } else root.replaceChildren(...views[step](), el("p", { className: problem ? "status bad" : "status", role: "status" }, problem || busy || news));
    fan();
    tick();
  }

  function fan() {
    const count = Math.max(1, Math.min(5, keys.length || PACKS[pack]!));
    const state = step === "done" ? "paid" : step === "wait" || step === "collect" ? "live" : keys.length ? "made" : "";
    const box = $("fan");
    if (box.dataset.key === `${count}${state}`) return;
    box.dataset.key = `${count}${state}`;
    box.className = `fan ${state}`;
    box.replaceChildren(...Array.from({ length: count }, (_, i) => {
      const card = el("div", { className: "card" }, el("span", {}, "Payung"), el("b", {}, "$100"), el("i", {}));
      card.style.setProperty("--i", String(i - (count - 1) / 2));
      return card;
    }));
  }

  // -------------------------------------------------------------- papan langsung

  let state: Board | null = null;
  let boardTimer = 0;
  async function board() {
    clearTimeout(boardTimer);
    if (!deployment || !open || !live) return;
    try {
      state = await (await import("./chain.ts")).getBoard(6, checkoutDesk);
      $("board").classList.remove("off");
    } catch (e) {
      console.warn(e);
      if (!state) $("board").classList.add("off");
    }
    drawBoard();
    boardTimer = window.setTimeout(board, document.hidden ? 60_000 : 12_000);
  }
  const PHASE: Record<Batch["phase"], [string, string]> = {
    sale: ["Selling now", "Lagi dijual"],
    term: ["Seven days running", "Tujuh hari berjalan"],
    ready: ["Awaiting oracle settlement", "Nunggu penyelesaian harga"],
    settled: ["Finished", "Selesai"],
    refunded: ["Refunded", "Uang dikembalikan"],
    expired: ["Closed", "Ditutup"],
  };
  function drawBoard() {
    const now = state?.batches[0];
    const box = $("board");
    if (!state) {
      $("batch").replaceChildren(p(box.classList.contains("off")
        ? say("The testnet could not be reached from here. Practice still works.", "Testnet nggak bisa dihubungi dari sini. Mode Latihan tetap jalan.")
        : say("Reading the contract", "Baca kontraknya")));
      $("history-note").hidden = true;
      return;
    }
    const dots = el("div", { className: "dots", role: "img", ariaLabel: say(`${now?.tickets ?? 0} of ${now?.max ?? 32} tickets sold`, `${now?.tickets ?? 0} dari ${now?.max ?? 32} tiket terjual`) },
      ...Array.from({ length: now?.max ?? 32 }, (_, i) => el("i", { className: i < (now?.claimed ?? 0) ? "used" : i < (now?.tickets ?? 0) ? "sold" : "" })));
    const batchEyebrow = !now ? ""
      : now.phase === "sale" ? say("Open sale batch", "Rombongan sedang dijual")
      : now.phase === "term" ? say("Latest on-chain batch · Active cover", "Rombongan terbaru · Masa perlindungan aktif")
      : now.phase === "ready" ? say("Latest on-chain batch · Needs settlement", "Rombongan terbaru · Belum selesai")
      : say("Latest on-chain batch", "Rombongan terbaru di kontrak");
    const batchNote = !now
      ? say("Your purchase opens the first one.", "Pembelian lu yang membuka rombongan pertama.")
      : now.phase === "sale"
        ? say(`${now.tickets} ${now.tickets === 1 ? "ticket" : "tickets"}, all identical. Nobody can tell which are yours.`, `${now.tickets} tiket, semuanya kembar. Nggak ada yang tahu mana punya lu.`)
        : say(
            `Sale closed for Batch ${now.id} (${now.tickets} ${now.tickets === 1 ? "ticket" : "tickets"}). Your next purchase opens Batch ${now.id + 1}.`,
            `Penjualan Rombongan ${now.id} ditutup (${now.tickets} tiket). Pembelian berikutnya membuka Rombongan ${now.id + 1}.`,
          );
    $("batch").replaceChildren(
      ...(batchEyebrow ? [el("span", { className: "label batch-eyebrow" }, batchEyebrow)] : []),
      el("div", { className: "row between" }, el("h3", {}, now ? say(`Batch ${now.id}`, `Rombongan ${now.id}`) : say("No batch yet", "Belum ada rombongan")),
        el("span", { className: "label", id: "batch-phase" })),
      dots,
      p(batchNote, "note"),
      el("dl", { className: "facts small" },
        ...(now?.phase === "settled" ? [row(say("Payout per ticket", "Cair per tiket"), usd(now.payout, 2), now.payout ? "good" : "")] : []),
        row(say("Locked for payouts", "Dikunci buat ganti rugi"), usd(state.locked, 0)),
        row(say("Held by the contract", "Dipegang kontrak"), usd(state.held, 0)),
        row(say("Latest block", "Blok terakhir"), num(state.block))));

    const earlier = state.batches.slice(1);
    const pendingEarlier = earlier.filter((b) => b.phase === "ready" || b.phase === "term" || b.phase === "sale");
    const settledEarlier = earlier.filter((b) => b.phase !== "ready" && b.phase !== "term" && b.phase !== "sale");
    // List settled/closed batches cleanly first, or show pending batches clearly with context why an earlier batch awaits oracle settlement.
    const orderedEarlier = [...settledEarlier, ...pendingEarlier];
    const historyNote = $("history-note");
    if (pendingEarlier.length) {
      const idsText = pendingEarlier.map((b) => `#${b.id}`).join(", ");
      historyNote.hidden = false;
      historyNote.textContent = say(
        `Batches open in sequence once each sale window ends, and each settles independently. Batch ${idsText} still awaits its oracle end price (or permissionless refund after the grace period)${now && (now.phase === "settled" || now.phase === "refunded" || now.phase === "expired") ? ` even though Batch #${now.id} finished first` : ""}.`,
        `Rombongan baru dibuka berurutan saat penjualan berakhir, dan tiap rombongan diselesaikan terpisah. Rombongan ${idsText} masih menunggu harga akhir oracle (atau pengembalian dana setelah masa tenggang)${now && (now.phase === "settled" || now.phase === "refunded" || now.phase === "expired") ? ` meskipun Rombongan #${now.id} sudah selesai lebih dulu` : ""}.`,
      );
    } else {
      historyNote.hidden = true;
      historyNote.textContent = "";
    }
    $("history").replaceChildren(...orderedEarlier.map((b) => {
      const pending = b.phase === "ready" || b.phase === "term" || b.phase === "sale";
      const rightText = b.phase === "settled" || b.phase === "expired" || b.phase === "refunded"
        ? usd(b.payout, 2)
        : say("Pending", "Menunggu");
      return el("li", { className: pending ? "pending" : "" },
        el("b", {}, say(`Batch ${b.id}`, `Rombongan ${b.id}`)),
        el("span", {}, say(...PHASE[b.phase])),
        el("span", {}, say(`${b.tickets} ${b.tickets === 1 ? "ticket" : "tickets"}`, `${b.tickets} tiket`)),
        el("strong", { className: pending ? "pending-tag" : b.payout ? "good" : "" }, rightText));
    }));
    tick();
  }
  function drawSaved() {
    const list = saved.filter((s) => s.left.length);
    $("saved-box").hidden = !live || !list.length;
    $("saved").replaceChildren(...list.map((s) =>
      el("button", { type: "button", className: "tile", onclick: async () => {
        if (busy) return;
        keys = s.keys;
        ticket = s;
        setCheckoutDesk(s.desk ?? (s.pool === proofDeployment?.contracts.PayungPool.address ? "spv" : "zecdesk"));
        try {
          mine = (await work("open", { keys })).commitments;
        } catch {
          mine = [];
        }
        if (!s.batch && !mine.length) return fail("kode", say("These ticket codes could not be read.", "Kode tiketnya gagal dibaca."));
        if (s.batch) resume();
        else awaitZec();
        root.scrollIntoView({ block: "center", behavior: "smooth" });
      } }, el("span", {}, el("b", {}, s.batch ? say(`Batch ${s.batch}`, `Rombongan ${s.batch}`) : say("ZEC order", "Pesanan ZEC")),
        el("small", {}, s.batch ? say(`${s.left.length} not collected`, `${s.left.length} belum diambil`) : say("No ticket yet", "Belum jadi tiket"))))));
  }

  /** Jam berjalan di sela pembacaan jaringan. */
  function tick() {
    const now = driver.now();
    if (step === "wait" && status && (status.phase === "sale" || status.phase === "term")) {
      const left = Math.max(0, status.until - now);
      const box = document.getElementById("ring");
      if (box) {
        box.style.setProperty("--p", String(1 - left / (status.phase === "sale" ? 60 : 120)));
        $("ring-time").textContent = seconds(left);
      }
      if (!left && live && !busy) void poll();
    }
    const top = state?.batches[0];
    const label = document.getElementById("batch-phase");
    if (top && label) {
      const left = top.until - now;
      label.textContent = (top.phase === "sale" || top.phase === "term") && left > 0 ? `${say(...PHASE[top.phase])}, ${seconds(left)}` : say(...PHASE[top.phase]);
    }
  }
  setInterval(() => open && !document.hidden && tick(), 500);

  // -------------------------------------------------------------- trustless SPV board

  let spvSummary: SpvSummary | "loading" | "down" | null = null;
  let spvNetworkTip: number | null = null;
  let spvProof: SpvLiveVerification | "busy" | "down" | null = null;
  const renderBreakdown = createSpvBreakdownView();
  async function loadSpv() {
    if (!proofDeployment || !open || !live) return;
    if (spvSummary && spvSummary !== "down") return;
    spvSummary = "loading";
    drawSpv();
    const [summaryRes, netTip] = await Promise.all([
      readSpvSummary().catch((e) => (console.warn(e), "down" as const)),
      getZcashTipHeight().catch(() => null),
    ]);
    spvSummary = summaryRes;
    if (netTip) spvNetworkTip = netTip;
    drawSpv();
  }
  async function runSpvCheck() {
    if (!proofDeployment || spvProof === "busy") return;
    spvProof = "busy";
    drawSpv();
    spvProof = await verifyLiveSpvProof().catch((e) => (console.warn(e), "down" as const));
    drawSpv();
  }
  function drawSpv() {
    const host = $("spv-board");
    host.hidden = !live || !proofDeployment;
    if (host.hidden || !proofDeployment) return;
    const s = spvSummary && typeof spvSummary === "object" ? spvSummary : null;
    const verified = spvProof && typeof spvProof === "object" ? spvProof : null;
    const checkBtn = el("button", { type: "button", className: "pill white", disabled: spvProof === "busy", onclick: () => void runSpvCheck() },
      spvProof === "busy" ? say("Verifying on BSC Testnet…", "Memeriksa di BSC Testnet…") : say("Verify live SPV proof", "Verifikasi bukti SPV langsung"));
    const summaryBadge = el("span", { className: `badge ${s && s.paymentBlock.confirmations >= s.requiredConfirmations ? "good" : ""}` },
      s ? say(`${s.verifiedHeaders} Equihash headers verified`, `${s.verifiedHeaders} header Equihash terverifikasi`) : spvSummary === "down" ? say("RPC offline", "RPC offline") : say("Reading RPC…", "Membaca RPC…"));
    const card = el("div", { className: "glass spv-details spv-primary" },
      el("div", { className: "spv-summary" },
        el("div", { className: "spv-summary-text" },
          el("span", { className: "badge good" }, say("Primary Trustless SPV Verifier", "Pemeriksa SPV Utama Tanpa Server")),
          el("strong", {}, say("ZecProofDesk + ZcashHeaderChain (Equihash(200,9) + EIP-152 BLAKE2F)", "ZecProofDesk + ZcashHeaderChain (Equihash(200,9) + EIP-152 BLAKE2F)")),
          el("span", { className: "note" }, say("Inspect live ZcashHeaderChain tip height, Equihash(200,9) PoW, and fromShieldedPool(NO_INPUTS) directly against BSC Testnet RPC (no wallet, no server).", "Periksa ujung ZcashHeaderChain langsung, PoW Equihash(200,9), dan fromShieldedPool(NO_INPUTS) langsung ke RPC BSC Testnet (tanpa dompet, tanpa server)."))),
        summaryBadge),
      el("div", { className: "spv-card-inner" },
        el("dl", { className: "facts small" },
          row(say("ZcashHeaderChain tip", "Ujung ZcashHeaderChain"), s ? num(s.tipHeight) : "…"),
          row(say("Live Zcash Testnet tip", "Ujung Zcash Testnet langsung"), spvNetworkTip ? num(spvNetworkTip) : "…"),
          row(say("Checkpoint height", "Tinggi titik awal"), s ? num(s.checkpointHeight) : "…"),
          row(say("Verified shielded block", "Blok privat terverifikasi"), s ? `${num(s.paymentBlock.height)} (${s.paymentBlock.confirmations}/${s.requiredConfirmations} ${say("confs", "konf")})` : "…", s && s.paymentBlock.confirmations >= s.requiredConfirmations ? "good" : ""),
          row(say("SPV desk contract", "Kontrak meja SPV"), el("a", { className: "tx", href: proofSourceLink("ZecProofDesk")!, target: "_blank", rel: "noopener noreferrer" }, short(proofDeployment.contracts.ZecProofDesk.address)))),
        el("div", { className: "actions" },
          checkBtn,
          el("a", { className: "pill glass", href: "/proof" }, say("Open full /proof SPV inspector", "Buka pemeriksa SPV /proof lengkap"))),
        ...(spvProof === "down" ? [p(say("BSC Testnet RPC did not answer. Try again.", "RPC BSC Testnet nggak menjawab. Coba lagi."), "bad")] : []),
        ...(verified ? [renderBreakdown(verified, { summary: s, networkTip: spvNetworkTip, onRedraw: drawSpv })] : [])));
    host.replaceChildren(card);
  }

  mountJudgeTour($("judge-tour"), () => {
    root.scrollIntoView({ block: "center", behavior: "smooth" });
    root.focus({ preventScroll: true });
  });

  async function choose(next: boolean) {
    live = next;
    document.documentElement.classList.toggle("live", live);
    try {
      driver = live ? await testnetDriver(checkoutDesk) : practiceDriver();
    } catch (e) {
      console.warn(e);
      live = false;
      driver = practiceDriver();
    }
    reset();
    drawSaved();
    drawSpv();
    if (live) {
      void board();
      void loadSpv();
      void detectNoir();
      void checkRelay().then(() => !busy && keepFocus(root, draw));
    }
  }
  if (deployment) segmented($("mode"), () => ["BSC Testnet", say("Practice", "Latihan")], (i) => void choose(i === 0));
  else $("mode").hidden = true;

  render(() => {
    if (!busy) draw();
    drawSaved();
    if (live) {
      drawBoard();
      drawSpv();
    }
  });
  let drawnFor = "";
  onWallet(() => {
    // Akun berganti mengubah saran privasi dan tulisan tombol. Status NoirWallet ikut menyegarkan langkah bayar ZEC.
    const now = JSON.stringify([account?.address, account?.chainId, step === "pay" && withZec && [noirPresence, noirVersion, zcash]]);
    if (now === drawnFor) return;
    drawnFor = now;
    if (busy || (step !== "pay" && step !== "collect")) return;
    if (lowTaz && deposit && typeof deposit === "object" && Number(zcash?.balance) >= Number(deposit.zec)) (lowTaz = false), (problem = "");
    keepFocus(root, draw);
  });
  let first = true;
  return {
    show(visible: boolean) {
      open = visible;
      if (!visible) return;
      if (first && live) void choose(true);
      else {
        void board();
        void loadSpv();
        void detectNoir();
      }
      first = false;
    },
  };
}

