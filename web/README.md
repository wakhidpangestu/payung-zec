# Payung ZEC web app

Static site, no server. Vite and TypeScript, no framework.

```
npm install
npm run dev      # local development
npm test         # price formula, ticket file, claim message
npm run build    # output in dist/, works on any static host
```

Connects to BSC Testnet with the addresses in `src/deployment.json`. After a new deployment:

```
npm run deployment -- path/to/bsc-testnet.json   # drops the trial ticket keys on purpose
npm run tests-list -- ../contracts               # refreshes the audit section from forge test
```

How the files fit together: [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md#web-app).

`public/zk/` is copied from the Semaphore package during the build and downloaded only when someone collects a payout.
