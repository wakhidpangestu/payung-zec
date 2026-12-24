#!/bin/sh
# Jadikan satu berkas yang bisa dijalankan dengan Node saja, tanpa npm install.
set -e
cd "$(dirname "$0")/.."
npx esbuild deploy/deploy.mjs --bundle --platform=node --format=esm --outfile=deploy/dist/payung-testnet.mjs --minify --log-level=warning \
  --banner:js='import{createRequire as __cr}from"module";const require=__cr(import.meta.url);'
cp deploy/contracts.json node_modules/@zk-kit/semaphore-artifacts/semaphore-5.wasm node_modules/@zk-kit/semaphore-artifacts/semaphore-5.zkey deploy/dist/
