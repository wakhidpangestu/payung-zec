// Shared interactive SPV breakdown UI for /proof and /app (Equihash(200,9) + EIP-152 BLAKE2F and fromShieldedPool(NO_INPUTS)).
import { proofDeployment, SCAN, short } from "./deployment.ts";
import { NO_INPUTS, type SpvLiveVerification, type SpvSummary } from "./spv.ts";
import { el, num, say } from "./ui.ts";
import { zcashTx } from "./zec.ts";

const fmtUtc = (sec: number) => (sec ? new Date(sec * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "-");
const out = (url: string, name: string) => el("a", { className: "tx", href: url, target: "_blank", rel: "noopener noreferrer" }, name);

export function createSpvBreakdownView() {
  let tab: 0 | 1 | 2 = 0;

  return function renderBreakdown(
    v: SpvLiveVerification,
    opts: { summary?: SpvSummary | null; networkTip?: number | null; onRedraw: () => void },
  ): HTMLElement {
    const fact = (k: string, val: Node | string, cls = "") => el("div", {}, el("dt", {}, k), el("dd", { className: cls }, val));
    const tabs: [string, string][] = [
      ["Equihash(200,9) + BLAKE2F", "Equihash(200,9) + BLAKE2F"],
      ["fromShieldedPool(NO_INPUTS)", "fromShieldedPool(NO_INPUTS)"],
      ["Header Sync & Relayer API", "Sinkron Header & API"],
    ];

    const tabBar = el("div", { className: "spv-pills", role: "tablist", "aria-label": say("SPV breakdown views", "Tampilan rincian SPV") },
      ...tabs.map(([en, id], idx) =>
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(tab === idx),
          className: `pill glass spv-pill${tab === idx ? " on" : ""}`,
          onclick: () => {
            tab = idx as 0 | 1 | 2;
            opts.onRedraw();
          },
        }, say(en, id))));

    const body = el("div", { className: "spv-breakdown-body", "data-spv-tab": String(tab) });
    if (tab === 0) {
      body.append(
        el("ol", { className: "spv-steps" },
          el("li", {},
            el("b", {}, say("1. 1,487-byte Zcash header decoded", "1. Header Zcash 1.487 byte dibaca")),
            el("span", {}, say(
              `Version ${v.headerVersion}, nBits 0x${v.headerBits.toString(16)}, timestamp ${fmtUtc(v.headerTime)}.`,
              `Versi ${v.headerVersion}, nBits 0x${v.headerBits.toString(16)}, waktu ${fmtUtc(v.headerTime)}.`,
            ))),
          el("li", {},
            el("b", {}, say("2. Double-SHA256 difficulty target & chainWork", "2. Target kesulitan double-SHA256 & chainWork")),
            el("span", {}, say(
              "hashHeader(blockHeader) <= compactToTarget(nBits) and cumulative chainWork exceeds prior tip.",
              "hashHeader(blockHeader) <= compactToTarget(nBits) dan chainWork kumulatif melampaui ujung sebelumnya.",
            ))),
          el("li", {},
            el("b", {}, say("3. Equihash(200,9) via EIP-152 BLAKE2F (0x09)", "3. Equihash(200,9) lewat precompile EIP-152 BLAKE2F (0x09)")),
            el("span", {}, v.equihashValid
              ? say("Passed: 512 solution indices verified through Wagner collision tree and XOR-zero check in EVM.", "Lulus: 512 indeks solusi diverifikasi lewat pohon kolisi Wagner dan cek XOR-nol di EVM.")
              : say("Failed Equihash verification.", "Verifikasi Equihash gagal."))),
          el("li", {},
            el("b", {}, say("4. Canonical depth on ZcashHeaderChain", "4. Kedalaman kanonik di ZcashHeaderChain")),
            el("span", {}, say(
              `Block ${num(v.blockHeight)} has ${num(v.blockConfirmations)} confirmations (6 required by ZecProofDesk.CONFIRMATIONS).`,
              `Blok ${num(v.blockHeight)} punya ${num(v.blockConfirmations)} konfirmasi (syarat minimal ZecProofDesk.CONFIRMATIONS: 6).`,
            )))));
    } else if (tab === 1) {
      body.append(
        el("dl", { className: "facts small" },
          fact(say("Transaction format", "Format transaksi"), v.txVersionLabel),
          fact(say("prevoutsDigest", "prevoutsDigest"), el("code", { title: v.prevoutsDigest }, short(v.prevoutsDigest))),
          fact(say("NO_INPUTS constant", "Konstanta NO_INPUTS"), v.matchesNoInputs
            ? say("Exact match (0xA04B...3BA -> 0 transparent inputs)", "Cocok persis (0xA04B...3BA -> 0 masukan transparan)")
            : say("Mismatch (transparent inputs present)", "Tidak cocok (ada masukan transparan)"), v.matchesNoInputs ? "good" : "bad"),
          fact(say("Sapling / Orchard digests", "Digest Sapling / Orchard"), el("code", { title: `${v.saplingDigest} / ${v.orchardDigest}` }, `${short(v.saplingDigest)} · ${short(v.orchardDigest)}`)),
          fact(say("P2SH depositHash match", "Cocok depositHash P2SH"), el("code", { title: v.depositAddress }, `${v.depositAddress} (${v.zec} TAZ)`)),
          fact(say("Merkle root check", "Cek akar Merkle"), say(`index ${v.txIndex}, depth ${v.merkleDepth} -> ${short(v.headerMerkleRoot)}`, `indeks ${v.txIndex}, kedalaman ${v.merkleDepth} -> ${short(v.headerMerkleRoot)}`))));
    } else {
      const tip = opts.summary?.tipHeight ?? proofDeployment?.checkpoint ?? 4784089;
      const net = opts.networkTip;
      const behind = net ? Math.max(0, net - tip) : null;
      body.append(
        el("dl", { className: "facts small" },
          fact(say("ZcashHeaderChain tip", "Ujung ZcashHeaderChain"), num(tip)),
          fact(say("Live Zcash Testnet tip", "Ujung Zcash Testnet langsung"), net ? num(net) : say("Fetching from lightwalletd...", "Mengambil dari lightwalletd...")),
          fact(say("Blocks to sync", "Blok yang belum sinkron"), behind !== null ? num(behind) : "-"),
          fact(say("Relayer batch gas", "Gas relayer per header"), say("~413k gas/header (20-block batches)", "~413rb gas/header (batch 20 blok)"))),
        el("p", { className: "note" }, say(
          "Anyone can query GET /api/spv-sync for live sync telemetry or POST /api/spv-sync to build permissionless ZcashHeaderChain.submit(bytes) calldata.",
          "Siapa pun bisa memanggil GET /api/spv-sync untuk status sinkronisasi atau POST /api/spv-sync untuk menyusun calldata permissionless ZcashHeaderChain.submit(bytes).",
        )));
    }

    return el("div", { className: "spv-result", role: "status", "data-spv-verified": "true" },
      el("div", { className: "row between" },
        el("b", { className: "good" }, say(
          "Verified live inside BSC Testnet EVM (read-only eth_call, zero wallet, zero server)",
          "Terverifikasi langsung di EVM BSC Testnet (eth_call hanya baca, tanpa dompet, tanpa server)",
        )),
        el("span", { className: "badge good" }, say("fromShieldedPool = true", "fromShieldedPool = true"))),
      el("dl", { className: "facts small" },
        fact(say("Equihash(200,9) PoW", "PoW Equihash(200,9)"), v.equihashValid ? say(`Passed (${v.headerBytes}-byte header)`, `Lulus (header ${v.headerBytes} byte)`) : say("Failed", "Gagal"), v.equihashValid ? "good" : "bad"),
        fact(say("Shielded source", "Sumber privat"), v.shielded ? say("Sapling / Orchard shielded pool (0 transparent inputs)", "Kolam privat Sapling / Orchard (0 masukan publik)") : say("Transparent", "Transparan"), v.shielded ? "good" : ""),
        fact(say("Verified amount", "Jumlah terbukti"), `${v.zec} TAZ (${num(Number(v.zats))} zats)`),
        fact(say("Order deposit address", "Alamat setor pesanan"), el("code", { title: v.depositAddress }, v.depositAddress)),
        fact(say("Merkle inclusion", "Bukti Merkle"), say(`Block ${num(v.blockHeight)} · index ${v.txIndex} · path depth ${v.merkleDepth} · ${v.blockConfirmations} confs`, `Blok ${num(v.blockHeight)} · indeks ${v.txIndex} · kedalaman ${v.merkleDepth} · ${v.blockConfirmations} konf`))),
      tabBar,
      body,
      el("p", { className: "go" },
        out(`${SCAN}/tx/${v.buyTx}`, say("buyWithZecProof tx", "Tx buyWithZecProof")),
        out(zcashTx(v.zcashTx), say("Shielded Zcash tx", "Tx privat Zcash")),
        ...(proofDeployment ? [out(`${SCAN}/tx/${proofDeployment.round.claim}`, say("ZK payout tx", "Tx pencairan ZK"))] : [])));
  };
}

export { NO_INPUTS };
