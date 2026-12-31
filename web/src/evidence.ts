// Pemeriksaan bukti langsung ke jaringan: dipakai halaman /proof dan perintah `npm run check`.
// Tidak butuh dompet dan tidak lewat server Payung. Semua panggilan hanya membaca.
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, decodeFunctionData, getAddress, http, parseAbi, parseEventLogs,
  type Hex, type PublicClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import { deployment, proofDeployment, SCAN, short, type Address } from "./deployment.ts";
import { depositAddress, zatsToZec, zcashTx } from "./zec.ts";
import { getZcashTx, paidTo } from "./zcash-tx.ts";

const ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct Batch { uint8 state; uint64 openedAt; uint64 saleEndsAt; uint64 claimEndsAt; uint32 maxTickets; uint32 tickets; uint32 claimed; uint256 groupId; uint256 premium; uint256 startPrice; uint256 endPrice; uint256 payout; }",
  "struct SemaphoreProof { uint256 merkleTreeDepth; uint256 merkleTreeRoot; uint256 nullifier; uint256 message; uint256 scope; uint256[8] points; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "event TicketsSold(uint256 indexed id, uint256 count)",
  "event BatchSettled(uint256 indexed id, uint256 endPrice, uint256 payout)",
  "event TicketClaimed(uint256 indexed id, uint256 nullifier, address to, uint256 amount)",
  "event PaidWithZec(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint64 zats)",
  "event PaidWithZecProof(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint256 zats, bool shielded)",
  "function claim(uint256 id, address to, address relayer, uint256 fee, SemaphoreProof proof)",
  "function buyWithZec(Order order, bytes32 zcashTx, uint64 zats, bytes signature) returns (uint256 id)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
  "function depositHash(Order order) view returns (bytes20)",
  "function tipHeight() view returns (uint256)",
  "function canonical(uint256 height) view returns (bytes32)",
  "function confirmations(bytes32 blockHash) view returns (uint256)",
  "function getBatch(uint256 id) view returns (Batch)",
  "function payoutFor(uint256 startPrice, uint256 endPrice) pure returns (uint256)",
  "function ticketUsed(uint256 id, uint256 nullifier) view returns (bool)",
  "function reserved() view returns (uint256)",
  "function owed() view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "error WrongState()", "error TooLate()", "error WrongProofTarget()", "error TicketAlreadyUsed()", "error InvalidProof()", "error NothingToPay()",
]);

type Two = [en: string, id: string];
export interface Finding {
  ok: boolean;
  text: Two;
  links?: { name: Two; url: string }[];
}
export interface Check {
  title: Two;
  run: () => Promise<Finding>;
}

const d = deployment!;
const pd = proofDeployment;
const pool = { address: d.contracts.PayungPool.address, abi: ABI } as const;
const desk = d.contracts.ZecDesk?.address;
const proofDesk = pd?.contracts.ZecProofDesk.address;
const urls = d.rpc ? [d.rpc] : ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org", "https://bsc-testnet-rpc.publicnode.com"];
const nodes = urls.map((u) => createPublicClient({ chain: bscTestnet, batch: { multicall: true }, transport: http(u, { timeout: 12_000, retryCount: 1 }) }));

/** Node publik kadang lupa transaksi lama, jadi yang gagal dicoba ke node berikutnya. Penolakan kontrak bukan kegagalan. */
async function ask<T>(run: (node: PublicClient) => Promise<T>): Promise<T> {
  let last: unknown;
  for (const node of nodes)
    try {
      return await run(node as PublicClient);
    } catch (e) {
      if (revertName(e)) throw e;
      last = e;
    }
  throw last;
}
const revertName = (e: unknown) => {
  const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
  return r ? ((r as ContractFunctionRevertedError).data?.errorName ?? "Reverted") : null;
};
const receipt = (hash: Hex) => ask((n) => n.getTransactionReceipt({ hash }));
const input = async (hash: Hex) => (await ask((n) => n.getTransaction({ hash }))).input;
/** Kejadian hanya dihitung kalau keluar dari kontrak kita dan transaksinya berhasil. */
async function events<const N extends "TicketsSold" | "BatchSettled" | "TicketClaimed" | "PaidWithZec" | "PaidWithZecProof">(hash: Hex, eventName: N, from: Address) {
  const r = await receipt(hash);
  if (r.status !== "success") return [];
  return parseEventLogs({ abi: ABI, eventName, logs: r.logs.filter((l) => getAddress(l.address) === getAddress(from)) });
}

const money = (n: bigint) => (Number(n) / 1e18).toFixed(2);
const txLink = (name: Two, hash: string) => ({ name, url: `${SCAN}/tx/${hash}` });
const same = (en: string): Two => [en, en];

const buys = (d.round.buys ?? []) as Hex[];
const claims = (d.round.claims ?? []) as { tx: Hex; to: Address }[];
const batch = BigInt(d.round.batch ?? 0);

/** Putar ulang isi klaim lama sebagai percobaan curang. Hanya simulasi, tidak ada yang dikirim. */
async function cheat(change: (args: readonly unknown[]) => readonly unknown[]): Promise<string | null> {
  const { args } = decodeFunctionData({ abi: ABI, data: await input(claims[0]!.tx) });
  try {
    await ask((n) => n.simulateContract({ ...pool, functionName: "claim", args: change(args as readonly unknown[]) as never }));
    return null;
  } catch (e) {
    const name = revertName(e);
    if (!name) throw e;
    return name;
  }
}
const refused = (name: string | null, hoped: string, en: string, id: string): Finding => {
  // Sesudah 30 hari kontrak menolak semua klaim lebih dulu karena waktunya habis.
  if (name === "TooLate") return { ok: true, text: [`Refused: the 30 days to collect are over (${name}).`, `Ditolak: waktu 30 hari buat mengambil sudah habis (${name}).`] };
  return { ok: name === hoped, text: name ? [`${en} The contract answered ${name}.`, `${id} Jawaban kontrak: ${name}.`] : ["The contract would accept this. That is a bug.", "Kontraknya menerima ini. Berarti ada celah."] };
};

export const checks: Check[] = !buys.length || !claims.length || !d.round.finish ? [] : [
  {
    title: ["The source code is public and matches", "Kode sumbernya terbuka dan cocok"],
    run: async () => {
      const list = Object.entries(d.contracts) as [string, { address: Address }][];
      const found = await Promise.all(list.map(async ([, c]) => {
        const r = await fetch(`https://sourcify.dev/server/v2/contract/97/${c.address}`, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok && r.status !== 404) throw new Error(`Sourcify ${r.status}`);
        return ((await r.json()) as { match?: string }).match === "exact_match";
      }));
      const n = found.filter(Boolean).length;
      return {
        ok: n === list.length,
        text: [`Sourcify reports an exact match for ${n} of ${list.length} contracts.`, `Sourcify melaporkan cocok persis buat ${n} dari ${list.length} kontrak.`],
        links: list.slice().sort(([a], [b]) => Number(b === "PayungPool") - Number(a === "PayungPool")).map(([name, c]) => ({ name: same(name), url: `https://repo.sourcify.dev/97/${c.address}` })),
      };
    },
  },
  {
    title: ["Tickets were bought", "Tiketnya dibeli"],
    run: async () => {
      const sold = (await Promise.all(buys.map((h) => events(h, "TicketsSold", pool.address)))).flat().filter((e) => e.args.id === batch);
      const n = sold.reduce((sum, e) => sum + Number(e.args.count), 0);
      return {
        ok: sold.length === buys.length,
        text: [`${sold.length} purchases put ${n} tickets into batch ${batch}.`, `${sold.length} pembelian memasukkan ${n} tiket ke rombongan ${batch}.`],
        links: buys.map((h, i) => txLink([`Purchase ${i + 1}`, `Pembelian ${i + 1}`], h)),
      };
    },
  },
  {
    title: ["The payout follows the formula", "Ganti ruginya sesuai rumus"],
    run: async () => {
      const [done] = await events(d.round.finish as Hex, "BatchSettled", pool.address);
      const b = await ask((n) => n.readContract({ ...pool, functionName: "getBatch", args: [batch] }));
      const right = await ask((n) => n.readContract({ ...pool, functionName: "payoutFor", args: [b.startPrice, b.endPrice] }));
      const start = Number(b.startPrice) / 1e8;
      const end = Number(b.endPrice) / 1e8;
      // Rumus yang sama dihitung di sini, bukan cuma ditanyakan ke kontrak.
      const mine = Math.min(30, Math.max(0, 80 - (100 * end) / start));
      const drop = ((1 - end / start) * 100).toFixed(1);
      return {
        ok: done?.args.id === batch && done.args.payout === b.payout && b.payout === right && Math.abs(Number(b.payout) / 1e18 - mine) < 1e-6,
        text: [`The pretend price fell ${drop}%, so each ticket pays $${money(b.payout)}. The contract and this page get the same number.`, `Harga mainannya turun ${drop}%, jadi tiap tiket cair $${money(b.payout)}. Hitungan kontrak dan halaman ini sama.`],
        links: [txLink(["Settlement", "Penyelesaian"], d.round.finish!)],
      };
    },
  },
  {
    title: ["Payouts reached brand-new addresses", "Uangnya sampai ke alamat baru"],
    run: async () => {
      const got = await Promise.all(claims.map(async (c) => {
        const [paid] = await events(c.tx, "TicketClaimed", pool.address);
        const nonce = await ask((n) => n.getTransactionCount({ address: c.to }));
        return { ok: Boolean(paid) && getAddress(paid!.args.to) === getAddress(c.to), fresh: nonce === 0, amount: paid?.args.amount ?? 0n };
      }));
      return {
        ok: got.every((g) => g.ok),
        text: [
          `${got.length} payouts of $${money(got[0]!.amount)}. ${got.every((g) => g.fresh) ? "Neither address has ever sent a transaction. " : ""}A payout names no ticket and no purchase.`,
          `${got.length} pencairan, masing-masing $${money(got[0]!.amount)}. ${got.every((g) => g.fresh) ? "Alamat penerimanya belum pernah mengirim transaksi. " : ""}Pencairan nggak menyebut tiket atau pembelian mana pun.`,
        ],
        links: claims.map((c, i) => txLink([`Payout ${i + 1}`, `Pencairan ${i + 1}`], c.tx)),
      };
    },
  },
  {
    title: ["Try to collect the same ticket twice", "Coba ambil tiket yang sama dua kali"],
    run: async () => refused(await cheat((a) => a), "TicketAlreadyUsed", "We just replayed payout 1.", "Barusan pencairan 1 diputar ulang."),
  },
  {
    title: ["Try to redirect someone else’s payout", "Coba belokkan pencairan orang lain"],
    run: async () => refused(await cheat((a) => [a[0], "0x000000000000000000000000000000000000dEaD", ...a.slice(2)]), "WrongProofTarget",
      "We just swapped the address in payout 1.", "Barusan alamat di pencairan 1 diganti."),
  },
  {
    title: ["The contract can pay what it owes", "Kontraknya sanggup membayar utangnya"],
    run: async () => {
      const [held, locked, owed] = await Promise.all([
        ask((n) => n.readContract({ address: d.contracts.TestUSDT.address, abi: ABI, functionName: "balanceOf", args: [pool.address] })),
        ask((n) => n.readContract({ ...pool, functionName: "reserved" })),
        ask((n) => n.readContract({ ...pool, functionName: "owed" })),
      ]);
      return {
        ok: held >= locked + owed,
        text: [`It holds $${money(held)} in test dollars. Tickets could claim at most $${money(locked + owed)} right now.`, `Dia pegang $${money(held)} dolar mainan. Yang bisa ditagih tiket sekarang paling banyak $${money(locked + owed)}.`],
        links: [{ name: ["Contract", "Kontrak"], url: `${SCAN}/address/${pool.address}` }],
      };
    },
  },
];

type ZecRound = { buy: Hex; finish: Hex; claim: Hex };
/** Putaran yang dibayar ZEC dan sudah dicatat tim. Pembayaran lain bisa diperiksa lewat kotak isian. */
export const zecChecks: Check[] = ((d.round.zec ?? []) as ZecRound[]).flatMap((r): Check[] => [
  { title: ["A ZEC payment became a ticket", "Pembayaran ZEC jadi tiket"], run: () => checkZec(r.buy) },
  { title: ["That ticket paid out", "Tiket itu cair"], run: () => checkZecPayout(r) },
]);

/** Pemeriksaan meja SPV tanpa server (ZecProofDesk + ZcashHeaderChain) di BSC Testnet. */
export const proofChecks: Check[] = !pd ? [] : [
  {
    title: ["Trustless ZEC verifier source matches", "Kode pemeriksa ZEC tanpa server cocok"],
    run: async () => {
      const list = Object.entries(pd.contracts) as [string, { address: Address }][];
      const found = await Promise.all(list.map(async ([, c]) => {
        const r = await fetch(`https://sourcify.dev/server/v2/contract/97/${c.address}`, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok && r.status !== 404) throw new Error(`Sourcify ${r.status}`);
        return ((await r.json()) as { match?: string }).match === "exact_match";
      }));
      const n = found.filter(Boolean).length;
      return {
        ok: n === list.length,
        text: [
          `Sourcify reports an exact match for ${n} of ${list.length} SPV contracts (ZcashHeaderChain, ZecProofDesk and its PayungPool).`,
          `Sourcify melaporkan cocok persis buat ${n} dari ${list.length} kontrak SPV (ZcashHeaderChain, ZecProofDesk, dan PayungPool-nya).`,
        ],
        links: list.map(([name, c]) => ({ name: same(name), url: `https://repo.sourcify.dev/97/${c.address}` })),
      };
    },
  },
  {
    title: ["Zcash block headers verified on BNB Chain", "Kepala blok Zcash diperiksa di BNB Chain"],
    run: async () => {
      const headerChain = { address: pd.contracts.ZcashHeaderChain.address, abi: ABI } as const;
      const targetBlock = BigInt(pd.round.zcashBlock);
      const [tip, blockHash] = await Promise.all([
        ask((n) => n.readContract({ ...headerChain, functionName: "tipHeight" })),
        ask((n) => n.readContract({ ...headerChain, functionName: "canonical", args: [targetBlock] })),
      ]);
      const confs = blockHash !== "0x0000000000000000000000000000000000000000000000000000000000000000"
        ? await ask((n) => n.readContract({ ...headerChain, functionName: "confirmations", args: [blockHash] }))
        : 0n;
      const headersTx = pd.headers[0]?.tx;
      return {
        ok: confs >= 6n && tip >= targetBlock + 5n,
        text: [
          `ZcashHeaderChain reached height ${tip} from checkpoint ${pd.checkpoint}. Zcash block ${pd.round.zcashBlock} has ${confs} on-chain Equihash confirmations (6 required).`,
          `ZcashHeaderChain mencapai tinggi ${tip} dari titik awal ${pd.checkpoint}. Blok Zcash ${pd.round.zcashBlock} punya ${confs} konfirmasi Equihash di kontrak (minimal 6).`,
        ],
        links: [
          ...(headersTx ? [txLink(["18 headers tx", "Transaksi 18 header"], headersTx)] : []),
          { name: same("ZcashHeaderChain"), url: `${SCAN}/address/${pd.contracts.ZcashHeaderChain.address}` },
        ],
      };
    },
  },
  {
    title: ["Shielded ZEC payment proved without a server", "Pembayaran ZEC privat terbukti tanpa server"],
    run: async () => {
      const proofPool = pd.contracts.PayungPool.address;
      const [checked, [done], [paid]] = await Promise.all([
        checkZec(pd.round.buy),
        events(pd.round.finish, "BatchSettled", proofPool),
        events(pd.round.claim, "TicketClaimed", proofPool),
      ]);
      const claimOk = Boolean(done && paid) && paid!.args.amount === done!.args.payout && getAddress(paid!.args.to) === getAddress(pd.round.to);
      return {
        ok: checked.ok && claimOk,
        text: checked.ok && claimOk
          ? [
              `ZecProofDesk verified shielded tx ${short(pd.round.zcashTx)} directly from Zcash block ${pd.round.zcashBlock} with no server signature, issued the ticket, and paid $${money(paid!.args.amount)} to ${short(paid!.args.to)}.`,
              `ZecProofDesk memeriksa transaksi privat ${short(pd.round.zcashTx)} langsung dari blok Zcash ${pd.round.zcashBlock} tanpa tanda tangan server, membuat tiketnya, lalu mencairkan $${money(paid!.args.amount)} ke ${short(paid!.args.to)}.`,
            ]
          : checked.text,
        links: [
          ...(checked.links ?? []),
          txLink(["SPV payout", "Pencairan SPV"], pd.round.claim),
        ],
      };
    },
  },
];

/** Pencairan sengaja tidak menyebut pembelian. Di sini tetap pasti, karena rombongannya cuma berisi satu tiket. */
async function checkZecPayout(r: ZecRound): Promise<Finding> {
  const [[sold], [done], [paid]] = await Promise.all([
    events(r.buy, "TicketsSold", pool.address),
    events(r.finish, "BatchSettled", pool.address),
    events(r.claim, "TicketClaimed", pool.address),
  ]);
  const links = [txLink(["Settlement", "Penyelesaian"], r.finish), txLink(["Payout", "Pencairan"], r.claim)];
  if (!sold || !done || !paid) return { ok: false, links, text: ["One of the three steps is missing on BSC Testnet.", "Salah satu dari tiga langkahnya nggak ada di BSC Testnet."] };
  const id = sold.args.id;
  const b = await ask((n) => n.readContract({ ...pool, functionName: "getBatch", args: [id] }));
  return {
    ok: done.args.id === id && paid.args.id === id && Number(b.tickets) === 1 && paid.args.amount === done.args.payout,
    links,
    text: [
      `$${money(paid.args.amount)} in test dollars went to ${short(paid.args.to)}. Batch ${id} held only this ticket, so the link is obvious here. In a full batch, a payout does not show which purchase it came from.`,
      `$${money(paid.args.amount)} dolar mainan masuk ke ${short(paid.args.to)}. Rombongan ${id} cuma berisi tiket ini, jadi hubungannya kelihatan. Di rombongan yang ramai, pencairan nggak menunjukkan asal pembeliannya.`,
    ],
  };
}

/** Cocokkan satu pembelian di BSC Testnet dengan pembayarannya di Zcash Testnet (ZecDesk atau ZecProofDesk). */
export async function checkZec(hash: string): Promise<Finding> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return { ok: false, text: ["That is not a transaction number. It starts with 0x and has 64 more characters.", "Itu bukan nomor transaksi. Harusnya diawali 0x dan diikuti 64 karakter."] };
  if (!desk && !proofDesk) return { ok: false, text: ["ZEC payments are not installed here.", "Pembayaran ZEC belum terpasang di sini."] };
  const [paidServer, paidProof] = await Promise.all([
    desk ? events(hash as Hex, "PaidWithZec", desk).catch(() => null) : Promise.resolve([]),
    proofDesk ? events(hash as Hex, "PaidWithZecProof", proofDesk).catch(() => null) : Promise.resolve([]),
  ]);
  if (paidServer === null && paidProof === null) return { ok: false, text: ["BSC Testnet does not know this transaction.", "BSC Testnet nggak mengenal transaksi ini."] };
  const viaProof = Boolean(paidProof?.[0]);
  const event = viaProof ? paidProof![0]! : paidServer?.[0];
  if (!event) return { ok: false, text: ["This transaction did not buy a ticket with ZEC.", "Transaksi ini bukan pembelian tiket pakai ZEC."], links: [txLink(["Open it", "Buka"], hash)] };
  const targetDesk = viaProof ? proofDesk! : desk!;
  const { zcashTx: zcash, zats, id } = event.args;
  const call = decodeFunctionData({ abi: ABI, data: await input(hash as Hex) });
  if (call.functionName !== "buyWithZec" && call.functionName !== "buyWithZecProof") throw new Error("isi transaksi tidak dikenal");
  const deposit = await ask((n) => n.readContract({ address: targetDesk, abi: ABI, functionName: "depositHash", args: [call.args[0]] }));
  const tx = await getZcashTx(zcash);
  const got = paidTo(tx, deposit);
  const address = depositAddress(deposit);
  const links = [txLink(["Tickets on BSC", "Tiket di BSC"], hash), { name: ["Payment on Zcash", "Pembayaran di Zcash"] as Two, url: zcashTx(zcash.slice(2)) }];
  if (!tx.height || got < zats || !got)
    return { ok: false, links, text: [`The contract counted ${zatsToZec(zats)} test ZEC, but Zcash Testnet shows ${zatsToZec(got)} at ${short(address)}.`, `Kontrak mencatat ${zatsToZec(zats)} ZEC mainan, tapi di Zcash Testnet ${short(address)} cuma menerima ${zatsToZec(got)}.`] };
  const hidden = tx.shielded;
  const modeNote = viaProof
    ? [
        "Verified directly on-chain by ZecProofDesk without a server signature.",
        "Diperiksa langsung di kontrak oleh ZecProofDesk tanpa tanda tangan server.",
      ]
    : ["", ""];
  return {
    ok: true, links,
    text: [
      `${zatsToZec(got)} test ZEC reached ${short(address)}, the address the contract made for this order, in Zcash block ${tx.height}. It became tickets in batch ${id}. ${hidden ? "The money came from a shielded balance, so no sender address is shown." : "It did not come from a shielded balance, so its source is visible."}${modeNote[0] ? ` ${modeNote[0]}` : ""}`,
      `${zatsToZec(got)} ZEC mainan sampai di ${short(address)}, alamat yang dibuat kontrak khusus buat pesanan ini, di blok Zcash ${tx.height}. Jadi tiket di rombongan ${id}. ${hidden ? "Uangnya keluar dari saldo privat, jadi alamat pengirimnya nggak kelihatan." : "Uangnya bukan dari saldo privat, jadi asalnya kelihatan."}${modeNote[1] ? ` ${modeNote[1]}` : ""}`,
    ],
  };
}
