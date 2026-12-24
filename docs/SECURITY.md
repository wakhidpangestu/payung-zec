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

BSC Testnet, chain 97, 25 December 2026.

| Contract | Address | Sourcify |
|---|---|---|
| PayungPool | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://repo.sourcify.dev/97/0x3922198e32202E113CA5208CD2672b086D1E71a5) | exact match |
| ZecDesk | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://repo.sourcify.dev/97/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) | exact match |
| TestUSDT | [`0x3a05a4f3d05b92d5dbf481336c405a22e4761eee`](https://repo.sourcify.dev/97/0x3a05a4f3d05b92d5dbf481336c405a22e4761eee) | exact match |
| TestnetPriceSource | [`0x1f793673717f9D7D29593dA60A9B492399478735`](https://repo.sourcify.dev/97/0x1f793673717f9D7D29593dA60A9B492399478735) | exact match |
| Semaphore | [`0x986a8364af5a40a62298f7c22f9f003a3467a821`](https://repo.sourcify.dev/97/0x986a8364af5a40a62298f7c22f9f003a3467a821) | exact match |
| SemaphoreVerifier | [`0x75e6f9b842f7eb7ab40cac686007e0fce979755a`](https://repo.sourcify.dev/97/0x75e6f9b842f7eb7ab40cac686007e0fce979755a) | exact match |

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

The first version, from 24 December, had no ZEC payments. Its addresses and first round are in [`deployments/old/bsc-testnet-1.json`](../deployments/old/bsc-testnet-1.json).
