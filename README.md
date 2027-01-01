# Payung ZEC

**Shielded ZEC-to-BNB Infrastructure featuring a live on-chain Equihash(200,9) SPV Light Client (`ZcashHeaderChain` + `ZecProofDesk`), showcased by a Semaphore-private weekly ZEC crash protection pool (`PayungPool`).**

Payung connects shielded Zcash payments to BNB Chain smart contracts without exposing which buyer funded which payout. As its flagship consumer showcase, ZEC holders pay a small fixed price today and, if ZEC ends the week more than 20% down, each $100 ticket pays up to $30 privately to a fresh BNB Chain address via a zero-knowledge Semaphore proof.

Built for the ZEC track of the BNB Chain Privacy Hackathon. It is a prototype running on BSC Testnet and Zcash Testnet with test funds and a simulated price feed, and no outside firm has audited it.

## 10-Second Judge Guide

| Resource | Link | What to check in 10 seconds |
|---|---|---|
| **Live App (Zero-Wallet Judge Tour + Live Testnet)** | [payung-zec.vercel.app/app](https://payung-zec.vercel.app/app) | Interactive 3-step **Judge Tour (No Wallet Needed)** at the top of `/app` replays real Zcash + BSC Testnet txs live with zero wallet or tBNB, alongside full Live Testnet and Practice modes |
| **No-Wallet Trustless SPV Verifier** | [payung-zec.vercel.app/proof](https://payung-zec.vercel.app/proof) | Live `ZcashHeaderChain` tip inspector, interactive Equihash(200,9) + EIP-152 `BLAKE2F` & `fromShieldedPool(NO_INPUTS)` verifier, and 12/12 automated on-chain checks |
| **Pitch Video (2:42)** | [youtu.be/ZPVyGJHTf3I](https://youtu.be/ZPVyGJHTf3I) | Problem statement, shielded ZEC-to-BNB privacy architecture, and protocol overview |
| **Demo Video (1:55)** | [youtu.be/y-gSUEriKuw](https://youtu.be/y-gSUEriKuw) | Full end-to-end round on the live site: shielded ZEC payment, batch settlement, and fresh-address ZK payout |

### 3-Step Plain-English Flow

1. **Shielded ZEC Pay (ZIP-321 / NoirWallet):** The browser generates Semaphore ticket commitments and derives a deterministic per-order Zcash P2SH deposit address (`t2...`) directly from `depositHash(order)` on BNB Chain. The buyer pays from a shielded balance (`utest1...`) via NoirWallet or any ZIP-321 wallet without revealing a sender address.
2. **On-Chain Equihash(200,9) SPV Proof:** `ZcashHeaderChain` checks 1,487-byte Zcash block headers on BNB Chain using the EIP-152 `BLAKE2F` precompile, and `ZecProofDesk.checkPayment()` verifies 6-block depth, Merkle inclusion, `depositHash(order)` outputs, and `fromShieldedPool(NO_INPUTS)` directly in Solidity with zero server signature.
3. **Semaphore ZK Private Claim:** After the 7-day term (2 minutes on testnet), the buyer builds a browser Groth16 Semaphore proof and claims up to $30 per $100 ticket to a brand-new BNB Chain address with zero on-chain link back to the purchase.

### Architecture & Trust Boundaries

| Dimension | `ZecProofDesk` (Trustless SPV) | `ZecDesk` (Live Demo Watcher) |
|---|---|---|
| **Verification path** | Pure Solidity: `ZcashHeaderChain` verifies 1,487-byte Equihash(200,9) headers via EIP-152 `BLAKE2F` (`0x09`); `ZecProofDesk` verifies Merkle root, `depositHash(order)`, and `ZcashTx.fromShieldedPool(NO_INPUTS)` | `web/api/relay.ts` polls a public Zcash Testnet lightwalletd node and signs `paymentDigest(orderSalt, zcashTx, zats)` for `ZecDesk.buyWithZec()` |
| **Confirmations required** | 6 Zcash blocks on `ZcashHeaderChain` | 3 Zcash blocks |
| **Server key / trust** | Zero server signature (`buyWithZecProof` is permissionless; anyone can relay headers via `web/api/spv-sync.ts` or directly) | Single secp256k1 watcher key in `PAYUNG_SERVER_KEY`; trusted to attest deposits honestly |
| **What could go wrong** | Assumes an honest `checkpointHeight` starting header, honest Zcash miner PoW consensus (weaker on low-hashrate Zcash Testnet than mainnet), and custody of swept ZEC by `ZecProofDesk`'s separate Zcash key | Compromised watcher key or dishonest Zcash node could attest a fake deposit or stall new ZEC mints, and controls test ZEC swept from `ZecDesk` addresses |
| **What stays safe** | Locked `PayungPool` reserves (`reserved + owed`), settled batch payouts, existing tickets, and Semaphore ZK claim verification cannot be forged or frozen | Watcher key **cannot** withdraw locked reserves, alter settled payouts, freeze existing tickets, or forge Semaphore claims |
| **Status on BSC Testnet** | Deployed, `exact_match` on Sourcify & BscScan, real shielded ZEC round verified end-to-end (`e38d7481...` -> `0x8a89bd29...` -> `0x8cf75ebd...`), primary interactive verifier on `/proof` and `/app` | Active low-latency checkout on `/app` (NoirWallet + ZIP-321 QR + walletless 1-ticket demo) while continuous mainnet header relaying awaits dedicated relayer funding (`~413k` gas/header) |

## The problem, and why ZEC and BNB Chain

**The problem.** In June 2026 ZEC closed at $610 and seven days later at $430. Downside protection exists on public chains, but using it exposes your balance, purchase timing, and payout wallet to the world. People who chose a private coin should not have to give up that privacy to hedge on BNB Chain.

**What ZEC does here.** Buyers fund orders from a shielded ZEC balance (`utest1...`). Each order gets a deterministic per-order Zcash P2SH deposit address derived on-chain from its ticket commitments (`orderSalt`), so payments are verified against the order without naming the sender.

**What BNB Chain does here.** Zcash has no smart contracts. BNB Chain hosts both the verification infrastructure (`ZcashHeaderChain` + `ZecProofDesk`, plus `ZecDesk` for low-latency testnet UX) and the consumer showcase (`PayungPool`), holding locked reserves, applying the payout rule, and verifying Semaphore Groth16 claims.

## Security boundaries and proof scope

Payung ships two ZEC-to-BNB verification paths on BSC Testnet with distinct trust assumptions:

1. **Live checkout (`ZecDesk`, watcher-attested).** The live `/app` checkout routes through `ZecDesk` so users get fast confirmation (3 Zcash blocks) without running a continuous block header relayer. `web/api/relay.ts` reads a public Zcash Testnet node and signs `(order, zcashTx, zats)` attestations, and holds the single secp256k1 key used in `ZecDesk` P2SH deposit scripts (`<orderSalt> OP_DROP <serverPubKey> OP_CHECKSIG`).
   - **Boundary:** A compromised watcher key or dishonest Zcash node could attest a fake deposit or stall new ZEC-funded mints, and controls test ZEC swept from `ZecDesk` deposit addresses. It **cannot** steal locked reserve funds, alter settled batch payouts, freeze existing tickets, or forge Semaphore claims in `PayungPool`.
2. **Trustless SPV (`ZcashHeaderChain` + `ZecProofDesk`, deployed and verified).** Deployed alongside `ZecDesk` and interactively verifiable in `/proof` and `/app`, `ZcashHeaderChain` verifies Zcash Equihash(200,9) headers via the EIP-152 `BLAKE2F` precompile and tracks cumulative work, while `ZecProofDesk.checkPayment()` verifies 6-block depth, Merkle inclusion, deterministic `depositHash(order)` outputs, and zero transparent inputs (`shielded == true`, Sapling/Orchard pool origin) directly in Solidity with zero server signature.
   - **Proof scope:** `ZecProofDesk` removes the server attestation key and single-node read trust, but still assumes an honest `checkpointHeight` starting header, honest Zcash miner consensus (weaker on low-hashrate Zcash Testnet than mainnet), and custody of swept ZEC by the desk's Zcash key (kept separate from `ZecDesk`'s key so one ZEC payment cannot mint on both desks). `/app` keeps `ZecDesk` as the live checkout until a dedicated continuous header relayer is funded (relaying every Zcash block costs ~413k gas per header in 20-block batches, or ~1.4B gas/day).

## Judge verification (Shielded Labs x NoirWallet track)

Start with the **[live proof page](https://payung-zec.vercel.app/proof)** (no wallet required). Your browser reads both finished `ZecDesk` rounds and the trustless `ZecProofDesk` SPV round directly from public BSC Testnet, Zcash Testnet, and Sourcify nodes, replays two live attacks, and verifies all 12 checks. Run `cd web && npm install && npm run check` to repeat all 12 checks from a terminal.

| Track criterion | Verified evidence |
|---|---|
| **Functionality** | **116/116** Foundry tests (including 512-run fuzzing, 12,800-call solvency invariants, and real Semaphore 4.13 Groth16 proofs), **22/22** web unit tests, **5/5** Playwright E2E suites (injected NoirWallet v2.3.0, fallback QR/URI, mainnet guard, live SPV, desktop/mobile QA), **12/12** live on-chain checks, and **9/9** BSC Testnet contracts `exact_match` verified on Sourcify and BscScan Testnet. Live round with real test ZEC: [Zcash tx](https://testnet.zcashexplorer.app/transactions/31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c), [BSC ticket](https://testnet.bscscan.com/tx/0xf5f28377d2fa04d20f2978396505e6bfdf87346947d0220ee76958e7f9dbd887), [ZK payout](https://testnet.bscscan.com/tx/0xcd24bf809147ae831c0eced64bf99ef611c325c3015de2315460e59b94c84424). [Watch demo (1:55)](https://youtu.be/y-gSUEriKuw) |
| **ZEC Adoption** | Direct utility for ZEC holders: shielded ZEC payments via live browser-detected NoirWallet (`window.noirwallet` + `@rhea-finance/zcash-wallet-adapter`, with mainnet guard) or any Zcash testnet wallet via scannable ZIP-321 QR/URI. Each order derives a deterministic per-order P2SH deposit address (`depositHash`, bound to `orderSalt`) on-chain so payments verify without exposing the sender. [Architecture](docs/ARCHITECTURE.md#a-zec-payment-on-testnet) |
| **BNB Chain Value** | Brings shielded ZEC demand, SPV verification, and reserve liquidity onto BNB Chain: `ZcashHeaderChain` + `ZecProofDesk` verify Equihash(200,9) headers via EIP-152 `BLAKE2F` on BSC Testnet, while `PayungPool` enforces the $30 reserve lock, payout formula, and Semaphore ZK claims. Both are interactively verifiable live in `/proof` and `/app`. |
| **User Experience** | Zero-friction onboarding: walletless **Practice mode** runs real browser ZK proofs, **Pay with NoirWallet** with live extension detection + ZIP-321 QR/URI fallback, **No wallet? Payung pays** sends real test ZEC for 1-ticket trials, encrypted backup file verification, gasless server-relayed claims to fresh addresses, responsive desktop and mobile UI in English and Indonesian. [Live app](https://payung-zec.vercel.app/app) |
| **Adoption Potential** | **Trustless SPV path already live and interactively verifiable on BSC Testnet**: `/proof` and `/app` let anyone inspect live `ZcashHeaderChain` canonical block headers and run `ZecProofDesk.checkPayment()` + `checkProofOfWork()` via read-only EVM `eth_call` with zero server trust ([Zcash payment](https://testnet.zcashexplorer.app/transactions/e38d7481624dd967099ab76d837de9eba2684b9adb2510b1c3e136d76debcbf4), [18 Equihash headers](https://testnet.bscscan.com/tx/0x5d5c718874d613fe0e110f666c83dbeaaa137f636f605e78fdb4e235a707a799), [ticket](https://testnet.bscscan.com/tx/0x8a89bd29bd3b953261f099cbab54115ae55fb1adf10abb7a20ce89037ec87ddd), [payout](https://testnet.bscscan.com/tx/0x8cf75ebdbb8c8d0d50f12fe220c71aa7c6a5478d054259986d03cac7c622ab70)). Backtested LP economics across 2,738 rounds since 2019 ([Provider P&L](docs/PROVIDER.md)) plus a 50-line wallet SDK integration example ([Integration guide](docs/INTEGRATION.md)). |

## Try it

**Live app: https://payung-zec.vercel.app**

- **Practice mode** needs no wallet. [Open the app](https://payung-zec.vercel.app/app) and choose Practice.
- **BSC Testnet** needs a wallet and a little free test BNB for gas. The contract gives you the test dollars. A round takes three minutes: one minute of sale, then two minutes that stand for seven days.
- **Test ZEC** pays for tickets with a shielded payment on Zcash Testnet. You need NoirWallet or any Zcash testnet wallet and free test ZEC, but no BNB. No wallet? For one ticket, press **No wallet? Payung pays**, and the server sends real test ZEC to your order. The contract makes a Zcash address for each order, so anyone can match the payment to the tickets. [How it works and what you trust](docs/ARCHITECTURE.md#a-zec-payment-on-testnet).

## What is in here

| Folder | Contents |
|---|---|
| `contracts/` | Solidity contracts, 116 Foundry tests (80 for the site contracts, 36 for `ZecProofDesk` and Zcash SPV), deploy script |
| `web/` | Web app in English and Indonesian, 22 unit tests, Playwright E2E suite, 12 live on-chain checks |
| `docs/ARCHITECTURE.md` | How the parts fit together |
| `docs/INTEGRATION.md` | Wallet and app integration guide (`npm run example`) |
| `docs/PROVIDER.md` | What a provider of the reserve would have earned and lost |
| `docs/SECURITY.md` | Our own review: 11 findings and their fixes, and what can still go wrong |
| `deployments/bsc-testnet.json` | Live site addresses, Sourcify verification and first rounds |
| `deployments/bsc-testnet-zec-proof.json` | Trustless `ZecProofDesk` + `ZcashHeaderChain` deployment and verified round |
| `.github/workflows/ci.yml` | CI pipeline running Foundry tests, web tests, typecheck/build, and live on-chain checks |
| `LICENSE` | MIT License |
| `logo/` | Logo files |

## Contracts on BSC Testnet

| Contract | Role | Address |
|---|---|---|
| ZcashHeaderChain | Trustless on-chain Zcash Equihash(200,9) SPV light client | [`0xcfc8ac7fbea02bd61fa6538682ece6997a58351a`](https://repo.sourcify.dev/97/0xcfc8ac7fbea02bd61fa6538682ece6997a58351a) |
| ZecProofDesk | Trustless SPV ZEC desk (no server signature) | [`0x29979da4625604236e99576e2c2a6d9ff65d00ea`](https://repo.sourcify.dev/97/0x29979da4625604236e99576e2c2a6d9ff65d00ea) |
| PayungPool | Live site pool: tickets, $30 reserve lock, Semaphore claims | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://repo.sourcify.dev/97/0x3922198e32202E113CA5208CD2672b086D1E71a5) |
| ZecDesk | Live site ZEC desk: deterministic deposit addresses + ticket minting | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://repo.sourcify.dev/97/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) |

The remaining five contracts (`TestUSDT`, `TestnetPriceSource`, `Semaphore`, `SemaphoreVerifier`, and `ZecProofDesk`'s `PayungPool`) are listed in [`docs/SECURITY.md`](docs/SECURITY.md#deployment). All nine match their source code exactly (`exact_match`) on Sourcify and are verified on BscScan Testnet.

A full round paid with real test ZEC, made on the live site on 25 December 2026: [payment on Zcash Testnet](https://testnet.zcashexplorer.app/transactions/31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c), [ticket](https://testnet.bscscan.com/tx/0xf5f28377d2fa04d20f2978396505e6bfdf87346947d0220ee76958e7f9dbd887), [end price](https://testnet.bscscan.com/tx/0x3c36b04c4dc55c03959882d15ccc3c9f8c9135d2d5a679fdaaed9bce3f06be18), [payout](https://testnet.bscscan.com/tx/0xcd24bf809147ae831c0eced64bf99ef611c325c3015de2315460e59b94c84424). It was the only ticket in its batch, so it proves the route, not the privacy.

The round in the demo video, made the same evening with 21 tickets in the batch:

| Step | Transaction |
|---|---|
| Payment on Zcash Testnet | [`9bf7dacc…63bc66`](https://testnet.zcashexplorer.app/transactions/9bf7daccf3ae6d8d82d28ad1526f9f6cefd99b711b8280b90064ba61d963bc66) |
| Ticket on BSC Testnet | [`0xb137b29e…976c9b`](https://testnet.bscscan.com/tx/0xb137b29e3f79771b255b054a144f8ceeeebfda877d152732a1e1e1429d976c9b) |
| Payout of $9.47 to a new address | [`0x83a42ab3…f87960`](https://testnet.bscscan.com/tx/0x83a42ab33bc2dfba202aa72fe4d47cc05ba377f303c7c171ffa0c8f689f87960) |

All 21 tickets were ours. It shows how a payout hides among many tickets, not a crowd of strangers.

## Run it

You need Node.js 22.18 or newer and [Foundry](https://getfoundry.sh).

The web app:

```
cd web && npm install && npm run dev
```

The contracts and their tests:

```
cd contracts && npm install
git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std
forge test
```

Practice mode, wallet purchases and the proof page work on a local copy as they are. The ZEC payment also needs the server function in `web/api/relay.ts`, which runs on Vercel with its own testnet key in `PAYUNG_SERVER_KEY`.

## Build on it

Payung connects to NoirWallet through its [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter) with live browser extension detection (`window.noirwallet` and `noirwallet#initialized`), shielded testnet enforcement, and a scannable ZIP-321 QR/URI fallback for any other Zcash testnet wallet. The browser integration is covered by unit tests and Playwright E2E tests against a simulated `window.noirwallet` v2.3.0 provider and fallback mode.

**[Integration guide](docs/INTEGRATION.md)**: the full steps for wallets and apps. To try it without a key or a wallet, run `npm run example` in `web/`. It makes a ticket, asks the contract for its Zcash address and price, and asks the server for the payment status.

Any app or wallet can sell a Payung ticket for ZEC. The contracts take the order from anyone:

1. Make the ticket codes ([Semaphore](https://semaphore.pse.dev) identities) and build the order. `web/src/ticket-worker.ts` makes the codes and `web/src/chain.ts` builds the order.
2. Call `ZecDesk.depositHash(order)` and turn the result into a Zcash address with `depositAddress` in `web/src/zec.ts`. Ask the user's wallet to pay the exact amount there.
3. Send the order to the server, which waits for three Zcash blocks and calls `buyWithZec`. The tickets now exist in `PayungPool`.
4. After the batch is settled, make the proof in the browser and call `PayungPool.claim`, or let the server send it so the new address needs no BNB.

[The steps in detail, and what you trust at each one](docs/ARCHITECTURE.md#a-zec-payment-on-testnet).

## Credits

[Zelay](https://github.com/samraddhsingh20/zelay-bnb) (MIT) for the Solidity code that reads Zcash headers and transactions, in `contracts/src/zcash`. [Semaphore](https://semaphore.pse.dev) for the proofs, [OpenZeppelin Contracts](https://www.openzeppelin.com/contracts), [Pyth](https://pyth.network) for prices, [viem](https://viem.sh), NoirWallet's [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter). BNB Chain wallet icons come from [RainbowKit](https://github.com/rainbow-me/rainbowkit) (MIT), Zcash wallet icons from each project's own repository. All names and logos belong to their owners.
