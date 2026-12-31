# Security review

Date: 24 December 2026, extended on 25 December to cover ZEC payments. Scope: the deployed contracts in `contracts/src` (seven files, 697 lines), the server in `web/api/relay.ts`, and the parts of the web app that handle tickets and payments. The zero-knowledge circuit is Semaphore's own, unchanged, and was not reviewed here.

This is the team's own review. **No outside firm has audited these contracts.** No review can promise that code is free of bugs, and this one does not. Do not use the contracts with other people's money before an independent audit.

## What was done

| Check | Result |
|---|---|
| Line-by-line reading, then an attack written for each part | Contracts: 1 vulnerability and 2 design weaknesses. Server and web app: 8 problems. All fixed, see below |
| Foundry tests | 116 of 116 pass across 13 suites. 80 cover the deployed site contracts (including 2 fuzz tests at 512 runs each and 2 invariants at 128 runs of 100 calls each) and 36 cover `ZecProofDesk` and Zcash SPV verification (including 3 fuzz tests at 512 runs each and 3 tests against a real shielded payment) |
| Real zero-knowledge proofs in the claim tests | Generated with the official Semaphore 4.13 files, not mocked |
| Slither 0.11 | No new problem. The warnings are explained below |
| Mutation test: break one line, see if a test fails | 252 of 261 broken versions caught. The other 9 behave the same as the original |
| Browser tests on a local chain with a simulated Zcash node | Payment with test ZEC through to payout, reopening a file, closing the page after paying, and 10 screen size and language combinations |
| Full round on BSC Testnet | Two purchases, one settlement, two payouts to new addresses, second use of a ticket refused |
| Real test ZEC, live site | One ticket paid on Zcash Testnet from a shielded balance, confirmed by the live server, settled and paid out on BSC Testnet. See [Deployment](#deployment) |
| Source code match | Sourcify (`exact match`) and BscScan Testnet: verified for all 9 contracts, see [Deployment](#deployment) |

## Found and fixed

### 1. An overpaid box could be used again (medium)

A buyer pays into a one-time address (PayBox) worked out from the order. If more than the ticket price arrived, the rest stayed there until the buyer took it back. Anyone could call `activate` again in a later batch and turn that rest into tickets the buyer never asked for. The money would become premium.

Fix: `orderUsed` records each order. An order becomes tickets once. Anything left in the box can only be refunded, with the buyer's signature.

### 2. Three days was too short to send the final price (design)

If nobody sends the day 7 price, holders only get the ticket price back, even after a crash. The provider gains from that. The window was three days.

Fix: seven days, and anyone can send the price. The remaining risk is described under [What can still go wrong](#what-can-still-go-wrong).

### 3. Collecting depended on an outside log service (design)

The browser needs all ticket codes of a batch to build a proof. They were only in event logs, which public nodes often refuse to serve.

Fix: the pool stores the codes and returns them through `getCommitments`.

### 4. A copied ticket code could hide the real ticket (medium, web app)

Public ticket codes are visible on-chain. On testnet anyone can buy for free, so anyone could put someone else's codes into a later batch. The app opened the newest batch that held a code, so a ticket file could lead to the copy and not to the real ticket. The ticket stayed valid in the contract and only its owner could collect it.

Fix: the app looks at every batch that holds the tickets and opens the one that pays.

### 5. Payments counted after one block (low, server)

A Zcash block can still be replaced shortly after it appears. The server made tickets as soon as a payment was in any block.

Fix: the payment must be three blocks deep.

### 6. Closing the page after paying could lose the tickets (medium, web app)

The app remembered tickets only once they existed. Someone who skipped the file, paid with test ZEC and closed the page lost the codes. Switching to test dollars and back also stopped the page from noticing a payment.

Fix: the order is kept in the browser from the moment its address is shown, and the page keeps watching.

### 7. Two server transactions at once could fail (low, server)

Transactions sent at the same time could take the same sequence number. In a local test with six payments at once, four failed on the first try. Nothing was lost, because the page asks again.

Fix: the server sends one at a time and tries again if the number is taken.

### 8. Too little gas when a batch changes (low, server and web app)

Opening a batch costs more gas than joining one. If the sale ended between the estimate and the transaction, it could run out of gas.

Fix: a reserve on top of the estimate.

### 9. Opening a ticket file tied its tickets together (medium for privacy, web app)

When a ticket file was opened, the page asked a public BNB Chain node about the used-ticket marks of all its tickets in one request. That node could then recognise every later payout of that file as one person's, even when each ticket was collected separately to a new address. The same node had seen the ticket codes at purchase, so it could also match a payout to a purchase by internet address.

Fix: the page no longer asks. It uses the public batch totals and its own record, and finds out that a ticket was already collected when its turn comes. When Payung's server sends the payout, the server does that check. Two cases still ask a node: collecting from your own wallet, and a file whose codes were copied into a second batch, where the mark of one ticket per batch is checked.

### 10. A sent ZEC payment was forgotten when the page closed (medium, web app)

The page kept the order but not the payment. After a reload it offered the pay button again until the first payment was in a block. A second payment to the same order makes no extra ticket, and the page has no way to return it.

Fix: the payment is kept with the order and the button stays away for an hour. An order opened from a file on another device cannot know, so it shows a warning.

### 11. The app did not warn when there was no crowd (design)

A payout from a batch that holds only your own tickets can be matched to your purchase by anyone. The page said so while waiting but not when collecting. Collecting a whole pack at once was also the default, and that can point to the one purchase of that size.

Fix: a warning before collecting, and one ticket per click as the default.

These three came from reading Anthropic's research note on [post-quantum Zcash](https://github.com/anthropics/crypto-notes/tree/HEAD/notes/000012-pq-zcash), which found most leaks in what wallets do, not in the proofs. Payung does not use that work and is not post-quantum.

## Attacks that fail

Each has a test in `contracts/test`.

- Use a ticket twice, also with a changed proof, or with the nullifier written as a larger number that means the same thing.
- Change the recipient, the relayer or the fee of a proof seen in the mempool.
- Burn someone's proof first through Semaphore's public `validateProof`. The pool uses `verifyProof` and its own record.
- Use a proof from one batch in another.
- Use a confirmed ZEC payment for another order, a second time, on another contract or on another chain.
- Call back into the pool from the token or the price contract. All functions that move money share one lock, tested by a contract that tries ten of them while it receives its change.
- Owner: withdraw locked money, change an open batch, set a price, stop payouts or refunds.
- Buy at the old price after ZEC has already moved more than 10% during the sale. The whole batch is refunded.
- Expire a batch that is still running, or before the last second of the 30 days.

## Scanner warnings

Slither reports two high warnings (`reentrancy-eth`) in `start` and `settle`, because state changes after the call to the price contract. The price contract is fixed at deployment, and every function that could be entered again carries the same `nonReentrant` lock. The medium warnings are two exact comparisons with zero, which are meant that way, and one loop variable that starts at zero.

## Mutation test

A script made 237 versions of `PayungPool`, `PythMedian` and `PayBox` that compile, each with one comparison, sum, check or lock changed or removed. The first run missed 28. That showed gaps in the tests, not in the contracts, and led to seven new tests: calling back into the pool during `start` and `settle`, expiring batches at the wrong time, and broken price data.

On 25 December another 24 versions of `ZecDesk` and `TestnetDesk` were made by hand. The first run showed that no test tied a payment confirmation to one contract and one chain. That test was added.

Nine versions still pass every test, because the change makes no difference:

- `PayungPool` lines 204 and 337: the state check is a second barrier. The deadline right after it already refuses the call.
- `PayungPool` lines 271, 320 and 322, `PythMedian` line 48: `>` and `>=` give the same number when both sides are equal.
- `PythMedian` line 54: sends back zero BNB instead of nothing.
- `PythMedian` line 62: a price of zero is refused two lines later.
- `TestnetDesk` line 47: a batch that is not selling is always past its sale time too.

## What can still go wrong

- **No final price.** Pyth data for the final price needs an API key. If nobody sends it within seven days, holders get back only what they paid. A second party that is not the provider must be able to send it before real money is used.
- **Dependencies.** The pool trusts Pyth, USDT, Semaphore and Semaphore's trusted setup. If USDT freezes the contract, nothing here can help. The width of Pyth's price range is not checked. The middle of five prices, 12 minutes apart, softens a bad one.
- **Small batches.** The contract hides which purchase a payout belongs to. With three buyers, a guess is right one time in three.
- **The account that pays gas is public.** On testnet the server sends payouts by default, so the buyer's wallet does not appear. If the server is off, or the user picks their own wallet, that wallet is visible.
- **The server is trusted for ZEC payments.** Its key confirms payments to `ZecDesk`. A leaked key could make test tickets without a payment and spend the server's test BNB. It cannot touch existing tickets, payouts or the pool's rules. The key lives in the hosting provider's settings, never in this repository.
- **One Zcash node.** The server reads payments from one public node. If that node lies, it could cause test tickets without a payment. If it is down, ZEC payments wait.
- **Full batches.** On testnet anyone can fill a batch of 32 tickets for free. A ZEC payment then waits for the next batch.
- **The BNB Chain node sees internet addresses.** The browser reads from public nodes. They see which ticket codes a visitor asks about when buying, and which payout they send if they use their own wallet.
- **Timing.** Collecting right after a batch ends, or several tickets in a row, can tie tickets together.
- **The server sees internet addresses.** It could link a ZEC payment and a payout that come from the same connection. It keeps no records, but nobody can check that from outside.
- **The server can be drained.** Payouts are free to request, so someone could use up its test BNB with valid tickets. Free tries with Payung’s own test ZEC stop earlier, at 0.02 test BNB or about 80 tries a day. Tries sent before the next Zcash block are not counted yet, so a burst can go a little over. Finishing and paying out those tickets still uses the same test BNB. It then switches off and wallets take over. A mainnet version should charge the fee that the contract already supports.
- **Copied ticket codes.** Someone can buy tickets using codes copied from another pending purchase. The victim's purchase then fails in that batch and the money can be refunded. The attacker has paid for tickets only the victim can collect.
- **Wrong token.** Tokens other than USDT sent to a one-time address stay there.
- **Lost ticket file.** The secret codes exist only in the buyer's file and browser. Nobody can restore them.
- **Testnet differs.** Money and prices are pretend, a round takes three minutes, and whoever finishes a batch chooses the end price. The pool refuses such a schedule on BNB Chain mainnet, and the pretend price contract refuses to be deployed there.
- **Not tested.** A payment with real ZEC on Zcash mainnet, ZEC prices from Pyth on mainnet, and a real batch lasting seven days.

`npm audit` lists 14 known problems in the libraries of the web app and the tests. Most are in tools that Semaphore pulls in. One is in `ws`, a WebSocket library that `viem` and `ethers` depend on. The app does not use WebSockets and `ws` is not in the built site. None is in the Solidity code that was deployed.

## On testnet, not used by the site: ZecProofDesk

[`ZecProofDesk`](ARCHITECTURE.md#the-desk-that-checks-zcash-itself) accepts a Zcash payment by checking the block and the transaction in the contract. It removes the trust in the server and in one Zcash node.

- 36 tests: 15 for the desk, 21 that came with Zelay's code. Three use a real shielded payment. They cover a payment in an unknown or shallow block, a changed header, a transaction that is not in the block, too little ZEC, one payment used twice and a payment for another order.
- Mutation test: 19 versions of the desk with one line broken. The first run missed three, which led to two more tests. All 19 are caught now.
- The code in `src/zcash` was written by the Zelay team. We ran its tests and read the parts we call, but did not review it line by line. We changed one line in `Blake2b.sol`, so that it runs on the same EVM version as our other contracts.
- One real payment from a shielded balance went through it, up to the payout: [Zcash payment](https://testnet.zcashexplorer.app/transactions/e38d7481624dd967099ab76d837de9eba2684b9adb2510b1c3e136d76debcbf4), [18 block headers](https://testnet.bscscan.com/tx/0x5d5c718874d613fe0e110f666c83dbeaaa137f636f605e78fdb4e235a707a799), [ticket](https://testnet.bscscan.com/tx/0x8a89bd29bd3b953261f099cbab54115ae55fb1adf10abb7a20ce89037ec87ddd), [payout](https://testnet.bscscan.com/tx/0x8cf75ebdbb8c8d0d50f12fe220c71aa7c6a5478d054259986d03cac7c622ab70). It was ours, and the only ticket in its batch, so it proves the route, not the privacy.
- The starting block was picked by us. Its difficulty values were worked out from the blocks before it with Zcash's rules, and the last one was compared with the real header.
- If nobody sends headers, a payment waits. It is not lost, because anyone can send them later.

| Contract | Address | Sourcify | BscScan |
|---|---|---|---|
| ZcashHeaderChain | [`0xcfc8ac7fbea02bd61fa6538682ece6997a58351a`](https://repo.sourcify.dev/97/0xcfc8ac7fbea02bd61fa6538682ece6997a58351a) | exact match | [verified](https://testnet.bscscan.com/address/0xcfc8ac7fbea02bd61fa6538682ece6997a58351a#code) |
| ZecProofDesk | [`0x29979da4625604236e99576e2c2a6d9ff65d00ea`](https://repo.sourcify.dev/97/0x29979da4625604236e99576e2c2a6d9ff65d00ea) | exact match | [verified](https://testnet.bscscan.com/address/0x29979da4625604236e99576e2c2a6d9ff65d00ea#code) |
| PayungPool of this desk | [`0xc3a6Ae76B1a8Bf7efE88AFee2D5753880fe5E1EE`](https://repo.sourcify.dev/97/0xc3a6Ae76B1a8Bf7efE88AFee2D5753880fe5E1EE) | exact match | [verified](https://testnet.bscscan.com/address/0xc3a6Ae76B1a8Bf7efE88AFee2D5753880fe5E1EE#code) |

## Deployment

BSC Testnet, chain 97, 25 December 2026.

| Contract | Address | Sourcify | BscScan |
|---|---|---|---|
| PayungPool | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://repo.sourcify.dev/97/0x3922198e32202E113CA5208CD2672b086D1E71a5) | exact match | [verified](https://testnet.bscscan.com/address/0x3922198e32202E113CA5208CD2672b086D1E71a5#code) |
| ZecDesk | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://repo.sourcify.dev/97/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) | exact match | [verified](https://testnet.bscscan.com/address/0x6b95a81e9215ff8f079edde4843f234ce3ea403a#code) |
| TestUSDT | [`0x3a05a4f3d05b92d5dbf481336c405a22e4761eee`](https://repo.sourcify.dev/97/0x3a05a4f3d05b92d5dbf481336c405a22e4761eee) | exact match | [verified](https://testnet.bscscan.com/address/0x3a05a4f3d05b92d5dbf481336c405a22e4761eee#code) |
| TestnetPriceSource | [`0x1f793673717f9D7D29593dA60A9B492399478735`](https://repo.sourcify.dev/97/0x1f793673717f9D7D29593dA60A9B492399478735) | exact match | [verified](https://testnet.bscscan.com/address/0x1f793673717f9D7D29593dA60A9B492399478735#code) |
| Semaphore | [`0x986a8364af5a40a62298f7c22f9f003a3467a821`](https://repo.sourcify.dev/97/0x986a8364af5a40a62298f7c22f9f003a3467a821) | exact match | [verified](https://testnet.bscscan.com/address/0x986a8364af5a40a62298f7c22f9f003a3467a821#code) |
| SemaphoreVerifier | [`0x75e6f9b842f7eb7ab40cac686007e0fce979755a`](https://repo.sourcify.dev/97/0x75e6f9b842f7eb7ab40cac686007e0fce979755a) | exact match | [verified](https://testnet.bscscan.com/address/0x75e6f9b842f7eb7ab40cac686007e0fce979755a#code) |

Semaphore has no official deployment on BNB Chain at its usual address, so the unchanged version 4.14.5 was deployed for this project.

The first round, run by the deploy script:

| Step | Transaction |
|---|---|
| Purchase of 5 tickets | [`0xe435477a…`](https://testnet.bscscan.com/tx/0xe435477a0bf993ebfd5a16453dba82ca3d0652a8dc0875c4eedae3d06bc5acc7) |
| Purchase of 5 tickets | [`0xe6210e6b…`](https://testnet.bscscan.com/tx/0xe6210e6ba84ceb325a245c698943e672c06cc0b9dbf4631e56323a3e617d6a3a) |
| End price, 9.469 tUSDT per ticket | [`0xec91d705…`](https://testnet.bscscan.com/tx/0xec91d7054e0149e126d59ee3fbadbc1e123ee2ec84482927077a3650fe018915) |
| Payout to a new address | [`0x7f4f60c2…`](https://testnet.bscscan.com/tx/0x7f4f60c2e083cb08f96c793cffcfa4e7af82947e9cf12e5298c97d2d6e431cda) |
| Payout to another new address | [`0x191f39d0…`](https://testnet.bscscan.com/tx/0x191f39d0488dc8a40a23ad5deef423d059d50d596148a3f669352606759bbc83) |

The tickets in this round were paid with pretend dollars. The script also tried to use a ticket twice, and the contract refused it.

On 25 December one ticket was bought with real test ZEC on the live site, using a new wallet and no BNB:

| Step | Transaction |
| --- | --- |
| 0.00300701 TAZ paid from a shielded balance, Zcash block 4783653 | [`31f4266a…`](https://testnet.zcashexplorer.app/transactions/31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c) |
| Ticket made in batch 2, after three confirmations | [`0xf5f28377…`](https://testnet.bscscan.com/tx/0xf5f28377d2fa04d20f2978396505e6bfdf87346947d0220ee76958e7f9dbd887) |
| End price, 9.469 tUSDT per ticket | [`0x3c36b04c…`](https://testnet.bscscan.com/tx/0x3c36b04c4dc55c03959882d15ccc3c9f8c9135d2d5a679fdaaed9bce3f06be18) |
| Payout to a new address, sent by the server | [`0xcd24bf80…`](https://testnet.bscscan.com/tx/0xcd24bf809147ae831c0eced64bf99ef611c325c3015de2315460e59b94c84424) |

It was the only ticket in that batch, so this round shows that the payment works, not that it hides anyone. The end price was a test price chosen through the site.

The first version, from 24 December, had no ZEC payments. Its addresses and first round are in [`deployments/old/bsc-testnet-1.json`](../deployments/old/bsc-testnet-1.json).
