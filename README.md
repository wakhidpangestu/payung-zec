# Payung ZEC

Weekly price protection for people who hold ZEC, without showing the world how much they hold.

You pay a small fixed price today. If ZEC ends the week more than 20% down, each $100 ticket pays you up to $30. If it doesn't, the ticket price is gone. A zero-knowledge proof keeps the purchase and the payout apart.

Built for the ZEC track of the BNB Chain Privacy Hackathon. It is a prototype: it runs on BSC Testnet with pretend money and a pretend price, and no outside firm has audited it.

**Watch:** [pitch, 2:42](https://youtu.be/ZPVyGJHTf3I) · [demo of one full round on the live site, 1:55](https://youtu.be/y-gSUEriKuw)

## The problem, and why ZEC and BNB Chain

**The problem.** In June 2026 ZEC closed at $610 and seven days later at $430. Protection against that exists on public chains, but it shows everyone what you hold, what you paid and what you got back. People who chose a private coin should not have to give that up.

**What ZEC does here.** You pay for a ticket from a shielded ZEC balance. Each order gets its own Zcash address, worked out by the contract, so the payment can be checked without naming the sender.

**What BNB Chain does here.** Zcash has no smart contracts. BNB Chain holds the reserve, applies the payout rule and checks the zero-knowledge proof. In return it gets a reason for ZEC holders to use it: a product that pays out there and that they can pay for in ZEC.

## For judges

Start with the **[proof page](https://payung-zec.vercel.app/proof)**. It needs no wallet. Your browser reads two finished rounds from public nodes, one of them paid with test ZEC, replays two attacks and shows the contract's answers. `cd web && npm install && npm run check` does the same in a terminal.

| ZEC track criterion | Where to look |
|---|---|
| It works | [Watch the demo](https://youtu.be/y-gSUEriKuw). A shielded payment with test ZEC became a ticket and paid out to a new address: [Zcash](https://testnet.zcashexplorer.app/transactions/31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c), [ticket](https://testnet.bscscan.com/tx/0xf5f28377d2fa04d20f2978396505e6bfdf87346947d0220ee76958e7f9dbd887), [payout](https://testnet.bscscan.com/tx/0xcd24bf809147ae831c0eced64bf99ef611c325c3015de2315460e59b94c84424). The [proof page](https://payung-zec.vercel.app/proof) checks it live |
| Use of ZEC | A holder pays for protection from a shielded balance. Every order has its own Zcash address, made by the contract. [How it works](docs/ARCHITECTURE.md#a-zec-payment-on-testnet) |
| Value for BNB Chain | Zcash has no smart contracts to hold a reserve or pay by rule. BNB Chain does that part, and checks the zero-knowledge proof at payout |
| Ease of use | [Practice mode](https://payung-zec.vercel.app/app) runs a whole round in the browser. Phone and desktop, English and Indonesian |
| Where it can go | A [second desk](docs/ARCHITECTURE.md#the-desk-that-checks-zcash-itself) that reads Zcash blocks on BNB Chain, so no server has to be trusted. It runs on BSC Testnet and made a ticket from a real shielded payment: [Zcash payment](https://testnet.zcashexplorer.app/transactions/e38d7481624dd967099ab76d837de9eba2684b9adb2510b1c3e136d76debcbf4), [18 block headers](https://testnet.bscscan.com/tx/0x5d5c718874d613fe0e110f666c83dbeaaa137f636f605e78fdb4e235a707a799), [ticket](https://testnet.bscscan.com/tx/0x8a89bd29bd3b953261f099cbab54115ae55fb1adf10abb7a20ce89037ec87ddd), [payout](https://testnet.bscscan.com/tx/0x8cf75ebdbb8c8d0d50f12fe220c71aa7c6a5478d054259986d03cac7c622ab70). The site does not use it yet |
| Who would provide the money | [Profit and loss for a provider](docs/PROVIDER.md) on ZEC prices since 2019, worst weeks included. `npm run provider` in `web/` repeats it |

## Try it

**Live app: https://payung-zec.vercel.app**

- **Practice mode** needs no wallet. [Open the app](https://payung-zec.vercel.app/app) and choose Practice.
- **BSC Testnet** needs a wallet and a little free test BNB for gas. The contract gives you the test dollars. A round takes three minutes: one minute of sale, then two minutes that stand for seven days.
- **Test ZEC** pays for tickets with a shielded payment on Zcash Testnet. You need NoirWallet or any Zcash testnet wallet and free test ZEC, but no BNB. No wallet? For one ticket, press **No wallet? Payung pays**, and the server sends real test ZEC to your order. The contract makes a Zcash address for each order, so anyone can match the payment to the tickets. [How it works and what you trust](docs/ARCHITECTURE.md#a-zec-payment-on-testnet).

## What is in here

| Folder | Contents |
|---|---|
| `contracts/` | Solidity contracts, 116 Foundry tests (80 for the contracts the site uses), deploy script |
| `web/` | Web app in English and Indonesian |
| `docs/ARCHITECTURE.md` | How the parts fit together |
| `docs/PROVIDER.md` | What a provider of the reserve would have earned and lost |
| `docs/SECURITY.md` | Our own review: 11 findings and their fixes, and what can still go wrong |
| `deployments/bsc-testnet.json` | Addresses, verification and the first full round |
| `deployments/bsc-testnet-zec-proof.json` | The second desk and its round |
| `logo/` | Logo files |

## Contracts on BSC Testnet

| Contract | Address |
|---|---|
| PayungPool | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://repo.sourcify.dev/97/0x3922198e32202E113CA5208CD2672b086D1E71a5) |
| ZecDesk | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://repo.sourcify.dev/97/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) |

The other four are in [`docs/SECURITY.md`](docs/SECURITY.md#deployment). All six match their source code exactly on Sourcify.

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

Payung connects to NoirWallet through its [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter), and any Zcash testnet wallet can pay the same address. The adapter has been tested with a mock wallet, not yet with the real extension.

**[Integration guide](docs/INTEGRATION.md)**: the full steps for wallets and apps. To try it without a key or a wallet, run `npm run example` in `web/`. It makes a ticket, asks the contract for its Zcash address and price, and asks the server for the payment status.

Any app or wallet can sell a Payung ticket for ZEC. The contracts take the order from anyone:

1. Make the ticket codes ([Semaphore](https://semaphore.pse.dev) identities) and build the order. `web/src/ticket-worker.ts` makes the codes and `web/src/chain.ts` builds the order.
2. Call `ZecDesk.depositHash(order)` and turn the result into a Zcash address with `depositAddress` in `web/src/zec.ts`. Ask the user's wallet to pay the exact amount there.
3. Send the order to the server, which waits for three Zcash blocks and calls `buyWithZec`. The tickets now exist in `PayungPool`.
4. After the batch is settled, make the proof in the browser and call `PayungPool.claim`, or let the server send it so the new address needs no BNB.

[The steps in detail, and what you trust at each one](docs/ARCHITECTURE.md#a-zec-payment-on-testnet).

## Credits

[Zelay](https://github.com/samraddhsingh20/zelay-bnb) (MIT) for the Solidity code that reads Zcash headers and transactions, in `contracts/src/zcash`. [Semaphore](https://semaphore.pse.dev) for the proofs, [OpenZeppelin Contracts](https://www.openzeppelin.com/contracts), [Pyth](https://pyth.network) for prices, [viem](https://viem.sh), NoirWallet's [Zcash Wallet Adapter](https://github.com/NoirWallet/zcash-wallet-adapter). BNB Chain wallet icons come from [RainbowKit](https://github.com/rainbow-me/rainbowkit) (MIT), Zcash wallet icons from each project's own repository. All names and logos belong to their owners.
