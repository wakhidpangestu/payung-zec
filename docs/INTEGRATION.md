# Integrate Payung

For wallets and apps that want to sell a week of ZEC price protection, paid in ZEC and settled on BNB Chain. Everything here runs on BSC Testnet and Zcash Testnet. No real money is involved.

| | |
|---|---|
| PayungPool | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://testnet.bscscan.com/address/0x3922198e32202E113CA5208CD2672b086D1E71a5) |
| ZecDesk | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://testnet.bscscan.com/address/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) |
| Server | `https://payung-zec.vercel.app/api/relay` |
| A finished round | [payung-zec.vercel.app/proof](https://payung-zec.vercel.app/proof) |

## Try it in one minute

Needs Node.js 22.18 or newer. No key, no wallet, no watcher server.

```
git clone https://github.com/wakhidpangestu/payung-zec
cd payung-zec/web
npm install
npm run example            # derives a ZecProofDesk P2SH order + runs live checkPayment() on BSC Testnet
```

The code is [`web/examples/zec-ticket.ts`](../web/examples/zec-ticket.ts), about 95 lines showing how any BNB Chain dApp can call `ZecProofDesk.depositHash()`, `ZcashHeaderChain.checkProofOfWork()`, and `ZecProofDesk.checkPayment()` / `buyWithZecProof()` trustlessly without a watcher server. Free test ZEC: [jacknrose.co.uk/faucet-taz](https://jacknrose.co.uk/faucet-taz).

## 1. Connect NoirWallet

Payung uses NoirWallet's [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter).

```ts
import { NoirZcashWalletAdapter } from "@rhea-finance/zcash-wallet-adapter/noir-wallet";

const wallet = new NoirZcashWalletAdapter({ network: "testnet" });
const { shielded } = await wallet.connect();
if (!shielded.startsWith("utest1")) throw new Error("Turn on Testnet Mode in NoirWallet");
```

- Check the address yourself, as above. The site refuses to pay from anything that is not a testnet address.
- To restore a connection on page load without a popup, use `connect({ silent: true })`.
- The adapter's WalletConnect route works on Zcash mainnet only, so it can't be used with this testnet version.
- Version 0.2.14 also installs packages its NoirWallet entry never imports. [`web/package.json`](../web/package.json) replaces them with an empty package through `overrides`. Drop that if you use the other entries.

Any other Zcash testnet wallet works too. The user only has to send the exact amount to the address from step 2.

## 2. Get the address and the price from the contract

Make one [Semaphore](https://semaphore.pse.dev) identity per ticket. The identity is the ticket: whoever holds it can collect the payout, so let the user save it **before** paying.

```solidity
struct Order {
    uint256[] commitments;  // public codes of 1, 5 or 10 tickets
    uint256 maxPremium;     // 2190000000000000000
    uint64 expiresAt;       // 4102444800
    address refundKey;      // 0x000000000000000000000000000000000000dEaD
}
function depositHash(Order order) view returns (bytes20);
function zecPrice(uint256 tickets) view returns (uint64);  // in zatoshi
```

Use exactly the three fixed values above. The server rebuilds the order from the commitments alone, so any other value gives an address it does not watch.

`depositAddress` in [`web/src/zec.ts`](../web/src/zec.ts) turns the hash into a testnet `t2…` address, and `zcashPaymentUri` builds a ZIP-321 URI (`zcash:<t2addr>?amount=<zec>&label=...&message=...`) that [`web/src/qr.ts`](../web/src/qr.ts) renders as a scannable SVG QR code for wallets without a browser extension. Read the hash from the contract, not from our server, so the server can't swap the address.

## 3. Pay

```ts
const zcashTx = await wallet.signAndSendTransaction({
  to: depositAddress(hash),
  amount: zatsToZec(zats),       // a string in ZEC, such as "0.00300701"
  fundingSource: "shielded",
});
```

Send the full amount in **one** transaction. Partial payments are not added up, and there is no automatic refund on testnet. Store the transaction id at once, so a reload does not ask the user to pay twice.

## 4. Wait for the ticket

`POST` to the server with `{ "job": "ticket", "commitments": ["…"] }`, every 8 seconds or slower. Commitments are decimal strings.

| `state` | Meaning | Other fields |
|---|---|---|
| `waiting` | No payment in a block yet | |
| `short` | A payment arrived, but it is below the price | `zcashTx`, `zats` |
| `confirming` | Paid, waiting for 3 Zcash blocks | `zcashTx`, `confirmations`, `needed` |
| `ticket` | The tickets are in `PayungPool` | `tx`, `zcashTx`, `batch` on the call that made them |

Repeating the call is safe: one order becomes tickets only once. If you missed the answer with `batch`, look for your commitment with `PayungPool.getCommitments(batch)`, as `findBatches` does in [`web/src/chain.ts`](../web/src/chain.ts).

To test without a wallet, `POST { "job": "demo", "commitments": ["…"] }` with one commitment. The server pays that order with its own test ZEC and returns `{ "zcashTx" }`. `DemoLimit` or `DemoBusy` (429) means the free tries are used up or someone else is trying it right now.

Errors come as `{ "error": "…" }`: `BadRequest` (400), `SoldOut` (409, the batch is full, ask again within a minute), `TooMany` (429, more than 40 calls a minute), `ZcashDown` (502), `Off` (503). `GET` returns `{ on, zec, address }`, so check `zec` before you offer this payment.

The server sends no CORS headers. A web page on another domain has to call it through its own backend.

## 5. Collect

A test batch runs two minutes instead of seven days. After that anyone may settle it, or ask the server: `{ "job": "finish", "batch": 2, "ratio": 0.87 }`, where `ratio` is the end price divided by the start price.

Then make the proof on the user's device:

1. `getCommitments(batch)` gives the members of the group, in order. The tree depth is 5.
2. `claimScope` and `claimMessage` in [`web/src/ticket.ts`](../web/src/ticket.ts) give the scope and the message. The message ties the proof to the receiving address, so nobody can redirect it.
3. The `prove` job in [`web/src/ticket-worker.ts`](../web/src/ticket-worker.ts) makes the proof in a worker.
4. Send it with `{ "job": "claim", "batch", "to", "proofs": [{ "depth", "root", "nullifier", "message", "scope", "points" }] }`. The server pays the gas, so the new address needs no BNB. You can also call `PayungPool.claim` from any account.

Collect to an address the user has not used before. Collecting several tickets together shows that they belong together.

## Run your own server

`npm run dev` in `web/` starts the site without the server, so paying with test ZEC is off there. To run the full set you need your own contracts, because `ZecDesk` accepts signatures from one key only, fixed when it was deployed. That key goes into `PAYUNG_SERVER_KEY` at your host. The function is [`web/api/relay.ts`](../web/api/relay.ts). For the contracts see [`contracts/`](../contracts).

## Know before you build

- You trust our server to confirm the Zcash payment. [What it can and can't do](ARCHITECTURE.md#a-zec-payment-on-testnet).
- A batch with one ticket hides nothing. Privacy grows with the number of buyers in it.
- The contracts have not been reviewed by an outside auditor. [Known risks](SECURITY.md).
