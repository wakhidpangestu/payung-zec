// Putar ulang tujuh hari harga ZEC yang asli.
import { COVER, dateOf, DAYS, FLOOR, premium, presets, year, type Week } from "./price.ts";
import { $, date, el, fillRange, num, percent, render, say, segmented, usd } from "./ui.ts";

const SVG = "http://www.w3.org/2000/svg";
const NAMES = ["crash", "rebound", "calm"] as const;

export function startStorm(onChange: (change: number) => void) {
  const input = $<HTMLInputElement>("start");
  const plot = $<SVGSVGElement>("plot");
  const play = $("play");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  input.max = String(year.length - 1);
  let week: Week = presets.crash;
  let shown = DAYS; // hari yang sudah diputar, boleh pecahan
  let frame = 0;

  const pick = segmented(
    $("preset"),
    () => [say("Crash", "Jatuh"), say("Rebound", "Balik lagi"), say("Calm", "Tenang")],
    (i) => select(presets[NAMES[i]!], true),
  );

  function select(next: Week, run: boolean) {
    week = next;
    input.value = String(year.indexOf(next));
    fillRange(input);
    pick.show(NAMES.findIndex((n) => presets[n] === next));
    if (run && !calm.matches) start();
    else stop();
  }
  input.addEventListener("input", () => select(year[Number(input.value)]!, false));
  play.addEventListener("click", () => (frame ? stop() : start()));

  function start() {
    cancelAnimationFrame(frame);
    const from = performance.now();
    const step = (now: number) => {
      shown = Math.max(0, Math.min(DAYS, (now - from) / 620));
      frame = shown < DAYS ? requestAnimationFrame(step) : 0;
      draw();
    };
    shown = 0;
    frame = requestAnimationFrame(step);
    draw();
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    shown = DAYS;
    draw();
  }

  const change = (day: number) => {
    const at = Math.floor(day);
    const a = week.prices[at]! / week.prices[0]! - 1;
    const b = week.prices[Math.min(DAYS, at + 1)]! / week.prices[0]! - 1;
    return a + (b - a) * (day - at);
  };

  function draw() {
    const width = plot.clientWidth || 600;
    const height = plot.clientHeight || 300;
    const changes = week.prices.map((_, d) => change(d));
    const top = Math.max(0.1, ...changes) + 0.06;
    const low = Math.min(-0.3, ...changes) - 0.07;
    const left = 46;
    const x = (d: number) => left + (d / DAYS) * (width - left - 14);
    const y = (c: number) => ((top - c) / (top - low)) * (height - 28);
    const node = (tag: string, attrs: Record<string, string | number>, text = "") => {
      const n = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      n.textContent = text;
      return n;
    };
    const line = (y1: number, cls: string) => node("line", { x1: left, x2: width, y1, y2: y1, class: cls });
    const points = [...Array(Math.floor(shown) + 1).keys(), shown].map((d) => `${x(d)},${y(change(d))}`);
    const floor = y(FLOOR - 1);
    const end = change(shown);
    plot.setAttribute("viewBox", `0 0 ${width} ${height}`);
    plot.replaceChildren(
      node("rect", { x: left, y: floor, width: width - left, height: height - 28 - floor, class: "zone" }),
      line(y(0), "grid"),
      line(floor, "floor"),
      node("text", { x: 0, y: y(0) + 4 }, "0%"),
      node("text", { x: 0, y: floor + 4 }, "−20%"),
      node("text", { x: left + 8, y: height - 38, class: "soft" }, say("Tickets pay down here", "Di bawah sini tiket cair")),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map((d) =>
        node("text", { x: x(d), y: height - 4, "text-anchor": d ? (d === DAYS ? "end" : "middle") : "start" },
          width > 480 || d % 7 === 0 ? date(dateOf(week.start + d), false) : ""),
      ),
      node("polyline", { points: points.join(" "), class: "price" }),
      node("circle", { cx: x(shown), cy: y(end), r: 6, class: "dot" }),
      node("text", {
        x: Math.min(x(shown), width - 6), y: y(end) + (end < -0.05 && y(end) < height - 70 ? 26 : -16), class: "now",
        "text-anchor": shown < 0.8 ? "start" : shown > 6 ? "end" : "middle",
      }, percent(Math.round(end * 1000) / 10)),
    );
    onChange(end);
    result();
  }

  function result() {
    const done = shown === DAYS;
    const [first, last] = [week.prices[0]!, week.prices[DAYS]!];
    const fee = premium(week.start);
    const plain = (COVER * last) / first;
    play.textContent = frame ? say("Stop", "Berhenti") : say("Play the week", "Putar minggunya");
    $("week-name").textContent = `${date(dateOf(week.start), false)} – ${date(dateOf(week.start + DAYS))}`;
    input.setAttribute("aria-valuetext", $("week-name").textContent!);
    plot.setAttribute("aria-label", say(
      `ZEC went from ${usd(first, 2)} to ${usd(last, 2)}, ${percent(Math.round((last / first - 1) * 1000) / 10)}.`,
      `ZEC dari ${usd(first, 2)} ke ${usd(last, 2)}, ${percent(Math.round((last / first - 1) * 1000) / 10)}.`,
    ));
    const rows: [string, number][] = [
      [say("Just held ZEC", "ZEC disimpan saja"), plain],
      [say("ZEC with one ticket", "ZEC plus satu tiket"), plain + week.payout - fee],
      [say("Sold on day 0", "Dijual di hari ke-0"), COVER],
    ];
    const most = Math.max(...rows.map((r) => r[1]));
    const bars = $("bars");
    bars.classList.toggle("wait", !done);
    if (!done) return;
    bars.replaceChildren(...rows.map(([name, value], i) => {
      const bar = el("i", { className: i === 1 ? "main" : "" });
      bar.style.setProperty("--w", String(value / most));
      return el("div", {}, el("span", {}, name), el("b", {}, usd(value, 2)), bar);
    }));
    $("verdict").textContent = week.payout
      ? say(`The ticket cost ${usd(fee, 2)} and paid ${usd(week.payout, 2)}.`, `Tiketnya ${usd(fee, 2)}, cairnya ${usd(week.payout, 2)}.`)
      : Math.min(...week.prices) / first < FLOOR
        ? say(`ZEC fell past 20% midweek but recovered by day 7, so the ${usd(fee, 2)} ticket paid nothing.`, `ZEC sempat turun lebih dari 20%, tapi hari ke-7 sudah balik. Tiket ${usd(fee, 2)} hangus.`)
        : say(`No big fall, so the ${usd(fee, 2)} ticket paid nothing.`, `Nggak ada penurunan besar, jadi tiket ${usd(fee, 2)} hangus.`);
  }

  const paid = year.filter((w) => w.payout > 0).length;
  const average = (f: (w: Week) => number) => year.reduce((a, w) => a + f(w), 0) / year.length;
  const cost = average((w) => premium(w.start));
  const back = average((w) => w.payout);
  render(() => {
    $("year").replaceChildren(
      el("b", {}, say(`${num(paid)} of ${num(year.length)}`, `${num(paid)} dari ${num(year.length)}`)),
      say(
        ` starting days in the past year would have paid. On average a ticket cost ${usd(cost, 2)} and paid back ${usd(back, 2)}. You buy it to sleep through a crash, not to make money.`,
        ` hari mulai dalam setahun terakhir bakal cair. Rata-rata tiketnya ${usd(cost, 2)} dan baliknya ${usd(back, 2)}. Ini dibeli biar tenang waktu ZEC jatuh, bukan buat cari untung.`,
      ),
    );
    draw();
  });
  select(presets.crash, false);
  new ResizeObserver(() => draw()).observe(plot);

  // Putar sekali saat pertama kali terlihat.
  const seen = new IntersectionObserver(([e]) => {
    if (!e!.isIntersecting) return;
    seen.disconnect();
    if (!calm.matches) start();
  }, { threshold: 0.6 });
  seen.observe(plot);
}
