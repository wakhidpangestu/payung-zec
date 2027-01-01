import { closes, COVER, dateOf, FLOOR, payout, premium, spot, today } from "./price.ts";
import { startApp } from "./app.ts";
import { startAudit } from "./audit.ts";
import { mountLiveDemo } from "./live-demo.ts";
import { startOnchain } from "./onchain.ts";
import { go, startRouter, type ViewName } from "./router.ts";
import { createScene } from "./scene.ts";
import { startStorm } from "./storm.ts";
import { startWalletUi } from "./wallet-dialog.ts";
import { $, date, fillRange, initLang, num, percent, render, say, segmented, usd } from "./ui.ts";

initLang();

const PACKS = [1, 5, 10];
const phone = matchMedia("(max-width: 760px)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let pack = 0;

// ---------------------------------------------------------------- langit

let scene: ReturnType<typeof createScene> = null;
let place = "home";
let stormRain = 0;
let howPart = 0;
let insidePart = 0;
let view: ViewName = "landing";

/** Seberapa deras hujan untuk perubahan harga tertentu, dalam pecahan. */
const rainFor = (change: number) => Math.min(1, Math.max(0.04, -change * 1.7));

function sky() {
  if (!scene) return;
  const small = phone.matches;
  const open = [0, 0.55, 1][pack]!;
  const drop = Number($<HTMLInputElement>("drop").value) / 100;
  const poses = {
    home: small
      ? { x: 0, y: 0.12, scale: 0.8, alpha: 1, open, rain: rainFor(drop) }
      : { x: innerWidth < 1000 ? 0.6 : 0.46, y: 0, scale: innerWidth < 1000 ? 0.62 : 1, alpha: 1, open, rain: rainFor(drop) },
    how: { x: small ? 0.5 : -0.56, y: small ? 0.62 : 0.3, scale: small ? 0.42 : innerWidth < 1000 ? 0.45 : 0.62, alpha: small ? 0.5 : 1, open: 0.3 + howPart * 0.4, rain: 0.1 + 0.8 * Math.sin(howPart * Math.PI) },
    inside: {
      x: small ? 0 : -0.5, y: small ? 0.5 : 0.12, scale: small ? 0.62 : innerWidth < 1000 ? 0.5 : 0.68, alpha: 1, open: 0.85, rain: 0,
      burst: Math.min(1, insidePart * 5) * Math.min(1, (1 - insidePart) * 9 + 0.15), focus: Math.min(2, Math.max(0, insidePart * 3 - 0.5)),
    },
    end: { x: small ? 0 : 0.52, y: small ? 0.4 : -0.05, scale: small ? 0.6 : 0.95, alpha: 1, open: 1, rain: 0.12 },
    quiet: { x: 0, y: 1.6, scale: 0.7, alpha: 0, rain: 0 },
    storm: { x: 0, y: 1.6, scale: 0.7, alpha: 0, rain: stormRain },
    off: { x: 0, y: 1.6, scale: 0.7, alpha: 0, rain: 0 },
  };
  const at = view === "landing" ? place : "off";
  $("sky").dataset.at = at;
  scene.set({ burst: 0, focus: 0, ...poses[at as keyof typeof poses] });
}

function startSky() {
  try {
    scene = createScene($<HTMLCanvasElement>("sky"));
  } catch (e) {
    console.warn("Payung 3D tidak jalan di browser ini", e);
  }
  document.documentElement.classList.toggle("no-sky", !scene);
  sky();
}
// Tulisan tampil dulu, payung menyusul.
addEventListener("load", () => setTimeout(startSky, 250), { once: true });

// ---------------------------------------------------------------- geser payung

segmented($("pack"), () => PACKS.map((n) => usd(n * COVER)), (i) => ((pack = i), quote()));
const drop = $<HTMLInputElement>("drop");
drop.addEventListener("input", quote);

function quote() {
  const tickets = PACKS[pack]!;
  const change = Number(drop.value);
  const cost = tickets * premium(today);
  const back = tickets * payout(1, 1 + change / 100);
  fillRange(drop);
  $("drop-out").textContent = percent(change);
  drop.setAttribute("aria-valuetext", percent(change));
  $("pay").textContent = usd(cost, 2);
  $("get").textContent = usd(back, back && !Number.isInteger(back) ? 2 : 0);
  $("get").classList.toggle("good", back > 0);
  const zec = num(cost / spot, 4);
  $("pay-note").textContent = say(
    `${tickets} ${tickets > 1 ? "tickets" : "ticket"}, about ${zec} ZEC. Pays if ZEC ends below ${usd(spot * FLOOR, 2)}. If it doesn’t, the ${usd(cost, 2)} is gone.`,
    `${tickets} tiket, sekitar ${zec} ZEC. Cair kalau ZEC berakhir di bawah ${usd(spot * FLOOR, 2)}. Kalau nggak, ${usd(cost, 2)} itu hangus.`,
  );
  sky();
}
render(quote);

// ---------------------------------------------------------------- satu minggu

const steps = [...$("steps").children] as HTMLElement[];
const how = $("how");
const parts = [...$("parts").children] as HTMLElement[];
const inside = $("inside");
function followInside() {
  const box = inside.getBoundingClientRect();
  insidePart = Math.min(1, Math.max(0, -box.top / (box.height - innerHeight)));
  const at = Math.min(2, Math.floor(insidePart * 3));
  parts.forEach((p, i) => p.classList.toggle("on", i === at));
  if (place === "inside") sky();
}
function followHow() {
  const box = how.getBoundingClientRect();
  howPart = Math.min(1, Math.max(0, -box.top / (box.height - innerHeight)));
  const step = Math.min(steps.length - 1, Math.floor(howPart * steps.length));
  steps.forEach((s, i) => s.classList.toggle("on", i === step));
  const inStep = howPart * steps.length - step;
  const day = [0, 0, Math.min(7, 1 + Math.floor(inStep * 8)), 7 + Math.floor(Math.min(1, inStep * 1.2) * 30)][step]!;
  $("day").textContent = String(day);
  if (place === "how") sky();
}

// ---------------------------------------------------------------- mata orang lain

const FACTS: { what: [string, string]; you: [string, string]; world: [string, string] | null; team: [string, string] | null }[] = [
  { what: ["Your ZEC address", "Alamat ZEC lu"], you: ["Known to you", "Lu tahu"], world: null, team: null },
  { what: ["Tickets in one purchase", "Jumlah tiket sekali beli"], you: ["5", "5"], world: ["5", "5"], team: ["5", "5"] },
  { what: ["Address that collects", "Alamat yang mengambil uang"], you: ["Your new one", "Alamat baru lu"], world: ["Visible", "Kelihatan"], team: ["Visible", "Kelihatan"] },
  { what: ["Which purchase it belongs to", "Itu dari pembelian yang mana"], you: ["Yours", "Punya lu"], world: null, team: null },
];
let eye = 0;
segmented(
  $("viewer"),
  () => [say("You", "Lu"), say("Public", "Umum"), say("Payung", "Payung")],
  (i) => ((eye = i), facts(true)),
);
let scramble = 0;
function facts(animate = false) {
  clearInterval(scramble);
  const key = (["you", "world", "team"] as const)[eye]!;
  const at = lang2();
  const rows = FACTS.map((f) => ({ what: f.what[at], text: f[key]?.[at] ?? null }));
  const list = $("facts");
  if (!list.children.length || list.dataset.lang !== String(at)) {
    list.replaceChildren(
      ...rows.map((r) => {
        const row = document.createElement("div");
        const dt = document.createElement("dt");
        dt.textContent = r.what;
        row.append(dt, document.createElement("dd"));
        return row;
      }),
    );
    list.dataset.lang = String(at);
  }
  const cells = [...list.querySelectorAll("dd")];
  const hidden = say("Not shown", "Nggak kelihatan");
  const final = () =>
    cells.forEach((dd, i) => {
      dd.textContent = rows[i]!.text ?? hidden;
      dd.classList.toggle("hidden", !rows[i]!.text);
    });
  if (!animate || calm.matches) return final();
  let tick = 0;
  scramble = window.setInterval(() => {
    if (++tick > 11) return clearInterval(scramble), final();
    cells.forEach((dd, i) => {
      const goal = rows[i]!.text ?? hidden;
      dd.textContent = [...goal].map((c, n) => (n < (goal.length * tick) / 11 ? c : "▚▞▙▟"[(n + tick) % 4]!)).join("");
    });
  }, 38);
}
const lang2 = () => (say("0", "1") === "1" ? 1 : 0);
render(() => facts());

// ---------------------------------------------------------------- bagian lain

startStorm((change) => {
  stormRain = rainFor(change);
  if (place === "storm") sky();
});
startWalletUi();
startAudit();
startOnchain();
const liveDemo = mountLiveDemo($("live-demo"));
$("hero-live-demo").addEventListener("click", () => liveDemo.trigger());
const app = startApp();

render(() => {
  $("source").textContent = say(
    `Prices: Binance ZEC/USDT daily closes, ${date(dateOf(0))} to ${date(dateOf(closes.length - 1))}.`,
    `Harga: penutupan harian ZEC/USDT di Binance, ${date(dateOf(0))} sampai ${date(dateOf(closes.length - 1))}.`,
  );
});

// ---------------------------------------------------------------- gulir dan navigasi

const DOCK = ["/", "/app", "/proof", "/docs"];
const dock = segmented(
  $("dock"),
  () => [say("Umbrella", "Payung"), say("Ticket", "Tiket"), say("Proof", "Bukti"), say("Docs", "Dokumen")],
  (i) => go(DOCK[i]!),
);
const sections = [...document.querySelectorAll<HTMLElement>("[data-scene]")];
// Menu atas menandai bagian yang sedang dibaca.
const links = [...document.querySelectorAll<HTMLAnchorElement>(".links a")];
const HOME_OF: Record<string, string> = { how: "/#how", inside: "/#how", seen: "/#seen", audit: "/#audit" };
const mark = (id: string) => links.forEach((a) => a.toggleAttribute("aria-current", a.getAttribute("href") === (HOME_OF[id] ?? id)));
let queued = false;
function onScroll() {
  queued = false;
  if (view !== "landing") return mark(view === "docs" ? "/docs" : view === "proof" ? "/proof" : "");
  const current = sections.findLast((s) => s.getBoundingClientRect().top < innerHeight * 0.55) ?? sections[0]!;
  if (place !== current.dataset.scene) {
    place = current.dataset.scene!;
    sky();
  }
  mark(current.id);
  followInside();
  followHow();
}
addEventListener("scroll", () => {
  if (!queued) requestAnimationFrame(onScroll);
  queued = true;
}, { passive: true });
addEventListener("resize", () => (onScroll(), sky()));
onScroll();

const reveal = new IntersectionObserver(
  (entries) => {
    for (const e of entries)
      if (e.isIntersecting) {
        e.target.classList.add("in");
        reveal.unobserve(e.target);
      }
  },
  { rootMargin: "0px 0px -12% 0px" },
);
for (const s of document.querySelectorAll(".seen .wrap, .storm .wrap, .onchain .wrap, .audit .wrap, .limits .wrap")) {
  s.classList.add("reveal");
  reveal.observe(s);
}

// ---------------------------------------------------------------- tampilan dan kilau

startRouter(async (next, part) => {
  view = next;
  dock.show(next === "app" ? 1 : next === "proof" ? 2 : next === "docs" ? 3 : 0);
  app.show(next === "app");
  if (next === "docs") (await import("./docs.ts")).showDocs(part);
  if (next === "proof") (await import("./proof.ts")).showProof();
  onScroll();
  sky();
});

// Pantulan cahaya di kaca mengikuti kursor. Hanya di perangkat yang punya kursor.
if (matchMedia("(hover: hover)").matches && !calm.matches)
  addEventListener("pointermove", (e) => {
    const glass = (e.target as Element).closest?.<HTMLElement>(".panel, .chart, .work, .batch, .stack article, .tile, .sheet");
    if (!glass) return;
    const box = glass.getBoundingClientRect();
    glass.style.setProperty("--mx", `${e.clientX - box.left}px`);
    glass.style.setProperty("--my", `${e.clientY - box.top}px`);
  }, { passive: true });
