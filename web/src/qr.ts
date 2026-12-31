// Compact ISO/IEC 18004 QR code encoder (Byte mode, EC level M, versions 1-9) rendered as crisp SVG.
// Zero external dependencies so web bundle stays lean while supporting real Zcash ZIP-321 URIs.

interface Spec {
  version: number;
  align: number[];
  ecPerBlock: number;
  blocks: [count: number, dataBytes: number][];
}

const SPECS: Spec[] = [
  { version: 1, align: [], ecPerBlock: 10, blocks: [[1, 16]] },
  { version: 2, align: [6, 18], ecPerBlock: 16, blocks: [[1, 28]] },
  { version: 3, align: [6, 22], ecPerBlock: 26, blocks: [[1, 44]] },
  { version: 4, align: [6, 26], ecPerBlock: 18, blocks: [[2, 32]] },
  { version: 5, align: [6, 30], ecPerBlock: 24, blocks: [[2, 43]] },
  { version: 6, align: [6, 34], ecPerBlock: 16, blocks: [[4, 27]] },
  { version: 7, align: [6, 22, 38], ecPerBlock: 18, blocks: [[4, 31]] },
  { version: 8, align: [6, 24, 42], ecPerBlock: 22, blocks: [[2, 38], [2, 39]] },
  { version: 9, align: [6, 26, 46], ecPerBlock: 22, blocks: [[3, 36], [2, 37]] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let x = 1, i = 0; i < 255; i++) {
  GF_EXP[i] = x;
  GF_LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;

const gfMul = (a: number, b: number) => (a && b ? GF_EXP[GF_LOG[a]! + GF_LOG[b]!]! : 0);

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
  }
  return rem;
}

function bch(data: number, dataBits: number, poly: number, totalBits: number): number {
  const ecBits = totalBits - dataBits;
  let rem = data << ecBits;
  for (let i = dataBits - 1; i >= 0; i--) {
    if (rem & (1 << (i + ecBits))) rem ^= poly << i;
  }
  return (data << ecBits) | rem;
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = SPECS.find((s) => s.blocks.reduce((sum, [c, d]) => sum + c * d, 0) >= bytes.length + 2);
  if (!spec) throw new Error("QR payload too long");

  const capacity = spec.blocks.reduce((sum, [c, d]) => sum + c * d, 0);
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4); // Byte mode
  push(bytes.length, 8); // Versions 1..9 use 8-bit char count
  for (const b of bytes) push(b, 8);
  const maxBits = capacity * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!;
    codewords.push(b);
  }
  for (let pad = 0; codewords.length < capacity; pad ^= 1) codewords.push(pad ? 0x11 : 0xec);

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = Uint8Array.from(codewords.slice(offset, offset + len));
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }

  const stream: number[] = [];
  const maxData = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) for (const b of dataBlocks) if (i < b.length) stream.push(b[i]!);
  for (let i = 0; i < spec.ecPerBlock; i++) for (const b of ecBlocks) stream.push(b[i]!);

  const size = 17 + 4 * spec.version;
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (r: number, c: number, v: boolean, fn = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r]![c] = v;
    if (fn) fixed[r]![c] = true;
  };

  // Finder patterns + separators
  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        set(fr + dr, fc + dc, inside && (border || center));
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (fixed[ar]![ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          set(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      set(8, i, false);
      set(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) set(size - 1 - i, 8, false);
  set(size - 8, 8, true);

  // Version info for versions >= 7
  if (spec.version >= 7) {
    const vBits = bch(spec.version, 6, 0x1f25, 18);
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      set(a, b, bit);
      set(b, a, bit);
    }
  }

  // Place data bits in upward/downward zigzag
  let bitIndex = 0;
  const totalBits = stream.length * 8;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    const up = (((size - 1 - col) >> 1) & 1) === 0;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (fixed[r]![c]) continue;
        const v = bitIndex < totalBits ? Boolean((stream[bitIndex >> 3]! >> (7 - (bitIndex & 7))) & 1) : false;
        grid[r]![c] = v;
        bitIndex++;
      }
    }
  }

  const masks: ((r: number, c: number) => boolean)[] = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  const writeFormat = (m: boolean[][], maskId: number) => {
    // EC level M = 00
    const fmt = bch(maskId, 5, 0x537, 15) ^ 0x5412;
    const bit = (i: number) => Boolean((fmt >> i) & 1);
    const left = [0, 1, 2, 3, 4, 5, 7, 8];
    const top = [0, 1, 2, 3, 4, 5, 7];
    for (let i = 0; i < 6; i++) m[8]![left[i]!] = bit(14 - i);
    m[8]![7] = bit(8);
    m[8]![8] = bit(7);
    m[7]![8] = bit(6);
    for (let i = 0; i < 6; i++) m[5 - i]![8] = bit(5 - i);
    for (let i = 0; i < 7; i++) m[size - 1 - i]![8] = bit(14 - i);
    for (let i = 0; i < 8; i++) m[8]![size - 8 + i] = bit(7 - i);
    void top;
  };

  const penalty = (m: boolean[][]): number => {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (m[r]![c] === m[r]![c - 1]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (m[r]![c] === m[r - 1]![c]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = m[r]![c];
        if (v === m[r]![c + 1] && v === m[r + 1]![c] && v === m[r + 1]![c + 1]) score += 3;
      }
    }
    let dark = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (m[r]![c]) dark++;
    score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    return score;
  };

  let best = grid;
  let bestScore = Infinity;
  for (let maskId = 0; maskId < 8; maskId++) {
    const fn = masks[maskId]!;
    const cand = grid.map((row, r) => row.map((v, c) => (fixed[r]![c] ? v : fn(r, c) ? !v : v)));
    writeFormat(cand, maskId);
    const score = penalty(cand);
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return { version: spec.version, size, modules: best };
}

/** Render a crisp, high-contrast scannable SVG with a 4-module quiet zone. */
export function qrSvg(text: string, label = "Zcash payment QR code"): string {
  const { size, modules } = encodeQr(text);
  const quiet = 4;
  const total = size + quiet * 2;
  let d = "";
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
    }
  }
  const esc = label.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${esc}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff" rx="2"/><path d="${d}" fill="#0a0b0d"/></svg>`;
}
