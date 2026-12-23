import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTex, rand, setShadow, mulberry32, lerp, clamp } from '../core/utils.js';
import { pbrMat, PBR } from '../core/pbr.js';
import { blockGeometry, rockGeometry, noise3, fbm3 } from '../world/scatter.js';
import { scrollGeometry, sheetMaterial } from './humanoid.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z), v2 = a => a.map(p => new THREE.Vector2(p[0], p[1]));
const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler();
const clothN = (w, h) => PBR.tileNormal('cloth', w * 2.2, h * 2.2);

/* ---------------- 材质 ---------------- */
export const Mat = {
  stone: (o = {}) => pbrMat('stone', { scale: 0.34, space: 'world', macro: 0.3, ...o }),
  pave: (o = {}) => pbrMat('paving', { scale: 0.22, space: 'world', macro: 0.25, ...o }),
  earth: (o = {}) => pbrMat('earth', { scale: 0.42, space: 'world', macro: 0.3, normal: 1.1, ...o }),
  wood: (o = {}) => pbrMat('wood', { scale: 0.8, macro: 0.25, ...o }),
  thatch: (o = {}) => pbrMat('thatch', { scale: 0.62, macro: 0.3, normal: 1.3, side: THREE.DoubleSide, ...o }),
  bronze: (o = {}) => pbrMat('bronze', { scale: 0.8, macro: 0.15, ...o }),
  clay: (o = {}) => pbrMat('earth', { scale: 1.4, normal: 0.3, macro: 0.2, color: '#d89a78', rough: 0.8, side: THREE.DoubleSide, ...o }),
};

/* ---------------- 造型工具 ---------------- */
let _blocks = null; const blocks = () => _blocks || (_blocks = [1, 2, 3, 4, 5].map(s => { const g = blockGeometry(s, 4); g.userData.shared = true; return g; }));
/** 一批石块：list = [{p, s:[w,h,d], ry}] → InstancedMesh ×5 种风化形状 */
export function blockField(list, mat, seed = 1) {
  const g = new THREE.Group(), r = mulberry32(seed), by = [[], [], [], [], []]; list.forEach(b => by[(r() * 5) | 0].push(b)); const col = new THREE.Color();
  by.forEach((arr, i) => { if (!arr.length) return; const m = new THREE.InstancedMesh(blocks()[i], mat, arr.length); arr.forEach((b, k) => { Q.setFromEuler(E.set((r() - 0.5) * 0.012, (b.ry || 0) + (r() - 0.5) * 0.02, (r() - 0.5) * 0.012)); m.setMatrixAt(k, M4.compose(b.p, Q, V(b.s[0] * (r() < 0.5 ? -1 : 1) * 1.0, b.s[1], b.s[2]).set(b.s[0], b.s[1], b.s[2]))); const l = 0.8 + r() * 0.32; m.setColorAt(k, col.setRGB(l, l * (0.96 + r() * 0.05), l * (0.9 + r() * 0.08))); }); m.castShadow = m.receiveShadow = true; m.computeBoundingSphere(); g.add(m); });
  return g;
}
/* 带夯土起伏的墙体 */
function wallGeo(w, h, d, amp = 0.06, seg = 0.4) {
  const g = new THREE.BoxGeometry(w, h, d, Math.ceil(w / seg), Math.ceil(h / seg), Math.max(1, Math.ceil(d / seg))), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = fbm3(x * 0.8 + w, y * 0.8, z * 0.8 + d, 4) * amp, b = 1 + (0.5 - (y / h + 0.5)) * 0.05, top = y > h / 2 - 0.01 ? noise3(x * 0.9, 3, z * 0.9) * amp : 0; const ex = Math.abs(Math.abs(x) - w / 2) < 0.01, ez = Math.abs(Math.abs(z) - d / 2) < 0.01, r = ex && ez ? 0.06 : 0; p.setXYZ(i, x * (w > d ? 1 : b) + (ex ? Math.sign(x) * (k - r) : 0), y + top, z * (d > w ? 1 : b * 1.05) + (ez ? Math.sign(z) * (k - r) : 0)); }
  g.computeVertexNormals(); return g;
}
/* 原木：略弯、有节疤、两端磨圆 */
export function logGeo(len, r0, r1 = r0, seed = 1, axis = 'y') {
  const rs = 12, n = Math.max(4, Math.ceil(len / 0.45)), g = new THREE.CylinderGeometry(r1, r0, len, rs, n), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), a = Math.atan2(z, x), k = 1 + noise3(Math.cos(a) * 1.2 + seed, y * 1.4, Math.sin(a) * 1.2) * 0.13; p.setXYZ(i, x * k + noise3(y * 0.4 + seed, 1, 2) * r0 * 0.35, y, z * k + noise3(y * 0.4, seed, 5) * r0 * 0.35); }
  if (axis === 'x') g.rotateZ(Math.PI / 2); if (axis === 'z') g.rotateX(Math.PI / 2); g.computeVertexNormals(); return g;
}
/* 茅草檐口垂下的草须：沿路径生成成千上万根草茎 */
function fringe(path, n, len, out = 0.3, seed = 1) {
  const r = mulberry32(seed), pos = [], nor = [], col = [], idx = [];
  for (let i = 0; i < n; i++) {
    const [p, d] = path(r()), L = len * (0.5 + r() * 0.8), w = 0.008 + r() * 0.01, o = d.clone().multiplyScalar(out * (0.6 + r() * 0.8)), side = V(-d.z, 0, d.x).multiplyScalar(w), b = pos.length / 3, j = (r() - 0.5) * 0.22, c = 0.5 + r() * 0.6, y = r() * 0.16;
    for (let k = 0; k <= 2; k++) { const t = k / 2, q = p.clone().addScaledVector(o, t * L).add(V(side.x * j * 30 * t, y - L * (0.35 * t + 0.65 * t * t), side.z * j * 30 * t)); const s = 1 - t * 0.8; pos.push(q.x - side.x * s, q.y, q.z - side.z * s, q.x + side.x * s, q.y, q.z + side.z * s); for (let z = 0; z < 2; z++) { nor.push(d.x, 0.7, d.z); col.push(0.52 * c, 0.39 * c, 0.2 * c); } if (k < 2) { const a = b + k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); return g;
}
const strawMat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });

/* ---------------- 阶梯金字塔：数千块独立石块砌成 ---------------- */
export function buildPyramid({ base = 120, height = 60, levels = 8, top = 24, temple = false } = {}) {
  const g = new THREE.Group(), rnd = mulberry32(base * 7 + levels), lh = height / levels, sm = Mat.stone({ color: '#d8cbb8' }), core = Mat.stone({ color: '#7a6e60' }), sw = Math.max(9, top * 0.36), list = [], ext = (base - top) / 2 / levels + 1.4, front = base / 2 + ext, slope = height / (front - top / 2 + 0.4);
  for (let i = 0; i < levels; i++) {
    const w = base - (base - top) * (i / (levels - 1)), y0 = lh * i, nc = Math.max(3, Math.round(lh / 1.75)), ch = lh / nc, inner = new THREE.Mesh(new THREE.BoxGeometry(w - 1.6, lh, w - 1.6), core); inner.position.y = y0 + lh / 2 - 0.05; inner.castShadow = inner.receiveShadow = true; g.add(inner);
    for (let c = 0; c < nc; c++) { const inset = c * 0.11 - (c === nc - 1 ? 0.28 : 0), W = w / 2 - inset, y = y0 + ch * (c + 0.5);
      for (let s = 0; s < 4; s++) { let u = -W + (rnd() * 0.8) * (c % 2); while (u < W - 0.3) { const bw = Math.min(W - u, 1.9 + rnd() * 2.1), m = u + bw / 2, dep = 1.7, off = W - dep / 2 + (rnd() - 0.5) * 0.1 - (rnd() < 0.03 ? 0.35 : 0); if (!(s === 0 && Math.abs(m) < sw / 2 - bw / 2)) { const a = s * Math.PI / 2; list.push({ p: V(m * Math.cos(a) + off * Math.sin(a), y, -m * Math.sin(a) + off * Math.cos(a)), s: [bw - 0.05, ch - 0.03, dep], ry: a }); } u += bw; } } }
  }
  g.add(blockField(list, sm, 3));
  // 阶梯：实心坡体 + 踏步 + 垂带石
  const n = Math.round(height / 0.42), rise = height / n, zAt = y => front - y / slope, sh = new THREE.Shape(v2([[top / 2 - 2, 0], [front - 0.6, 0], [top / 2 - 1, height - 0.5], [top / 2 - 2, height - 0.5]]));
  const ramp = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: sw + 1.6, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(sw / 2 + 0.8, 0, 0), core); ramp.castShadow = ramp.receiveShadow = true; g.add(ramp);
  const st = []; for (let i = 0; i < n; i++) { let u = -sw / 2 + (i % 2 ? 0 : -0.7); while (u < sw / 2 - 0.2) { const a = Math.max(u, -sw / 2), bw = 2.4 + rnd(), e = Math.min(sw / 2, u + bw); st.push({ p: V((a + e) / 2, rise * (i + 0.5), zAt(rise * i) - 0.55), s: [e - a - 0.03, rise - 0.01, 1.25] }); u += bw; } }
  g.add(blockField(st, Mat.stone({ color: '#e6dac6' }), 5));
  const bal = [], L = Math.hypot(height, front - top / 2), an = Math.atan2(height, front - top / 2); for (const s of [-1, 1]) for (let i = 0, k = Math.round(L / 2.6); i < k; i++) { const t = (i + 0.5) / k; bal.push({ x: s * (sw / 2 + 0.55), y: height * t + 0.42, z: zAt(height * t) }); }
  const bm = new THREE.InstancedMesh(blocks()[0], sm, bal.length); bal.forEach((b, i) => bm.setMatrixAt(i, M4.compose(V(b.x, b.y, b.z), Q.setFromEuler(E.set(an, 0, 0)), V(1.1, 1.15, L / (bal.length / 2) - 0.06)))); bm.castShadow = bm.receiveShadow = true; g.add(bm);
  if (temple) g.add(buildTemple(top * 0.62, height));
  g.userData.topY = height; return g;
}
function buildTemple(w, y) { // 塔顶宫室：台基、木柱、重檐茅顶
  const g = new THREE.Group(); g.position.y = y; const wd = Mat.wood({ color: '#9a5a40' }), th = Mat.thatch(), d = w * 0.7, bl = []; for (let x = -w / 2; x < w / 2; x += 2) for (const s of [-1, 1]) bl.push({ p: V(x + 1, 0.45, s * d / 2), s: [1.95, 0.9, 1.4] }); for (let z = -d / 2; z < d / 2; z += 2) for (const s of [-1, 1]) bl.push({ p: V(s * w / 2, 0.45, z + 1), s: [1.4, 0.9, 1.95] }); g.add(blockField(bl, Mat.stone(), 9));
  const fl = new THREE.Mesh(new THREE.BoxGeometry(w, 0.85, d), Mat.pave()); fl.position.y = 0.42; g.add(fl); const cols = []; for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if (i === 0 || i === 5 || j === 0 || j === 3) cols.push(logGeo(5, 0.3, 0.25, i + j * 7).translate(lerp(-w / 2 + 1, w / 2 - 1, i / 5), 3.35, lerp(-d / 2 + 1, d / 2 - 1, j / 3))); g.add(new THREE.Mesh(mergeGeometries(cols), wd));
  const wall = new THREE.Mesh(wallGeo(w - 4.5, 4.6, d - 4.2, 0.1, 0.8), Mat.earth()); wall.position.y = 3.1; g.add(wall); g.add(hipRoof(w + 2.4, d + 2.4, 3.2, 1.6, th, 5.7, 3)); g.add(hipRoof(w * 0.62, d * 0.62, 2.8, 0.7, th, 8.5, 4)); setShadow(g); return g;
}
function hipRoof(w, d, h, ridge, mat, y, seed = 1) { // 四坡顶，带厚度与微微反翘
  const N = 26, pos = [], idx = []; for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { const u = i / N * 2 - 1, v = j / N * 2 - 1, x = u * w / 2, z = v * d / 2, rx = Math.max(0, Math.abs(x) - ridge) / (w / 2 - ridge), rz = Math.abs(z) / (d / 2), t = Math.max(rx, rz); pos.push(x, h * Math.pow(1 - t, 1.18) + fbm3(x * 0.7 + seed, 1, z * 0.7, 4) * 0.14 - 0.05 * Math.sin(t * 24), z); if (i < N && j < N) { const a = j * (N + 1) + i; idx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); const G = new THREE.Group(); G.position.y = y; const top = new THREE.Mesh(g, mat); const und = new THREE.Mesh(new THREE.BoxGeometry(w - 0.3, 0.3, d - 0.3), mat); und.position.y = -0.14; G.add(top, und);
  G.add(new THREE.Mesh(fringe(t => { const P = (w + d) * 2 * t; if (P < w) return [V(-w / 2 + P, 0.02, d / 2), V(0, 0, 1)]; if (P < w * 2) return [V(-w * 1.5 + P, 0.02, -d / 2), V(0, 0, -1)]; if (P < w * 2 + d) return [V(w / 2, 0.02, P - w * 2 - d / 2), V(1, 0, 0)]; return [V(-w / 2, 0.02, P - w * 2 - d * 1.5), V(-1, 0, 0)]; }, Math.round((w + d) * 150), 0.42, 0.25, seed), strawMat())); return G;
}

/* ---------------- 干仓 ---------------- */
export function buildGranary() {
  const g = new THREE.Group(), W = 18, D = 12, H = 7, T = 0.8, em = Mat.earth(), wd = Mat.wood({ color: '#c0a68a' }), wd2 = Mat.wood({ color: '#8a7058' });
  const add = (geo, m, x = 0, y = 0, z = 0, p = g) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); p.add(o); return o; };
  add(wallGeo(W, H, T), em, 0, H / 2, -D / 2); add(wallGeo(T, H, D), em, -W / 2, H / 2, 0); add(wallGeo(T, H, D), em, W / 2, H / 2, 0); add(wallGeo(6, H, T), em, -6, H / 2, D / 2); add(wallGeo(6, H, T), em, 6, H / 2, D / 2); add(wallGeo(6.2, 1.5, T), em, 0, H - 0.75, D / 2);
  // 石砌墙基
  const bl = [], r = mulberry32(12); const run = (ax, az, bx, bz, ry) => { const L = Math.hypot(bx - ax, bz - az); let u = 0; while (u < L - 0.2) { const w = Math.min(L - u, 0.55 + r() * 0.7), t = (u + w / 2) / L; for (let c = 0; c < 2; c++) bl.push({ p: V(lerp(ax, bx, t), 0.16 + c * 0.36, lerp(az, bz, t)), s: [w - 0.02, 0.38, 1.1 - c * 0.08], ry }); u += w; } }; run(-W / 2 - 0.4, -D / 2, W / 2 + 0.4, -D / 2, 0); run(-W / 2 - 0.4, D / 2, -3, D / 2, 0); run(3, D / 2, W / 2 + 0.4, D / 2, 0); run(-W / 2, -D / 2, -W / 2, D / 2, Math.PI / 2); run(W / 2, -D / 2, W / 2, D / 2, Math.PI / 2); g.add(blockField(bl, Mat.stone(), 4));
  // 木构架：立柱、额枋、梁、椽
  const L = []; for (const x of [-9.3, -6, -3.15, 3.15, 6, 9.3]) { L.push(logGeo(H, 0.17, 0.15, x).translate(x, H / 2, D / 2 + 0.45)); if (Math.abs(x) > 4) L.push(logGeo(H, 0.17, 0.15, x + 3).translate(x, H / 2, -D / 2 - 0.45)); } for (const z of [-2.2, 2.2]) for (const s of [-1, 1]) L.push(logGeo(H, 0.16, 0.14, z + s).translate(s * 9.45, H / 2, z));
  for (const z of [-6.45, 6.45]) L.push(logGeo(19.6, 0.17, 0.16, z, 'x').translate(0, H + 0.02, z)); L.push(logGeo(6.8, 0.2, 0.19, 5, 'x').translate(0, 5.42, D / 2 + 0.42)); L.push(logGeo(20, 0.18, 0.18, 9, 'x').translate(0, H + 3.25, 0)); for (let x = -8; x <= 8; x += 4) { L.push(logGeo(12.8, 0.15, 0.14, x, 'z').translate(x, H + 0.1, 0)); L.push(logGeo(3.2, 0.13, 0.12, x + 1).translate(x, H + 1.7, 0)); }
  const ang = Math.atan2(3.4, 7.1); for (let x = -9.6; x <= 9.61; x += 0.96) for (const s of [-1, 1]) { const q = logGeo(8.1, 0.07, 0.06, x * 3 + s, 'z'); q.rotateX(s * ang); q.translate(x, H + 1.62, s * 3.55); L.push(q); } add(mergeGeometries(L), wd2);
  // 茅草屋顶：厚草层 + 檐口草须 + 压脊草束
  for (const s of [-1, 1]) { const w = 21.4, len = 8.4, rg = new THREE.PlaneGeometry(w, len, 64, 30), p = rg.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), k = (y / len + 0.5); p.setZ(i, fbm3(x * 0.55, y * 0.9 + s * 9, 2, 4) * 0.2 + Math.abs(Math.sin(k * 15.7)) * 0.075 - (Math.abs(x) > w / 2 - 0.2 ? 0.18 : 0)); } rg.computeVertexNormals(); const m = add(rg, Mat.thatch(), 0, H + 1.92, s * 3.72); m.rotation.set(-Math.PI / 2 + s * ang, 0, s < 0 ? Math.PI : 0, 'XYZ'); if (s < 0) m.rotation.set(-Math.PI / 2 - ang, 0, 0); const u = add(new THREE.BoxGeometry(w - 0.1, 0.3, len - 0.1), Mat.thatch({ color: '#b8a080' }), 0, H + 1.60, s * 3.64); u.rotation.x = s * ang; add(fringe(t => [V((t - 0.5) * w, H + 0.28, s * 7.45), V(0, 0, s)], 5200, 0.55, 0.35, 7 + s), strawMat()); for (const e of [-1, 1]) add(fringe(t => [V(e * w / 2, H + 0.3 + t * 3.5, s * 7.4 * (1 - t)), V(e, 0, 0)], 1500, 0.4, 0.2, 11 + s + e), strawMat()); }
  const rd = new THREE.CapsuleGeometry(0.36, 20.6, 8, 18, 60); rd.rotateZ(Math.PI / 2); { const p = rd.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), k = 1 + Math.sin(x * 5.2) * 0.07 + noise3(x * 2, p.getY(i) * 3, p.getZ(i) * 3) * 0.12; p.setY(i, p.getY(i) * k); p.setZ(i, p.getZ(i) * k * 1.25); } rd.computeVertexNormals(); } add(rd, Mat.thatch(), 0, H + 3.72, 0);
  // 山墙三角
  for (const s of [-1, 1]) { const tri = new THREE.Mesh(new THREE.ExtrudeGeometry(new THREE.Shape(v2([[-6.4, 0], [6.4, 0], [0, 3.15]])), { depth: 0.5, bevelEnabled: false }).rotateY(Math.PI / 2).translate(s * 9 - 0.25, H, 0), em); g.add(tri); }
  // 对开木门
  for (const s of [-1, 1]) { const door = new THREE.Group(); door.position.set(s * 2.95, 0, D / 2 + 0.6); door.rotation.y = s * 1.95; g.add(door); const pl = []; for (let i = 0; i < 6; i++) { const b = new THREE.BoxGeometry(0.44, 5.0 + ((i * 7) % 3) * 0.05, 0.09, 2, 10, 1), p = b.attributes.position; for (let q = 0; q < p.count; q++) p.setX(q, p.getX(q) + noise3(i * 3, p.getY(q) * 1.3, s) * 0.02); b.computeVertexNormals(); b.translate(-s * (0.24 + i * 0.46), 2.65, 0); pl.push(b); } for (const y of [0.8, 2.6, 4.5]) pl.push(new THREE.BoxGeometry(2.7, 0.22, 0.1).translate(-s * 1.4, y, 0.09)); add(mergeGeometries(pl), wd, 0, 0, 0, door); const ring = add(new THREE.TorusGeometry(0.13, 0.022, 10, 24), Mat.bronze({ scale: 5 }), -s * 2.45, 2.4, 0.16, door); void ring; }
  // 货架 + 干燥的纤维卷
  const slots = [], sc = sheetMaterial(), S = []; for (const z0 of [-D / 2 + 1.4, -D / 2 + 4.0]) { for (let tier = 0; tier < 4; tier++) { const y = 0.6 + tier * 1.45; for (let k = 0; k < 4; k++) { const b = new THREE.BoxGeometry(16.2, 0.07, 0.33, 30, 1, 1), p = b.attributes.position; for (let q = 0; q < p.count; q++) p.setY(q, p.getY(q) + noise3(p.getX(q) * 0.6, k + tier * 5, z0) * 0.022); b.translate(0, y, z0 - 0.54 + k * 0.36); S.push(b); } for (let x = -7.5; x <= 7.51; x += 1) slots.push(V(x, y + 0.05, z0 + 0.15)); } for (let x = -8; x <= 8.1; x += 3.2) for (const o of [-0.66, 0.66]) S.push(logGeo(6, 0.075, 0.065, x + o + z0).translate(x, 3, z0 + o)); } add(mergeGeometries(S.map(q => (q.index ? q.toNonIndexed() : q))), wd);
  const taken = slots.filter((s, i) => i % 3 === 0 && r() < 0.85 && (s.taken = true)), im = new THREE.InstancedMesh(scrollGeometry(), sc, taken.length); taken.forEach((s, i) => im.setMatrixAt(i, M4.compose(s, Q.setFromEuler(E.set(0, rand(-0.07, 0.07), 0)), V(1, 1, 1)))); g.add(im);
  add(new THREE.BoxGeometry(W, 0.1, D), Mat.pave({ color: '#c8b8a0' }), 0, 0.02, 0);
  const lamp = new THREE.PointLight(0xffa050, 26, 16, 1.8); lamp.position.set(0, 4.4, 2.5); g.add(lamp); const oil = add(new THREE.LatheGeometry(v2([[0.02, 0], [0.16, 0.02], [0.2, 0.1], [0.17, 0.1], [0.03, 0.05]]), 20), Mat.bronze({ scale: 5 }), 0, 4.1, 2.5); const fl = flame(0.22, 0.42); fl.position.set(0, 4.36, 2.5); g.add(fl); void oil;
  setShadow(g); fl.castShadow = false; g.userData = { slots: slots.filter(s => !s.taken), size: { W, D, H }, lamp, update(t, cam) { lamp.intensity = 26 * (0.86 + 0.14 * Math.sin(t * 11) * Math.sin(t * 6.1)); fl.userData.update(t, cam, g.rotation.y); } }; return g;
}

/* ---------------- 土屋 ---------------- */
export function buildHut(r = 3, seed = 1) {
  const g = new THREE.Group(), H = 2.5, SG = 72, NY = 14, door = 0.62 / r * 1.05, pos = [], idx = []; for (let j = 0; j <= NY; j++) for (let i = 0; i <= SG; i++) { const a = door + (Math.PI * 2 - door * 2) * i / SG, y = H * j / NY, R = r * (1.05 - 0.05 * j / NY) + fbm3(Math.sin(a) * 2 + seed, y * 0.8, Math.cos(a) * 2, 4) * 0.16; pos.push(Math.sin(a) * R, y, Math.cos(a) * R); if (i < SG && j < NY) { const k = j * (SG + 1) + i; idx.push(k, k + 1, k + SG + 1, k + 1, k + SG + 2, k + SG + 1); } }
  const w = new THREE.BufferGeometry(); w.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); w.setIndex(idx); w.computeVertexNormals(); const add = (geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; }; const em = Mat.earth({ side: THREE.DoubleSide }); add(w, em); add(new THREE.CylinderGeometry(r * 0.93, r * 0.98, H, 48, 1, true, door, Math.PI * 2 - door * 2), em);
  for (const s of [-1, 1]) { const a = s * door, x = Math.sin(a) * r * 0.99, z = Math.cos(a) * r * 0.99; add(logGeo(2.35, 0.11, 0.1, seed + s), Mat.wood(), x, 1.12, z); const rv = add(new THREE.BoxGeometry(0.16, 2.3, r * 0.09 + 0.1), em, x * 0.97, 1.15, z * 0.97); rv.rotation.y = a; } add(logGeo(1.75, 0.13, 0.12, seed + 4, 'x'), Mat.wood(), 0, 2.22, r * 1.0); add(new THREE.BoxGeometry(1.5, 0.35, 0.16), em, 0, 2.42, r * 0.96);
  const hide = new THREE.PlaneGeometry(1.12, 1.95, 10, 14); { const p = hide.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 11 + p.getY(i)) * 0.045 * (1.2 - p.getY(i))); hide.computeVertexNormals(); } add(hide, pbrMat('cloth', { scale: 3, color: '#6a4a30', side: THREE.DoubleSide }), 0.1, 1.12, r * 0.9);
  const ro = r * 1.42, rh = r * 0.98, rp = [], ri = [], RS = 80, RN = 30; for (let j = 0; j <= RN; j++) for (let i = 0; i <= RS; i++) { const t = j / RN, a = i / RS * Math.PI * 2, q = lerp(0.12, ro, t), y = rh * Math.pow(1 - t, 0.92) + Math.abs(Math.sin(t * 15.7)) * 0.07 + fbm3(Math.sin(a) * t * 3 + seed, t * 2, Math.cos(a) * t * 3, 4) * 0.2; rp.push(Math.sin(a) * q * (1 + noise3(Math.sin(a) * 3, seed, Math.cos(a) * 3) * 0.025), y, Math.cos(a) * q); if (i < RS && j < RN) { const k = j * (RS + 1) + i; ri.push(k, k + RS + 1, k + 1, k + 1, k + RS + 1, k + RS + 2); } }
  const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3)); rg.setIndex(ri); rg.computeVertexNormals(); add(rg, Mat.thatch(), 0, H - 0.12, 0); add(new THREE.ConeGeometry(ro - 0.16, rh, 40, 1, true).translate(0, rh / 2 - 0.42, 0), Mat.thatch({ color: '#a89070' }), 0, H - 0.12, 0); add(fringe(t => { const a = t * 6.2832; return [V(Math.sin(a) * ro, H - 0.06, Math.cos(a) * ro), V(Math.sin(a), 0, Math.cos(a))]; }, 3000, 0.46, 0.3, seed), strawMat());
  const tie = new THREE.TorusGeometry(0.2, 0.05, 8, 20); tie.rotateX(Math.PI / 2); add(tie, Mat.wood({ color: '#8a7050' }), 0, H + rh - 0.2, 0); const top = []; for (let i = 0; i < 9; i++) { const a = i / 9 * 6.28; const q = logGeo(1.0, 0.035, 0.025, i); q.rotateZ(0.32); q.rotateY(a); q.translate(Math.cos(a) * -0.05, H + rh + 0.15, Math.sin(a) * 0.05); top.push(q); } add(mergeGeometries(top), Mat.wood());
  const rk = [], rr = mulberry32(seed + 9); for (let i = 0; i < 30; i++) { const a = door + 0.1 + (6.2832 - door * 2 - 0.2) * i / 30, q = rockGeometry(1 + (i % 3), 0.5); const s = 0.2 + rr() * 0.13; q.scale(s * 1.25, s, s); q.rotateY(rr() * 6); q.translate(Math.sin(a) * (r * 1.06), 0.06, Math.cos(a) * (r * 1.06)); rk.push(q); } add(mergeGeometries(rk), pbrMat('rock', { scale: 0.6 }));
  setShadow(g); g.userData.r = r * 1.1; return g;
}

/* ---------------- 巨摆 ---------------- */
export function buildPendulum(h = 70, span = 34, ballR = 6) {
  const g = new THREE.Group(), sm = Mat.stone({ color: '#d0c4b2' }), bl = [], r = mulberry32(h * 3); for (const s of [-1, 1]) for (let y = 0; y < h; y += 1.6) { const t = y / h, w = lerp(6.4, 3.1, Math.pow(t, 0.8)), hh = Math.min(1.6, h - y); if (r() < 0.5) for (const q of [-1, 1]) bl.push({ p: V(s * span / 2 + q * w / 4, y + hh / 2, 0), s: [w / 2 - 0.04, hh - 0.02, w] }); else for (const q of [-1, 1]) bl.push({ p: V(s * span / 2, y + hh / 2, q * w / 4), s: [w, hh - 0.02, w / 2 - 0.04] }); }
  for (let x = -span / 2 - 4; x < span / 2 + 3.9; x += 3) bl.push({ p: V(x + 1.5, h + 1.4, 0), s: [2.97, 2.8, 4.4] }); g.add(blockField(bl, sm, h));
  const wd = Mat.wood({ scale: 0.4 }), bz = Mat.bronze({ scale: 0.24 }), B = []; for (const z of [-1.5, 1.5]) B.push(logGeo(span + 9, 0.62, 0.58, z, 'x').translate(0, h - 0.7, z)); g.add(new THREE.Mesh(mergeGeometries(B), wd)); const ax = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 4.2, 28).rotateX(Math.PI / 2), bz); ax.position.y = h - 0.7; g.add(ax);
  const swing = new THREE.Group(); swing.position.y = h; g.add(swing); const L = h - ballR - 4, ch = []; for (let i = 0, n = Math.floor(L / 1.15); i < n; i++) { const q = new THREE.TorusGeometry(0.5, 0.15, 8, 16); q.scale(0.72, 1.35, 1); if (i % 2) q.rotateY(Math.PI / 2); q.translate(0, -1 - i * 1.15, 0); ch.push(q); } swing.add(new THREE.Mesh(mergeGeometries(ch), bz));
  const prof = []; for (let i = 0; i <= 60; i++) { const a = i / 60 * Math.PI, b = Math.abs(Math.cos(a)); prof.push([Math.max(0.001, Math.sin(a) * ballR * (1 + (b < 0.09 ? 0.045 : 0) + (Math.abs(b - 0.62) < 0.035 ? 0.02 : 0))), -Math.cos(a) * ballR]); } const ball = new THREE.Mesh(new THREE.LatheGeometry(v2(prof), 72), bz); ball.position.y = -L - ballR * 0.8; swing.add(ball); const cap = new THREE.Mesh(new THREE.LatheGeometry(v2([[ballR * 0.5, -0.4], [ballR * 0.44, 0.3], [ballR * 0.18, 0.9], [ballR * 0.13, 2.1], [0.01, 2.2]]), 36), bz); cap.position.y = -L + ballR * 0.12; swing.add(cap);
  setShadow(g); g.userData.swing = swing; return g;
}

/* ---------------- 火焰 / 青铜鼎 ---------------- */
const flameMat = () => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: { uTime: { value: 0 }, uSeed: { value: Math.random() * 10 } },
  vertexShader: /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
  fragmentShader: /* glsl */`
    varying vec2 vUv; uniform float uTime, uSeed;
    float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
    float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
    void main(){
      vec2 uv = vUv; uv.x -= .5;
      float t = uTime*2.2 + uSeed;
      float nn = n(vec2(uv.x*5., uv.y*4. - t*2.)) * .6 + n(vec2(uv.x*11., uv.y*9. - t*3.5)) * .4;
      float w = (1. - uv.y) * .42 + .03;
      float f = smoothstep(w, w*.2, abs(uv.x + (nn-.5)*.25*uv.y)) * smoothstep(1., .3, uv.y + nn*.35) * smoothstep(0., .08, uv.y);
      vec3 c = mix(vec3(1., .25, .02), vec3(1., .85, .4), f*f);
      gl_FragColor = vec4(c * f * 5.5, f);
    }`,
});

export function flame(w = 1.8, h = 3.2) {
  const f = new THREE.Mesh(new THREE.PlaneGeometry(w, h).translate(0, h * 0.08, 0), flameMat()); f.renderOrder = 6; const p = V(0, 0, 0); f.userData.update = (t, cam, ry = 0) => { f.material.uniforms.uTime.value = t; f.getWorldPosition(p); f.rotation.y = Math.atan2(cam.position.x - p.x, cam.position.z - p.z) - ry; }; return f;
}
export function buildTripod(scale = 1) {
  const g = new THREE.Group(), bm = Mat.bronze({ scale: 0.95 }), add = (geo, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, bm); o.position.set(x, y, z); g.add(o); return o; };
  add(new THREE.LatheGeometry(v2([[0.01, 0], [0.5, 0.02], [0.92, 0.18], [1.14, 0.45], [1.22, 0.62], [1.25, 0.66], [1.22, 0.7], [1.2, 0.95], [1.24, 1.02], [1.34, 1.05], [1.36, 1.13], [1.18, 1.14], [1.1, 1.0], [1.0, 0.7], [0.01, 0.62]]), 72), 0, 1.0, 0);
  for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3 + 0.5; const l = add(new THREE.LatheGeometry(v2([[0.01, 0], [0.22, 0.0], [0.23, 0.07], [0.15, 0.16], [0.125, 0.5], [0.15, 0.85], [0.24, 1.12], [0.2, 1.3]]), 24), Math.sin(a) * 0.8, 0, Math.cos(a) * 0.8); void l; } for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + 0.5, f = add(new THREE.BoxGeometry(0.06, 0.46, 0.14, 1, 6, 2), Math.sin(a) * 1.24, 1.62, Math.cos(a) * 1.24); f.rotation.y = a; }
  for (const s of [-1, 1]) { const e = new THREE.Shape(v2([[-0.3, 0], [0.3, 0], [0.34, 0.62], [-0.34, 0.62]])); e.holes.push(new THREE.Path(v2([[-0.17, 0.14], [0.17, 0.14], [0.2, 0.46], [-0.2, 0.46]]))); const m = add(new THREE.ExtrudeGeometry(e, { depth: 0.1, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }), s * 1.22 - 0.05, 2.1, 0); m.rotation.y = Math.PI / 2; }
  const coal = new THREE.Mesh(new THREE.CircleGeometry(1.08, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#0a0605', emissive: '#ff4a10', emissiveIntensity: 1.6, roughness: 1, emissiveMap: PBR.get('gravel').map })); coal.position.y = 1.98; g.add(coal);
  const flames = []; for (let i = 0; i < 3; i++) { const f = flame(1.9, 3.0); f.position.set((i - 1) * 0.4, 3.2, (i - 1) * 0.15); g.add(f); flames.push(f); } const light = new THREE.PointLight(0xff8a3a, 130, 34, 1.9); light.position.y = 3.6; g.add(light);
  setShadow(g); flames.forEach(f => { f.castShadow = false; }); g.scale.setScalar(scale);
  g.userData = { flames, light, update(t, cam) { flames.forEach((f, i) => f.userData.update(t + i, cam, g.rotation.y)); light.intensity = 130 * (0.85 + 0.15 * Math.sin(t * 13) * Math.sin(t * 7.3)); coal.material.emissiveIntensity = 1.5 + Math.sin(t * 5) * 0.3; } }; return g;
}

/* ---------------- 村落道具 ---------------- */
const jarP = [[[0.01, 0], [0.13, 0], [0.16, 0.03], [0.27, 0.22], [0.31, 0.4], [0.27, 0.58], [0.16, 0.69], [0.145, 0.75], [0.185, 0.8], [0.165, 0.8], [0.12, 0.74], [0.13, 0.66], [0.24, 0.5]], [[0.01, 0], [0.1, 0], [0.2, 0.16], [0.24, 0.3], [0.19, 0.42], [0.13, 0.47], [0.17, 0.52], [0.15, 0.52], [0.11, 0.47], [0.2, 0.3]], [[0.01, 0], [0.16, 0], [0.3, 0.16], [0.36, 0.3], [0.38, 0.34], [0.35, 0.34], [0.27, 0.17], [0.01, 0.05]]];
export const Props = {
  jar(k = 0, s = 1) { const pts = new THREE.SplineCurve(v2(jarP[k])).getPoints(46).map(p => new THREE.Vector2(Math.max(0.001, p.x), p.y)), m = new THREE.Mesh(new THREE.LatheGeometry(pts, 44), Mat.clay({ color: ['#c8805a', '#8a6a56', '#d8a078'][k] })); m.scale.setScalar(s); return setS(m); },
  basket(s = 1, full = true) { const g = new THREE.Group(), pts = []; for (let i = 0; i <= 24; i++) pts.push([0.24 + 0.09 * Math.sin(i / 24 * 1.9) + (i % 2) * 0.012, i / 24 * 0.34]); g.add(new THREE.Mesh(new THREE.LatheGeometry(v2(pts), 40), Mat.thatch({ scale: 2.4, color: '#e0c090' }))); if (full) { const a = []; const r = mulberry32(3); for (let i = 0; i < 46; i++) { const q = new THREE.SphereGeometry(0.045, 8, 6); q.scale(1, 0.8, 1); const an = r() * 6.28, d = Math.sqrt(r()) * 0.25; q.translate(Math.cos(an) * d, 0.31 + (0.25 - d) * 0.3 * r() + 0.02, Math.sin(an) * d); a.push(q); } g.add(new THREE.Mesh(mergeGeometries(a), Mat.clay({ color: '#c09050' }))); } g.scale.setScalar(s); return setS(g); },
  woodpile(n = 5) { const L = [], r = mulberry32(n); for (let y = 0; y < n; y++) for (let i = 0; i < n + 2 - y; i++) L.push(logGeo(1.3 + r() * 0.2, 0.1 + r() * 0.02, 0.1, i + y * 9, 'x').translate((r() - 0.5) * 0.1, 0.1 + y * 0.175, (i - (n + 1 - y) / 2) * 0.205)); return setS(new THREE.Mesh(mergeGeometries(L), Mat.wood({ color: '#c8b49a' }))); },
  fence(n = 6) { const L = [], r = mulberry32(n * 3); for (let i = 0; i <= n; i++) L.push(logGeo(1.25 + r() * 0.3, 0.05, 0.04, i).translate(i * 1.1, 0.55, (r() - 0.5) * 0.06)); for (const y of [0.42, 0.88]) L.push(logGeo(n * 1.1 + 0.4, 0.035, 0.03, y * 9, 'x').translate(n * 0.55, y, 0.05)); return setS(new THREE.Mesh(mergeGeometries(L), Mat.wood({ color: '#b8a890' }))); },
  rack() { const L = []; for (const x of [-1, 1]) for (const s of [-1, 1]) { const q = logGeo(2.3, 0.045, 0.035, x + s * 3); q.rotateX(s * 0.3); q.translate(x, 1.02, s * 0.3); L.push(q); } L.push(logGeo(2.6, 0.04, 0.035, 3, 'x').translate(0, 1.95, 0)); const g = new THREE.Group(); g.add(new THREE.Mesh(mergeGeometries(L), Mat.wood())); const c = new THREE.PlaneGeometry(1.5, 2.4, 20, 40), p = c.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i), x = p.getX(i), s = y > 0 ? 1 : -1, d = Math.abs(y); p.setXYZ(i, x * (1 - d * 0.06) + Math.sin(d * 5) * 0.02, 1.99 - d * 0.95, s * (0.045 + d * 0.06) + Math.sin(x * 9 + s) * 0.035 * d); } c.computeVertexNormals(); g.add(new THREE.Mesh(c, pbrMat('cloth', { scale: 2.6, color: '#8a5a3c', side: THREE.DoubleSide, wind: 0 }))); return setS(g); },
  firepit() { const g = new THREE.Group(), R = [], r = mulberry32(8); for (let i = 0; i < 13; i++) { const a = i / 13 * 6.283, q = rockGeometry(1 + i % 3, 0.75), s = 0.13 + r() * 0.05; q.scale(s, s, s); q.rotateY(r() * 6); q.translate(Math.cos(a) * 0.62, 0.05, Math.sin(a) * 0.62); R.push(q); } g.add(new THREE.Mesh(mergeGeometries(R), pbrMat('rock', { scale: 0.9, color: '#8a7c70' }))); const L = []; for (let i = 0; i < 6; i++) { const q = logGeo(0.9, 0.05, 0.035, i); q.rotateZ(1.02); q.translate(0.23, 0.22, 0); q.rotateY(i / 6 * 6.283); L.push(q); } g.add(new THREE.Mesh(mergeGeometries(L), Mat.wood({ color: '#4a3a30' }))); setS(g); const F = [0, 1].map(i => { const f = flame(0.8, 1.15); f.position.set(i * 0.1 - 0.05, 0.6, 0); g.add(f); return f; }), light = new THREE.PointLight(0xff8a3a, 22, 14, 1.9); light.position.y = 0.9; g.add(light); g.userData = { light, update(t, cam, on = 1) { F.forEach((f, i) => { f.visible = on > 0.05; f.scale.setScalar(Math.max(0.01, on)); f.userData.update(t + i * 3, cam, g.rotation.y); }); light.intensity = 22 * on * (0.8 + 0.2 * Math.sin(t * 12.3) * Math.sin(t * 7.1)); } }; return g; },
  well() { const g = new THREE.Group(), bl = [], r = mulberry32(4); for (let c = 0; c < 4; c++) for (let i = 0; i < 12; i++) { const a = (i + c * 0.5) / 12 * 6.283; bl.push({ p: V(Math.sin(a) * 0.92, 0.12 + c * 0.24, Math.cos(a) * 0.92), s: [0.5 + r() * 0.03, 0.235, 0.34], ry: a }); } g.add(blockField(bl, Mat.stone(), 2)); const L = []; for (const s of [-1, 1]) L.push(logGeo(2.5, 0.09, 0.08, s).translate(s * 1.15, 1.25, 0)); L.push(logGeo(2.9, 0.1, 0.09, 4, 'x').translate(0, 2.35, 0)); g.add(new THREE.Mesh(mergeGeometries(L), Mat.wood())); const w = new THREE.Mesh(new THREE.CircleGeometry(0.76, 32).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#0a1412', roughness: 0.05, metalness: 0.2 })); w.position.y = 0.35; g.add(w); const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.15, 8), Mat.thatch({ scale: 3 })); rope.position.y = 1.75; g.add(rope); const b = Props.jar(1, 0.75); b.position.y = 0.8; g.add(b); return setS(g); },
  cart() { const g = new THREE.Group(), wd = Mat.wood({ color: '#b09880' }), W = []; for (const s of [-1, 1]) { W.push(new THREE.TorusGeometry(0.62, 0.055, 10, 48).rotateY(Math.PI / 2).translate(s * 0.85, 0.64, 0)); for (let i = 0; i < 16; i++) { const a = i / 16 * 6.283; const q = new THREE.CylinderGeometry(0.018, 0.022, 0.56, 6).translate(0, 0.32, 0); q.rotateX(a); q.translate(s * 0.85, 0.64, 0); W.push(q); } W.push(new THREE.CylinderGeometry(0.1, 0.12, 0.26, 18).rotateZ(Math.PI / 2).translate(s * 0.85, 0.64, 0)); } W.push(new THREE.CylinderGeometry(0.05, 0.05, 1.9, 12).rotateZ(Math.PI / 2).translate(0, 0.64, 0)); for (let i = 0; i < 6; i++) W.push(new THREE.BoxGeometry(0.21, 0.05, 1.9).translate(-0.56 + i * 0.225, 0.78, 0)); for (const s of [-1, 1]) { W.push(new THREE.BoxGeometry(0.05, 0.3, 1.9).translate(s * 0.68, 0.94, 0)); const q = logGeo(3.2, 0.045, 0.035, s, 'z'); q.rotateX(0.12); W.push(q.translate(s * 0.5, 0.62, 1.9)); } g.add(new THREE.Mesh(mergeGeometries(W.map(q => (q.index ? q.toNonIndexed() : q))), wd)); return setS(g); },
  torch() { const g = new THREE.Group(); g.add(new THREE.Mesh(logGeo(2.1, 0.05, 0.045, 2).translate(0, 1.05, 0), Mat.wood())); const c = new THREE.Mesh(new THREE.LatheGeometry(v2([[0.04, 0], [0.12, 0.1], [0.15, 0.24], [0.12, 0.24], [0.05, 0.1]]), 18), Mat.bronze({ scale: 4 })); c.position.y = 2.05; g.add(c); setS(g); const f = flame(0.42, 0.75), l = new THREE.PointLight(0xff9040, 14, 13, 1.8); f.position.y = 2.5; l.position.y = 2.6; g.add(f, l); g.userData = { light: l, update(t, cam, on = 1) { f.visible = on > 0.05; f.userData.update(t, cam, g.rotation.y); l.intensity = 14 * on * (0.84 + 0.16 * Math.sin(t * 14) * Math.sin(t * 8.7)); } }; return g; },
  /* 观天台：石台、圭表与青铜浑仪 */
  observatory() { const g = new THREE.Group(), bl = [], r = mulberry32(21); for (let c = 0; c < 3; c++) { const R = 4.4 - c * 0.9, n = Math.round(R * 3.4); for (let i = 0; i < n; i++) { const a = (i + c * 0.5) / n * 6.283; bl.push({ p: V(Math.sin(a) * (R - 0.4), c * 0.42 + 0.21, Math.cos(a) * (R - 0.4)), s: [6.283 * R / n - 0.04, 0.42, 0.9], ry: a }); } } g.add(blockField(bl, Mat.stone(), 6)); const fl = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 1.24, 48), Mat.pave()); fl.position.y = 0.62; g.add(fl); void r;
    const bz = Mat.bronze({ scale: 1.6 }), arm = new THREE.Group(); arm.position.y = 2.75; g.add(arm); const rings = [[0.95, 0.045, 0, 0], [0.9, 0.04, Math.PI / 2, 0], [0.8, 0.04, 1.15, 0.4], [0.7, 0.035, 0.6, 1.1]].map(([R, t, x, y]) => { const m = new THREE.Mesh(new THREE.TorusGeometry(R, t, 12, 96), bz); m.scale.z = 1.8; m.rotation.set(x, y, 0); arm.add(m); return m; }); const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.4, 18), bz); arm.add(tube); const core = new THREE.Mesh(new THREE.SphereGeometry(0.12, 24, 18), bz); arm.add(core); for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.785, q = new THREE.Mesh(new THREE.LatheGeometry(v2([[0.01, 0], [0.12, 0], [0.09, 0.1], [0.05, 0.3], [0.06, 0.55], [0.045, 0.62]]), 18), bz); q.position.set(Math.sin(a) * 0.72, 1.24, Math.cos(a) * 0.72); q.scale.y = 1.05; g.add(q); }
    setS(g); g.userData = { arm, rings, tube, update(t, dir) { rings[2].rotation.y = 0.4 + t * 0.05; rings[3].rotation.x = 0.6 + t * 0.037; if (dir) tube.quaternion.slerp(Q.setFromUnitVectors(V(0, 1, 0), dir), 0.03); } }; return g; },
};
function setS(o) { o.traverse(m => { if (m.isMesh) m.castShadow = m.receiveShadow = true; }); return o; }
void clamp;

/* ---------------- 旌旗（布料飘动） ---------------- */
export function buildBanner(text = '秦', h = 16, w = 3.2, len = 7) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, h, 14), pbrMat('wood', { scale: 0.8, color: '#8a4a34' }));
  pole.position.y = h / 2; g.add(pole);
  const tip = new THREE.Mesh(new THREE.LatheGeometry([[0.12, -0.7], [0.2, -0.5], [0.12, -0.35], [0.1, -0.2], [0.3, 0.1], [0.2, 0.5], [0.05, 0.95], [0.001, 1.1]].map(p => new THREE.Vector2(...p)), 20), pbrMat('bronze', { scale: 1.2 }));
  tip.position.y = h + 0.6; g.add(tip);
  const tex = canvasTex(1024, 2048, (c, W, H) => {
    c.scale(4, 4); W /= 4; H /= 4;
    c.fillStyle = '#0c0807'; c.fillRect(0, 0, W, H);
    c.strokeStyle = '#a8281e'; c.lineWidth = 14; c.strokeRect(10, 10, W - 20, H - 20);
    c.strokeStyle = '#c8952e'; c.lineWidth = 3; c.strokeRect(26, 26, W - 52, H - 52);
    c.fillStyle = '#c8302a'; c.font = 'bold 190px "Noto Serif SC", "SimSun", serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(text, W / 2, H / 2);
    for (let i = 0; i < 5; i++) { c.fillStyle = '#a8281e'; c.beginPath(); c.moveTo(i * W / 5, H); c.lineTo((i + 0.5) * W / 5, H - 40); c.lineTo((i + 1) * W / 5, H); c.fill(); }
  });
  const geo = new THREE.PlaneGeometry(w, len, 26, 40);
  geo.translate(w / 2, -len / 2, 0);
  const base = Float32Array.from(geo.attributes.position.array);
  const cloth = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, normalMap: clothN(w, len), normalScale: new THREE.Vector2(0.5, 0.5), side: THREE.DoubleSide, roughness: 0.82 }));
  cloth.position.set(0.15, h - 0.4, 0); g.add(cloth);
  setShadow(g, true, false);
  const seed = Math.random() * 10;
  g.userData.update = (t, wind = 1) => {
    const p = geo.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) {
      const x = base[i], y = base[i + 1];
      const k = x / w;
      p[i + 2] = Math.sin(x * 1.3 - t * 4.2 * wind + seed + y * 0.2) * 0.45 * k * wind + Math.sin(y * 0.8 + t * 2) * 0.12 * k + Math.sin(x * 4.1 + y * 1.7 - t * 7 * wind + seed) * 0.07 * k * wind + Math.sin(y * 3.1 - x * 1.1 + t * 3.3) * 0.04 * k;
      p[i] = x - Math.abs(p[i + 2]) * 0.2;
    }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  };
  return g;
}
