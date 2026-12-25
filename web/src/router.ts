// Empat tampilan dalam satu halaman: depan (/), aplikasi (/app), bukti (/proof), dan dokumen (/docs/...).
import { $ } from "./ui.ts";

export type ViewName = "landing" | "app" | "proof" | "docs";
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let shown: ViewName | null = null;
let apply: (first?: boolean) => Promise<void> = async () => {};

const read = (): { view: ViewName; part: string } => {
  const [, view, part = ""] = /^\/(app|proof|docs)(?:\/([\w-]+))?\/?$/.exec(location.pathname) ?? [];
  return view ? { view: view as ViewName, part } : { view: "landing", part: location.hash.slice(1) };
};

// Alamat lama yang memakai # (misalnya /#/app) tetap jalan.
function modernise() {
  const old = /^#(\/(?:app|docs)(?:\/[\w-]+)?)\/?$/.exec(location.hash);
  if (old) history.replaceState(null, "", old[1]);
}

export function go(to: string) {
  if (to !== location.pathname + location.hash) history.pushState(null, "", to);
  void apply();
}

export function startRouter(on: (view: ViewName, part: string) => void | Promise<void>) {
  const goal = (view: ViewName, part: string) => (part ? document.getElementById(view === "docs" ? `doc-${part}` : part) : null);

  apply = async (first = false) => {
    const { view, part } = read();
    if (view === shown) {
      await on(view, part);
      const at = goal(view, part);
      const behavior = calm.matches ? "auto" : "smooth";
      if (at) at.scrollIntoView({ behavior, block: "start" });
      else if (!part) scrollTo({ top: 0, behavior });
      return;
    }
    const swap = async () => {
      for (const name of ["landing", "app", "proof", "docs"]) $(name).hidden = name !== view;
      document.documentElement.dataset.view = view;
      scrollTo({ top: 0, behavior: "instant" });
      shown = view;
      await on(view, part);
      goal(view, part)?.scrollIntoView({ behavior: "instant", block: "start" });
    };
    if (first || calm.matches || !document.startViewTransition) return void (await swap());
    document.startViewTransition(swap);
  };

  addEventListener("popstate", () => {
    modernise();
    const { view } = read();
    // Mundur di dalam tampilan yang sama: browser sudah mengembalikan posisi gulir.
    if (view !== shown) void apply();
  });
  // Tautan ke halaman sendiri pindah tanpa memuat ulang. Klik buka-tab-baru dibiarkan.
  document.addEventListener("click", (e) => {
    const a = (e.target as Element).closest?.("a");
    if (!a || a.target || a.hasAttribute("download") || a.origin !== location.origin || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(a.pathname + a.hash);
    if (a.classList.contains("skip")) {
      const at = document.getElementById(a.hash.slice(1));
      if (at) (at.tabIndex = -1), at.focus({ preventScroll: true });
    }
  });
  modernise();
  void apply(true);
}
