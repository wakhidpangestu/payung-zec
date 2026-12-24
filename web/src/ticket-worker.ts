// Kerja kriptografi di luar thread utama supaya halaman tidak macet. Kunci tidak pernah meninggalkan browser.
import { Group } from "@semaphore-protocol/group";
import { Identity } from "@semaphore-protocol/identity";
import { generateProof, verifyProof } from "@semaphore-protocol/proof";
import { keccak_256 } from "@noble/hashes/sha3";
import { poseidon2 } from "poseidon-lite/poseidon2";

const DEPTH = 5;

export interface Jobs {
  create: { in: { count: number }; out: { keys: string[]; commitments: string[] } };
  open: { in: { keys: string[] }; out: { commitments: string[] } };
  marks: { in: { keys: string[]; scope: string }; out: { nullifiers: string[] } };
  prove: {
    in: { key: string; members: string[]; message: string; scope: string; wasm: Uint8Array; zkey: Uint8Array };
    out: { depth: number; nullifier: string; root: string; points: string[]; valid: boolean };
  };
}

const run: { [K in keyof Jobs]: (input: Jobs[K]["in"]) => Promise<Jobs[K]["out"]> } = {
  async create({ count }) {
    const list = Array.from({ length: count }, () => new Identity());
    return { keys: list.map((i) => i.export()), commitments: list.map((i) => String(i.commitment)) };
  },
  async open({ keys }) {
    return { commitments: keys.map((k) => String(Identity.import(k).commitment)) };
  },
  /** Tanda tiket terpakai, dihitung sama seperti di sirkuit Semaphore, tanpa perlu membuat bukti. */
  async marks({ keys, scope }) {
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => Number((BigInt(scope) >> BigInt(8 * (31 - i))) & 255n));
    const hashed = keccak_256(bytes).reduce((n, b) => (n << 8n) | BigInt(b), 0n) >> 8n;
    return { nullifiers: keys.map((k) => String(poseidon2([hashed, Identity.import(k).secretScalar]))) };
  },
  async prove({ key, members, message, scope, wasm, zkey }) {
    // Pustakanya menerima isi berkas langsung, walau tipenya hanya menyebut alamat.
    const files = { wasm, zkey } as unknown as { wasm: string; zkey: string };
    const group = new Group(members.map(BigInt));
    const proof = await generateProof(Identity.import(key), group, BigInt(message), BigInt(scope), DEPTH, files);
    return {
      depth: proof.merkleTreeDepth,
      nullifier: proof.nullifier,
      root: proof.merkleTreeRoot,
      points: [...proof.points],
      valid: (await verifyProof(proof)) && proof.merkleTreeRoot === String(group.root),
    };
  },
};

self.onmessage = async ({ data }: MessageEvent<{ id: number; job: keyof Jobs; input: never }>) => {
  try {
    self.postMessage({ id: data.id, out: await run[data.job](data.input) });
  } catch (e) {
    self.postMessage({ id: data.id, error: e instanceof Error ? e.message : String(e) });
  }
};
