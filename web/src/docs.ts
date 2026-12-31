// Dokumen untuk pengguna dan juri, dua bahasa. HTML di sini ditulis sendiri, bukan dari luar.
import { deployment, proofDeployment, proofSourceLink, SCAN, sourceLink } from "./deployment.ts";
import { total } from "./audit.ts";
import { $, el, render, say } from "./ui.ts";
import { zcashTx } from "./zec.ts";

const at = (name: keyof NonNullable<typeof deployment>["contracts"]) => {
  const c = deployment?.contracts[name];
  return c ? `<a href="${sourceLink(name)}" target="_blank" rel="noopener noreferrer"><code>${c.address}</code></a>` : say("not installed yet", "belum dipasang");
};
const proofAt = (name: keyof NonNullable<typeof proofDeployment>["contracts"]) => {
  const c = proofDeployment?.contracts[name];
  return c ? `<a href="${proofSourceLink(name)}" target="_blank" rel="noopener noreferrer"><code>${c.address}</code></a>` : say("not installed yet", "belum dipasang");
};

const tx = (hash: string | undefined, label: string) =>
  hash ? `<li><a href="${SCAN}/tx/${hash}" target="_blank" rel="noopener noreferrer">${label}</a></li>` : "";
const proofRound = () => {
  const p = proofDeployment;
  if (!p) return "";
  const rows = (["ZcashHeaderChain", "ZecProofDesk", "PayungPool"] as const)
    .map((n) => `<tr><td>${n === "PayungPool" ? say("PayungPool (SPV desk)", "PayungPool (meja SPV)") : n}</td><td>${proofAt(n)}</td></tr>`)
    .join("");
  const headersTx = p.headers[0]?.tx;
  const list = [
    `<li><a href="${zcashTx(p.round.zcashTx)}" target="_blank" rel="noopener noreferrer">${say(`Shielded Zcash Testnet payment (block ${p.round.zcashBlock})`, `Pembayaran privat Zcash Testnet (blok ${p.round.zcashBlock})`)}</a></li>`,
    tx(headersTx, say(`${p.headers[0]?.blocks ?? 18} Zcash block headers verified on-chain (Equihash)`, `${p.headers[0]?.blocks ?? 18} kepala blok Zcash diperiksa di kontrak (Equihash)`)),
    tx(p.round.buy, say("Ticket issued by ZecProofDesk without a server", "Tiket dibuat ZecProofDesk tanpa server")),
    tx(p.round.claim, say("Payout to a brand-new address", "Pencairan ke alamat baru")),
  ].join("");
  return `<h3>${say("Trustless Zcash SPV verifier (deployed on BSC Testnet)", "Pemeriksa SPV Zcash tanpa server (terpasang di BSC Testnet)")}</h3>
    <p>${say(
      "ZecProofDesk removes server trust by checking Zcash Equihash block headers and transaction Merkle proofs directly in Solidity. It is deployed, verified on Sourcify and BscScan Testnet, and proved a real shielded payment end-to-end. The live site still routes through ZecDesk until a continuous header relayer is funded.",
      "ZecProofDesk menghilangkan kepercayaan ke server dengan memeriksa kepala blok Equihash Zcash dan bukti Merkle transaksi langsung di Solidity. Kontraknya sudah terpasang, terverifikasi di Sourcify dan BscScan Testnet, dan sudah membuktikan pembayaran privat sungguhan sampai cair. Situs ini masih memakai ZecDesk sampai ada relayer kepala blok yang berjalan terus."
    )}</p>
    <table class="wide-table">${rows}</table><ul>${list}</ul>`;
};
/** Putaran percobaan pertama waktu kontrak dipasang, tiap langkah bisa dibuka di BscScan. */
const firstRound = () => {
  const r = deployment?.round;
  if (!r?.finish) return "";
  const each = Number(r.payout).toFixed(2);
  const list = [
    ...(r.buys ?? []).map((h, i) => tx(h, say(`Purchase ${i + 1}, five tickets`, `Pembelian ${i + 1}, lima tiket`))),
    tx(r.finish, say("End price and payout", "Harga akhir dan ganti rugi")),
    ...(r.claims ?? []).map((c, i) => tx(c.tx, say(`Payout ${i + 1}, to a brand-new address`, `Pencairan ${i + 1}, ke alamat yang baru dibuat`))),
  ].join("");
  return `<h3>${say("The first full round", "Putaran penuh pertama")}</h3><p>${say(
    `Run on the day the contracts were installed. Each ticket paid $${each} in test dollars.`,
    `Dijalankan di hari kontraknya dipasang. Tiap tiket cair $${each.replace(".", ",")} dolar mainan.`)}</p><ul>${list}</ul>`;
};

const DOCS: { id: string; name: [string, string]; body: () => string }[] = [
  {
    id: "start", name: ["What Payung is", "Payung itu apa"],
    body: () => say(
      `<p>Payung is weekly price protection for people who hold ZEC. You pay a small fixed price today. If ZEC ends the week more than 20% down, each ticket pays you. If not, the price of the ticket is gone.</p>
       <p>Buying protection usually tells the world how much you hold. Payung keeps the purchase and the payout apart, so nobody can match the two.</p>
       <p>It is a prototype for the BNB Chain privacy hackathon. It runs on BSC Testnet with test dollars and a test price.</p>`,
      `<p>Payung itu perlindungan harga mingguan buat pemegang ZEC. Lu bayar harga tetap yang kecil hari ini. Kalau di akhir minggu ZEC turun lebih dari 20%, tiap tiket cair. Kalau nggak, harga tiketnya hangus.</p>
       <p>Biasanya beli perlindungan itu ngasih tahu semua orang berapa banyak yang lu punya. Payung memisahkan pembelian dari pencairan, jadi nggak ada yang bisa mencocokkan keduanya.</p>
       <p>Ini prototipe buat hackathon privasi BNB Chain. Jalannya di BSC Testnet pakai dolar dan harga mainan.</p>`),
  },
  {
    id: "ticket", name: ["What a ticket pays", "Berapa cairnya"],
    body: () => say(
      `<p>Every ticket is the same: it covers $100 of ZEC for seven days. You can buy 1, 5 or 10 at once.</p>
       <pre>payout = min($30, max($0, $80 − $100 × end price ÷ start price))</pre>
       <table><tr><th>ZEC after 7 days</th><th>One ticket pays</th></tr><tr><td>−10%</td><td>$0</td></tr><tr><td>−20%</td><td>$0</td></tr><tr><td>−35%</td><td>$15</td></tr><tr><td>−50% or worse</td><td>$30</td></tr></table>
       <p>Only the price on day 7 counts. A crash on day 3 that recovers pays nothing.</p>
       <p>The price of a ticket is a Black-Scholes put spread between −20% and −50%, using the highest of the 30-day, the 90-day and an 80% volatility, plus a 25% margin. On 24 December 2026 that was $2.19.</p>`,
      `<p>Semua tiket sama: melindungi ZEC senilai $100 selama tujuh hari. Sekali beli bisa 1, 5, atau 10.</p>
       <pre>cair = min($30, max($0, $80 − $100 × harga akhir ÷ harga awal))</pre>
       <table><tr><th>ZEC setelah 7 hari</th><th>Satu tiket cair</th></tr><tr><td>−10%</td><td>$0</td></tr><tr><td>−20%</td><td>$0</td></tr><tr><td>−35%</td><td>$15</td></tr><tr><td>−50% atau lebih parah</td><td>$30</td></tr></table>
       <p>Yang dihitung cuma harga hari ke-7. Jatuh di hari ke-3 lalu balik lagi berarti nggak cair.</p>
       <p>Harga tiketnya pakai rumus Black-Scholes buat selisih put −20% dan −50%, dengan volatilitas tertinggi dari 30 hari, 90 hari, dan 80%, ditambah margin 25%. Per 24 Desember 2026 hasilnya $2,19.</p>`),
  },
  {
    id: "round", name: ["One round, step by step", "Satu putaran, langkah demi langkah"],
    body: () => say(
      `<ol><li><b>Codes.</b> Your browser makes one secret code per ticket and a public code from each. You save the secret ones in a file.</li>
       <li><b>Sale.</b> A batch sells for at most 24 hours. The contract accepts tickets only while it holds twice what it could owe.</li>
       <li><b>Start.</b> One start price is set for the whole batch. If ZEC moved more than 10% during the sale, everyone gets their money back instead.</li>
       <li><b>Day 7.</b> Anyone can send the signed prices. The contract works out the payout.</li>
       <li><b>Collect.</b> For 30 days you can prove you hold a ticket and name any address to receive the money.</li></ol>
       <p>On testnet the sale takes one minute and the seven days take two, and whoever finishes a batch picks the end price. The mainnet contract refuses any schedule other than one hour minimum and seven days.</p>`,
      `<ol><li><b>Kode.</b> Browser lu bikin satu kode rahasia per tiket, plus kode publik dari masing-masing. Yang rahasia lu simpan di file.</li>
       <li><b>Penjualan.</b> Satu rombongan dijual paling lama 24 jam. Kontrak cuma menerima tiket selama dia pegang dua kali lipat dari yang mungkin harus dibayar.</li>
       <li><b>Mulai.</b> Satu harga awal berlaku buat satu rombongan. Kalau ZEC bergerak lebih dari 10% selama penjualan, semua uang dikembalikan.</li>
       <li><b>Hari ke-7.</b> Siapa pun boleh mengirim harga yang sudah ditandatangani. Kontrak menghitung ganti ruginya.</li>
       <li><b>Ambil.</b> Selama 30 hari lu bisa membuktikan punya tiket dan menyebut alamat mana pun sebagai penerima.</li></ol>
       <p>Di testnet, penjualannya satu menit dan tujuh harinya dua menit, dan yang menyelesaikan rombongan boleh pilih harga akhirnya. Kontrak jaringan utama menolak jadwal selain minimal satu jam dan tujuh hari.</p>`),
  },
  {
    id: "privacy", name: ["What stays private", "Apa yang tetap rahasia"],
    body: () => say(
      `<p>Payung uses <a href="https://semaphore.pse.dev" target="_blank" rel="noopener noreferrer">Semaphore</a>, a zero-knowledge membership proof. The contract learns that the sender holds one of the batch’s tickets and that this ticket was not used before. It does not learn which one.</p>
       <h3>Public</h3><ul><li>How many tickets were bought in one purchase, and when.</li><li>The address that receives a payout and the account that pays its gas. Payung’s server can be that account.</li><li>For a ZEC payment: the amount, and which tickets it paid for. The sender stays hidden if the ZEC came from a shielded balance.</li><li>How many tickets were sold and collected.</li></ul>
       <h3>Not public</h3><ul><li>Which purchase a payout belongs to.</li><li>Your ZEC address, if you pay from a shielded one.</li></ul>
       <h3>What weakens it</h3><ul><li>Small batches. With three buyers, a random guess is right one time in three.</li><li>Collecting to, or paying gas from, an address already tied to you.</li><li>Collecting ten tickets in one transaction, which shows they share an owner. If only one purchase in the batch was that large, it also shows which one.</li><li>Collecting right after the batch ends, or several tickets in a row. The timing can tie them together.</li><li>The public BNB Chain node your browser reads from sees your internet address and the ticket codes you pay for. When Payung’s server sends the payout, the page does not show that node which used-ticket mark is yours.</li><li>Payung’s server sees the internet address of whoever pays with ZEC or lets it send a payout. It keeps no records, but you have to take our word for that. Your own wallet can send the payout instead.</li></ul>`,
      `<p>Payung pakai <a href="https://semaphore.pse.dev" target="_blank" rel="noopener noreferrer">Semaphore</a>, bukti keanggotaan tanpa membuka identitas. Kontrak tahu pengirimnya punya salah satu tiket di rombongan itu dan tiketnya belum pernah dipakai. Dia nggak tahu yang mana.</p>
       <h3>Kelihatan umum</h3><ul><li>Berapa tiket dalam satu pembelian, dan kapan.</li><li>Alamat penerima uang dan akun yang bayar gasnya. Akun itu bisa server Payung.</li><li>Kalau bayar pakai ZEC: jumlahnya, dan tiket mana yang dibayar. Pengirimnya tetap tersembunyi kalau ZEC-nya dari saldo privat.</li><li>Jumlah tiket yang terjual dan sudah diambil.</li></ul>
       <h3>Nggak kelihatan</h3><ul><li>Pencairan itu berasal dari pembelian yang mana.</li><li>Alamat ZEC lu, kalau bayarnya dari alamat privat.</li></ul>
       <h3>Yang bikin lemah</h3><ul><li>Rombongan kecil. Dengan tiga pembeli, tebakan asal pun benar satu dari tiga.</li><li>Mengambil ke alamat, atau bayar gas dari akun, yang sudah nyambung ke lu.</li><li>Mengambil sepuluh tiket dalam satu transaksi, karena kelihatan pemiliknya sama. Kalau cuma satu pembelian yang sebesar itu di rombongannya, ketahuan juga pembelian yang mana.</li><li>Mengambil begitu rombongan selesai, atau beberapa tiket berurutan. Waktunya bisa menyambungkan tiket-tiket itu.</li><li>Simpul umum BNB Chain yang dibaca browser lu bisa lihat alamat internet lu dan kode tiket yang lu bayar. Kalau server Payung yang mengirim pencairannya, halaman ini nggak memberi tahu simpul itu tanda tiket mana yang punya lu.</li><li>Server Payung bisa lihat alamat internet orang yang bayar pakai ZEC atau minta uangnya dikirim lewat server. Server itu nggak menyimpan catatan, tapi buat ini lu harus percaya sama kami. Pencairan juga bisa lu kirim dari dompet sendiri.</li></ul>`),
  },
  {
    id: "contracts", name: ["Contracts and addresses", "Kontrak dan alamat"],
    body: () => {
      const rows = (["PayungPool", deployment?.contracts.ZecDesk ? "ZecDesk" : "TestnetDesk", "Semaphore", "SemaphoreVerifier", "TestUSDT", "TestnetPriceSource"] as const).map((n) => `<tr><td>${n}</td><td>${at(n)}</td></tr>`).join("");
      return say(
        `<p>BSC Testnet, chain 97. Every address opens its verified source code.</p><table class="wide-table">${rows}</table>
         <ul><li><b>PayungPool</b> holds the money, the rules and the claims. The testnet and mainnet versions are the same contract.</li><li><b>PayBox</b> is a one-time address made for each purchase, so any wallet or swap service can pay.</li><li><b>PythMedian</b> takes the middle of five signed Pyth prices on mainnet. Pyth’s testnet contract rejects fresh data, so testnet uses a pretend price.</li><li><b>ZecDesk</b> owns the testnet pool and opens the owner’s buttons to everyone. It also works out one Zcash Testnet address per order, straight from the ticket codes, and turns a payment to it into tickets. A small server confirms that payment for the live site.</li></ul>${firstRound()}${proofRound()}`,
        `<p>BSC Testnet, jaringan 97. Tiap alamat membuka kode sumber yang sudah terverifikasi.</p><table class="wide-table">${rows}</table>
         <ul><li><b>PayungPool</b> memegang uang, aturan, dan pencairan. Versi testnet dan jaringan utama kontraknya sama.</li><li><b>PayBox</b> itu alamat sekali pakai buat tiap pembelian, jadi dompet atau layanan tukar mana pun bisa bayar.</li><li><b>PythMedian</b> mengambil harga tengah dari lima harga Pyth bertanda tangan di jaringan utama. Kontrak testnet Pyth menolak data baru, jadi testnet pakai harga mainan.</li><li><b>ZecDesk</b> memiliki kontrak testnet dan membuka tombol pemilik buat semua orang. Dia juga menghitung satu alamat Zcash Testnet buat tiap pesanan, langsung dari kode tiketnya, lalu mengubah pembayarannya jadi tiket. Server kecil yang melaporkan pembayarannya buat situs ini.</li></ul>${firstRound()}${proofRound()}`);
    },
  },
  {
    id: "security", name: ["Audit report", "Laporan audit"],
    body: () => say(
      `<p>This is our own review from 24 December 2026, extended the next day to cover ZEC payments. No outside firm has audited the contracts, and no review can promise that code is free of bugs.</p>
       <h3>What we did</h3><ul><li>Read all of our contracts and the server line by line, then wrote attacks against them.</li><li>${total} automated tests for the site contracts plus 36 tests for ZecProofDesk and Zcash SPV (116 Foundry tests total, all passing), plus 22 web unit tests and Playwright E2E tests (injected NoirWallet, ZIP-321 QR fallback, live SPV verification). They include random inputs, long random sequences that check the contract can always pay, real zero-knowledge proofs, and real Zcash Testnet headers and shielded transactions.</li><li>Broke the site contracts on purpose in 261 ways, one line at a time (252 caught, 9 equivalent), plus 19 of 19 mutations caught on ZecProofDesk.</li><li>Ran the Slither scanner. Its two high warnings are about calls to the price contract during start and settle. Every function that moves money shares one lock, so a call back in is refused.</li></ul>
       <h3>Found and fixed</h3><table><tr><th>Finding</th><th>Severity</th><th>Fix</th></tr>
       <tr><td>Anyone could turn an overpayment into extra tickets in a later batch</td><td>Medium</td><td>Each order becomes tickets once</td></tr>
       <tr><td>Holders lost the payout if no price arrived in three days</td><td>Design</td><td>Seven days, open to anyone</td></tr>
       <tr><td>Collecting needed an outside log service</td><td>Design</td><td>Codes are stored in the contract</td></tr>
       <tr><td>A copy of your public codes in a later batch could hide your real ticket in the app</td><td>Medium</td><td>The app checks every batch that holds them</td></tr>
       <tr><td>Closing the page after paying with ZEC could lose tickets that had no file</td><td>Medium</td><td>The order is kept in the browser before you pay</td></tr>
       <tr><td>The server accepted a ZEC payment after one block</td><td>Low</td><td>Three blocks</td></tr>
       <tr><td>Opening a ticket file told a public node which tickets belong together</td><td>Medium</td><td>The page no longer asks</td></tr>
       <tr><td>After a reload, the page offered to pay again for a ZEC order already paid</td><td>Medium</td><td>The payment is remembered for an hour</td></tr>
       <tr><td>No warning when every ticket in a batch was yours</td><td>Design</td><td>A warning, and one ticket per click by default</td></tr></table>
       <h3>Attacks that fail</h3><ul><li>Using a ticket twice, also with an altered proof or a disguised ticket mark.</li><li>Changing the recipient or the fee of someone else’s proof.</li><li>Burning someone’s proof on the public Semaphore contract to block them.</li><li>The owner withdrawing reserved money, or pausing payouts.</li></ul>
       <h3>Risks that remain</h3><ul><li>If nobody sends the day 7 price within seven days, holders only get the ticket price back. The provider gains from that, so a second party must be able to send it.</li><li>We rely on Pyth, USDT, Semaphore and its trusted setup.</li><li>A wrong token sent to a one-time address can’t be recovered.</li><li>One server confirms ZEC payments to the test contract. If its key leaks, someone could make test tickets without paying. Existing tickets and payouts stay safe.</li><li>If the server is off, your own wallet pays the gas for a payout and becomes visible.</li></ul>`,
      `<p>Ini pemeriksaan kami sendiri per 24 Desember 2026, ditambah jalur bayar ZEC besoknya. Belum ada pihak luar yang mengaudit kontraknya, dan pemeriksaan apa pun nggak bisa menjamin kode bebas celah.</p>
       <h3>Yang dilakukan</h3><ul><li>Baca semua kontrak dan server kami baris per baris, lalu bikin serangan buat tiap bagian.</li><li>${total} tes otomatis buat kontrak situs ditambah 36 tes buat ZecProofDesk dan SPV Zcash (total 116 tes Foundry, semuanya lulus), plus 22 tes unit web dan tes E2E Playwright (NoirWallet, fallback QR ZIP-321, dan verifikasi SPV langsung). Termasuk masukan acak, rangkaian acak panjang yang mengecek kontrak selalu sanggup bayar, bukti zero-knowledge asli, serta kepala blok dan transaksi privat Zcash Testnet asli.</li><li>Merusak kontrak situs dengan sengaja lewat 261 cara, satu baris demi satu baris (252 tertangkap, 9 setara), ditambah 19 dari 19 mutasi tertangkap di ZecProofDesk.</li><li>Menjalankan pemindai Slither. Dua peringatan tingginya soal panggilan ke kontrak harga waktu mulai dan selesai. Semua fungsi yang memindahkan uang pakai satu kunci yang sama, jadi panggilan balik ditolak.</li></ul>
       <h3>Ketemu dan diperbaiki</h3><table><tr><th>Temuan</th><th>Tingkat</th><th>Perbaikan</th></tr>
       <tr><td>Siapa pun bisa mengubah kelebihan bayar jadi tiket tambahan di rombongan berikutnya</td><td>Sedang</td><td>Satu pesanan jadi tiket sekali saja</td></tr>
       <tr><td>Pemegang tiket kehilangan ganti rugi kalau harga nggak datang dalam tiga hari</td><td>Desain</td><td>Tujuh hari, terbuka buat siapa pun</td></tr>
       <tr><td>Pengambilan butuh layanan pencatat luar</td><td>Desain</td><td>Kode disimpan di kontrak</td></tr>
       <tr><td>Salinan kode publik lu di rombongan lain bisa menutupi tiket aslinya di aplikasi</td><td>Sedang</td><td>Aplikasi mengecek semua rombongan yang memuatnya</td></tr>
       <tr><td>Menutup halaman setelah bayar ZEC bisa menghilangkan tiket yang nggak punya file</td><td>Sedang</td><td>Pesanannya disimpan di browser sebelum bayar</td></tr>
       <tr><td>Server menerima pembayaran ZEC setelah satu blok</td><td>Rendah</td><td>Tiga blok</td></tr>
       <tr><td>Membuka file tiket memberi tahu simpul umum tiket mana saja yang satu pemilik</td><td>Sedang</td><td>Halamannya nggak bertanya lagi</td></tr>
       <tr><td>Setelah dimuat ulang, halaman menawarkan bayar lagi buat pesanan ZEC yang sudah dibayar</td><td>Sedang</td><td>Pembayarannya diingat satu jam</td></tr>
       <tr><td>Nggak ada peringatan kalau semua tiket di rombongan itu punya lu</td><td>Desain</td><td>Ada peringatan, dan bawaannya satu tiket tiap klik</td></tr></table>
       <h3>Serangan yang gagal</h3><ul><li>Memakai tiket dua kali, termasuk dengan bukti yang diubah atau tanda tiket yang disamarkan.</li><li>Mengganti penerima atau ongkos di bukti orang lain.</li><li>Menghanguskan bukti orang di kontrak Semaphore umum supaya dia gagal ambil.</li><li>Pemilik menarik uang cadangan atau menahan pencairan.</li></ul>
       <h3>Risiko yang tersisa</h3><ul><li>Kalau harga hari ke-7 nggak dikirim dalam tujuh hari, pemegang tiket cuma dapat balik harga tiketnya. Penyedia dana untung dari situ, jadi harus ada pihak kedua yang bisa mengirim.</li><li>Kami bergantung pada Pyth, USDT, Semaphore, dan penyiapan kuncinya.</li><li>Token lain yang salah kirim ke alamat sekali pakai nggak bisa balik.</li><li>Satu server melaporkan pembayaran ZEC ke kontrak uji. Kalau kuncinya bocor, orang bisa bikin tiket uji tanpa bayar. Tiket dan pencairan yang sudah ada tetap aman.</li><li>Kalau servernya mati, dompet lu sendiri yang bayar gas pencairan dan jadi kelihatan.</li></ul>`),
  },
  {
    id: "faq", name: ["Questions", "Tanya jawab"],
    body: () => say(
      `<details open><summary>Who takes the other side?</summary><p>A provider locks USDT and keeps the ticket price when ZEC doesn’t crash. In the prototype that is us. The contract never owes more than half of what it holds.</p></details>
       <details><summary>What if I lose my ticket file?</summary><p>The money is lost to you. Nobody can restore the code, because nobody else ever had it.</p></details>
       <details><summary>Can you stop me from collecting?</summary><p>No. The owner can stop new sales. Payouts and refunds have no off switch.</p></details>
       <details><summary>Why not hide the number of tickets too?</summary><p>Identical tickets in packs of 1, 5 and 10 already hide exact holdings, and the code stays small enough to check.</p></details>
       <details><summary>Is this insurance or advice?</summary><p>Neither. It is a prototype. Rules on products like this differ by country and need a lawyer before real sales.</p></details>`,
      `<details open><summary>Siapa yang nanggung?</summary><p>Penyedia dana mengunci USDT dan dapat harga tiketnya kalau ZEC nggak jatuh. Di prototipe ini kami sendiri. Kontrak nggak pernah berutang lebih dari setengah uang yang dipegangnya.</p></details>
       <details><summary>Kalau file tiket gua hilang?</summary><p>Uangnya nggak bisa lu ambil. Kodenya nggak bisa dibalikin karena nggak pernah ada orang lain yang punya.</p></details>
       <details><summary>Kalian bisa nahan pencairan gua?</summary><p>Nggak. Pemilik bisa menghentikan penjualan baru. Pencairan dan pengembalian uang nggak punya tombol mati.</p></details>
       <details><summary>Kenapa jumlah tiketnya nggak disembunyikan juga?</summary><p>Tiket kembar dalam paket 1, 5, dan 10 sudah menutupi jumlah persisnya, dan kodenya tetap cukup kecil buat diperiksa.</p></details>
       <details><summary>Ini asuransi atau saran investasi?</summary><p>Bukan dua-duanya. Ini prototipe. Aturan produk kayak gini beda di tiap negara dan perlu dicek ahli hukum sebelum dijual beneran.</p></details>`),
  },
];

/**
 * Menu bagian: rel garis tipis di tepi kanan, daftarnya muncul di sebelahnya.
 * Jari: ketuk buat buka, atau tahan dan geser buat lompat. Mouse: arahkan buat buka, klik buat lompat.
 */
function rail(nav: HTMLElement) {
  const links = [...nav.querySelectorAll("a")];
  const ticks = links.map(() => el("i"));
  const button = el("button", { type: "button", className: "rail" },
    el("b", { ariaHidden: "true" }, "1"), el("span", { ariaHidden: "true" }, ...ticks), el("b", { ariaHidden: "true" }, String(links.length)));
  button.setAttribute("aria-controls", nav.id);
  button.setAttribute("aria-expanded", "false");
  const track = button.querySelector("span")!;
  let current = 0;
  let picked = 0;
  let from: number | null = null; // titik awal jari di rel
  let dragged = false;
  let wasOpen = false;

  const isOpen = () => nav.classList.contains("open");
  const pick = (i: number) => {
    picked = i;
    links.forEach((a, n) => a.style.setProperty("--far", String(Math.min(Math.abs(n - i), 3))));
    links.forEach((a, n) => a.classList.toggle("near", n === i));
    ticks.forEach((t, n) => t.classList.toggle("on", n === i));
  };
  const open = (yes: boolean) => {
    nav.classList.toggle("open", yes);
    button.setAttribute("aria-expanded", String(yes));
    pick(current);
  };
  const under = (y: number) => {
    const box = track.getBoundingClientRect();
    return Math.min(links.length - 1, Math.max(0, Math.floor(((y - box.top) / box.height) * links.length)));
  };

  button.addEventListener("pointerdown", (e) => {
    if (e.button || e.pointerType === "mouse") return;
    button.setPointerCapture(e.pointerId);
    from = e.clientY;
    dragged = false;
    wasOpen = isOpen();
    open(true);
  });
  button.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") return pick(under(e.clientY));
    if (from === null) return;
    if (Math.abs(e.clientY - from) > 6) dragged = true;
    if (dragged) pick(under(e.clientY));
  });
  button.addEventListener("pointerup", () => {
    if (from === null) return;
    from = null;
    if (dragged) links[picked]!.click();
    else if (wasOpen) open(false);
  });
  button.addEventListener("pointercancel", () => {
    from = null;
    open(false);
  });
  // Mouse boleh menyeberang dari rel ke daftarnya tanpa daftarnya keburu tutup.
  let leaving = 0;
  for (const part of [button, nav]) {
    part.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(leaving);
      if (!isOpen()) open(true);
    });
    part.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse") leaving = window.setTimeout(() => open(false), 160);
    });
  }
  // Dari keyboard atau pembaca layar tidak ada gerakan jari, jadi klik saja yang datang.
  button.addEventListener("click", (e) => {
    if ((e as PointerEvent).pointerType === "mouse") return links[picked]!.click();
    if (e.detail) return;
    open(!isOpen());
    if (isOpen()) links[current]!.focus({ preventScroll: true });
  });
  links.forEach((a, i) => {
    a.addEventListener("focus", () => isOpen() && pick(i));
    a.addEventListener("pointermove", (e) => e.pointerType === "mouse" && pick(i));
    a.addEventListener("click", () => open(false));
  });

  return {
    button,
    show(i: number) {
      current = i;
      button.ariaLabel = say(`Sections. You are at ${i + 1} of ${links.length}: ${DOCS[i]!.name[0]}`, `Daftar bagian. Lu di ${i + 1} dari ${links.length}: ${DOCS[i]!.name[1]}`);
      links.forEach((a, n) => (n === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
      if (!isOpen()) pick(i);
    },
    close(refocus = false) {
      if (!isOpen()) return;
      open(false);
      if (refocus) button.focus({ preventScroll: true });
    },
    has: (at: Node) => button.contains(at) || nav.contains(at),
  };
}

let built = false;
export function showDocs(part: string) {
  if (!built) {
    built = true;
    let menu: ReturnType<typeof rail> | undefined;
    let spy: IntersectionObserver | undefined;
    document.addEventListener("pointerdown", (e) => menu?.has(e.target as Node) || menu?.close());
    document.addEventListener("keydown", (e) => e.key === "Escape" && menu?.close(true));
    render(() => {
      const pages = DOCS.map((d) => {
        const page = el("section", { id: `doc-${d.id}` }, el("h2", {}, say(...d.name)));
        const body = el("div", { className: "prose" });
        body.innerHTML = d.body(); // teks tetap dari berkas ini
        page.append(body);
        return page;
      });
      const nav = el("nav", { className: "toc", id: "docs-toc", ariaLabel: say("Docs", "Dokumen") }, ...DOCS.map((d, i) =>
        el("a", { href: `/docs/${d.id}` }, say(...d.name), el("small", {}, el("span", {}, pages[i]!.querySelector("p, li")?.textContent ?? "")))));
      const next = (menu = rail(nav));
      $("docs").replaceChildren(
        el("div", { className: "wrap" }, el("h1", { className: "page" }, say("How Payung works.", "Cara kerja Payung.")), el("div", { className: "book" }, nav, el("article", {}, ...pages))),
        next.button);
      next.show(0);
      spy?.disconnect();
      spy = new IntersectionObserver((list) => {
        for (const e of list) if (e.isIntersecting) next.show(pages.indexOf(e.target as HTMLElement));
      }, { rootMargin: "-20% 0px -70% 0px" });
      pages.forEach((p) => spy!.observe(p));
    });
  }
  if (part) document.getElementById(`doc-${part}`)?.scrollIntoView();
}
