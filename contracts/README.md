# Payung ZEC contracts

| File | Job |
|---|---|
| `src/PayungPool.sol` | Money, ticket sales, settlement, claims |
| `src/PayBox.sol` | One-time payment address for one order |
| `src/PythMedian.sol` | Middle of five Pyth prices, 12 minutes apart |
| `src/IPriceSource.sol` | What the pool needs from a price contract |
| `src/TestnetPriceSource.sol` | Pretend price, refuses BNB Chain mainnet |
| `src/TestnetDesk.sol` | Testnet only: lets anyone run a full round |
| `src/ZecDesk.sol` | Testnet only: the same, plus tickets paid with test ZEC |
| `src/ZecProofDesk.sol` | Testnet only: checks the Zcash payment itself, with no server. Deployed, not used by the site |
| `src/zcash/` | Zcash header chain and transaction reader from [Zelay](https://github.com/samraddhsingh20/zelay-bnb) at commit `435d730` (MIT). One line in `Blake2b.sol` is ours |
| `zcash/` | Tools that build a payment proof and run a round on the proof desk |

All but `PythMedian` are deployed on BSC Testnet. **Not audited by an outside firm.** Read [`../docs/SECURITY.md`](../docs/SECURITY.md) before using any of this.

## Tests

Node.js 22 and [Foundry](https://getfoundry.sh):

```
npm install
git clone --depth 1 https://github.com/foundry-rs/forge-std lib/forge-std
forge test
```

`src/zcash` is compiled with `via_ir`. The other contracts keep the settings they were deployed with, so their bytecode still matches.

`ffi` is on because the claim tests build real Semaphore proofs through `script-ffi/prove.cjs`.

## Deploy to BSC Testnet

```
SOLC=/path/to/solc-0.8.28 node deploy/build.mjs   # compile, keep the exact input for verification
sh deploy/bundle.sh                               # one file that runs with Node alone
```

`deploy/deploy.mjs` deploys, verifies on Sourcify and BscScan, then runs one full round: two purchases, settlement and two claims with real proofs. It saves progress after every step, so it can be run again if it stops.
