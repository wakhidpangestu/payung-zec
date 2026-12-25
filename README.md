# Payung ZEC

Weekly price protection for people who hold ZEC, without showing the world how much they hold.

You pay a small fixed price today. If ZEC ends the week more than 20% down, each $100 ticket pays you up to $30. If it doesn't, the ticket price is gone. A zero-knowledge proof keeps the purchase and the payout apart.

Built for the ZEC track of the BNB Chain Privacy Hackathon. It is a prototype: it runs on BSC Testnet with pretend money and a pretend price, and no outside firm has audited it.

## Try it

**Live app: https://payung-zec.vercel.app**

- **Practice mode** needs no wallet. [Open the app](https://payung-zec.vercel.app/app) and choose Practice.
- **BSC Testnet** needs a wallet and a little free test BNB for gas. The contract gives you the test dollars. A round takes three minutes: one minute of sale, then two minutes that stand for seven days.
- **Test ZEC** pays for tickets with a shielded payment on Zcash Testnet. You need NoirWallet or any Zcash testnet wallet and free test ZEC, but no BNB. The contract makes a Zcash address for each order, so anyone can match the payment to the tickets. [How it works and what you trust](docs/ARCHITECTURE.md#a-zec-payment-on-testnet).

## What is in here

| Folder | Contents |
|---|---|
| `contracts/` | Solidity contracts, 80 Foundry tests, deploy script |
| `web/` | Web app in English and Indonesian |
| `docs/ARCHITECTURE.md` | How the parts fit together |
| `docs/SECURITY.md` | Our review, what we fixed, what can still go wrong |
| `deployments/bsc-testnet.json` | Addresses, verification and the first full round |
| `logo/` | Logo files |

## Contracts on BSC Testnet

| Contract | Address |
|---|---|
| PayungPool | [`0x3922198e32202E113CA5208CD2672b086D1E71a5`](https://repo.sourcify.dev/97/0x3922198e32202E113CA5208CD2672b086D1E71a5) |
| ZecDesk | [`0x6b95a81e9215ff8f079edde4843f234ce3ea403a`](https://repo.sourcify.dev/97/0x6b95a81e9215ff8f079edde4843f234ce3ea403a) |

The other four are in [`docs/SECURITY.md`](docs/SECURITY.md#deployment). All six match their source code exactly on Sourcify.

A full round paid with real test ZEC, made on the live site on 25 December 2026: [payment on Zcash Testnet](https://testnet.zcashexplorer.app/transactions/31f4266a1259f572706726212f26763e513de72cf3dc15336ee2e9812d84f10c), [ticket](https://testnet.bscscan.com/tx/0xf5f28377d2fa04d20f2978396505e6bfdf87346947d0220ee76958e7f9dbd887), [end price](https://testnet.bscscan.com/tx/0x3c36b04c4dc55c03959882d15ccc3c9f8c9135d2d5a679fdaaed9bce3f06be18), [payout](https://testnet.bscscan.com/tx/0xcd24bf809147ae831c0eced64bf99ef611c325c3015de2315460e59b94c84424). It was the only ticket in its batch, so it proves the route, not the privacy.

## Run it

```
cd web && npm install && npm run dev
```

```
cd contracts && npm install
git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std
forge test
```

You need Node.js 22 and [Foundry](https://getfoundry.sh).

## Credits

[Semaphore](https://semaphore.pse.dev) for the proofs, [OpenZeppelin Contracts](https://www.openzeppelin.com/contracts), [Pyth](https://pyth.network) for prices, [viem](https://viem.sh). BNB Chain wallet icons come from [RainbowKit](https://github.com/rainbow-me/rainbowkit) (MIT), Zcash wallet icons from each project's own repository. All names and logos belong to their owners.
