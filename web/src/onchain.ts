// Alamat kontrak, tanda verifikasi, dan angka yang dibaca langsung dari jaringan.
import { deployment, proofDeployment, proofSourceLink, short, sourceLink, type ContractName, type ProofContractName } from "./deployment.ts";
import { $, el, num, render, say, usd } from "./ui.ts";
import type { Board } from "./chain.ts";

const ROLES: [ContractName, string, string][] = [
  ["PayungPool", "Tickets, reserve and payouts", "Tiket, cadangan, dan ganti rugi"],
  deployment?.contracts.ZecDesk
    ? ["ZecDesk", "Turns a test ZEC payment into tickets", "Mengubah pembayaran ZEC mainan jadi tiket"]
    : ["TestnetDesk", "Lets anyone run a round on testnet", "Bikin siapa pun bisa coba satu putaran di testnet"],
  ["Semaphore", "Groups of public ticket codes", "Kumpulan kode publik tiket"],
  ["SemaphoreVerifier", "Checks the proofs", "Pemeriksa bukti"],
  ["TestUSDT", "Test dollars, no value", "Dolar mainan, nggak ada nilainya"],
  ["TestnetPriceSource", "Pretend price, testnet only", "Harga mainan, khusus testnet"],
];

const SPV_ROLES: [ProofContractName, string, string][] = [
  ["ZcashHeaderChain", "On-chain Equihash(200,9) Zcash SPV light client", "Light client SPV Equihash(200,9) Zcash di kontrak"],
  ["ZecProofDesk", "Trustless SPV desk verifying shielded payments on-chain", "Meja SPV tanpa server yang memeriksa pembayaran privat"],
];

export function startOnchain() {
  let board: Board | null = null;
  let down = false;
  const cell = (k: string, v: string) => el("div", {}, el("dt", {}, k), el("dd", {}, v));

  const numbers = () => {
    if (deployment)
      $("numbers").replaceChildren(
        cell(say("Batches opened", "Rombongan dibuka"), board ? num(board.total) : down ? "–" : "…"),
        cell(say("Held by the contract", "Dipegang kontrak"), board ? usd(board.held, 0) : down ? "–" : "…"),
        cell(say("Latest block", "Blok terakhir"), board ? num(board.block) : down ? "–" : "…"));
  };
  const show = () => {
    const d = deployment;
    $("chain-lead").textContent = d && down
      ? say("BSC Testnet did not answer just now. The addresses below still open.", "BSC Testnet lagi nggak menjawab. Alamat di bawah tetap bisa dibuka.")
      : d
      ? say("These numbers come straight from BSC Testnet, not from our server.", "Angka ini langsung dari BSC Testnet, bukan dari server kami.")
      : say("The contracts are ready for BSC Testnet. Their addresses appear here once they are installed.", "Kontraknya siap buat BSC Testnet. Alamatnya muncul di sini begitu dipasang.");
    $("numbers").hidden = !d;
    numbers();
    $("contracts").replaceChildren(
      ...SPV_ROLES.flatMap(([name, en, id]) => {
        const at = proofDeployment?.contracts[name];
        if (!at) return [];
        const verified = proofDeployment?.verified[name] === "exact_match";
        const inner = [
          el("b", {}, name), el("span", {}, say(en, id)),
          el("code", {}, short(at.address)),
          el("small", { className: verified ? "good" : "" }, verified ? say("Source verified on Sourcify", "Kode terverifikasi di Sourcify") : ""),
        ];
        return [el("li", {}, el("a", { href: proofSourceLink(name)!, target: "_blank", rel: "noopener noreferrer" }, ...inner))];
      }),
      ...ROLES.map(([name, en, id]) => {
        const at = d?.contracts[name];
        const v = d?.verified[name];
        const checked = [v?.sourcify && "Sourcify", v?.bscscan === "cocok" && "BscScan"].filter(Boolean).join(", ");
        const inner = [
          el("b", {}, name), el("span", {}, say(en, id)),
          el("code", {}, at ? short(at.address) : say("Not installed yet", "Belum dipasang")),
          el("small", { className: checked ? "good" : "" }, checked ? say(`Source verified on ${checked}`, `Kode terverifikasi di ${checked}`) : ""),
        ];
        return el("li", {}, at ? el("a", { href: sourceLink(name)!, target: "_blank", rel: "noopener noreferrer" }, ...inner) : el("div", {}, ...inner));
      }),
    );
  };
  render(show);

  if (!deployment) return;
  // Dibaca ulang selama bagian ini kelihatan.
  let timer = 0;
  let near = false;
  const read = async () => {
    clearTimeout(timer);
    if (!document.hidden)
      try {
        board = await (await import("./chain.ts")).getBoard(1);
        if (down) (down = false), show();
        else numbers();
      } catch (error) {
        console.warn(error);
        if (!board) (down = true), show();
      }
    if (near) timer = window.setTimeout(read, 12_000);
  };
  new IntersectionObserver(([e]) => {
    if (near === e!.isIntersecting) return;
    near = e!.isIntersecting;
    if (near) void read();
    else clearTimeout(timer);
  }, { rootMargin: "300px" }).observe($("onchain"));
}
