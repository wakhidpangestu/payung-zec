// Isi bagian audit. Nama tes diambil dari hasil `forge test`, bukan ditulis tangan (npm run tests-list).
import names from "./tests.json" with { type: "json" };
import { $, el, render, say } from "./ui.ts";

export const total = names.length;
const words = (name: string) => name.replace(/^(test|invariant)(Fuzz)?_/, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

export function startAudit() {
  const grid = $("tests");
  const line = $("test-name");
  grid.append(...names.map((_, i) => el("i", { style: `--d:${(i % 12) + Math.floor(i / 12)}` })));
  const rest = () => say(`Touch a dot to see what it checks.`, `Sentuh titiknya buat lihat apa yang dites.`);
  const show = (e: PointerEvent) => {
    const at = [...grid.children].indexOf(e.target as Element);
    if (at < 0) return;
    grid.querySelector(".on")?.classList.remove("on");
    grid.children[at]!.classList.add("on");
    line.textContent = words(names[at]!);
  };
  grid.addEventListener("pointermove", show);
  grid.addEventListener("pointerdown", show);
  $("test-list").append(...names.map((n) => el("li", {}, words(n))));
  render(() => {
    line.textContent = rest();
    const summary = document.getElementById("tests-summary");
    if (summary) summary.textContent = say(`List all ${total} tests`, `Lihat semua ${total} tes`);
    document.querySelectorAll("[data-tests]").forEach((n) => (n.textContent = String(total)));
  });
}
