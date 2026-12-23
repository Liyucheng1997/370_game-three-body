import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, canvasTex, lerp } from '../core/utils.js';
import { pbrMat, PBR_TIME } from '../core/pbr.js';

/* ---------------- 三维噪声（建模用） ---------------- */
function h3(i, j, k) { let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1440662683)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function noise3(x, y, z) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z); let u = x - i, v = y - j, w = z - k;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w);
  const L = (a, b, t) => a + (b - a) * t;
  return L(L(L(h3(i, j, k), h3(i + 1, j, k), u), L(h3(i, j + 1, k), h3(i + 1, j + 1, k), u), v), L(L(h3(i, j, k + 1), h3(i + 1, j, k + 1), u), L(h3(i, j + 1, k + 1), h3(i + 1, j + 1, k + 1), u), v), w) * 2 - 1;
}
export function fbm3(x, y, z, o = 4) { let s = 0, a = 0.5; for (let i = 0; i < o; i++) { s += a * noise3(x, y, z); x = x * 2.03 + 5.1; y = y * 2.03 + 1.7; z = z * 2.03 + 9.2; a *= 0.5; } return s; }

/* 岩石：用若干切面削出棱角，再叠加层理与风化 */
export function rockGeometry(seed = 1, detail = 4) {
  const r = mulberry32(seed), g0 = new THREE.IcosahedronGeometry(1, detail * 4); g0.deleteAttribute('uv'); g0.deleteAttribute('normal');
  const g = mergeVertices(g0, 1e-4), p = g.attributes.position, v = new THREE.Vector3();
  const pl = Array.from({ length: 11 }, () => { const n = new THREE.Vector3(r() - 0.5, (r() - 0.5) * 0.8, r() - 0.5).normalize(); return { n, d: 0.58 + r() * 0.34 }; });
  const o = seed * 13.7;
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); let k = 1;
    for (const q of pl) { const c = v.dot(q.n); if (c > 0.01) k = Math.min(k, q.d / c); }
    k *= 1 + fbm3(v.x * 1.6 + o, v.y * 1.6, v.z * 1.6, 5) * 0.16 + Math.abs(noise3(v.x * 5 + o, v.y * 9, v.z * 5)) * 0.035;
    k -= Math.pow(Math.max(0, 1 - Math.abs(Math.sin((v.y * k + noise3(v.x * 2, v.y * 2, v.z * 2 + o) * 0.12) * 11))), 6) * 0.03;
    p.setXYZ(i, v.x * k, v.y * k * 0.78, v.z * k);
  }
  g.computeVertexNormals(); return g;
}

/* 带缺角、磨损边缘的石块（金字塔、墙、台基用） */
export function blockGeometry(seed = 1, seg = 5) {
  const g0 = new THREE.BoxGeometry(1, 1, 1, seg, seg, seg); g0.deleteAttribute('uv'); g0.deleteAttribute('normal');
  const g = mergeVertices(g0, 1e-4), p = g.attributes.position, r = mulberry32(seed * 91), o = seed * 7.3;
  const chips = Array.from({ length: 3 }, () => new THREE.Vector3(r() < 0.5 ? -0.5 : 0.5, r() < 0.5 ? -0.5 : 0.5, r() < 0.5 ? -0.5 : 0.5).multiplyScalar(1).add(new THREE.Vector3((r() - 0.5) * 0.4, 0, 0)));
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const e = [Math.abs(x), Math.abs(y), Math.abs(z)].filter(q => q > 0.49).length;
    const in_ = e === 3 ? 0.09 : e === 2 ? 0.045 : 0;
    const wear = 1 - in_ * (0.5 + 0.9 * (noise3(x * 5 + o, y * 5, z * 5) * 0.5 + 0.5));
    x *= wear; y *= wear; z *= wear;
    const n = fbm3(x * 3 + o, y * 3 + o, z * 3, 3) * 0.045; const m = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    if (Math.abs(x) === m) x += Math.sign(x) * n; else if (Math.abs(y) === m) y += Math.sign(y) * n * 0.5; else z += Math.sign(z) * n;
    for (const c of chips) { const d = Math.hypot(x - c.x, y - c.y, z - c.z); if (d < 0.2) { const k = (0.2 - d) * 0.6; x -= Math.sign(x) * k * 0.6; y -= Math.sign(y) * k; z -= Math.sign(z) * k * 0.6; } }
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals(); return g;
}

/* ---------------- 枯草 ---------------- */
function tuftGeometry(seed, blades = 26, hgt = 0.42) {
  const r = mulberry32(seed), pos = [], nor = [], col = [], idx = [];
  for (let b = 0; b < blades; b++) {
    const a = r() * 6.283, rad = r() * 0.1, bx = Math.cos(a) * rad, bz = Math.sin(a) * rad, H = hgt * (0.45 + r() * 0.75), lean = 0.12 + r() * 0.5, w = 0.0045 + r() * 0.004, tw = a + (r() - 0.5) * 1.6;
    const sx = -Math.sin(tw) * w, sz = Math.cos(tw) * w, base = pos.length / 3, N = 4, tone = 0.65 + r() * 0.5;
    for (let i = 0; i <= N; i++) { const t = i / N, y = H * t * (1 - lean * 0.35 * t), d = lean * H * t * t, k = 1 - t * 0.92; const x = bx + Math.cos(tw) * d, z = bz + Math.sin(tw) * d;
      pos.push(x - sx * k, y, z - sz * k, x + sx * k, y, z + sz * k); for (let q = 0; q < 2; q++) { nor.push(Math.cos(tw) * -0.3, 1, Math.sin(tw) * -0.3); const s = lerp(0.42, 1.12, t) * tone; col.push(0.60 * s, 0.45 * s, 0.24 * s); }
      if (i < N) { const c = base + i * 2; idx.push(c, c + 1, c + 2, c + 1, c + 3, c + 2); } }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); return g;
}
function grassMaterial(u) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  m.onBeforeCompile = s => { s.uniforms.uT = PBR_TIME; s.uniforms.uW = u.wind; s.uniforms.uScorch = u.scorch; s.uniforms.uFr = u.frost;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uT, uW;').replace('#include <begin_vertex>', `#include <begin_vertex>
      { vec3 ip = instanceMatrix[3].xyz; float k = position.y * position.y * 3.2; float g = sin(uT * 1.3 + ip.x * .22 + ip.z * .13) * .5 + .6; transformed.x += (sin(uT * 5.3 + ip.x * 2.1 + ip.z) * .10 + g * .32) * k * uW; transformed.z += cos(uT * 4.1 + ip.z * 1.7) * .08 * k * uW; }`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uScorch, uFr;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(.03,.02,.015), uScorch * .93); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.75,.84,.92), uFr * .7);')
      .replace('#include <lights_fragment_begin>', '#include <lights_fragment_begin>\nreflectedLight.directDiffuse += diffuseColor.rgb * directLight.color * .12;'); };
  return m;
}

/* 在地形上撒布碎石、枯草、岩石；mask(x,z) 返回 0~1 的允许概率 */
export function scatterGround(scene, heightAt, { seed = 5, radius = 150, pebbles = 9000, grass = 5200, rocks = 220, rockRange = [60, 620], mask = () => 1, shade = 1 } = {}) {
  const r = mulberry32(seed), u = { wind: { value: 1 }, scorch: { value: 0 }, frost: { value: 0 } };
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3();
  const fill = (geos, mat, n, place, shadow) => geos.forEach((g, gi) => {
    const cnt = Math.floor(n / geos.length), im = new THREE.InstancedMesh(g, mat, cnt); let k = 0;
    for (let t = 0; t < cnt * 6 && k < cnt; t++) if (place(gi)) im.setMatrixAt(k++, M.compose(P, Q, S));
    im.count = k; im.castShadow = shadow; im.receiveShadow = true; im.computeBoundingSphere(); scene.add(im); return im;
  });
  const rockM = pbrMat('rock', { scale: 0.45, space: 'object', macro: 0.35, color: '#e9dccb' });
  const cluster = (x, z) => noise3(x * 0.06, 3.3, z * 0.06) * 0.5 + 0.5;
  // 碎石：越靠近中心越密
  fill([1, 2, 3].map(s => rockGeometry(s + 20, 0.5)), rockM, pebbles, () => {
    const a = r() * 6.283, d = Math.pow(r(), 0.75) * radius, x = Math.sin(a) * d, z = Math.cos(a) * d; if (r() > mask(x, z) || r() > cluster(x, z) * 1.5) return false;
    const s = 0.018 + Math.pow(r(), 5) * 0.16; P.set(x, heightAt(x, z) + s * 0.22, z); Q.setFromEuler(E.set(r() * 6, r() * 6, r() * 6)); S.set(s, s * (0.6 + r() * 0.4), s * (0.8 + r() * 0.5)); return true;
  }, false);
  // 枯草丛
  const gm = grassMaterial(u);
  fill([1, 2, 3, 4].map(s => tuftGeometry(s, 24 + s * 5, 0.28 + s * 0.07)), gm, grass, () => {
    const a = r() * 6.283, d = Math.pow(r(), 0.7) * radius, x = Math.sin(a) * d, z = Math.cos(a) * d; const c = noise3(x * 0.045 + 9, 1, z * 0.045) * 0.5 + 0.5; if (r() > mask(x, z) || r() > Math.pow(c, 2.2) * 2.6) return false;
    const s = 0.6 + r() * 1.1; P.set(x, heightAt(x, z) - 0.02, z); Q.setFromEuler(E.set((r() - 0.5) * 0.3, r() * 6.283, (r() - 0.5) * 0.3)); S.set(s, s * (0.8 + r() * 0.5), s); return true;
  }, false);
  // 大岩石：成群分布，半埋在沙里
  const colliders = [];
  if (rocks) { const big = [4, 5, 6, 7].map(s => rockGeometry(s, 3)); let cx = 0, cz = 0, left = 0;
    fill(big, rockM, rocks, () => {
      if (left-- <= 0) { const a = r() * 6.283, d = lerp(rockRange[0], rockRange[1], Math.pow(r(), 0.8)); cx = Math.sin(a) * d; cz = Math.cos(a) * d; left = 2 + r() * 5; }
      const x = cx + (r() - 0.5) * 14, z = cz + (r() - 0.5) * 14; if (mask(x, z) < 0.5) return false;
      const s = 0.35 + Math.pow(r(), 2.4) * 4.2; P.set(x, heightAt(x, z) + s * 0.12, z); Q.setFromEuler(E.set((r() - 0.5) * 0.7, r() * 6.283, (r() - 0.5) * 0.7)); S.set(s * (0.8 + r() * 0.6), s * (0.6 + r() * 0.6), s);
      if (s > 0.6) colliders.push({ x, z, r: s * 0.78 }); return true;
    }, true); }
  void shade; return { u, colliders };
}

/* ---------------- 枯树：递归分枝 ---------------- */
export function deadTreeGeometry(seed = 1) {
  const r = mulberry32(seed * 77), parts = [], up = new THREE.Vector3(0, 1, 0);
  const branch = (p, dir, len, rad, lv) => {
    const seg = lv === 0 ? 9 : 5, rs = lv < 2 ? 9 : 5, pos = [], idx = [], d = dir.clone(), c = p.clone(), pts = [];
    let q = new THREE.Quaternion();
    for (let i = 0; i <= seg; i++) {
      const t = i / seg, R = rad * lerp(1, 0.42, t) * (lv === 0 ? 1 + 0.75 * Math.pow(1 - t, 7) : 1); q = new THREE.Quaternion().setFromUnitVectors(up, d); pts.push([c.clone(), d.clone(), R]);
      for (let k = 0; k <= rs; k++) { const a = k / rs * 6.2832, rr = R * (1 + 0.16 * Math.sin(a * 3 + seed + t * 4) * (lv === 0 ? 1 : 0.4)); const v = new THREE.Vector3(Math.cos(a) * rr, 0, Math.sin(a) * rr).applyQuaternion(q).add(c); pos.push(v.x, v.y, v.z); if (i < seg && k < rs) { const A = i * (rs + 1) + k, B = A + rs + 1; idx.push(A, B, A + 1, B, B + 1, A + 1); } }
      d.x += (r() - 0.5) * 0.42; d.z += (r() - 0.5) * 0.42; d.y += lv === 0 ? 0.05 : (r() - 0.35) * 0.3; d.normalize(); c.addScaledVector(d, len / seg);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); parts.push(g);
    if (lv < 4) { const n = lv === 0 ? 5 : 2 + (r() * 2 | 0); for (let i = 0; i < n; i++) { const s = pts[Math.min(seg, 2 + Math.floor((lv === 0 ? 0.45 + 0.55 * i / n : r() * 0.9) * (seg - 2)))], a = r() * 6.283; const nd = s[1].clone().multiplyScalar(0.55).add(new THREE.Vector3(Math.cos(a), 0.25 + r() * 0.4, Math.sin(a)).multiplyScalar(0.8)).normalize(); branch(s[0], nd, len * (0.42 + r() * 0.24), s[2] * 0.62, lv + 1); } }
  };
  branch(new THREE.Vector3(0, -0.2, 0), new THREE.Vector3((r() - 0.5) * 0.3, 1, (r() - 0.5) * 0.3).normalize(), 3.4, 0.21, 0);
  return mergeGeometries(parts);
}

/* ---------------- 脚印：环形缓冲的贴花 ---------------- */
export class Footprints {
  constructor(scene, heightAt, max = 260) {
    const tex = canvasTex(64, 128, (g, W, H) => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.filter = 'blur(3px)'; g.fillStyle = '#fff'; g.beginPath(); g.ellipse(33, 38, 17, 29, 0.08, 0, 7); g.fill(); g.beginPath(); g.ellipse(30, 96, 13, 20, 0, 0, 7); g.fill(); g.fillRect(20, 50, 20, 40); g.filter = 'none'; }, { srgb: false });
    const geo = new THREE.PlaneGeometry(0.15, 0.32); geo.rotateX(-Math.PI / 2); this.life = new Float32Array(max); this.lifeA = new THREE.InstancedBufferAttribute(this.life, 1); geo.setAttribute('aBorn', this.lifeA);
    this.m = new THREE.InstancedMesh(geo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, uniforms: { t: { value: tex }, uT: PBR_TIME }, vertexShader: 'attribute float aBorn; varying vec2 vUv; varying float vA; uniform float uT; void main(){ vUv = uv; vA = smoothstep(70., 25., uT - aBorn); gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.); }', fragmentShader: 'varying vec2 vUv; varying float vA; uniform sampler2D t; void main(){ float a = texture2D(t, vUv).r, b = texture2D(t, vUv + vec2(.05, .025)).r; gl_FragColor = vec4(vec3(.07, .045, .025) + max(b - a, 0.) * vec3(.9, .7, .5), max(a * .42, max(b - a, 0.) * .3) * vA); }' }), max);
    this.m.count = 0; this.m.frustumCulled = false; this.m.renderOrder = 1; this.i = 0; this.max = max; this.h = heightAt; scene.add(this.m); this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
  }
  add(x, z, yaw, side, off = 0.1) {
    const px = x + Math.cos(yaw) * side * off, pz = z - Math.sin(yaw) * side * off, h = this.h, e = 0.12, y = h(px, pz); this._e.set(Math.atan2(h(px, pz + e) - h(px, pz - e), 2 * e), yaw + side * -0.08, -Math.atan2(h(px + e, pz) - h(px - e, pz), 2 * e), 'XZY');
    const i = this.i; this.i = (i + 1) % this.max; this.m.count = Math.max(this.m.count, i + 1); this.m.setMatrixAt(i, this._m.compose(new THREE.Vector3(px, y + 0.012, pz), this._q.setFromEuler(this._e), new THREE.Vector3(side, 1, 1))); this.life[i] = PBR_TIME.value; this.m.instanceMatrix.needsUpdate = true; this.lifeA.needsUpdate = true;
  }
}
