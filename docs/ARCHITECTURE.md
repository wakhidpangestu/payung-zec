# Architecture

Payung is weekly price protection for people who hold ZEC. A ticket covers $100 of ZEC for seven days. If ZEC ends the week more than 20% down, the ticket pays up to $30. The purchase and the payout cannot be matched on-chain.

There is no server. The web app is a set of static files that talks to the wallet and to a public BNB Chain node.

```
 browser                                     BNB Chain
┌──────────────────────────────┐            ┌─────────────────────────────────┐
│ ticket-worker                │  codes     │ PayungPool                      │
│  secret codes, proofs        ├───────────►│  batches, money, claims         │
│ chain + wallet               │  proof     │    │         │          │       │
│  reads, signatures           ├───────────►│ Semaphore  PythMedian  PayBox   │
└──────────────────────────────┘            └─────────────────────────────────┘
```

## Contracts

| File | Job |
|---|---|
| `PayungPool.sol` | Holds the money, sells tickets, works out payouts, checks claims |
| `PayBox.sol` | One-time payment address for one order, so any swap service can pay with a plain transfer |
| `PythMedian.sol` | Middle of five signed Pyth prices, 12 minutes apart |
| `IPriceSource.sol` | The one function the pool needs from a price contract |
| `TestnetPriceSource.sol` | Pretend price. Refuses BNB Chain mainnet |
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
| `wallet.ts`, `wallet-dialog.ts` | Wallet discovery (EIP-6963), network switch, wallet links | At start |
| `chain.ts` | All contract calls (viem) | When the app or live numbers open |
| `docs.ts` | The docs pages | When docs open |
| `ticket-worker.ts` | Secret codes and proofs, off the main thread | When tickets are made |
| `public/zk/` | Semaphore proof files, about 4.4 MB | When collecting |

Secret codes stay in the browser. On testnet they are also kept in `localStorage`, because the money is pretend. The user saves a file, which can be encrypted with a password (PBKDF2 with 600,000 rounds and AES-GCM), and must open it again before paying.

If a file is opened on another device, the app looks for its batch on-chain and asks the contract which tickets are already used.

### Practice mode

Runs without a wallet or network. The codes, the file and the proofs are real. The payment, the time and the other tickets in the batch are made by the page.

## Not built yet

- Paying for a ticket with real shielded ZEC. The PayBox contract is ready for it, but no real ZEC payment has been made. NEAR Intents, the swap route, only takes mainnet ZEC, so BSC Testnet has a rehearsal instead (`web/src/zec.ts`):
  1. The app asks NEAR Intents for a live quote to turn ZEC into the ticket price in USDT on BNB Chain. It is a dry quote, so no deposit address is created.
  2. NoirWallet sends that amount of test ZEC (TAZ) from shielded funds back to the user's own shielded address. The app refuses any address that is not a Zcash testnet address.
  3. The BNB Chain wallet buys the ticket with test dollars. No swap links the two payments.
- A relayer that pays gas for claims. The contract already supports one, with the fee fixed inside the proof.
- Mobile wallets through WalletConnect. Phone users open the site inside their wallet's own browser.
- A service that sends the prices on mainnet.
