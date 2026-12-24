// Berkas pembuat bukti disajikan dari situs sendiri. Bawaan Semaphore mengunduhnya dari server lain,
// yang jadi bisa melihat alamat internet pengguna saat ia mengambil uang.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const DEPTH = 5; // cukup untuk 32 tiket di rombongan latihan
const from = (ext) => `node_modules/@zk-kit/semaphore-artifacts/semaphore-${DEPTH}.${ext}`;
rmSync("public/zk", { recursive: true, force: true });
mkdirSync("public/zk", { recursive: true });
copyFileSync(from("wasm"), `public/zk/semaphore-${DEPTH}.wasm`);
// Sebagian hosting menolak akhiran .zkey, jadi isinya dibungkus sebagai teks JSON.
writeFileSync(`public/zk/semaphore-${DEPTH}.zkey.json`, JSON.stringify(readFileSync(from("zkey")).toString("base64")));
