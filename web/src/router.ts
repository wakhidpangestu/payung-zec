// Tiga tampilan dalam satu halaman: depan, aplikasi (#/app), dan dokumen (#/docs/...).
import { $ } from "./ui.ts";

export type ViewName = "landing" | "app" | "docs";
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let shown: ViewName | null = null;

const read = (): { view: ViewName; part: string } => {
  const [, view, part = ""] = /^#\/(app|docs)\/?(.*)$/.exec(location.hash) ?? [];
  return view ? { view: view as ViewName, part } : { view: "landing", part: location.hash.slice(1) };
};

export function startRouter(on: (view: ViewName, part: string) => void | Promise<void>) {
  async function apply(first = false) {
    const { view, part } = read();
    const swap = async () => {
      for (const name of ["landing", "app", "docs"]) $(name).hidden = name !== view;
      document.documentElement.dataset.view = view;
      if (view !== shown) scrollTo({ top: 0, behavior: "instant" });
      shown = view;
      await on(view, part);
      const goal = part && document.getElementById(view === "docs" ? `doc-${part}` : part);
      if (goal && (!first || view !== "landing" || part)) goal.scrollIntoView({ behavior: "instant", block: "start" });
    };
    if (view === shown) return void on(view, part);
    if (first || calm.matches || !document.startViewTransition) return void (await swap());
    document.startViewTransition(swap);
  }
  addEventListener("hashchange", () => {
    const { view, part } = read();
    // Loncatan di dalam tampilan yang sama sudah diurus browser, kecuali di dokumen.
    if (view === shown && view === "docs") document.getElementById(`doc-${part}`)?.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth" });
    void apply();
  });
  void apply(true);
}
