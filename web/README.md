# Payung ZEC web app

Static site plus one server function, `api/relay.ts`, that runs on Vercel. Vite and TypeScript, no framework.

```
npm install
npm run dev      # local development
npm test         # price formula, ticket file, claim message, Zcash replies
npm run build    # output in dist/
```

Connects to BSC Testnet with the addresses in `src/deployment.json`. After a new deployment:

```
npm run deployment -- path/to/bsc-testnet.json   # drops the trial ticket keys on purpose
npm run tests-list -- ../contracts               # refreshes the audit section from forge test
```

Without the server the site still works, except for paying with test ZEC. `PAYUNG_SERVER_KEY` holds its key and is set only in the hosting provider's settings.

How the files fit together: [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md#web-app).

`public/zk/` is copied from the Semaphore package during the build and downloaded only when someone collects a payout.
