// Semua percakapan dengan kontrak di BSC Testnet. Dimuat hanya kalau dibutuhkan karena viem cukup besar.
import {
  createPublicClient, createWalletClient, custom, encodeFunctionData, fallback, http, parseAbi, parseEventLogs, zeroAddress,
  type EIP1193Provider, type Hex, type TransactionReceipt,
} from "viem";
import { bscTestnet } from "viem/chains";
import { deployment, proofDeployment, type Address } from "./deployment.ts";

export type DeskMode = "zecdesk" | "spv";

const ABI = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "struct Batch { uint8 state; uint64 openedAt; uint64 saleEndsAt; uint64 claimEndsAt; uint32 maxTickets; uint32 tickets; uint32 claimed; uint256 groupId; uint256 premium; uint256 startPrice; uint256 endPrice; uint256 payout; }",
  "struct SemaphoreProof { uint256 merkleTreeDepth; uint256 merkleTreeRoot; uint256 nullifier; uint256 message; uint256 scope; uint256[8] points; }",
  "struct ZcashProof { bytes blockHeader; uint256 txIndex; bytes32[] merklePath; bytes txHeader; bytes32 prevoutsDigest; bytes32 sequenceDigest; bytes outputs; bytes transparentTail; bytes rest; }",
  "event TicketsSold(uint256 indexed id, uint256 count)",
  "event PaidWithZecProof(uint256 indexed id, bytes32 indexed order, bytes32 indexed zcashTx, uint256 zats, bool shielded)",
  "function buy(Order order) returns (uint256 id)",
  "function buyWithZecProof(Order order, ZcashProof proof) returns (uint256 id)",
  "function checkPayment(Order order, ZcashProof proof) view returns (bytes32 zcashTx, uint256 zats, bool shielded)",
  "function submit(bytes raw) returns (uint256 added)",
  "function orderSalt(Order order) view returns (bytes32)",
  "function depositHash(Order order) view returns (bytes20)",
  "function zecPrice(uint256 tickets) view returns (uint64)",
  "function finish(uint256 id, uint256 endPrice)",
  "function claim(uint256 id, address to, address relayer, uint256 fee, SemaphoreProof proof)",
  "function getBatch(uint256 id) view returns (Batch)",
  "function getCommitments(uint256 id) view returns (uint256[])",
  "function batchCount() view returns (uint256)",
  "function reserved() view returns (uint256)",
  "function owed() view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function ticketUsed(uint256 id, uint256 nullifier) view returns (bool)",
  "error WrongState()", "error TooEarly()", "error TooLate()", "error BadTerms()", "error BadPack()",
  "error PremiumTooHigh()", "error SoldOut()", "error NotEnoughReserve()", "error SalesArePaused()", "error BadSignature()",
  "error WrongProofTarget()", "error TicketAlreadyUsed()", "error InvalidProof()", "error NothingToPay()",
  "error OrderAlreadyUsed()", "error Locked()", "error PriceNotSet()",
  "error NotEnoughZec()", "error NotConfirmed(uint256 confirmations)", "error NotInBlock()",
]);
const MULTI = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) payable returns (Result[])",
]);
const MULTICALL: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

export const PREMIUM = 2_190_000_000_000_000_000n; // sama dengan TestnetDesk.PREMIUM
export const START_PRICE = 72_830_000_000n; // sama dengan TestnetDesk.START_PRICE
export const TERM = 120; // detik, versi testnet dari 7 hari

const d = deployment!;
const urls = d.rpc ? [d.rpc] : ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet.drpc.org", "https://bsc-testnet-rpc.publicnode.com"];
const client = createPublicClient({
  chain: bscTestnet,
  batch: { multicall: true },
  transport: fallback(urls.map((u) => http(u, { timeout: 12_000, retryCount: 1 }))),
  pollingInterval: 1500,
});

function targets(mode: DeskMode = "zecdesk") {
  if (mode === "spv") {
    if (!proofDeployment) throw new Error("ZecProofDesk deployment missing");
    return {
      pool: { address: proofDeployment.contracts.PayungPool.address, abi: ABI } as const,
      desk: { address: proofDeployment.contracts.ZecProofDesk.address, abi: ABI } as const,
      headerChain: { address: proofDeployment.contracts.ZcashHeaderChain.address, abi: ABI } as const,
    };
  }
  return {
    pool: { address: d.contracts.PayungPool.address, abi: ABI } as const,
    desk: { address: (d.contracts.ZecDesk ?? d.contracts.TestnetDesk)!.address, abi: ABI } as const,
    headerChain: proofDeployment ? ({ address: proofDeployment.contracts.ZcashHeaderChain.address, abi: ABI } as const) : null,
  };
}

export type Phase = "sale" | "term" | "ready" | "settled" | "refunded" | "expired";
export interface Batch {
  id: number;
  phase: Phase;
  until: number; // detik Unix saat tahap ini berakhir
  tickets: number;
  claimed: number;
  max: number;
  startPrice: number;
  endPrice: number;
  payout: number;
  payoutRaw: bigint;
}

let ahead = 0; // selisih jam jaringan dengan jam perangkat
export const chainNow = () => Date.now() / 1000 + ahead;

async function syncClock() {
  const { timestamp } = await client.getBlock();
  const gap = Number(timestamp) - Date.now() / 1000;
  // Blok selalu sedikit tertinggal. Selisih kecil diabaikan.
  ahead = Math.abs(gap) > 4 ? gap : 0;
}

type Raw = { state: number; saleEndsAt: bigint; claimEndsAt: bigint; maxTickets: number; tickets: number; claimed: number; startPrice: bigint; endPrice: bigint; payout: bigint };
function shape(id: number, b: Raw): Batch {
  const now = chainNow();
  const sale = Number(b.saleEndsAt);
  const claim = Number(b.claimEndsAt);
  const phase: Phase =
    b.state === 3 || b.state === 4 ? (now > claim ? "expired" : b.state === 3 ? "settled" : "refunded")
    : now < sale ? "sale" : now < sale + TERM ? "term" : "ready";
  return {
    id, phase, tickets: b.tickets, claimed: b.claimed, max: b.maxTickets,
    until: phase === "sale" ? sale : phase === "term" ? sale + TERM : claim,
    startPrice: Number(b.startPrice) / 1e8, endPrice: Number(b.endPrice) / 1e8,
    payout: Number(b.payout) / 1e18, payoutRaw: b.payout,
  };
}

export const getBatch = async (id: number, mode: DeskMode = "zecdesk") => {
  await syncClock();
  const { pool } = targets(mode);
  return shape(id, await client.readContract({ ...pool, functionName: "getBatch", args: [BigInt(id)] }));
};
export const getMembers = async (id: number, mode: DeskMode = "zecdesk") =>
  (await client.readContract({ ...targets(mode).pool, functionName: "getCommitments", args: [BigInt(id)] })).map(String);

export interface Board {
  batches: Batch[]; // terbaru dulu
  total: number;
  locked: number;
  held: number;
  block: number;
}
export async function getBoard(count = 6, mode: DeskMode = "zecdesk"): Promise<Board> {
  const { pool } = targets(mode);
  const [, block, total, locked, held] = await Promise.all([
    syncClock(),
    client.getBlockNumber({ cacheTime: 0 }),
    client.readContract({ ...pool, functionName: "batchCount" }),
    client.readContract({ ...pool, functionName: "reserved" }),
    client.readContract({ address: d.contracts.TestUSDT.address, abi: ABI, functionName: "balanceOf", args: [pool.address] }),
  ]);
  const ids = Array.from({ length: Math.min(count, Number(total)) }, (_, i) => Number(total) - i);
  const raw = await Promise.all(ids.map((id) => client.readContract({ ...pool, functionName: "getBatch", args: [BigInt(id)] })));
  return { batches: raw.map((b, i) => shape(ids[i]!, b)), total: Number(total), locked: Number(locked) / 1e18, held: Number(held) / 1e18, block: Number(block) };
}

/**
 * Semua rombongan yang memuat seluruh kode publik ini, dari yang terlama. Bisa lebih dari satu:
 * kode publik terlihat semua orang, jadi orang lain bisa menyalinnya ke rombongan lain.
 */
export async function findBatches(commitments: string[], mode: DeskMode = "zecdesk"): Promise<number[]> {
  const { pool } = targets(mode);
  const total = Number(await client.readContract({ ...pool, functionName: "batchCount" }));
  const found: number[] = [];
  for (let top = total; top > Math.max(0, total - 3000); top -= 50) {
    const ids = Array.from({ length: Math.min(50, top) }, (_, i) => top - i);
    const lists = await Promise.all(ids.map((id) => getMembers(id, mode)));
    lists.forEach((l, i) => commitments.every((c) => l.includes(c)) && found.push(ids[i]!));
  }
  return found.sort((a, b) => a - b);
}

export const isUsed = (id: number, nullifier: string, mode: DeskMode = "zecdesk") =>
  client.readContract({ ...targets(mode).pool, functionName: "ticketUsed", args: [BigInt(id), BigInt(nullifier)] });
export const gasBalance = async (address: Address) => Number(await client.getBalance({ address })) / 1e18;
export const testMoney = async (address: Address) =>
  Number(await client.readContract({ address: d.contracts.TestUSDT.address, abi: ABI, functionName: "balanceOf", args: [address] })) / 1e18;

// ---------------------------------------------------------------- transaksi

export interface Signer {
  address: Address;
  provider: EIP1193Provider;
}
type Told = (stage: "sign" | "mine", hash?: Address) => void;

async function send(signer: Signer, call: Record<string, unknown>, told: Told): Promise<TransactionReceipt> {
  // Kalau dompet menolak dengan kode umum, viem mencoba wallet_sendTransaction dan
  // melaporkan "metode tidak didukung". Alasan asli dari dompetnya yang harus sampai ke pengguna.
  let refused: unknown;
  const provider = {
    request: async (r: { method: string }) => {
      if (r.method === "wallet_sendTransaction" && refused) throw refused;
      try {
        return await signer.provider.request(r as never);
      } catch (e) {
        if (r.method === "eth_sendTransaction") refused = e;
        throw e;
      }
    },
  };
  const wallet = createWalletClient({ account: signer.address, chain: bscTestnet, transport: custom(provider, { retryCount: 0 }) });
  const { request } = await client.simulateContract({ ...call, account: signer.address } as never);
  told("sign");
  const hash = await wallet.writeContract(request as never);
  told("mine", hash);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error("reverted");
  return receipt;
}

export async function buy(signer: Signer, commitments: string[], told: Told, mode: DeskMode = "zecdesk") {
  const { desk } = targets(mode);
  const order = {
    commitments: commitments.map(BigInt),
    maxPremium: PREMIUM,
    expiresAt: BigInt(Math.floor(chainNow()) + 3600),
    refundKey: signer.address,
  };
  const call = { ...desk, functionName: "buy", args: [order] } as const;
  // Rombongan bisa berganti selagi dompet menunggu persetujuan, dan membuka yang baru butuh gas lebih banyak.
  const gas = (await client.estimateContractGas({ ...call, account: signer.address })) * 5n / 4n + 200_000n;
  const receipt = await send(signer, { ...call, gas }, told);
  const [sold] = parseEventLogs({ abi: ABI, eventName: "TicketsSold", logs: receipt.logs });
  if (!sold) throw new Error("rombongan tidak ketemu");
  return { tx: receipt.transactionHash, batch: Number(sold.args.id) };
}

/** Isi pesanan ZEC hanya bergantung pada tiketnya, jadi bisa disusun ulang dari file tiket. Sama dengan api/relay.ts. */
export const zecOrder = (commitments: string[]) => ({
  commitments: commitments.map(BigInt),
  maxPremium: PREMIUM,
  expiresAt: 4_102_444_800n,
  refundKey: "0x000000000000000000000000000000000000dEaD" as Address,
});

/** Alamat setor, salt pesanan, dan harga pesanan ini, dihitung langsung oleh kontrak di BSC Testnet. */
export async function zecDeposit(
  commitments: string[],
  mode: DeskMode = "zecdesk",
): Promise<{ hash: string; zats: bigint; salt: string; proofHash?: string; deskAddress: Address; poolAddress: Address }> {
  const order = zecOrder(commitments);
  const { desk, pool } = targets(mode);
  const spvDesk = proofDeployment?.contracts.ZecProofDesk.address;
  const [hash, zats, salt, proofHash] = await Promise.all([
    client.readContract({ ...desk, functionName: "depositHash", args: [order] }),
    client.readContract({ ...desk, functionName: "zecPrice", args: [BigInt(commitments.length)] }),
    client.readContract({ ...pool, functionName: "orderSalt", args: [order] }),
    mode === "zecdesk" && spvDesk
      ? client.readContract({ address: spvDesk, abi: ABI, functionName: "depositHash", args: [order] }).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  return { hash, zats, salt, proofHash: mode === "spv" ? hash : proofHash, deskAddress: desk.address, poolAddress: pool.address };
}

export interface ZcashProofInput {
  blockHeader: Hex;
  txIndex: bigint | number | string;
  merklePath: Hex[];
  txHeader: Hex;
  prevoutsDigest: Hex;
  sequenceDigest: Hex;
  outputs: Hex;
  transparentTail: Hex;
  rest: Hex;
}

function toContractProof(proof: ZcashProofInput) {
  return {
    blockHeader: proof.blockHeader,
    txIndex: BigInt(proof.txIndex),
    merklePath: proof.merklePath,
    txHeader: proof.txHeader,
    prevoutsDigest: proof.prevoutsDigest,
    sequenceDigest: proof.sequenceDigest,
    outputs: proof.outputs,
    transparentTail: proof.transparentTail,
    rest: proof.rest,
  };
}

/** Verify a Zcash payment proof directly against `ZecProofDesk.checkPayment(order, proof)` (read-only eth_call). */
export async function checkZecProofPayment(commitments: string[], proof: ZcashProofInput) {
  const { desk } = targets("spv");
  const [zcashTx, zats, shielded] = await client.readContract({
    ...desk,
    functionName: "checkPayment",
    args: [zecOrder(commitments), toContractProof(proof)],
  });
  return { zcashTx, zats, shielded };
}

/** Permissionless SPV ticket mint via `ZecProofDesk.buyWithZecProof(order, proof)` from any BNB wallet. */
export async function buyWithZecProof(signer: Signer, commitments: string[], proof: ZcashProofInput, told: Told) {
  const { desk, pool } = targets("spv");
  const order = zecOrder(commitments);
  const contractProof = toContractProof(proof);
  const call = { ...desk, functionName: "buyWithZecProof", args: [order, contractProof] } as const;
  const gas = (await client.estimateContractGas({ ...call, account: signer.address })) * 5n / 4n + 200_000n;
  const receipt = await send(signer, { ...call, gas }, told);
  const [paid] = parseEventLogs({ abi: ABI, eventName: "PaidWithZecProof", logs: receipt.logs });
  const [sold] = parseEventLogs({ abi: ABI, eventName: "TicketsSold", logs: receipt.logs.filter((l) => l.address.toLowerCase() === pool.address.toLowerCase()) });
  const batch = paid ? Number(paid.args.id) : sold ? Number(sold.args.id) : 0;
  if (!batch) throw new Error("rombongan tidak ketemu");
  return { tx: receipt.transactionHash, batch, zcashTx: paid?.args.zcashTx };
}

/** Permissionlessly submit raw 1487-byte Zcash block headers to `ZcashHeaderChain.submit(bytes)`. */
export async function submitZcashHeaders(signer: Signer, rawHeaders: Hex, told: Told): Promise<Address> {
  const { headerChain } = targets("spv");
  if (!headerChain) throw new Error("ZcashHeaderChain deployment missing");
  const call = { ...headerChain, functionName: "submit", args: [rawHeaders] } as const;
  const gas = (await client.estimateContractGas({ ...call, account: signer.address })) * 5n / 4n + 150_000n;
  return (await send(signer, { ...call, gas }, told)).transactionHash;
}

/** `ratio` adalah harga akhir dibagi harga awal. Di testnet siapa pun boleh memilihnya. */
export const finish = async (signer: Signer, id: number, ratio: number, told: Told, mode: DeskMode = "zecdesk") =>
  void await send(signer, { ...targets(mode).desk, functionName: "finish", args: [BigInt(id), (START_PRICE * BigInt(Math.round(ratio * 1e6))) / 1_000_000n] }, told);

export interface Proof {
  depth: number;
  root: string;
  nullifier: string;
  message: string;
  scope: string;
  points: string[];
}
export async function claim(signer: Signer, id: number, to: Address, proofs: Proof[], told: Told, mode: DeskMode = "zecdesk"): Promise<Address> {
  const { pool } = targets(mode);
  const args = proofs.map((p) => [BigInt(id), to, zeroAddress, 0n, {
    merkleTreeDepth: BigInt(p.depth), merkleTreeRoot: BigInt(p.root), nullifier: BigInt(p.nullifier),
    message: BigInt(p.message), scope: BigInt(p.scope), points: p.points.map(BigInt),
  }] as never);
  if (args.length === 1) return (await send(signer, { ...pool, functionName: "claim", args: args[0]! }, told)).transactionHash;
  const calls = args.map((a) => ({ target: pool.address, allowFailure: false, callData: encodeFunctionData({ abi: ABI, functionName: "claim", args: a }) }));
  return (await send(signer, { address: MULTICALL, abi: MULTI, functionName: "aggregate3", args: [calls] }, told)).transactionHash;
}
