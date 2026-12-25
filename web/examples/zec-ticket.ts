// Contoh buat pengembang lain: jual tiket Payung dengan ZEC mainan. Jalankan `npm run example`.
// Tanpa kunci dan tanpa dompet. Panduannya di docs/INTEGRATION.md.
import { Identity } from "@semaphore-protocol/identity";
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { bscTestnet } from "viem/chains";
import deployment from "../src/deployment.json" with { type: "json" };
import { depositAddress, zatsToZec } from "../src/zec.ts";

const SERVER = "https://payung-zec.vercel.app/api/relay";
const desk = deployment.contracts.ZecDesk.address as Address;
const abi = parseAbi([
  "struct Order { uint256[] commitments; uint256 maxPremium; uint64 expiresAt; address refundKey; }",
  "function depositHash(Order order) view returns (bytes20)",
  "function zecPrice(uint256 tickets) view returns (uint64)",
]);
const chain = createPublicClient({ chain: bscTestnet, transport: http("https://bsc-testnet-rpc.publicnode.com") });

// 1. Kode rahasia tiket. Siapa pun yang memegangnya bisa mencairkan tiketnya.
const secret = new Identity();
const commitments = [secret.commitment];

// 2. Alamat setor dan harganya, langsung dari kontrak.
const order = {
  commitments,
  maxPremium: 2_190_000_000_000_000_000n,
  expiresAt: 4_102_444_800n,
  refundKey: "0x000000000000000000000000000000000000dEaD",
} as const;
const [hash, zats] = await Promise.all([
  chain.readContract({ address: desk, abi, functionName: "depositHash", args: [order] }),
  chain.readContract({ address: desk, abi, functionName: "zecPrice", args: [1n] }),
]);
console.log("Ticket secret (keep it): ", secret.export());
console.log("Send exactly:            ", zatsToZec(zats), "TAZ");
console.log("To this address:         ", depositAddress(hash));

// 3. Server mencari pembayarannya, lalu membuat tiketnya. Dengan --wait, ditanya terus sampai jadi.
for (;;) {
  const reply = await fetch(SERVER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ job: "ticket", commitments: commitments.map(String) }),
  });
  const state = await reply.json();
  console.log("Server says:             ", JSON.stringify(state));
  if (!process.argv.includes("--wait") || state.state === "ticket") break;
  await new Promise((r) => setTimeout(r, 15_000));
}
