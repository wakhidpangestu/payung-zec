# Architecture

Payung is weekly price protection for people who hold ZEC. A ticket covers $100 of ZEC for seven days. If ZEC ends the week more than 20% down, the ticket pays up to $30. The purchase and the payout cannot be matched on-chain.

The web app is a set of static files that talks to the wallet and to a public BNB Chain node. One small server function (`web/api/relay.ts`) watches Zcash Testnet and sends transactions, so a buyer needs no BNB. It stores nothing. Everything except the ZEC payment also works without it.

```
 browser                                     BNB Chain
┌──────────────────────────────┐            ┌─────────────────────────────────┐
│ ticket-worker                │  codes     │ PayungPool                      │
│  secret codes, proofs        ├───────────►│  batches, money, claims         │
│ chain + wallet               │  proof     │    │         │          │       │
│  reads, signatures           ├───────────►│ Semaphore  PythMedian  PayBox   │
└──────────────────────────────┘            └─────────────────────────────────┘
```

## A ZEC payment on testnet

```
 Zcash Testnet                 server                    BSC Testnet
 shielded balance
      │ exact amount
      ▼
 t2… address of this order ──► sees the payment ──────► ZecDesk.buyWithZec
                               signs (order, tx, amount)   tickets + PaidWithZec event
```

1. The browser builds an order from the ticket codes. Everything else in the order is fixed, so the ticket file is enough to rebuild it.
2. `ZecDesk.depositHash(order)` gives the script hash of a Zcash address made for that order only. The script is `<order hash> OP_DROP <server key> OP_CHECKSIG`. The browser asks the contract for it, not the server.
3. The user pays that address from a shielded balance, with NoirWallet through its Zcash Wallet Adapter, or with any Zcash testnet wallet.
4. The server finds the payment through a public Zcash node, waits until it is three blocks deep, then signs the order, the Zcash transaction and the amount.
5. `buyWithZec` checks the signature and the price, creates the tickets and logs `PaidWithZec` with the Zcash transaction id.

To use this flow in your own app, see [INTEGRATION.md](INTEGRATION.md).

**Without a wallet.** For one ticket, the server can make the payment in step 3 itself, from a public address (`demo` in `api/relay.ts`). It is a real Zcash Testnet transaction, and steps 4 and 5 do not know the difference. It shows the route, not the privacy: everyone can see that Payung paid. Once a ticket exists, its test ZEC goes back to that public address and pays for the next try, whoever paid it. The limit for everyone together is about 15 tries an hour and 80 a day, counted from the Zcash chain.

To check it yourself, call `depositHash` with the order from the transaction, encode it as a testnet P2SH address, and look at the Zcash transaction named in the event. The money must have gone to that address.

**What you trust.** The contract cannot read Zcash. A dishonest server, or a dishonest Zcash node that the server reads, could confirm a payment that never happened, or refuse to confirm a real one, and it holds the test ZEC that was paid. It cannot take, change or block tickets that already exist.

**What stays private.** The deposit address, the amount and the tickets it paid for are public. The sender is not, if the ZEC came from a shielded balance. The payout is separated from the ticket by the proof, as always.

**What is pretend.** The ZEC, the dollars and the price. The test ZEC is not swapped: the contract prints test dollars once the payment is confirmed. On mainnet a swap service such as NEAR Intents would send real USDT to the order's PayBox and no signature would be needed. That route has not been tried with real money.

## The desk that checks Zcash itself

`ZecProofDesk` does the same job as `ZecDesk` without the server's signature. **It runs on BSC Testnet and has turned one real payment into a ticket** ([Zcash payment](https://testnet.zcashexplorer.app/transactions/e38d7481624dd967099ab76d837de9eba2684b9adb2510b1c3e136d76debcbf4), [18 block headers](https://testnet.bscscan.com/tx/0x5d5c718874d613fe0e110f666c83dbeaaa137f636f605e78fdb4e235a707a799), [ticket](https://testnet.bscscan.com/tx/0x8a89bd29bd3b953261f099cbab54115ae55fb1adf10abb7a20ce89037ec87ddd), [payout](https://testnet.bscscan.com/tx/0x8cf75ebdbb8c8d0d50f12fe220c71aa7c6a5478d054259986d03cac7c622ab70)). The live site still uses `ZecDesk`.

1. `ZcashHeaderChain` starts from one known Zcash block and accepts new headers from anyone. It checks each header's proof of work (Equihash) and difficulty, and follows the chain with the most work.
2. The buyer pays the same kind of one-order address as today.
3. Anyone calls `buyWithZecProof(order, proof)` with the block header, the transaction parts and the path to the block's Merkle root.
4. The desk works out the transaction id itself, checks that it is in a block six deep, and adds up what it paid to this order's address. If that covers the price, the tickets are made.

No key can fake a payment here. What is still trusted: the first block, and that Zcash miners do not build on a block with an invalid transaction. Zcash Testnet has little mining power, so that is weaker there than on mainnet. The deposited ZEC still belongs to the holder of the desk's Zcash key. That key is not the one `ZecDesk` uses, on purpose: an order gives the same Zcash address in both desks if the key is the same, and one payment could then buy a ticket in each.

The tests follow 60 real Zcash Testnet blocks and prove real transactions in them. The payment above, with its 18 block headers, is a test too.

**Why the site does not use it yet.** Each header costs about 413,000 gas in batches of 20. Following every Zcash block takes about 1.4 billion gas a day. That is about 0.14 BNB a day at 0.1 gwei. Checking only the blocks around a payment, from a recent starting block, costs less: the round above used 7.5 million gas for 18 headers and 0.66 million for the purchase. Someone still has to send those headers. They come from a full Zcash node, because the public light wallet server does not return them whole. The free one we use allows five requests a minute.

The tools are in [`contracts/zcash`](../contracts/zcash): `checkpoint.mjs` makes the starting block, `proof.mjs` builds the proof from a raw version 5 or 6 transaction, and `run.mjs` deploys and runs a round.

The header chain and transaction reader come from [Zelay](https://github.com/samraddhsingh20/zelay-bnb), another project in this hackathon, under the MIT licence.

## Contracts

| File | Job |
|---|---|
| `PayungPool.sol` | Holds the money, sells tickets, works out payouts, checks claims |
| `PayBox.sol` | One-time payment address for one order, so any swap service can pay with a plain transfer |
| `PythMedian.sol` | Middle of five signed Pyth prices, 12 minutes apart |
| `IPriceSource.sol` | The one function the pool needs from a price contract |
| `TestnetPriceSource.sol` | Pretend price. Refuses BNB Chain mainnet |
| `ZecDesk.sol` | Testnet only. A TestnetDesk that also turns test ZEC payments into tickets |
| `TestnetDesk.sol` | Testnet only. Owns the pool, prints test dollars and opens the owner's tasks to everyone |

Mainnet and testnet use the same `PayungPool`. Only the constructor arguments differ.

### Money

The pool's USDT has three parts:

- `reserved`: $30 for every ticket that is on sale or running.
- `owed`: premiums that are not final yet, payouts not collected yet, and the 10% product fee.
- The rest belongs to the provider and can be withdrawn.

`activate` refuses a ticket if `reserved` would pass half of the capital. An invariant test checks after every step of long random sequences that the balance covers `reserved + owed`.

### One batch

| State | Starts when | Ends when |
|---|---|---|
| Selling | Owner opens it, for 1 to 24 hours | `start`, with the prices of the opening and the end of the sale |
| Active | The price moved at most 10% during the sale | `settle`, with the price seven days later |
| Settled | The day 7 price is in | Claims close after 30 days |
| Refunded | The price moved more than 10%, or no price arrived in time | Same 30 days |

Anyone can call `activate`, `start`, `settle`, `refundStuckBatch` and `expire`. The result does not depend on who calls. `settle` must happen within seven days, `start` within one.

```
payout = min($30, max($0, $80 − $100 × end price ÷ start price))
```

### Privacy

1. The browser makes one [Semaphore](https://semaphore.pse.dev) identity per ticket. The public half goes into the order.
2. `activate` adds the public codes to the batch's Semaphore group.
3. To collect, the browser proves that it knows the secret of one member. The proof is tied to the batch (`claimScope`) and to the recipient, relayer and fee (`claimMessage`).
4. The pool checks the proof and records the nullifier, a mark that is the same every time that ticket is used and says nothing about which ticket it is.

Public: the number of tickets per purchase, the time, the receiving address, and the account that pays gas. Not public: which purchase a payout belongs to.

Tickets come in packs of 1, 5 and 10 and are all identical, so amounts do not single anyone out.

### What the owner can do

Can: open a batch with a premium between $0.50 and $20, pause new sales, withdraw money that is not promised to anyone, withdraw the fee.

Cannot: change an open batch, choose a price on mainnet, cancel a batch, touch holders' money, stop payouts or refunds, or give up ownership (that would lock the provider's money).

## Web app

Vite and TypeScript, no framework. The first load is small because the heavy parts load only when needed.

| File | Job | Loaded |
|---|---|---|
| `main.ts`, `router.ts`, `ui.ts` | Page, navigation, two languages | At start |
| `scene.ts`, `storm.ts` | 3D umbrella and rain (WebGL2), replay of real past weeks | At start |
| `price.ts` | Premium and payout, same numbers as the contract | At start |
| `app.ts`, `drivers.ts` | The ticket flow, for testnet or for practice | At start |
| `wallet.ts`, `wallet-dialog.ts` | BNB Chain wallet discovery (EIP-6963), NoirWallet through the [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter), network switch, wallet links | At start, the adapter on first use |
| `chain.ts` | All contract calls (viem) | When the app or live numbers open |
| `zec.ts`, `qr.ts` | Zcash deposit address, ZIP-321 payment URI, zero-dependency SVG QR code, and NoirWallet payment | At start |
| `spv.ts` | Live BSC Testnet reader and `ZecProofDesk.checkPayment()` / `checkProofOfWork()` EVM verifier | When `/app` or `/proof` opens |
| `relay.ts` | Talks to the server | At start |
| `api/relay.ts` | The server: ZEC payments, payouts and finishing a test batch | Runs on Vercel |
| `evidence.ts`, `zcash-tx.ts` | Checks of the recorded rounds against public nodes. Also run by `npm run check` | When the proof page opens |
| `proof.ts` | The proof page | When the proof page opens |
| `docs.ts` | The docs pages | When docs open |
| `ticket-worker.ts` | Secret codes and proofs, off the main thread | When tickets are made |
| `public/zk/` | Semaphore proof files, about 4.4 MB | When collecting |

Secret codes stay in the browser. On testnet they are also kept in `localStorage`, because the money is pretend. The user saves a file, which can be encrypted with a password (PBKDF2 with 600,000 rounds and AES-GCM), and must open it again before paying.

If a file is opened on another device, the app looks for its batch on-chain and asks the contract which tickets are already used.

### Practice mode

Runs without a wallet or network. The codes, the file and the proofs are real. The payment, the time and the other tickets in the batch are made by the page.

## Not built yet

- Paying for a ticket with real ZEC on mainnet. `PayBox` is ready for it, but it has not been tried.
- Running the desk that checks Zcash itself. The contract exists, the service that brings it headers does not.
- Mobile wallets through WalletConnect. Phone users open the site inside their wallet's own browser.
- A service that sends the prices on mainnet.
