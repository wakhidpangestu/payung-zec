# Security review

Date: 24 December 2026. Scope: everything in `contracts/src` (six files, 620 lines).

This is the team's own review. **No outside firm has audited these contracts.** No review can promise that code is free of bugs, and this one does not. Do not use the contracts with other people's money before an independent audit.

## What was done

| Check | Result |
|---|---|
| Line-by-line reading of all six files, then an attack written for each part | 1 vulnerability and 2 design weaknesses found, all fixed |
| Foundry tests | 77 of 77 pass, including 2 fuzz tests (512 runs each) and 2 invariants (128 runs of 100 calls each) |
| Real zero-knowledge proofs in the claim tests | Generated with the official Semaphore 4.13 files, not mocked |
| Slither 0.11 | No new problem. The warnings are explained below |
| Mutation test: break one line, see if a test fails | 229 of 237 broken versions caught. The other 8 behave the same as the original |
| Full round on BSC Testnet | Two purchases, one settlement, two payouts to new addresses, second use of a ticket refused |
| Source code match | Sourcify: exact match for 6 of 6. BscScan: 4 of 6, see [Deployment](#deployment) |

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

## Attacks that fail

Each has a test in `contracts/test`.

- Use a ticket twice, also with a changed proof, or with the nullifier written as a larger number that means the same thing.
- Change the recipient, the relayer or the fee of a proof seen in the mempool.
- Burn someone's proof first through Semaphore's public `validateProof`. The pool uses `verifyProof` and its own record.
- Use a proof from one batch in another.
- Call back into the pool from the token or the price contract. All functions that move money share one lock, tested by a contract that tries ten of them while it receives its change.
- Owner: withdraw locked money, change an open batch, set a price, stop payouts or refunds.
- Buy at the old price after ZEC has already moved more than 10% during the sale. The whole batch is refunded.
- Expire a batch that is still running, or before the last second of the 30 days.

## Scanner warnings

Slither reports two high warnings (`reentrancy-eth`) in `start` and `settle`, because state changes after the call to the price contract. The price contract is fixed at deployment, and every function that could be entered again carries the same `nonReentrant` lock. The medium warnings are two exact comparisons with zero, which are meant that way, and one loop variable that starts at zero.

## Mutation test

A script made 237 versions of `PayungPool`, `PythMedian` and `PayBox` that compile, each with one comparison, sum, check or lock changed or removed. The first run missed 28. That showed gaps in the tests, not in the contracts, and led to seven new tests: calling back into the pool during `start` and `settle`, expiring batches at the wrong time, and broken price data.

Eight versions still pass every test, because the change makes no difference:

- `PayungPool` lines 204 and 337: the state check is a second barrier. The deadline right after it already refuses the call.
- `PayungPool` lines 271, 320 and 322, `PythMedian` line 48: `>` and `>=` give the same number when both sides are equal.
- `PythMedian` line 54: sends back zero BNB instead of nothing.
- `PythMedian` line 62: a price of zero is refused two lines later.

## What can still go wrong

- **No final price.** Pyth data for the final price needs an API key. If nobody sends it within seven days, holders get back only what they paid. A second party that is not the provider must be able to send it before real money is used.
- **Dependencies.** The pool trusts Pyth, USDT, Semaphore and Semaphore's trusted setup. If USDT freezes the contract, nothing here can help. The width of Pyth's price range is not checked. The middle of five prices, 12 minutes apart, softens a bad one.
- **Small batches.** The contract hides which purchase a payout belongs to. With three buyers, a guess is right one time in three.
- **The account that pays gas is public.** On testnet the server sends payouts by default, so the buyer's wallet does not appear. If the server is off, or the user picks their own wallet, that wallet is visible.
- **The server is trusted for ZEC payments.** Its key confirms payments to `ZecDesk`. A leaked key could make test tickets without a payment and spend the server's test BNB. It cannot touch existing tickets, payouts or the pool's rules. The key lives in the hosting provider's settings, never in this repository.
- **The server sees internet addresses.** It could link a ZEC payment and a payout that come from the same connection. It keeps no records, but nobody can check that from outside.
- **The server can be drained.** Payouts are free to request, so someone could use up its test BNB with valid tickets. It then switches off and wallets take over. A mainnet version should charge the fee that the contract already supports.
- **Copied ticket codes.** Someone can buy tickets using codes copied from another pending purchase. The victim's purchase then fails in that batch and the money can be refunded. The attacker has paid for tickets only the victim can collect.
- **Wrong token.** Tokens other than USDT sent to a one-time address stay there.
- **Lost ticket file.** The secret codes exist only in the buyer's file and browser. Nobody can restore them.
- **Testnet differs.** Money and prices are pretend, a round takes three minutes, and whoever finishes a batch chooses the end price. The pool refuses such a schedule on BNB Chain mainnet, and the pretend price contract refuses to be deployed there.
- **Not tested.** A payment from a real ZEC wallet, ZEC prices from Pyth on mainnet, and a real batch lasting seven days.

`npm audit` lists 13 known problems in development tools and libraries used by the tests and the web build. None is in the Solidity code that was deployed.

## Deployment

BSC Testnet, chain 97, 24 December 2026.

| Contract | Address | Sourcify | BscScan |
|---|---|---|---|
| PayungPool | [`0xaf26E9427a811b085B936e7C64319d44c32bbb5A`](https://testnet.bscscan.com/address/0xaf26E9427a811b085B936e7C64319d44c32bbb5A#code) | exact match | verified |
| TestnetDesk | [`0x453f60cecae97adefe4d5ff8de723dfcc55b0170`](https://testnet.bscscan.com/address/0x453f60cecae97adefe4d5ff8de723dfcc55b0170#code) | exact match | verified |
| TestUSDT | [`0x47216bc488dbe0abf13c678d4e84c31f1295d61f`](https://testnet.bscscan.com/address/0x47216bc488dbe0abf13c678d4e84c31f1295d61f#code) | exact match | verified |
| TestnetPriceSource | [`0x86277FD51C5CF7755a2697B7AF888072FEFe9284`](https://testnet.bscscan.com/address/0x86277FD51C5CF7755a2697B7AF888072FEFe9284#code) | exact match | verified |
| Semaphore | [`0xbe135579b3229fafa4bcc8e88fb4ac8817bbe5fc`](https://repo.sourcify.dev/97/0xbe135579b3229fafa4bcc8e88fb4ac8817bbe5fc) | exact match | sent, no answer yet |
| SemaphoreVerifier | [`0x085333332e149b2e11f8c8982dfac6640e835228`](https://repo.sourcify.dev/97/0x085333332e149b2e11f8c8982dfac6640e835228) | exact match | sent, no answer yet |

Semaphore has no official deployment on BNB Chain at its usual address, so the unchanged version 4.14.5 was deployed for this project.

The first round:

| Step | Transaction |
|---|---|
| Purchase of 5 tickets | [`0xb7ce767f…`](https://testnet.bscscan.com/tx/0xb7ce767f329ab378bf7b3bdbe2046a96dd16bac158b24d6751816adfe36a0b5e) |
| Purchase of 5 tickets | [`0xd7b1b4c6…`](https://testnet.bscscan.com/tx/0xd7b1b4c611e62a5057285f709f7fb48a6452a7e348cc042a39a3710ec5f484be) |
| End price, 9.469 tUSDT per ticket | [`0x9301afd9…`](https://testnet.bscscan.com/tx/0x9301afd9e89c236a0436547c4cdd354b56434c599f1c1b7f2ab2460a9c9183c8) |
| Payout to a new address | [`0xeee90380…`](https://testnet.bscscan.com/tx/0xeee90380b9fe498a233f7157d8d2136d9c8fecfc5e593db5f1e60e2fc48d2156) |
| Payout to another new address | [`0xaa7d7750…`](https://testnet.bscscan.com/tx/0xaa7d7750ba2114731dc8d7c579084598173fed3a1817f93cea99b5df6f3a2bb1) |

All receipts were read back from a public node after the run: every transaction succeeded and both new addresses hold 9.469 tUSDT.
