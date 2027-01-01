// Halaman bukti (/proof): ZecProofDesk SPV sebagai pemeriksa utama tanpa server, plus 12 pemeriksaan langsung dari browser.
import { proofDeployment, proofSourceLink, SCAN, short } from "./deployment.ts";
import { checks, checkZec, proofChecks, zecChecks, type Check, type Finding } from "./evidence.ts";
import { readCanonicalHeader, readSpvSummary, verifyLiveSpvProof, type SpvHeaderInfo, type SpvLiveVerification, type SpvSummary } from "./spv.ts";
import { createSpvBreakdownView } from "./spv-ui.ts";
import { $, el, lang, num, render, say } from "./ui.ts";
import { getZcashTipHeight } from "./zcash-tx.ts";

const REPO = "https://github.com/wakhidpangestu/payung-zec";
type Row = Check & { state: "idle" | "busy" | "done" | "down"; found?: Finding };
const rows: Row[] = [
  ...[...proofChecks, ...zecChecks, ...checks].map((c): Row => ({ ...c, state: "idle" })),
];

const out = (url: string, name: string) => el("a", { className: "tx", href: url, target: "_blank", rel: "noopener noreferrer" }, name);
/** Kalimat hasil. Di bahasa Indonesia koma jadi tanda desimal. */
const words = (f: Finding) => (lang() === "id" ? f.text[1].replace(/(\d)\.(\d)/g, "$1,$2") : f.text[0]);
const links = (f?: Finding) => (f?.links?.length ? [el("p", { className: "go" }, ...f.links.map((l) => out(l.url, say(...l.name))))] : []);
const fmtUtc = (sec: number) => (sec ? new Date(sec * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "-");

function line(r: Row) {
  const ok = r.found?.ok;
  const mark = r.state === "done" ? (ok ? "ok" : "no") : r.state;
  const word = r.state === "done" ? (ok ? say("Holds up", "Terbukti") : say("Does not match", "Tidak cocok")) : r.state === "down" ? say("No answer", "Nggak menjawab") : say("Checking", "Memeriksa");
  return el("li", { className: mark },
    el("div", {}, el("h3", {}, say(...r.title)), el("small", {}, word)),
    el("p", {}, r.state === "down" ? say("A public node did not answer. Run the checks again.", "Node publiknya nggak menjawab. Jalankan lagi.") : r.found ? words(r.found) : "…"),
    ...links(r.found));
}

async function look(r: Row, done: () => void) {
  r.state = "busy";
  done();
  try {
    r.found = await r.run();
    r.state = "done";
  } catch (e) {
    console.warn(e);
    r.found = undefined;
    r.state = "down";
  }
  done();
}

let built = false;
export function showProof() {
  if (built) return;
  built = true;

  const list = el("ol", { className: "checks" });
  const sum = el("p", { className: "lead", role: "status" });
  const again = el("button", { type: "button", className: "pill white" });
  let running = false;
  const draw = () => {
    list.replaceChildren(...rows.map(line));
    const good = rows.filter((r) => r.found?.ok).length;
    const at = Math.min(rows.length, rows.filter((r) => r.state === "done" || r.state === "down").length + 1);
    sum.textContent = running
      ? say(`Checking ${at} of ${rows.length} from your browser…`, `Memeriksa ${at} dari ${rows.length} lewat browser lu…`)
      : say(`${good} of ${rows.length} hold up. Read by your browser from public nodes, not from our server.`, `${good} dari ${rows.length} terbukti. Browser lu yang baca dari node publik, bukan server kami.`);
    again.textContent = say("Run again", "Periksa lagi");
    again.disabled = running;
  };
  const run = async () => {
    running = true;
    for (const r of rows) (r.state = "idle"), (r.found = undefined);
    // Satu per satu, jadi pembaca bisa mengikuti dan node publik tidak kebanjiran.
    for (const r of rows) await look(r, draw);
    running = false;
    draw();
  };
  again.onclick = () => void run();

  // Primary Trustless SPV Verifier: ZecProofDesk + ZcashHeaderChain
  const spvBox = el("div", { className: "spv-explorer", id: "spv-explorer" });
  let spvSummary: SpvSummary | "busy" | "down" | null = null;
  let networkTip: number | null = null;
  let inspectedHeader: SpvHeaderInfo | "busy" | "down" | null = null;
  let liveProof: SpvLiveVerification | "busy" | "down" | null = null;
  let heightValue = String(proofDeployment?.round.zcashBlock ?? 4784084);
  const renderBreakdown = createSpvBreakdownView();

  const loadSpvSummary = async (refresh = false) => {
    if (!proofDeployment) return;
    spvSummary = "busy";
    drawSpv();
    const [summaryRes, netRes] = await Promise.all([
      readSpvSummary(refresh).catch((e) => (console.warn(e), "down" as const)),
      getZcashTipHeight().catch(() => null),
    ]);
    spvSummary = summaryRes;
    if (netRes) networkTip = netRes;
    if (spvSummary && typeof spvSummary === "object" && (!inspectedHeader || refresh)) {
      inspectedHeader = spvSummary.paymentBlock;
      heightValue = String(spvSummary.paymentBlock.height);
    }
    drawSpv();
  };

  const inspectHeight = async (h: number) => {
    if (!Number.isInteger(h) || h < 0) return;
    heightValue = String(h);
    inspectedHeader = "busy";
    drawSpv();
    inspectedHeader = await readCanonicalHeader(h).catch((e) => (console.warn(e), "down" as const));
    drawSpv();
  };

  const runLiveProof = async () => {
    liveProof = "busy";
    drawSpv();
    liveProof = await verifyLiveSpvProof().catch((e) => (console.warn(e), "down" as const));
    drawSpv();
  };

  const fact = (k: string, v: Node | string, cls = "") => el("div", {}, el("dt", {}, k), el("dd", { className: cls }, v));

  const drawSpv = () => {
    if (!proofDeployment) {
      spvBox.replaceChildren();
      return;
    }
    const s = spvSummary && typeof spvSummary === "object" ? spvSummary : null;
    const h = inspectedHeader && typeof inspectedHeader === "object" ? inspectedHeader : null;
    const v = liveProof && typeof liveProof === "object" ? liveProof : null;

    const hInput = el("input", {
      id: "spv-height",
      type: "number",
      value: heightValue,
      min: String(s?.checkpointHeight ?? proofDeployment.checkpoint),
      max: String(s?.tipHeight ?? proofDeployment.checkpoint + 100),
      "aria-label": say("Zcash block height", "Tinggi blok Zcash"),
    });
    const hBtn = el("button", { type: "submit", className: "pill glass", disabled: inspectedHeader === "busy" }, say("Read header", "Baca header"));
    const hForm = el("form", { className: "ask" }, hInput, hBtn);
    hForm.onsubmit = (e) => {
      e.preventDefault();
      const parsed = Number(hInput.value.trim());
      if (Number.isInteger(parsed) && parsed > 0) void inspectHeight(parsed);
    };

    const quickHeights = [
      { label: say(`Checkpoint ${proofDeployment.checkpoint}`, `Titik awal ${proofDeployment.checkpoint}`), h: proofDeployment.checkpoint },
      { label: say(`Shielded tx ${proofDeployment.round.zcashBlock}`, `Tx privat ${proofDeployment.round.zcashBlock}`), h: proofDeployment.round.zcashBlock },
      ...(s ? [{ label: say(`Chain tip ${s.tipHeight}`, `Ujung rantai ${s.tipHeight}`), h: s.tipHeight }] : []),
    ];

    const verifyBtn = el("button", {
      type: "button",
      className: "pill white",
      disabled: liveProof === "busy",
      onclick: () => void runLiveProof(),
    }, liveProof === "busy" ? say("Running EVM verification…", "Menjalankan verifikasi EVM…") : say("Verify Equihash + shielded payment live", "Verifikasi Equihash + pembayaran privat langsung"));

    const refreshTipBtn = el("button", {
      type: "button",
      className: "pill glass spv-pill",
      disabled: spvSummary === "busy",
      onclick: () => void loadSpvSummary(true),
    }, spvSummary === "busy" ? say("Syncing...", "Memuat...") : say("Refresh live tips", "Segarkan ujung rantai"));

    spvBox.replaceChildren(
      el("div", { className: "spv-grid" },
        el("div", { className: "glass spv-card" },
          el("div", { className: "row between" },
            el("h3", {}, "ZcashHeaderChain"),
            el("span", { className: `badge ${s ? "good" : ""}` }, s ? say("Live on BSC Testnet", "Aktif di BSC Testnet") : spvSummary === "down" ? say("No answer", "Nggak menjawab") : say("Loading…", "Memuat…"))),
          el("dl", { className: "facts small" },
            fact(say("Checkpoint height", "Tinggi titik awal"), s ? num(s.checkpointHeight) : num(proofDeployment.checkpoint)),
            fact(say("Canonical tip height", "Tinggi ujung kanonik"), s ? num(s.tipHeight) : "…"),
            fact(say("Live Zcash Testnet tip", "Ujung Zcash Testnet saat ini"), networkTip ? num(networkTip) : "…"),
            fact(say("Verified Equihash headers", "Header Equihash terverifikasi"), s ? `${num(s.verifiedHeaders)} (EIP-152 BLAKE2F)` : "…", s ? "good" : ""),
            fact(say("Payment block depth", "Kedalaman blok bayar"), s ? `${s.paymentBlock.confirmations} / ${s.requiredConfirmations} ${say("confirmations", "konfirmasi")}` : "…", s && s.paymentBlock.confirmations >= s.requiredConfirmations ? "good" : ""),
            fact(say("Difficulty window", "Jendela kesulitan"), s ? `${s.window} ${say("blocks", "blok")} · ${s.spacing}s` : "…")),
          el("div", { className: "actions" }, refreshTipBtn),
          el("p", { className: "go" },
            out(proofSourceLink("ZcashHeaderChain")!, "ZcashHeaderChain (Sourcify)"),
            out(`${SCAN}/address/${proofDeployment.contracts.ZcashHeaderChain.address}`, "BscScan"),
            out(proofSourceLink("ZecProofDesk")!, "ZecProofDesk (Sourcify)"))),

        el("div", { className: "glass spv-card" },
          el("h3", {}, say("Inspect on-chain Zcash header", "Periksa header Zcash di kontrak")),
          el("div", { className: "spv-pills" }, ...quickHeights.map((q) =>
            el("button", {
              type: "button",
              className: `pill glass spv-pill${h?.height === q.h ? " on" : ""}`,
              onclick: () => void inspectHeight(q.h),
            }, q.label))),
          hForm,
          ...(inspectedHeader === "busy" ? [el("p", { className: "note", role: "status" }, say("Reading canonical header from BSC Testnet…", "Membaca header kanonik dari BSC Testnet…"))]
            : inspectedHeader === "down" ? [el("p", { className: "status bad", role: "status" }, say("Public RPC did not answer. Try again.", "RPC publik nggak menjawab. Coba lagi."))]
              : h && !h.known ? [el("p", { className: "note", role: "status" }, say(`Height ${num(h.height)} is not stored in ZcashHeaderChain.`, `Tinggi ${num(h.height)} belum tersimpan di ZcashHeaderChain.`))]
                : h ? [el("dl", { className: "facts small" },
                  fact(say("Height", "Tinggi"), num(h.height)),
                  fact(say("Block hash", "Hash blok"), el("code", { title: h.explorerHash }, short(`0x${h.explorerHash}`))),
                  fact(say("Timestamp", "Waktu blok"), fmtUtc(h.time)),
                  fact(say("Compact bits", "nBits"), `0x${h.bits.toString(16)}`),
                  fact(say("On-chain confirmations", "Konfirmasi di kontrak"), `${num(h.confirmations)}`, h.confirmations >= 6 ? "good" : ""))]
                  : []))),

      el("div", { className: "glass spv-card spv-verify-card" },
        el("div", { className: "row between" },
          el("div", {},
            el("span", { className: "badge good" }, say("Primary Trustless Verifier", "Pemeriksa Utama Tanpa Server")),
            el("h3", {}, say("Live ZecProofDesk SPV verification", "Verifikasi SPV ZecProofDesk langsung")),
            el("p", { className: "note" }, say(
              "Decodes the real buyWithZecProof transaction from BSC Testnet, runs ZcashHeaderChain.checkProofOfWork (Equihash(200,9) via EIP-152 BLAKE2F) and ZecProofDesk.checkPayment (fromShieldedPool(NO_INPUTS)) live inside the EVM, and lets you inspect every proof field.",
              "Membaca calldata transaksi buyWithZecProof asli dari BSC Testnet, menjalankan ZcashHeaderChain.checkProofOfWork (Equihash(200,9) lewat EIP-152 BLAKE2F) dan ZecProofDesk.checkPayment (fromShieldedPool(NO_INPUTS)) langsung di EVM, lalu menampilkan rincian tiap buktinya."
            ))),
          verifyBtn),
        ...(liveProof === "down" ? [el("p", { className: "status bad", role: "status" }, say("Could not reach BSC Testnet RPC. Try again.", "Gagal menghubungi RPC BSC Testnet. Coba lagi."))]
          : v ? [renderBreakdown(v, { summary: s, networkTip, onRedraw: drawSpv })] : [])),

      el("div", { className: "compare-wrap" },
        el("h3", {}, say("Architecture & Trust Boundaries: ZecProofDesk vs ZecDesk", "Arsitektur & Batas Kepercayaan: ZecProofDesk vs ZecDesk")),
        el("table", {},
          el("tr", {},
            el("th", {}, say("Dimension", "Aspek")),
            el("th", {}, say("ZecProofDesk (Trustless SPV)", "ZecProofDesk (SPV Tanpa Server)")),
            el("th", {}, say("ZecDesk (Live Demo Watcher)", "ZecDesk (Pengawas Demo Aktif)"))),
          el("tr", {},
            el("td", {}, say("Payment check", "Pemeriksaan bayar")),
            el("td", {}, say("Solidity verifies Equihash(200,9) headers via BLAKE2F + Merkle proof + fromShieldedPool(NO_INPUTS)", "Solidity memeriksa header Equihash(200,9) lewat BLAKE2F + bukti Merkle + fromShieldedPool(NO_INPUTS)")),
            el("td", {}, say("Server watches Zcash lightwalletd and signs paymentDigest attestation", "Server memantau lightwalletd Zcash dan menandatangani paymentDigest"))),
          el("tr", {},
            el("td", {}, say("Confirmations", "Konfirmasi")),
            el("td", {}, say("6 Zcash blocks on ZcashHeaderChain", "6 blok Zcash di ZcashHeaderChain")),
            el("td", {}, say("3 Zcash blocks", "3 blok Zcash"))),
          el("tr", {},
            el("td", {}, say("Server trust", "Kepercayaan server")),
            el("td", {}, say("Zero server signature: anyone can relay headers (web/api/spv-sync) and proofs", "Tanpa tanda tangan server: siapa pun boleh mengirim header (web/api/spv-sync) dan bukti")),
            el("td", {}, say("Trusted to attest ZEC payment (cannot touch locked reserves or settled payouts)", "Dipercaya melapor bayar ZEC (tidak bisa sentuh cadangan terkunci atau pencairan)"))),
          el("tr", {},
            el("td", {}, say("Status on BSC Testnet", "Status di BSC Testnet")),
            el("td", {}, say("Deployed, Sourcify exact_match, real shielded round verified", "Terpasang, Sourcify exact_match, putaran privat asli terbukti")),
            el("td", {}, say("Active on /app (NoirWallet + ZIP-321 QR + walletless demo)", "Aktif di /app (NoirWallet + QR ZIP-321 + demo tanpa dompet)"))))));
  };

  const box = el("input", { id: "zec-tx", type: "text", autocomplete: "off", spellcheck: false, placeholder: "0x…" });
  const send = el("button", { type: "submit", className: "pill glass" });
  const answer = el("div", { className: "answer", role: "status" });
  let latest: Finding | "busy" | "down" | null = null;
  const drawAnswer = () => {
    send.disabled = latest === "busy";
    answer.replaceChildren(
      ...(latest === null ? [] : latest === "busy" ? [el("p", {}, say("Reading both chains…", "Membaca dua jaringan…"))]
        : latest === "down" ? [el("p", {}, say("One of the networks did not answer. Try again.", "Salah satu jaringan nggak menjawab. Coba lagi."))]
        : [el("p", { className: latest.ok ? "good" : "" }, words(latest)), ...links(latest)]));
  };
  const form = el("form", { className: "ask" }, box, send);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!box.value.trim()) return box.focus();
    latest = "busy";
    drawAnswer();
    latest = await checkZec(box.value.trim()).catch((error) => (console.warn(error), "down" as const));
    drawAnswer();
  };

  const page = el("div", { className: "wrap" });
  $("proof").replaceChildren(page);
  render(() => {
    draw();
    drawSpv();
    drawAnswer();
    send.textContent = say("Check it", "Periksa");
    box.setAttribute("aria-label", say("BSC Testnet transaction number", "Nomor transaksi BSC Testnet"));
    page.replaceChildren(
      el("div", { className: "head" },
        el("div", {},
          el("span", { className: "badge good" }, say("No-Wallet Trustless Verifier", "Pemeriksa Tanpa Dompet & Tanpa Server")),
          el("h1", { className: "page" }, say("Don’t take our word.", "Jangan percaya kami.")),
          sum),
        el("div", { className: "actions" },
          again,
          el("a", { className: "pill glass", href: "/app" }, say("Open /app Judge Tour", "Buka Tur Juri /app")))),
      ...(proofDeployment ? [el("section", { className: "zec-check spv-primary-section" },
        el("h2", {}, say("ZecProofDesk Trustless SPV Verifier", "Pemeriksa SPV Tanpa Server ZecProofDesk")),
        el("p", { className: "lead" }, say(
          "Inspect live ZcashHeaderChain block headers, Equihash(200,9) + EIP-152 BLAKE2F verification steps, and ZcashTx.fromShieldedPool(NO_INPUTS) calldata directly against BSC Testnet RPC, with zero wallet and zero server.",
          "Periksa header blok ZcashHeaderChain langsung, langkah verifikasi Equihash(200,9) + EIP-152 BLAKE2F, dan calldata ZcashTx.fromShieldedPool(NO_INPUTS) langsung ke RPC BSC Testnet, tanpa dompet dan tanpa server."
        )),
        spvBox)] : []),
      el("section", { className: "zec-check" },
        el("h2", {}, say("12 Automated On-Chain Checks", "12 Pemeriksaan Otomatis On-Chain")),
        list),
      el("section", { className: "zec-check" },
        el("h2", {}, say("Follow a ZEC payment.", "Lacak pembayaran ZEC.")),
        el("p", { className: "lead" }, say(
          "Each order gets its own Zcash address from the contract. Paste the BSC transaction that made the tickets (from ZecDesk or ZecProofDesk), and your browser compares both chains.",
          "Tiap pesanan dapat alamat Zcash sendiri dari kontrak. Tempel transaksi BSC yang membuat tiketnya (dari ZecDesk atau ZecProofDesk), lalu browser lu mencocokkan dua jaringan.")),
        form, answer,
        ...(zecChecks.length ? [] : [el("p", { className: "note" }, say(
          "We have no test ZEC payment on record yet. This page will list it once one has gone all the way to a payout.",
          "Kami belum punya catatan pembayaran ZEC mainan. Nanti muncul di sini begitu ada yang jalan sampai cair."))])),
      el("section", { className: "zec-check" },
        el("h2", {}, say("Run it without this site.", "Jalankan tanpa situs ini.")),
        el("p", { className: "lead" }, say("The same checks, from the public code on your own computer.", "Pemeriksaan yang sama, dari kode terbuka di komputer lu sendiri.")),
        el("pre", { tabIndex: 0 }, `git clone ${REPO}\ncd payung-zec/web && npm install\nnpm run check`),
        out(REPO, say("Open the code", "Buka kodenya"))),
      el("section", { className: "zec-check" },
        el("h2", {}, say("What this doesn’t show.", "Yang belum terbukti di sini.")),
        el("ul", { className: "gaps" },
          el("li", {}, say("Privacy in a crowd. We ran both rounds ourselves, and the ZEC round had a single ticket. They show that the contract works, not that strangers were hidden.", "Privasi di tengah orang banyak. Dua putaran ini kami jalankan sendiri, dan putaran ZEC cuma berisi satu tiket. Itu menunjukkan kontraknya jalan, bukan bahwa orang lain sudah tersembunyi.")),
          el("li", {}, say("Real money. The dollars, the ZEC and the price are pretend.", "Uang asli. Dolar, ZEC, dan harganya mainan.")),
          el("li", {}, say("Continuous header relayer on the live site. Today /app uses ZecDesk (3-block watcher) for low-latency demo UX while ZecProofDesk (verified above) proves shielded payments on-chain without a server; web/api/spv-sync.ts exposes a permissionless header sync helper for ZcashHeaderChain.", "Relayer header berkelanjutan di situs aktif. Saat ini /app memakai ZecDesk (pengawas 3 blok) untuk UX demo cepat sementara ZecProofDesk (diverifikasi di atas) membuktikan pembayaran privat di kontrak tanpa server; web/api/spv-sync.ts menyediakan helper sinkron header tanpa izin untuk ZcashHeaderChain.")))));
  });
  void run();
  void loadSpvSummary();
}
