// Bahasa, format angka, dan tombol geser yang dipakai di seluruh halaman.
export const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

export type Lang = "en" | "id";
const listeners: (() => void)[] = [];

export const lang = (): Lang => (document.documentElement.lang === "id" ? "id" : "en");
export const say = (en: string, id: string) => (lang() === "id" ? id : en);

function syncLangDom() {
  const isId = lang() === "id";
  for (const node of document.querySelectorAll<HTMLElement>("[data-en][data-id]")) {
    node.textContent = isId ? node.dataset.id! : node.dataset.en!;
  }
}

/** Jalankan sekarang dan setiap kali bahasa diganti. */
export function render(fn: () => void) {
  listeners.push(fn);
  fn();
}

export function setLang(next: Lang) {
  document.documentElement.lang = next;
  syncLangDom();
  try {
    localStorage.setItem("payung-lang", next);
  } catch {
    // Penyimpanan diblokir: pilihan bahasa berlaku untuk kunjungan ini saja.
  }
  for (const fn of listeners) fn();
}

export function initLang() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("payung-lang");
  } catch {
    // Pakai bahasa browser.
  }
  document.documentElement.lang = (saved ?? navigator.language).startsWith("id") ? "id" : "en";
  syncLangDom();
  for (const button of document.querySelectorAll("[data-lang]"))
    button.addEventListener("click", () => setLang(lang() === "id" ? "en" : "id"));
}

const locale = () => (lang() === "id" ? "id-ID" : "en-US");

export function usd(value: number, digits = Number.isInteger(value) ? 0 : 2): string {
  const n = Math.abs(value).toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value < 0 ? "−" : ""}$${n}`;
}

export const num = (value: number, digits = 0) =>
  value.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const percent = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${num(Math.abs(value), Number.isInteger(value) ? 0 : 1)}%`;

export const date = (value: Date, year = true) =>
  value.toLocaleDateString(lang() === "id" ? "id-ID" : "en-GB", {
    day: "numeric",
    month: "short",
    ...(year && { year: "numeric" }),
    timeZone: "UTC",
  });

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node) (node as Record<string, unknown>)[key] = value;
    else node.setAttribute(key, String(value));
  }
  node.append(...children);
  return node;
}

/** Pilihan berbentuk kapsul. Bisa diklik, digeser sambil ditahan, atau pakai tombol panah. */
export function segmented(root: HTMLElement, labels: () => string[], onPick: (index: number) => void, start = 0) {
  const isNav = root.id === "dock";
  const thumb = el("span", { className: "thumb" });
  const buttons = labels().map((_, i) =>
    el("button", { type: "button", ...(!isNav && { role: "radio" }), onclick: () => !dragged && pick(i, true) }),
  );
  let index = start;
  let dragged = false;
  let grab: { x: number; left: number } | null = null;
  root.append(thumb, ...buttons);

  function place(left?: number) {
    const b = buttons[index];
    if (!b) return;
    thumb.style.width = `${b.offsetWidth}px`;
    thumb.style.setProperty("--x", `${left ?? b.offsetLeft}px`);
  }
  function show(next: number) {
    index = next;
    buttons.forEach((b, i) => {
      b.setAttribute(isNav ? "aria-current" : "aria-checked", String(i === next));
      if (!isNav) b.tabIndex = i === next || (next < 0 && i === 0) ? 0 : -1;
    });
    thumb.hidden = next < 0;
    place();
  }
  function pick(next: number, focus = false) {
    show(next);
    if (focus) buttons[next]!.focus({ preventScroll: true });
    onPick(next);
  }

  root.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step || isNav) return;
    e.preventDefault();
    pick((Math.max(index, 0) + step + buttons.length) % buttons.length, true);
  });
  root.addEventListener("pointerdown", (e) => {
    dragged = false;
    if (index < 0 || !buttons[index]!.contains(e.target as Node)) return;
    grab = { x: e.clientX, left: buttons[index]!.offsetLeft };
    root.classList.add("held");
  });
  addEventListener("pointermove", (e) => {
    if (!grab) return;
    const dx = e.clientX - grab.x;
    if (Math.abs(dx) > 5) dragged = true;
    if (!dragged) return;
    const last = buttons[buttons.length - 1]!;
    place(Math.min(Math.max(grab.left + dx, buttons[0]!.offsetLeft), last.offsetLeft));
  });
  const release = (e: PointerEvent) => {
    if (!grab) return;
    const center = grab.left + (e.clientX - grab.x) + thumb.offsetWidth / 2;
    grab = null;
    root.classList.remove("held");
    if (!dragged) return;
    const distance = (b: HTMLElement) => Math.abs(b.offsetLeft + b.offsetWidth / 2 - center);
    pick(buttons.indexOf(buttons.filter((b) => b.offsetWidth).reduce((a, b) => (distance(b) < distance(a) ? b : a))));
  };
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);

  render(() => {
    labels().forEach((text, i) => (buttons[i]!.textContent = text));
    show(index);
  });
  new ResizeObserver(() => place()).observe(root);
  return { show, buttons };
}

export function fillRange(input: HTMLInputElement) {
  const min = Number(input.min);
  input.style.setProperty("--fill", String((Number(input.value) - min) / (Number(input.max) - min)));
}

/** Gambar ulang isi `root` tanpa membuang fokus atau posisi ketikan. */
export function keepFocus(root: HTMLElement, redraw: () => void) {
  const all = () => [...root.querySelectorAll<HTMLElement>("button, a, input, textarea, summary")];
  const was = document.activeElement as HTMLElement | null;
  const at = was && root.contains(was) ? all().indexOf(was) : -1;
  const caret = was instanceof HTMLInputElement || was instanceof HTMLTextAreaElement ? was.selectionStart : null;
  redraw();
  // Pemilih bertombol baru terisi sesaat setelah digambar, jadi urutannya dihitung sesudah itu.
  if (at >= 0)
    queueMicrotask(() => {
      const now = all()[at];
      if (now?.tagName !== was!.tagName) return;
      now.focus({ preventScroll: true });
      if (caret !== null) (now as HTMLInputElement).setSelectionRange(caret, caret);
    });
}
