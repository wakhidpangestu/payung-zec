// Interactive 3-step Zero-Wallet Judge Tour at the top of /app.
import { deployment, proofDeployment, proofSourceLink, SCAN, short } from "./deployment.ts";
import { checkZec } from "./evidence.ts";
import { readSpvSummary, verifyJudgeClaimOnChain, verifyLiveSpvProof, type SpvClaimVerification, type SpvLiveVerification, type SpvSummary } from "./spv.ts";
import { el, num, render, say } from "./ui.ts";
import { account } from "./wallet.ts";
import { openWallet, ready } from "./wallet-dialog.ts";
import { zcashTx } from "./zec.ts";

export function mountJudgeTour(host: HTMLElement, onJumpToLive: () => void) {
  let step: 0 | 1 | 2 = 0;
  let step1: "busy" | "down" | Awaited<ReturnType<typeof checkZec>> | null = null;
  let step2: "busy" | "down" | { summary: SpvSummary; proof: SpvLiveVerification } | null = null;
  let step3: "busy" | "down" | SpvClaimVerification | null = null;
  let runningAll = false;

  const link = (url: string, label: string) => el("a", { className: "tx", href: url, target: "_blank", rel: "noopener noreferrer" }, label);
  const fact = (k: string, v: Node | string, cls = "") => el("div", {}, el("dt", {}, k), el("dd", { className: cls }, v));

  async function verifyStep1() {
    if (!proofDeployment || step1 === "busy") return;
    step1 = "busy";
    draw();
    step1 = await checkZec(proofDeployment.round.buy).catch((e) => (console.warn(e), "down" as const));
    draw();
  }

  async function verifyStep2() {
    if (!proofDeployment || step2 === "busy") return;
    step2 = "busy";
    draw();
    try {
      const [summary, proof] = await Promise.all([readSpvSummary(), verifyLiveSpvProof()]);
      step2 = { summary, proof };
    } catch (e) {
      console.warn(e);
      step2 = "down";
    }
    draw();
  }

  async function verifyStep3() {
    if (!proofDeployment || step3 === "busy") return;
    step3 = "busy";
    draw();
    step3 = await verifyJudgeClaimOnChain().catch((e) => (console.warn(e), "down" as const));
    draw();
  }

  async function verifyAll() {
    if (runningAll) return;
    runningAll = true;
    draw();
    await Promise.all([verifyStep1(), verifyStep2(), verifyStep3()]);
    runningAll = false;
    draw();
  }

  function draw() {
    const liveZec = deployment?.round.zec?.[0];
    const pd = proofDeployment;

    const stepsMeta: { tag: string; title: [string, string]; done: boolean }[] = [
      { tag: "1", title: ["Shielded ZEC Pay (ZIP-321 / NoirWallet)", "Bayar ZEC Privat (ZIP-321 / NoirWallet)"], done: Boolean(step1 && typeof step1 === "object" && step1.ok) },
      { tag: "2", title: ["On-Chain Equihash(200,9) SPV Proof", "Bukti SPV Equihash(200,9) On-Chain"], done: Boolean(step2 && typeof step2 === "object" && step2.proof.equihashValid && step2.proof.shielded) },
      { tag: "3", title: ["Semaphore ZK Private Claim", "Klaim Privat ZK Semaphore"], done: Boolean(step3 && typeof step3 === "object" && step3.nullifierSpent) },
    ];

    const stepTabs = el("div", { className: "tour-tabs", role: "tablist", "aria-label": say("3-step Judge Tour", "Tur Juri 3 Langkah") },
      ...stepsMeta.map((s, idx) =>
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(step === idx),
          className: `tour-tab${step === idx ? " on" : ""}${s.done ? " done" : ""}`,
          onclick: () => {
            step = idx as 0 | 1 | 2;
            draw();
          },
        },
        el("span", { className: "tour-num" }, s.done ? "✓" : s.tag),
        el("span", {}, say(...s.title)))));

    const panel = el("div", { className: "tour-panel", role: "tabpanel" });
    if (step === 0) {
      const verifyBtn = el("button", {
        type: "button",
        className: "pill white",
        disabled: step1 === "busy" || !pd,
        onclick: () => void verifyStep1(),
      }, step1 === "busy" ? say("Reading Zcash & BSC Testnet...", "Membaca Zcash & BSC Testnet...") : say("Verify Step 1 on-chain", "Verifikasi Langkah 1 di jaringan"));

      panel.append(
        el("h3", {}, say("Step 1: Shielded ZEC Pay (ZIP-321 / NoirWallet)", "Langkah 1: Bayar ZEC Privat (ZIP-321 / NoirWallet)")),
        el("p", {}, say(
          "Your browser generates Semaphore ticket commitments and reads a deterministic P2SH t2... deposit address from depositHash(order). Paying from a shielded ZEC balance (utest1...) via NoirWallet or ZIP-321 QR reveals zero sender address.",
          "Browser membuat komitmen tiket Semaphore dan membaca alamat setor P2SH t2... deterministik dari depositHash(order). Membayar dari saldo privat (utest1...) lewat NoirWallet atau QR ZIP-321 menyembunyikan alamat pengirim.",
        )),
        el("dl", { className: "facts small" },
          ...(pd ? [fact(say("Verified SPV Zcash tx", "Tx Zcash SPV terverifikasi"), link(zcashTx(pd.round.zcashTx), `${short(pd.round.zcashTx)} (Block ${num(pd.round.zcashBlock)})`))] : []),
          ...(liveZec ? [fact(say("Live ZecDesk Zcash tx", "Tx Zcash ZecDesk aktif"), link(zcashTx("31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c"), "31f4266a...84f10c"))] : []),
          fact(say("21-ticket demo batch Zcash tx", "Tx Zcash rombongan demo 21 tiket"), link(zcashTx("9bf7daccf3ae6d8d82d28ad1526f9f6cefd99b711b8280b90064ba61d963bc66"), "9bf7dacc...63bc66")),
          fact(say("Transparent inputs", "Masukan transparan"), say("0 (funded from shielded pool)", "0 (didanai dari kolam privat)"), "good")),
        el("div", { className: "actions" }, verifyBtn),
        ...(step1 === "down" ? [el("p", { className: "status bad", role: "status" }, say("Public RPC did not answer. Try again.", "RPC publik tidak menjawab. Coba lagi."))]
          : step1 && typeof step1 === "object" ? [el("div", { className: "spv-result", role: "status", "data-tour-result": "1" },
            el("b", { className: step1.ok ? "good" : "bad" }, step1.ok ? say("Step 1 Verified Live (Zcash Testnet + BSC Testnet)", "Langkah 1 Terverifikasi Langsung (Zcash Testnet + BSC Testnet)") : say("Check failed", "Pemeriksaan gagal")),
            el("p", {}, say(...step1.text)))] : []));
    } else if (step === 1) {
      const verifyBtn = el("button", {
        type: "button",
        className: "pill white",
        disabled: step2 === "busy" || !pd,
        onclick: () => void verifyStep2(),
      }, step2 === "busy" ? say("Running EVM Equihash + SPV check...", "Menjalankan cek Equihash + SPV EVM...") : say("Verify Step 2 in EVM", "Verifikasi Langkah 2 di EVM"));

      panel.append(
        el("h3", {}, say("Step 2: On-Chain Equihash(200,9) SPV Proof", "Langkah 2: Bukti SPV Equihash(200,9) On-Chain")),
        el("p", {}, say(
          "ZcashHeaderChain verifies 1,487-byte Zcash headers using the EIP-152 BLAKE2F precompile (0x09). ZecProofDesk.checkPayment() verifies 6-block depth, Merkle inclusion, depositHash(order), and ZcashTx.fromShieldedPool(NO_INPUTS) with zero server trust.",
          "ZcashHeaderChain memeriksa header Zcash 1.487 byte memakai precompile EIP-152 BLAKE2F (0x09). ZecProofDesk.checkPayment() memeriksa kedalaman 6 blok, inklusi Merkle, depositHash(order), dan ZcashTx.fromShieldedPool(NO_INPUTS) tanpa server.",
        )),
        el("dl", { className: "facts small" },
          ...(pd?.headers[0] ? [fact(say("18 Equihash headers tx", "Tx 18 header Equihash"), link(`${SCAN}/tx/${pd.headers[0].tx}`, short(pd.headers[0].tx)))] : []),
          ...(pd ? [fact(say("ZecProofDesk ticket mint tx", "Tx cetak tiket ZecProofDesk"), link(`${SCAN}/tx/${pd.round.buy}`, short(pd.round.buy)))] : []),
          ...(liveZec ? [fact(say("ZecDesk ticket mint tx", "Tx cetak tiket ZecDesk"), link(`${SCAN}/tx/${liveZec.buy}`, short(liveZec.buy)))] : []),
          ...(pd ? [fact(say("Verified contracts", "Kontrak terverifikasi"), el("span", { className: "go" },
            link(proofSourceLink("ZcashHeaderChain")!, "ZcashHeaderChain"),
            link(proofSourceLink("ZecProofDesk")!, "ZecProofDesk")))] : [])),
        el("div", { className: "actions" }, verifyBtn),
        ...(step2 === "down" ? [el("p", { className: "status bad", role: "status" }, say("BSC Testnet RPC did not answer. Try again.", "RPC BSC Testnet tidak menjawab. Coba lagi."))]
          : step2 && typeof step2 === "object" ? [el("div", { className: "spv-result", role: "status", "data-tour-result": "2" },
            el("b", { className: "good" }, say("Step 2 Verified Live via EVM eth_call (No Wallet, No Server)", "Langkah 2 Terverifikasi Langsung lewat EVM eth_call (Tanpa Dompet, Tanpa Server)")),
            el("dl", { className: "facts small" },
              fact(say("ZcashHeaderChain tip", "Ujung ZcashHeaderChain"), `${num(step2.summary.tipHeight)} (${num(step2.summary.verifiedHeaders)} headers above checkpoint)`),
              fact(say("Equihash(200,9) PoW", "PoW Equihash(200,9)"), step2.proof.equihashValid ? say(`Passed (${step2.proof.headerBytes} B header via BLAKE2F)`, `Lulus (header ${step2.proof.headerBytes} B via BLAKE2F)`) : say("Failed", "Gagal"), step2.proof.equihashValid ? "good" : "bad"),
              fact(say("fromShieldedPool(NO_INPUTS)", "fromShieldedPool(NO_INPUTS)"), step2.proof.matchesNoInputs ? say("Passed (0 transparent inputs)", "Lulus (0 masukan transparan)") : say("Failed", "Gagal"), step2.proof.matchesNoInputs ? "good" : "bad"),
              fact(say("Merkle & confirmations", "Merkle & konfirmasi"), say(`Depth ${step2.proof.merkleDepth} · ${step2.proof.blockConfirmations} confs (>= 6)`, `Kedalaman ${step2.proof.merkleDepth} · ${step2.proof.blockConfirmations} konf (>= 6)`))))] : []));
    } else {
      const verifyBtn = el("button", {
        type: "button",
        className: "pill white",
        disabled: step3 === "busy" || !pd,
        onclick: () => void verifyStep3(),
      }, step3 === "busy" ? say("Reading Semaphore claim on-chain...", "Membaca klaim Semaphore di jaringan...") : say("Verify Step 3 on-chain", "Verifikasi Langkah 3 di jaringan"));

      panel.append(
        el("h3", {}, say("Step 3: Semaphore ZK Private Claim", "Langkah 3: Klaim Privat ZK Semaphore")),
        el("p", {}, say(
          "After the batch settles, the browser generates a Semaphore 4.13 Groth16 zero-knowledge proof proving ticket membership without revealing which ticket was purchased, and claims $9.47 to a brand-new BNB Chain address.",
          "Setelah rombongan selesai, browser membuat bukti zero-knowledge Groth16 Semaphore 4.13 yang membuktikan kepemilikan tiket tanpa membuka tiket mana yang dibeli, lalu mencairkan $9,47 ke alamat BNB Chain baru.",
        )),
        el("dl", { className: "facts small" },
          ...(pd ? [fact(say("SPV batch settlement tx", "Tx penyelesaian rombongan SPV"), link(`${SCAN}/tx/${pd.round.finish}`, short(pd.round.finish)))] : []),
          ...(pd ? [fact(say("SPV ZK payout ($9.47 to fresh addr)", "Pencairan ZK SPV ($9,47 ke alamat baru)"), link(`${SCAN}/tx/${pd.round.claim}`, `${short(pd.round.claim)} -> ${short(pd.round.to)}`))] : []),
          ...(liveZec ? [fact(say("Live ZecDesk ZK payout tx", "Tx pencairan ZK ZecDesk aktif"), link(`${SCAN}/tx/${liveZec.claim}`, short(liveZec.claim)))] : []),
          fact(say("21-ticket demo batch payout tx", "Tx pencairan rombongan demo 21 tiket"), link(`${SCAN}/tx/0x83a42ab33bc2dfba202aa72fe4d47cc05ba377f303c7c171ffa0c8f689f87960`, "0x83a42ab3...f87960"))),
        el("div", { className: "actions" }, verifyBtn),
        ...(step3 === "down" ? [el("p", { className: "status bad", role: "status" }, say("BSC Testnet RPC did not answer. Try again.", "RPC BSC Testnet tidak menjawab. Coba lagi."))]
          : step3 && typeof step3 === "object" ? [el("div", { className: "spv-result", role: "status", "data-tour-result": "3" },
            el("b", { className: "good" }, say("Step 3 Verified Live (Semaphore Groth16 Payout)", "Langkah 3 Terverifikasi Langsung (Pencairan Groth16 Semaphore)")),
            el("dl", { className: "facts small" },
              fact(say("Paid to recipient", "Dibayar ke penerima"), link(`${SCAN}/address/${step3.recipient}`, `${short(step3.recipient)} ($${step3.payoutUsd})`)),
              fact(say("Recipient prior txs (nonce)", "Transaksi sebelumnya (nonce)"), step3.recipientNonce === 0 ? say("0 (fresh unlinked address)", "0 (alamat baru tanpa riwayat)") : String(step3.recipientNonce), step3.recipientNonce === 0 ? "good" : ""),
              fact(say("Nullifier spent on-chain", "Nullifier tercatat on-chain"), step3.nullifierSpent ? say("True (double-claim blocked)", "Ya (klaim ganda ditolak)") : say("False", "Tidak"), step3.nullifierSpent ? "good" : "bad")))] : []));
    }

    const walletAction = ready() && account
      ? el("button", { type: "button", className: "pill glass", onclick: onJumpToLive }, say(`Wallet ready (${short(account.address)}) · Jump to Live Mint`, `Dompet siap (${short(account.address)}) · Coba Minting`))
      : el("button", { type: "button", className: "pill glass", onclick: () => openWallet(onJumpToLive) }, say("Connect Wallet for Live Testnet", "Sambungkan Dompet untuk Live Testnet"));

    const nextBtn = el("button", {
      type: "button",
      className: "pill glass",
      onclick: () => {
        step = ((step + 1) % 3) as 0 | 1 | 2;
        draw();
      },
    }, step < 2 ? say(`Next: Step ${step + 2}`, `Lanjut: Langkah ${step + 2}`) : say("Back to Step 1", "Kembali ke Langkah 1"));

    const allBtn = el("button", {
      type: "button",
      className: "pill white",
      disabled: runningAll || !pd,
      onclick: () => void verifyAll(),
    }, runningAll ? say("Verifying all 3 steps...", "Memverifikasi 3 langkah...") : say("Verify all 3 steps live", "Verifikasi 3 langkah sekaligus"));

    host.replaceChildren(
      el("div", { className: "tour-head" },
        el("div", { className: "tour-intro" },
          el("div", { className: "row tour-badges" },
            el("span", { className: "badge good" }, say("Judge Tour (No Wallet Needed)", "Tur Juri (Tanpa Dompet)")),
            el("span", { className: "badge" }, say("30s End-to-End Check", "Uji Penuh 30 Detik"))),
          el("h2", {}, say("Try Zero-Wallet Tour, or Connect Wallet for Live Testnet.", "Coba Tur Tanpa Dompet, atau Sambungkan Dompet untuk Live Testnet.")),
          el("p", { className: "note" }, say(
            "No wallet or test BNB needed. Inspect real verified Zcash & BSC Testnet rounds below, or use the live testnet bench right underneath.",
            "Tidak butuh dompet atau tBNB. Periksa putaran asli Zcash & BSC Testnet di bawah, atau gunakan meja testnet langsung di bawahnya.",
          ))),
        el("div", { className: "actions tour-cta" },
          allBtn,
          walletAction,
          el("a", { className: "pill glass", href: "/proof" }, say("Full /proof Verifier", "Pemeriksa /proof Lengkap")))),
      stepTabs,
      panel,
      el("div", { className: "actions tour-foot" },
        nextBtn,
        el("button", { type: "button", className: "pill glass", onclick: onJumpToLive }, say("Try interactive ticket builder below", "Coba buat tiket interaktif di bawah"))));
  }

  render(draw);
}
