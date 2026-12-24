// Alamat kontrak, tanda verifikasi, dan angka yang dibaca langsung dari jaringan.
import { deployment, short, sourceLink, type ContractName } from "./deployment.ts";
import { $, el, num, render, say, usd } from "./ui.ts";
import type { Board } from "./chain.ts";

const ROLES: [ContractName, string, string][] = [
  ["PayungPool", "Tickets, reserve and payouts", "Tiket, cadangan, dan ganti rugi"],
  ["TestnetDesk", "Lets anyone run a round on testnet", "Bikin siapa pun bisa coba satu putaran di testnet"],
  ["Semaphore", "Groups of public ticket codes", "Kumpulan kode publik tiket"],
  ["SemaphoreVerifier", "Checks the proofs", "Pemeriksa bukti"],
  ["TestUSDT", "Test dollars, no value", "Dolar mainan, nggak ada nilainya"],
  ["TestnetPriceSource", "Pretend price, testnet only", "Harga mainan, khusus testnet"],
];

export function startOnchain() {
  let board: Board | null = null;
  let down = false;
  const cell = (k: string, v: string) => el("div", {}, el("dt", {}, k), el("dd", {}, v));

  const show = () => {
    const d = deployment;
    $("chain-lead").textContent = d && down
      ? say("BSC Testnet did not answer just now. The addresses below still open.", "BSC Testnet lagi nggak menjawab. Alamat di bawah tetap bisa dibuka.")
      : d
      ? say("These numbers come straight from BSC Testnet, not from our server. We don’t have one.", "Angka ini langsung dari BSC Testnet, bukan dari server kami. Kami nggak punya server.")
      : say("The contracts are ready for BSC Testnet. Their addresses appear here once they are installed.", "Kontraknya siap buat BSC Testnet. Alamatnya muncul di sini begitu dipasang.");
    $("numbers").hidden = !d;
    if (d)
      $("numbers").replaceChildren(
        cell(say("Batches opened", "Rombongan dibuka"), board ? num(board.total) : down ? "–" : "…"),
        cell(say("Held by the contract", "Dipegang kontrak"), board ? usd(board.held, 0) : down ? "–" : "…"),
        cell(say("Latest block", "Blok terakhir"), board ? num(board.block) : down ? "–" : "…"));
    $("contracts").replaceChildren(...ROLES.map(([name, en, id]) => {
      const at = d?.contracts[name];
      const v = d?.verified[name];
      const checked = [v?.sourcify && "Sourcify", v?.bscscan === "cocok" && "BscScan"].filter(Boolean).join(", ");
      const inner = [
        el("b", {}, name), el("span", {}, say(en, id)),
        el("code", {}, at ? short(at.address) : say("Not installed yet", "Belum dipasang")),
        el("small", { className: checked ? "good" : "" }, checked ? say(`Source verified on ${checked}`, `Kode terverifikasi di ${checked}`) : ""),
      ];
      return el("li", {}, at ? el("a", { href: sourceLink(name)!, target: "_blank", rel: "noopener noreferrer" }, ...inner) : el("div", {}, ...inner));
    }));
  };
  render(show);

  if (!deployment) return;
  const seen = new IntersectionObserver(async ([e]) => {
    if (!e!.isIntersecting) return;
    seen.disconnect();
    try {
      board = await (await import("./chain.ts")).getBoard(1);
    } catch (error) {
      console.warn(error);
      down = true;
    }
    show();
  }, { rootMargin: "300px" });
  seen.observe($("onchain"));
}
