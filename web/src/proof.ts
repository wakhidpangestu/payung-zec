// Halaman bukti (/proof): tiap baris diperiksa langsung dari browser pembaca.
import { checks, checkZec, proofChecks, zecChecks, type Check, type Finding } from "./evidence.ts";
import { $, el, lang, render, say } from "./ui.ts";

const REPO = "https://github.com/wakhidpangestu/payung-zec";
type Row = Check & { state: "idle" | "busy" | "done" | "down"; found?: Finding };
const rows: Row[] = [
  ...[...proofChecks, ...zecChecks, ...checks].map((c): Row => ({ ...c, state: "idle" })),
];

const out = (url: string, name: string) => el("a", { className: "tx", href: url, target: "_blank", rel: "noopener noreferrer" }, name);
/** Kalimat hasil. Di bahasa Indonesia koma jadi tanda desimal. */
const words = (f: Finding) => (lang() === "id" ? f.text[1].replace(/(\d)\.(\d)/g, "$1,$2") : f.text[0]);
const links = (f?: Finding) => (f?.links?.length ? [el("p", { className: "go" }, ...f.links.map((l) => out(l.url, say(...l.name))))] : []);

function line(r: Row) {
  const ok = r.found?.ok;
  const mark = r.state === "done" ? (ok ? "ok" : "no") : r.state;
  const word = r.state === "done" ? (ok ? say("Holds up", "Terbukti") : say("Does not match", "Tidak cocok")) : r.state === "down" ? say("No answer", "Nggak menjawab") : say("Checking", "Memeriksa");
  return el("li", { className: mark },
    el("div", {}, el("h3", {}, say(...r.title)), el("small", {}, word)),
    el("p", {}, r.state === "down" ? say("A public node did not answer. Run the checks again.", "Node publiknya nggak menjawab. Jalankan lagi.") : r.found ? words(r.found) : "…"),
    ...links(r.found));
}

async function look(r: Row, done: () => void) {
  r.state = "busy";
  done();
  try {
    r.found = await r.run();
    r.state = "done";
  } catch (e) {
    console.warn(e);
    r.found = undefined;
    r.state = "down";
  }
  done();
}

let built = false;
export function showProof() {
  if (built) return;
  built = true;

  const list = el("ol", { className: "checks" });
  const sum = el("p", { className: "lead", role: "status" });
  const again = el("button", { type: "button", className: "pill white" });
  let running = false;
  const draw = () => {
    list.replaceChildren(...rows.map(line));
    const good = rows.filter((r) => r.found?.ok).length;
    const at = Math.min(rows.length, rows.filter((r) => r.state === "done" || r.state === "down").length + 1);
    sum.textContent = running
      ? say(`Checking ${at} of ${rows.length} from your browser…`, `Memeriksa ${at} dari ${rows.length} lewat browser lu…`)
      : say(`${good} of ${rows.length} hold up. Read by your browser from public nodes, not from our server.`, `${good} dari ${rows.length} terbukti. Browser lu yang baca dari node publik, bukan server kami.`);
    again.textContent = say("Run again", "Periksa lagi");
    again.disabled = running;
  };
  const run = async () => {
    running = true;
    for (const r of rows) (r.state = "idle"), (r.found = undefined);
    // Satu per satu, jadi pembaca bisa mengikuti dan node publik tidak kebanjiran.
    for (const r of rows) await look(r, draw);
    running = false;
    draw();
  };
  again.onclick = () => void run();

  const box = el("input", { id: "zec-tx", type: "text", autocomplete: "off", spellcheck: false, placeholder: "0x…" });
  const send = el("button", { type: "submit", className: "pill glass" });
  const answer = el("div", { className: "answer", role: "status" });
  let latest: Finding | "busy" | "down" | null = null;
  const drawAnswer = () => {
    send.disabled = latest === "busy";
    answer.replaceChildren(
      ...(latest === null ? [] : latest === "busy" ? [el("p", {}, say("Reading both chains…", "Membaca dua jaringan…"))]
        : latest === "down" ? [el("p", {}, say("One of the networks did not answer. Try again.", "Salah satu jaringan nggak menjawab. Coba lagi."))]
        : [el("p", { className: latest.ok ? "good" : "" }, words(latest)), ...links(latest)]));
  };
  const form = el("form", { className: "ask" }, box, send);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!box.value.trim()) return box.focus();
    latest = "busy";
    drawAnswer();
    latest = await checkZec(box.value.trim()).catch((error) => (console.warn(error), "down" as const));
    drawAnswer();
  };

  const page = el("div", { className: "wrap" });
  $("proof").replaceChildren(page);
  render(() => {
    draw();
    drawAnswer();
    send.textContent = say("Check it", "Periksa");
    box.setAttribute("aria-label", say("BSC Testnet transaction number", "Nomor transaksi BSC Testnet"));
    page.replaceChildren(
      el("div", { className: "head" },
        el("div", {}, el("h1", { className: "page" }, say("Don’t take our word.", "Jangan percaya kami.")), sum), again),
      list,
      el("section", { className: "zec-check" },
        el("h2", {}, say("Follow a ZEC payment.", "Lacak pembayaran ZEC.")),
        el("p", { className: "lead" }, say(
          "Each order gets its own Zcash address from the contract. Paste the BSC transaction that made the tickets, and your browser compares both chains.",
          "Tiap pesanan dapat alamat Zcash sendiri dari kontrak. Tempel transaksi BSC yang membuat tiketnya, lalu browser lu mencocokkan dua jaringan.")),
        form, answer,
        ...(zecChecks.length ? [] : [el("p", { className: "note" }, say(
          "We have no test ZEC payment on record yet. This page will list it once one has gone all the way to a payout.",
          "Kami belum punya catatan pembayaran ZEC mainan. Nanti muncul di sini begitu ada yang jalan sampai cair."))])),
      el("section", { className: "zec-check" },
        el("h2", {}, say("Run it without this site.", "Jalankan tanpa situs ini.")),
        el("p", { className: "lead" }, say("The same checks, from the public code on your own computer.", "Pemeriksaan yang sama, dari kode terbuka di komputer lu sendiri.")),
        el("pre", { tabIndex: 0 }, `git clone ${REPO}\ncd payung-zec/web && npm install\nnpm run check`),
        out(REPO, say("Open the code", "Buka kodenya"))),
      el("section", { className: "zec-check" },
        el("h2", {}, say("What this doesn’t show.", "Yang belum terbukti di sini.")),
        el("ul", { className: "gaps" },
          el("li", {}, say("Privacy in a crowd. We ran both rounds ourselves, and the ZEC round had a single ticket. They show that the contract works, not that strangers were hidden.", "Privasi di tengah orang banyak. Dua putaran ini kami jalankan sendiri, dan putaran ZEC cuma berisi satu tiket. Itu menunjukkan kontraknya jalan, bukan bahwa orang lain sudah tersembunyi.")),
          el("li", {}, say("Real money. The dollars, the ZEC and the price are pretend.", "Uang asli. Dolar, ZEC, dan harganya mainan.")),
          el("li", {}, say("Payment without trust on the live site. Today the site uses ZecDesk, where our server confirms ZEC payments. ZecProofDesk (verified above) is deployed on BSC Testnet and already proved a real shielded payment on-chain without a server, but the site does not route to it yet because relaying every Zcash block header requires a dedicated relayer.", "Pembayaran tanpa percaya server di situs ini. Sekarang situs ini memakai ZecDesk, tempat server kami melaporkan pembayaran ZEC. ZecProofDesk (diverifikasi di atas) sudah terpasang di BSC Testnet dan sudah membuktikan pembayaran privat sungguhan di kontrak tanpa server, tapi situs ini belum memakainya karena pengiriman semua kepala blok Zcash butuh layanan relayer khusus.")))));
  });
  void run();
}
