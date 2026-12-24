// Payung obsidian dan hujan, WebGL2 tanpa pustaka supaya halaman tetap ringan.

export interface Pose {
  x: number; // geser di layar, -1 kiri sampai 1 kanan
  y: number;
  scale: number;
  alpha: number;
}

const RAIN = 900;

// Bentuk kanopi dipakai dua kali: menggambar kain dan menentukan di mana hujan berhenti.
const CANOPY = `
uniform float uOpen; uniform float uBurst;
const float PI = 3.14159265;
float radiusOf(){ return mix(1.05, 2.05, uOpen); }
float heightOf(){ return mix(1.05, .92, uOpen); }
vec3 canopy(float u, float a){
  float between = abs(sin(a * 4.));
  float ang = u * 1.38;
  float r = radiusOf() * sin(ang) / sin(1.38) * (1. - .075 * u * u * between);
  float y = heightOf() * (cos(ang) - cos(1.38)) / (1. - cos(1.38));
  y += .13 * pow(u, 5.) * between - .05 * sin(u * PI) * between;
  return vec3(cos(a) * r, y, sin(a) * r);
}`;

const VIEW = `
uniform vec2 uRes; uniform vec4 uPose; uniform vec2 uTilt; uniform float uTime;
vec3 turn(vec3 p){
  float s = sin(uTilt.y), c = cos(uTilt.y); p.yz = mat2(c, s, -s, c) * p.yz;
  s = sin(uTilt.x); c = cos(uTilt.x); p.xy = mat2(c, s, -s, c) * p.xy;
  return p;
}
vec4 project(vec3 p){
  p.y -= .12; p *= uPose.z;
  float a = -.16; p.yz = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.yz;
  float z = p.z - 7.2, f = 2.6, aspect = uRes.x / uRes.y;
  float fit = min(1., aspect * 1.15);
  return vec4(p.x * f * fit / aspect + uPose.x * -z, p.y * f * fit + uPose.y * -z, (-z - 1.) / 14. * -z * 2. + z, -z);
}`;

const STUDIO = `
float box(vec3 d, vec3 n, float w, float h){
  vec3 t = normalize(cross(n, vec3(.01, 1., .02))), b = cross(t, n);
  float k = dot(d, n); if (k <= 0.) return 0.;
  vec2 q = abs(vec2(dot(d, t), dot(d, b)) / k);
  return smoothstep(w, w * .55, q.x) * smoothstep(h, h * .55, q.y);
}
vec3 studio(vec3 d){
  float l = .008 + .03 * smoothstep(-.3, 1., d.y);
  l += 1.7 * box(d, normalize(vec3(-.7, .75, .45)), .38, .75);
  l += .55 * box(d, normalize(vec3(.95, .35, .2)), .12, 1.1);
  l += .35 * box(d, normalize(vec3(.1, .6, -1.)), 1.2, .16);
  l += .10 * box(d, normalize(vec3(.2, -.7, .8)), .9, .3);
  return vec3(l) * vec3(.97, 1., 1.04);
}`;

const solidVS = `#version 300 es
precision highp float;
in vec3 aPos; in float aKind;
${CANOPY}${VIEW}
out vec3 vN; out vec3 vP; out vec3 vUv; flat out float vKind;
vec3 tube(vec3 a, vec3 b, float ang, float r, out vec3 n){
  vec3 d = normalize(b - a), s = normalize(cross(d, vec3(.3, .1, 1.))), t = cross(d, s);
  n = s * cos(ang) + t * sin(ang); return n * r;
}
vec3 shaft(float t){
  float bottom = -2.05, bend = .27;
  if (t < .8) return vec3(0., mix(heightOf() + .2, bottom, t / .8), 0.);
  float a = (t - .8) / .2 * PI * 1.08; return vec3(bend - bend * cos(a), bottom - bend * sin(a), 0.);
}
void main(){
  vec3 p, n; vKind = aKind; vUv = aPos;
  if (aKind < .5) {
    float u = aPos.x, a = aPos.y, e = .012;
    p = canopy(u, a);
    float u0 = max(u - e, .004), u1 = u + e;
    n = normalize(cross(canopy(u, a + e) - canopy(u, a - e), canopy(u1, a) - canopy(u0, a)));
  } else if (aKind < 1.5) {
    p = shaft(aPos.x);
    float r = aPos.x < .02 ? .012 : aPos.x < .8 ? .026 : .05;
    p += tube(shaft(aPos.x), shaft(aPos.x + .01), aPos.y, r, n);
  } else {
    float a = aPos.z * PI / 4., t = aPos.x;
    vec3 tip = canopy(.64, a) - vec3(0., .02, 0.), hub = vec3(0., -.12, 0.);
    p = mix(hub, tip, t); p += tube(hub, tip, aPos.y, .011, n);
  }
  // Terurai per lapis: kain naik, rangka tetap, gagang turun.
  p.y += uBurst * (aKind < .5 ? 1.35 : aKind < 1.5 ? -1.5 : .35);
  vP = turn(p); vN = turn(n);
  gl_Position = project(vP);
}`;

const solidFS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vP; in vec3 vUv; flat in float vKind;
uniform vec4 uPose; uniform float uTime; uniform float uRain; uniform float uBurst; uniform float uFocus;
out vec4 o;
${STUDIO}
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main(){
  vec3 v = normalize(vec3(0., 1.3, 7.2) / uPose.z - vP), n = normalize(vN);
  bool inside = vKind < .5 && !gl_FrontFacing;
  if (dot(n, v) < 0.) n = -n;
  float seam = 0., wet = 0.;
  if (vKind < .5) {
    float k = abs(fract(vUv.y * 4. / 3.14159265 + .5) - .5), w = .010 / max(vUv.x, .12);
    seam = smoothstep(w * 1.8, w * .5, k);
    if (!inside) {
      // Riak kecil tempat tetes jatuh.
      vec2 g = vec2(vUv.y * 9., vUv.x * 11.), c = floor(g), f = fract(g) - .5;
      float h = hash(c), t = fract(uTime * (.5 + h * .6) + h * 7.), d = length(f);
      wet = step(h, uRain * .8) * sin((d - t * .5) * 42.) * smoothstep(.12, 0., abs(d - t * .5)) * (1. - t);
      n = normalize(n + wet * .22 * vec3(f, 0.));
    }
  }
  float fres = pow(1. - max(dot(n, v), 0.), 4.);
  vec3 c = studio(reflect(-v, n)) * mix(.52, 1., fres);
  c += .004 + fres * .16;
  if (inside) c = c * .3 + .012 + .05 * smoothstep(.5, 1., vUv.x);
  c += seam * (inside ? .05 : .10);
  if (vKind < .5) c += smoothstep(.985, 1., vUv.x) * .5;
  if (vKind > .5 && vKind < 1.5) c = c * 1.5 + .03;
  // Bagian yang sedang dijelaskan menyala, sisanya meredup.
  float part = vKind < .5 ? 0. : vKind > 1.5 ? 1. : 2., lit = 1. - min(abs(uFocus - part), 1.);
  c *= mix(1., mix(.4, 1.9, lit), min(uBurst * 1.5, 1.)); if (vKind > 1.5) c += .4 * lit * min(uBurst, 1.);
  c = c / (1. + c * .35);
  o = vec4(pow(c, vec3(.4545)), 1.) * uPose.w;
}`;

const rainVS = `#version 300 es
precision highp float;
in vec2 aCorner; in vec4 aSeed;
${CANOPY}${VIEW}
uniform float uRain; uniform float uSplash;
out float vA; out vec2 vC;
void main(){
  float rate = 1.5 + aSeed.w * .7, span = 7.;
  vec2 xz = (aSeed.xy - .5) * vec2(11., 6.);
  float cyc = uTime * rate / span + aSeed.z, k = fract(cyc);
  xz.x += fract(floor(cyc) * .618 + aSeed.x) * 1.2 - .6;
  float r = length(xz), R = radiusOf();
  float ground = -2.6, stop = ground;
  if (r < R * .95) {
    float u = asin(min(r / R * sin(1.38), .98)) / 1.38;
    stop = turn(canopy(u, atan(xz.y, xz.x))).y + .02;
  }
  float hit = (3.9 - stop) / span, on = step(aSeed.w, uRain);
  if (uSplash < .5) {
    float y = 3.9 - k * span, len = .20 + .16 * uRain;
    vec3 p = vec3(xz.x, max(y + aCorner.y * len, stop), xz.y);
    gl_Position = project(p);
    gl_Position.x += aCorner.x * 1.3 / uRes.x * gl_Position.w;
    vA = on * step(k, hit) * (.16 + .3 * aSeed.z) * smoothstep(3.9, 2.9, y);
    vC = vec2(0., aCorner.y);
  } else {
    float t = (k - hit) / .05;
    gl_Position = project(vec3(xz.x, stop + .01, xz.y));
    gl_Position.xy += aCorner * vec2(.075, .035) * (.25 + t) / vec2(uRes.x / uRes.y, 1.) * uPose.z * gl_Position.w * .45;
    vA = on * step(0., t) * step(t, 1.) * (1. - t) * (r < R * .95 ? .75 : .22);
    vC = aCorner;
  }
  if (vA <= 0.) gl_Position = vec4(2., 2., 2., 1.);
}`;

const rainFS = `#version 300 es
precision highp float;
in float vA; in vec2 vC; uniform float uSplash; uniform vec4 uPose; out vec4 o;
void main(){
  float a = vA;
  if (uSplash > .5) { float d = length(vC); a *= smoothstep(1., .8, d) * smoothstep(.45, .8, d); }
  else a *= smoothstep(1., 0., vC.y);
  a *= max(uPose.w, .35); o = vec4(vec3(.86, .9, .95) * a, a * .4);
}`;

function program(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const p = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const logs = gl.getAttachedShaders(p)!.map((s) => gl.getShaderInfoLog(s)).join("\n");
    throw new Error(`Shader: ${gl.getProgramInfoLog(p)} ${logs}`);
  }
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  return { p, u: (name: string) => uniforms.get(name) ?? (uniforms.set(name, gl.getUniformLocation(p, name)), uniforms.get(name)!) };
}

function solidMesh() {
  const data: number[] = [];
  const index: number[] = [];
  const grid = (nu: number, nv: number, kind: number, at: (i: number, j: number) => [number, number, number]) => {
    const base = data.length / 4;
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) data.push(...at(i / nu, j / nv), kind);
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const a = base + i * (nv + 1) + j;
        index.push(a, a + nv + 1, a + 1, a + 1, a + nv + 1, a + nv + 2);
      }
  };
  const turn = Math.PI * 2;
  grid(36, 160, 0, (u, v) => [0.004 + u * 0.996, v * turn, 0]);
  grid(64, 10, 1, (u, v) => [u, v * turn, 0]);
  for (let rib = 0; rib < 8; rib++) grid(1, 6, 2, (u, v) => [u, v * turn, rib]);
  return { data: new Float32Array(data), index: new Uint16Array(index) };
}

export function createScene(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
  if (!gl) return null;
  const solid = program(gl, solidVS, solidFS);
  const rain = program(gl, rainVS, rainFS);

  const mesh = solidMesh();
  const solidVao = gl.createVertexArray();
  gl.bindVertexArray(solidVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.index, gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(solid.p, "aPos");
  const kind = gl.getAttribLocation(solid.p, "aKind");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(kind);
  gl.vertexAttribPointer(kind, 1, gl.FLOAT, false, 16, 12);

  const rainVao = gl.createVertexArray();
  gl.bindVertexArray(rainVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(rain.p, "aCorner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from({ length: RAIN * 4 }, Math.random), gl.STATIC_DRAW);
  const seed = gl.getAttribLocation(rain.p, "aSeed");
  gl.enableVertexAttribArray(seed);
  gl.vertexAttribPointer(seed, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(seed, 1);

  const now = { open: 0.5, burst: 0, focus: 0, rain: 0.35, x: 0, y: 0, scale: 1, alpha: 1, tx: 0, ty: 0 };
  const goal = { ...now };
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const small = matchMedia("(max-width: 760px)");
  let frame = 0;
  let last = 0;
  let time = 4;
  // Kalau perangkat kewalahan, resolusi diturunkan sendiri lalu gambar dilewati selang-seling.
  let quality = 1;
  let pace = 16;
  let skip = false;

  function resize() {
    const dpr = Math.min(devicePixelRatio, small.matches ? 1.5 : 2) * quality;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  }

  function draw() {
    resize();
    gl!.viewport(0, 0, canvas.width, canvas.height);
    gl!.clearColor(0, 0, 0, 0);
    gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);
    for (const prog of [solid, rain]) {
      gl!.useProgram(prog.p);
      gl!.uniform1f(prog.u("uOpen"), now.open);
      gl!.uniform1f(prog.u("uBurst"), now.burst);
      gl!.uniform1f(prog.u("uFocus"), now.focus);
      gl!.uniform1f(prog.u("uTime"), time);
      gl!.uniform1f(prog.u("uRain"), now.rain);
      gl!.uniform2f(prog.u("uRes"), canvas.width, canvas.height);
      gl!.uniform2f(prog.u("uTilt"), now.tx - 0.1, now.ty);
      gl!.uniform4f(prog.u("uPose"), now.x, now.y, now.scale, now.alpha);
    }
    gl!.enable(gl!.DEPTH_TEST);
    gl!.enable(gl!.BLEND);
    gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA);
    if (now.alpha > 0.01) {
      gl!.useProgram(solid.p);
      gl!.bindVertexArray(solidVao);
      gl!.drawElements(gl!.TRIANGLES, mesh.index.length, gl!.UNSIGNED_SHORT, 0);
    }
    gl!.useProgram(rain.p);
    gl!.depthMask(false);
    gl!.bindVertexArray(rainVao);
    for (const splash of [0, 1]) {
      gl!.uniform1f(rain.u("uSplash"), splash);
      gl!.drawArraysInstanced(gl!.TRIANGLE_STRIP, 0, 4, small.matches ? RAIN / 2 : RAIN);
    }
    gl!.depthMask(true);
  }

  function step(t: number) {
    frame = requestAnimationFrame(step);
    if (quality <= 0.5 && pace > 24 && (skip = !skip)) return;
    const dt = Math.min((t - last) / 1000, 0.05);
    pace += (Math.min(t - last, 100) - pace) * 0.08;
    if (pace > 24 && quality > 0.5) [quality, pace] = [quality * 0.7, 16];
    last = t;
    time += dt * 1.6;
    const k = 1 - Math.exp(-dt * 5);
    for (const key of Object.keys(now) as (keyof typeof now)[]) now[key] += (goal[key] - now[key]) * k;
    if (now.alpha > 0.01 || now.rain > 0.01) draw();
  }

  function play() {
    cancelAnimationFrame(frame);
    if (still.matches) {
      Object.assign(now, goal, { tx: 0, ty: 0 });
      draw();
    } else if (!document.hidden) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  }

  document.addEventListener("visibilitychange", () => (document.hidden ? cancelAnimationFrame(frame) : play()));
  still.addEventListener("change", play);
  addEventListener("resize", () => still.matches && draw());
  if (matchMedia("(hover: hover)").matches)
    addEventListener("pointermove", (e) => {
      goal.tx = -(e.clientX / innerWidth - 0.5) * 0.22;
      goal.ty = (e.clientY / innerHeight - 0.5) * 0.12;
    });
  play();

  return {
    set(values: Partial<Pose & { open: number; rain: number; burst: number; focus: number }>) {
      Object.assign(goal, values);
      if (still.matches) play();
    },
  };
}
