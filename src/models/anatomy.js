import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTex, clamp, lerp, smoothstep, mulberry32 } from '../core/utils.js';
import { pbrMat } from '../core/pbr.js';
import { sculpt, smin, smax, sph, ell, cap, mixS, noise3 } from './sculpt.js';

/*
 * 解剖模块：SDF 雕刻的头部（颅骨、眉弓、颧骨、眼睑、鼻翼、唇、下颌、耳廓）、
 * 带虹膜与角膜高光的眼球、按发丝走向雕刻的头发、逐根生成的胡须眉毛、完整的手。
 */
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0), DOWN = V(0, -1, 0);
const FACE_DEFAULT = { w: 0.74, jaw: 0.8, brow: 1, cheek: 1, nose: 1, lips: 1, chin: 1, stubble: 0, age: 0, browAngle: 0, browThick: 0, fat: 0 };
export const HEAD_SCALE = 0.112;
const EYE = { x: 0.0318, y: 0.002, z: 0.0655, r: 0.0122 };

/* 头部距离场，单位：米，原点在两眼之间的颅内，+z 朝前 */
function headSDF(P) {
  const jw = lerp(0.88, 1.12, clamp((P.jaw - 0.65) / 0.3, 0, 1)), W = P.w / 0.74, ck = P.cheek, ns = lerp(0.86, 1.18, clamp((P.nose - 0.7) / 0.7, 0, 1)), age = P.age, fat = P.fat || Math.max(0, P.cheek - 1.15) * 2;
  return (X, y, z) => {
    const x = Math.sqrt(X * X + 9e-6) / W - 0.0006, side = X < 0 ? -1 : 1;
    let d = ell(x, y, z, 0, 0.036, -0.018, 0.0725, 0.078, 0.092);                       // 颅骨
    d = smin(d, ell(x, y, z, 0, 0.012, 0.022, 0.0635, 0.078, 0.0545), 0.03);             // 前额与面部
    d = smin(d, ell(x, y, z, 0, -0.052, 0.026, 0.0485 * jw + fat * 0.006, 0.05, 0.047), 0.03); // 下颌体
    d = smin(d, cap(x, y, z, 0.055 * jw, -0.045, -0.004, 0.02, -0.099, 0.056, 0.0125, 0.0125), 0.026); // 下颌缘
    d = smin(d, ell(x, y, z, 0, -0.099, 0.062, 0.0185, 0.0145, 0.0155 * (0.8 + P.chin * 0.25)), 0.022); // 颏
    d = smin(d, cap(x, y, z, 0.01, 0.0225, 0.0745, 0.044, 0.0245, 0.0575, 0.0078 * (0.7 + 0.35 * P.brow), 0.0062), 0.017); // 眉弓
    d = smin(d, ell(x, y, z, 0.0455, -0.0225, 0.0505, 0.0195, 0.0125, 0.0165 * (0.75 + ck * 0.27)), 0.022); // 颧骨
    d = smin(d, ell(x, y, z, 0.034, -0.05, 0.048, 0.017 + fat * 0.006, 0.02, 0.0145 + fat * 0.005), 0.024); // 面颊软组织
    d = smin(d, ell(x, y, z, 0, -0.061, 0.0595, 0.029, 0.024, 0.0245), 0.02);           // 上颌隆起
    // 眼窝
    d = smax(d, -ell(x, y, z, EYE.x, EYE.y - 0.0005, 0.0825, 0.0185, 0.0125, 0.0165), 0.014);
    // 鼻
    const nz = 0.0975 + (ns - 1) * 0.03;
    let n = cap(x, y, z, 0, 0.019, 0.0735, 0, -0.03, nz - 0.0015, 0.0062, 0.0074);
    n = smin(n, sph(x, y, z, 0, -0.0335, nz, 0.0088 * ns), 0.009); n = smin(n, ell(x, y, z, 0.0117 * ns, -0.0365, nz - 0.0125, 0.0058, 0.0066, 0.0088), 0.0065);
    n = smax(n, -ell(x, y, z, 0.0058, -0.0432, nz - 0.0055, 0.0034, 0.0034, 0.0052), 0.0025);
    d = smin(d, n, 0.0095);
    // 眼睑包住眼球，再切出杏仁形的睑裂
    const ex = x - EYE.x, ey = y - EYE.y;
    let lid = Math.sqrt(ex * ex * 0.86 + ey * ey + (z - EYE.z) ** 2) - (EYE.r + 0.0021);
    d = smin(d, lid, 0.0055);
    const tx = ex / 0.0148, up = 0.0044 * (1 - tx * tx * (tx > 0 ? 0.85 : 1.05)) - age * 0.0006 * mixS(0, 1, tx) + ex * 0.045, lo = -0.0038 * (1 - tx * tx) + ex * 0.045;
    let ap = Math.max(ey - up, lo - ey) * 0.8; ap = Math.max(ap, Math.abs(ex) - 0.0152, 0.066 - z); d = smax(d, -ap, 0.0013);
    if (ey > 0) { const cr = Math.abs(ey - up - 0.0036) ; d += 0.0009 * Math.exp(-cr * cr / 9e-7) * mixS(0.017, 0.01, Math.abs(ex)) * mixS(0.05, 0.065, z); }   // 双眼皮褶
    else d += age * 0.0011 * Math.exp(-((ey + 0.0118 - ex * ex * 14) ** 2) / 5e-6) * mixS(0.02, 0.008, Math.abs(ex)) * mixS(0.05, 0.06, z); // 眼袋
    // 嘴：上下唇、唇缝、人中
    const mz = 0.0838 - x * x * 26, lp = P.lips;
    let ul = ell(x, y, z, 0.0058, -0.0628 - x * 0.02, mz - 0.0002, 0.0165, 0.0042 * lp, 0.0056), ll = ell(x, y, z, 0, -0.0716, mz - 0.0016, 0.0172, 0.0054 * lp, 0.0062);
    d = smin(d, ul, 0.0045); d = smin(d, ll, 0.0055);
    const my = y + 0.0668 + Math.cos(x * 210) * 0.0004 - x * x * 1.6; d = smax(d, -(Math.max(Math.abs(my) - 0.0009, x - 0.0245, 0.0765 - x * 0.35 - z)), 0.0032);
    d += 0.0010 * Math.exp(-(x * x) / 7e-6) * mixS(-0.061, -0.054, y) * mixS(-0.042, -0.048, y) * mixS(0.06, 0.08, z);
    d += 0.0016 * Math.exp(-((y + 0.0835) ** 2) / 3e-5) * mixS(0.022, 0.006, x) * mixS(0.05, 0.07, z);   // 颏唇沟
    // 法令纹、抬头纹
    const nl = x - 0.0165 - (-0.036 - y) * 0.42; d += (0.0004 + 0.0016 * age) * Math.exp(-(nl * nl) / 1.6e-5) * mixS(-0.072, -0.055, y) * mixS(-0.028, -0.036, y) * mixS(0.04, 0.06, z);
    if (age > 0.2 && y > 0.04) d += (age - 0.2) * 0.0009 * Math.max(0, Math.sin(y * 760 + Math.cos(x * 60) * 1.2)) ** 3 * mixS(0.08, 0.07, y) * mixS(0.042, 0.02, x) * mixS(0.04, 0.06, z);
    // 太阳穴凹陷
    d += 0.0018 * Math.exp(-(((y - 0.03) / 0.02) ** 2 + ((z - 0.036) / 0.018) ** 2)) * mixS(0.045, 0.06, x);
    // 耳
    if (x > 0.05) {
      const ea = x - 0.0735, eyy = y + 0.006, ez = z + 0.012, c = 0.94, s = 0.34, u = ea * c + ez * s * 0.9, w = -ea * s + ez * c;
      let ear = ell(u, eyy, w, 0.0035, 0, -0.003, 0.0052, 0.0305, 0.0175); ear = smax(ear, -ell(u, eyy, w, 0.0098, 0.0035, -0.001, 0.0066, 0.0215, 0.0108), 0.004);
      ear = smin(ear, ell(u, eyy, w, 0.0058, 0.004, -0.0045, 0.0026, 0.0145, 0.003), 0.004); ear = smin(ear, sph(u, eyy, w, 0.0042, -0.0265, 0.001, 0.0062), 0.006); ear = smin(ear, ell(u, eyy, w, 0.0035, -0.003, 0.0125, 0.0038, 0.006, 0.003), 0.004);
      d = smin(d, ear, 0.005);
    }
    // 颈：胸锁乳突肌、喉结
    let k = cap(x, y, z, 0, -0.075, -0.02, 0, -0.2, -0.026, 0.0485, 0.053); k = smin(k, cap(x, y, z, 0.052, -0.05, -0.03, 0.012, -0.178, 0.022, 0.012, 0.0085), 0.02); k = smin(k, ell(x, y, z, 0, -0.131, 0.0275, 0.0085, 0.013, 0.0085), 0.014);
    d = smin(d, k, 0.02);
    return d + noise3(X * 26, y * 26, z * 26) * 0.0007 * (1 + side * 0.4);
  };
}
/* 皮肤血色分布 */
function skinColor(P) {
  const W = P.w / 0.74, G = (a, b) => Math.exp(-a * a - b * b);
  return (X, y, z, nx, ny, nz) => {
    const x = Math.abs(X) / W; let r = 1, g = 1, b = 1; const f = mixS(0.02, 0.055, z);
    const lip = f * mixS(0.0255, 0.021, x) * mixS(1.15, 0.8, Math.abs(y + 0.0672 - x * x * 2) / (0.0098 * (1 - (x / 0.027) ** 2) + 0.001)); r = lerp(r, 0.86, lip); g = lerp(g, 0.52, lip); b = lerp(b, 0.5, lip);
    const bl = f * (G((x - 0.043) / 0.017, (y + 0.027) / 0.016) * 0.55 + G(x / 0.013, (y + 0.035) / 0.011) * 0.6) + 0.55 * mixS(0.07, 0.078, x) * mixS(0.03, -0.03, z); r *= 1 + bl * 0.05; g *= 1 - bl * 0.2; b *= 1 - bl * 0.2;
    const so = f * G((x - EYE.x) / 0.021, (y - EYE.y) / 0.013); r *= 1 - so * 0.2; g *= 1 - so * 0.27; b *= 1 - so * 0.23;
    const ex = x - EYE.x, ey = y - EYE.y, lash = f * mixS(0.0175, 0.013, Math.abs(ex)) * (Math.exp(-(((ey - (0.0052 * (1 - (ex / 0.0148) ** 2) + ex * 0.045)) / 0.0011) ** 2)) * 0.85 + Math.exp(-(((ey + 0.0044 * (1 - (ex / 0.0148) ** 2) - ex * 0.045) / 0.0008) ** 2)) * 0.35) * mixS(0.066, 0.07, z);
    const k = 1 - lash * 0.86; r *= k; g *= k; b *= k;
    const st = P.stubble * mixS(-0.035, -0.06, y) * mixS(-0.01, 0.025, z) * mixS(-0.135, -0.1, y); r *= 1 - st * 0.42; g *= 1 - st * 0.38; b *= 1 - st * 0.33;
    const mo = noise3(X * 90, y * 90, z * 90) * 0.035 + noise3(X * 26 + 4, y * 26, z * 26) * 0.045; void nx; void ny; void nz;
    return [r * (1 + mo), g * (1 + mo * 1.3), b * (1 + mo * 1.3)];
  };
}

/* ---------------- 眼球贴图 ---------------- */
const eyeCache = new Map();
function eyeTexture(iris = '#3a2414') {
  if (eyeCache.has(iris)) return eyeCache.get(iris);
  const t = canvasTex(1024, 512, (g, w, h) => {
    const cx = 256, cy = 256, R = 78; const sc = g.createRadialGradient(cx, cy, 60, cx, cy, 240); sc.addColorStop(0, '#d9d2c8'); sc.addColorStop(0.55, '#cfc3b6'); sc.addColorStop(1, '#b98a7c'); g.fillStyle = sc; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 46; i++) { let a = Math.random() * 7, r = 230; let x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r * 0.8; g.strokeStyle = `rgba(165,50,42,${0.08 + Math.random() * 0.2})`; g.lineWidth = 0.7 + Math.random() * 1.6; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 7; k++) { r -= 12 + Math.random() * 14; a += (Math.random() - 0.5) * 0.12; x = cx + Math.cos(a) * r; y = cy + Math.sin(a) * r; if (r > 105) g.lineTo(x, y); } g.stroke(); }
    const lm = g.createRadialGradient(cx, cy, R * 0.86, cx, cy, R * 1.14); lm.addColorStop(0, 'rgba(12,8,6,.95)'); lm.addColorStop(1, 'rgba(12,8,6,0)'); g.fillStyle = lm; g.beginPath(); g.arc(cx, cy, R * 1.14, 0, 7); g.fill();
    g.fillStyle = iris; g.beginPath(); g.arc(cx, cy, R * 0.94, 0, 7); g.fill();
    for (let i = 0; i < 420; i++) { const a = Math.random() * 6.2832, r0 = 26 + Math.random() * 12, r1 = 44 + Math.random() * 30; g.strokeStyle = Math.random() < 0.55 ? `rgba(214,160,96,${Math.random() * 0.34})` : `rgba(10,5,2,${Math.random() * 0.45})`; g.lineWidth = 0.8 + Math.random() * 1.3; g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a + 0.05) * r1, cy + Math.sin(a + 0.05) * r1); g.stroke(); }
    const gr = g.createRadialGradient(cx, cy, 24, cx, cy, R); gr.addColorStop(0, 'rgba(0,0,0,.6)'); gr.addColorStop(0.35, 'rgba(0,0,0,0)'); gr.addColorStop(0.75, 'rgba(0,0,0,.05)'); gr.addColorStop(1, 'rgba(0,0,0,.75)'); g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    g.fillStyle = '#020101'; g.beginPath(); g.arc(cx, cy, 29, 0, 7); g.fill();
    // 上眼睑投在眼球上的阴影
    const sh = g.createLinearGradient(0, 150, 0, 262); sh.addColorStop(0, 'rgba(20,8,4,.85)'); sh.addColorStop(1, 'rgba(20,8,4,0)'); g.fillStyle = sh; g.fillRect(0, 0, w, 262);
  });
  t.userData.shared = true; eyeCache.set(iris, t); return t;
}

/* ---------------- 头发材质：沿发丝方向的各向异性高光 ---------------- */
export function hairMaterial(color) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.66, side: THREE.DoubleSide, vertexColors: true, envMapIntensity: 0.22 });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aFlow; varying vec2 vFlow;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlow = aFlow;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec2 vFlow; float hh(float n){ return fract(sin(n * 127.1) * 43758.5453); } float ln(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(hh(i), hh(i + 1.), f); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float st = ln(vFlow.x * 420.) * .5 + ln(vFlow.x * 1100. + 7.) * .3 + ln(vFlow.x * 130.) * .4; if (vFlow.y < 0.) { if (ln(vFlow.x * 900.) + vFlow.y * 1.1 < .12) discard; } diffuseColor.rgb *= .45 + st;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(roughness * (.7 + st * .5), .2, 1.);');
  };
  m.customProgramCacheKey = () => 'hairFlow'; return m;
}
function strand(p, dir, len, r0, bend, rnd, segs = 5, flow = 0) { // 弯曲渐细的一缕毛发
  const pos = [], nor = [], col = [], fl = [], idx = [], c = p.clone(), d = dir.clone().normalize(), s = V(rnd() - 0.5, 0, rnd() - 0.5).cross(d).normalize(), t = d.clone().cross(s), tone = 0.9 + rnd() * 0.75;
  for (let i = 0; i <= segs; i++) {
    const k = i / segs, r = r0 * Math.pow(1 - k, 0.7) + 0.00012;
    for (let q = 0; q < 3; q++) { const a = q * 2.0944, nx = s.x * Math.cos(a) + t.x * Math.sin(a), ny = s.y * Math.cos(a) + t.y * Math.sin(a), nz = s.z * Math.cos(a) + t.z * Math.sin(a); pos.push(c.x + nx * r, c.y + ny * r, c.z + nz * r); nor.push(nx, ny, nz); col.push(tone, tone, tone); fl.push(flow * 0.01 + 0.5, 1); if (i < segs) { const A = i * 3 + q, B = i * 3 + (q + 1) % 3; idx.push(A, A + 3, B, B, A + 3, B + 3); } }
    c.addScaledVector(d, len / segs); d.addScaledVector(bend, 1 / segs); d.x += (rnd() - 0.5) * 0.09; d.z += (rnd() - 0.5) * 0.09; d.normalize();
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aFlow', new THREE.Float32BufferAttribute(fl, 2)); g.setIndex(idx); return g;
}

const headCache = new Map(), memo = (k, f) => { if (!headCache.has(k)) headCache.set(k, f()); return headCache.get(k); };
function buildHeadGeometries(style, beard, P, seed) {
  const pk = JSON.stringify(P), key = style + beard + seed + pk; if (headCache.has(key)) return headCache.get(key);
  const rnd = mulberry32(seed * 131 + 7), sdf = headSDF(P), W = P.w / 0.74;
  const skin = memo('s' + pk, () => sculpt(sdf, [-0.1, -0.2, -0.125, 0.1, 0.125, 0.12], 0.0034, { color: skinColor(P), ao: 0.012 }));
  const skinLo = memo('l' + pk, () => sculpt(sdf, [-0.1, -0.2, -0.125, 0.1, 0.125, 0.12], 0.0085, { color: skinColor(P), ao: 0.012 }));
  // 从前方 / 侧方向曲面投射，取得表面点
  const surf = (x, y, dir = null) => { const o = V(x * 1.6, y, 0.16), d = dir || V(-x * 0.6, 0, -0.16 + 0.02).normalize(); for (let i = 0; i < 60; i++) { const q = sdf(o.x, o.y, o.z); if (q < 0.0004) break; o.addScaledVector(d, q * 0.8); } return o; };
  const hairParts = [];
  const short = style === 'short', wig = style === 'wig', TOPK = style === 'bun' || style === 'sidebun';
  if (style !== 'bald') {
    const front = short ? 0.066 : 0.062, bx = style === 'sidebun' ? 0.034 : 0, by = 0.115, bz = -0.03;
    const line = (x, z) => { const ax = Math.abs(x) / W; const f = mixS(-0.01, 0.055, z); let y = lerp(short ? -0.062 : -0.078, front - ax * ax * 5.5 + Math.cos(ax * 90) * 0.003, f); if (z > -0.028 && z < 0.034 && ax > 0.05) y = Math.max(y, lerp(0.012, -0.022, mixS(0.0, 0.018, z) * mixS(0.034, 0.026, z))); return y; };
    const flowU = (x, y, z) => { const a = Math.atan2(x - bx, z - bz); return a / 6.2832; };
    const hs = (x, y, z) => {
      const d = sdf(x, y, z), up = y - line(x, z); const u = flowU(x, y, z), vol = (short ? 0.0062 : wig ? 0.013 : 0.0065) * mixS(-0.004, 0.022, up) + 0.0006;
      const comb = (Math.sin(u * 310 + Math.sin(y * 40) * 1.3) * 0.0006 + noise3(u * 60, y * 9, 2) * 0.0013) * mixS(0, 0.02, up); let h = d - vol - comb;
      h = Math.max(h, -up - 0.007);
      if (TOPK) { h = smin(h, ell(x, y, z, bx, by, bz, 0.019, 0.015, 0.019) - Math.sin(Math.atan2(y - by, x - bx) * 9 + z * 260) * 0.0008, 0.01); h = smin(h, ell(x, y, z, bx, by + 0.017, bz - 0.002, 0.0265, 0.0185, 0.027) - Math.sin((x - bx) * 420 + Math.cos(z * 200) * 1.2) * 0.0011, 0.004); }
      if (wig) { const ax = Math.abs(x) / W, t = mixS(0.045, -0.19, y); const cy = Math.sin(y * 150 + noise3(x * 30, 1, z * 30) * 2) * 0.004 + noise3(x * 70, y * 40, z * 70) * 0.005; h = smin(h, ell(ax, y, z, 0.078 + t * 0.014, -0.07, -0.038, 0.027, 0.13, 0.05) - cy, 0.02); h = smin(h, ell(ax, y, z, 0.02, -0.06, -0.1, 0.07, 0.13, 0.035) - cy, 0.02); if (z > 0.032 && y < 0.02) h = Math.max(h, z - 0.034); }
      return h;
    };
    const mk = c => { const g = sculpt(hs, [-0.14, wig ? -0.22 : -0.12, -0.16, 0.14, 0.17, 0.11], c, { ao: 0.012, project: 1 }); const p = g.attributes.position, f = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); f[i * 2] = Math.abs(flowU(x, y, z)) + (wig ? y * 0.6 : 0); f[i * 2 + 1] = TOPK && y > 0.1 ? 1 : clamp((y - line(x, z)) * 95 - 0.25, -1, 1); } g.setAttribute('aFlow', new THREE.BufferAttribute(f, 2)); return g; };
    hairParts.push(memo('h' + style + pk, () => mk(0.0046))); hairParts.lo = memo('hl' + style + pk, () => mk(0.0095));
    if (style === 'sidebun') { for (let i = 0; i < 26; i++) { const t = i / 25, a = lerp(-1.1, 1.0, t); const p = V(Math.sin(a) * 0.062 + (i % 2 ? 0.004 : -0.004), 0.01 + Math.cos(a) * 0.055, -0.095 + Math.abs(a) * 0.014); const g = new THREE.SphereGeometry(0.0085, 8, 6); g.scale(1, 0.8, 0.7); g.rotateZ(i % 2 ? 0.7 : -0.7); g.translate(p.x, p.y, p.z); g.deleteAttribute('uv'); const n = g.attributes.position.count; g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(n * 3).fill(0.9), 3)); const f = new Float32Array(n * 2); for (let q = 0; q < n; q++) { f[q * 2] = g.attributes.position.getX(q) * 2 + g.attributes.position.getY(q); f[q * 2 + 1] = 1; } g.setAttribute('aFlow', new THREE.BufferAttribute(f, 2)); hairParts.push(g); } }
    // 发际线碎发
    if (!wig) for (let i = 0; i < 170; i++) { const x = (rnd() - 0.5) * 0.105, p = surf(x, front - (x / W) ** 2 * 5.5 + rnd() * 0.006); hairParts.push(strand(p, V(x * 6, 0.9, -0.25), 0.012 + rnd() * 0.012, 0.00035, V(0, 0.1, -1.1), rnd, 3, rnd())); }
  }
  // 眉
  for (const s of [-1, 1]) for (let k = 0; k < 110; k++) {
    const t = rnd(), x = s * lerp(0.0125, 0.049, t) * W, y = 0.0215 + Math.sin(Math.min(1, t * 1.25) * 2.2) * 0.0052 - (P.browAngle || 0) * (1 - t) * 0.006 + (rnd() - 0.5) * 0.0062 * (1 - t * 0.7) * (1 + P.browThick * 0.7), p = surf(x, y);
    hairParts.push(strand(p, V(s * (0.6 + t), 0.55 * (1 - t) - 0.15 * t, 0.35), 0.0065 + rnd() * 0.004, 0.00042, V(s * 0.3, -0.25, -0.4), rnd, 3, rnd()));
  }
  const grow = (n, reg, len, r, lean, bend, sg = 6) => { for (let i = 0; i < n; i++) { const [x, y] = reg(rnd(), rnd()), p = surf(x * W, y); hairParts.push(strand(p, V(x * lean[0] * 10 + (rnd() - 0.5) * 0.3, lean[1], lean[2] + (rnd() - 0.5) * 0.2), len * (0.6 + rnd() * 0.6), r, bend, rnd, sg, rnd())); } };
  if (['mustache', 'long', 'goatee', 'full'].includes(beard)) grow(230, (u, v) => [(u - 0.5) * 0.047, -0.0545 - v * 0.0045 - Math.abs(u - 0.5) * 0.007], beard === 'long' ? 0.03 : 0.018, 0.00042, [2.6, -0.8, 0.5], V(0, -0.9, -0.3));
  if (beard === 'goatee') grow(300, (u, v) => [(u - 0.5) * 0.036, -0.083 - v * 0.022], 0.045, 0.0005, [1.2, -1, 0.5], V(0, -0.5, -0.45));
  if (beard === 'long') { grow(620, (u, v) => [(u - 0.5) * 0.06, -0.08 - v * 0.028], 0.14, 0.00055, [0.5, -1, 0.5], V(0, -1.6, -0.25), 9); grow(420, (u, v) => { const s = u < 0.5 ? -1 : 1; return [s * (0.036 + v * 0.026), -0.045 - (u * 2 % 1) * 0.045]; }, 0.075, 0.0005, [0.25, -1, 0.3], V(0, -1.8, 0.1)); }
  if (beard === 'full') grow(900, (u, v) => { const x = (u - 0.5) * 0.12; return [x, -0.078 - v * 0.03 + Math.abs(x) * 0.62]; }, 0.03, 0.00055, [1.3, -0.9, 0.4], V(0, -0.8, -0.3), 5);
  const lo = hairParts.lo; const norm = g => { const o = g.index ? g : g; return o; };
  const hair = mergeGeometries(hairParts.map(norm)); hair.userData.shared = true;
  const res = { skin, skinLo, hair, hairLo: lo || hair, W }; headCache.set(key, res); return res;
}

export function skinMaterial(color) {
  const m = pbrMat('skin', { scale: 13, color, normal: 0.42, macro: 0.02, vertexColors: true, unique: true, sheen: 0.06 }), base = m.onBeforeCompile;
  m.userData.shared = false;
  m.onBeforeCompile = s => { base(s); // 次表面散射近似：明暗交界处透出血色
    s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
      { float nl = dot(normal, directionalLights[0].direction), w = saturate((nl + .4) / 1.4); w = max(w * w - saturate(nl), 0.); reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * vec3(.42, .11, .055) * (w + .10 * smoothstep(-.1, .3, nl) * (1. - saturate(nl))) * .32; }
      #endif`); };
  m.customProgramCacheKey = () => 'skinSSS'; return m;
}

/** 构建一颗头：返回 { group, mats }；group 原点在头部中心，单位米 */
export function buildHead({ skin = '#c99a74', hair = '#15100c', iris = '#3a2414', style = 'bun', beard = 'none', face = {}, glow = 0, seed = 1 } = {}) {
  const P = { ...FACE_DEFAULT, ...face }, geo = buildHeadGeometries(style, beard, P, seed), group = new THREE.Group(), inner = new THREE.Group(); group.add(inner);
  const mats = { skin: skinMaterial(skin), hair: hairMaterial(hair), eye: new THREE.MeshStandardMaterial({ map: eyeTexture(iris), roughness: 0.07, envMapIntensity: 0.8, emissive: glow ? new THREE.Color('#ffae3a') : new THREE.Color(0), emissiveMap: glow ? eyeTexture(iris) : null, emissiveIntensity: glow }) };
  mats.skinPlain = mats.skin;
  const sk = new THREE.Mesh(geo.skin, mats.skin), hr = new THREE.Mesh(geo.hair, mats.hair); sk.castShadow = hr.castShadow = true; sk.receiveShadow = hr.receiveShadow = true; inner.add(sk, hr);
  const eyeGeo = new THREE.SphereGeometry(EYE.r, 28, 20), eyes = [];
  for (const s of [-1, 1]) { const b = new THREE.Mesh(eyeGeo, mats.eye); b.position.set(s * EYE.x * geo.W, EYE.y, EYE.z); b.rotation.order = 'YXZ'; b.rotation.y = -s * 0.03; inner.add(b); eyes.push(b); }
  const setLod = near => { sk.geometry = near ? geo.skin : geo.skinLo; hr.geometry = near ? geo.hair : geo.hairLo; };
  return { group, mats, P, eyes, setLod };
}

/* ---------------- 手：掌骨、指节、指甲一体雕刻 ---------------- */
const handCache = new Map();
const CURL = { relaxed: [0.3, 0.42, 0.3], grip: [1.2, 1.5, 0.9], open: [0.06, 0.1, 0.06], fist: [1.5, 1.65, 1.1], carry: [0.75, 0.7, 0.4], point: [1.5, 1.6, 1.1] };
export function handGeometry(pose = 'relaxed', side = 1, cell = 0.0034) {
  const key = pose + side + cell; if (handCache.has(key)) return handCache.get(key);
  const curl = CURL[pose] || CURL.relaxed, xs = [-0.0285, -0.0095, 0.0095, 0.0275], lens = [0.068, 0.082, 0.078, 0.06], rs = [0.0084, 0.0089, 0.0086, 0.0074], F = [], nails = [];
  for (let f = 0; f < 4; f++) { let c = V(xs[f] * 1.02, -0.09 + Math.abs(f - 1.3) * 0.003, 0), a = 0; const cu = pose === 'point' && f === 0 ? CURL.open : curl; for (let k = 0; k < 3; k++) { a += cu[k] * (1 + (f - 1.2) * 0.07); const L = lens[f] * [0.47, 0.3, 0.23][k], d = V((f - 1.4) * (pose === 'open' ? 0.09 : 0.03), -Math.cos(a), Math.sin(a)).normalize(), e = c.clone().addScaledVector(d, L); F.push([c.x, c.y, c.z, e.x, e.y, e.z, rs[f] * (1 - k * 0.1), rs[f] * (0.93 - k * 0.1)]); if (k === 2) nails.push([e.x, e.y - Math.sin(a) * -0.0062, e.z, d, a, rs[f] * 0.75]); c = e; } }
  let c = V(-0.03, -0.024, 0.006); const td = pose === 'grip' || pose === 'fist' || pose === 'carry' || pose === 'point' ? [V(-0.42, -0.72, 0.52), V(0.12, -0.78, 0.62), V(0.5, -0.72, 0.48)] : [V(-0.55, -0.74, 0.32), V(-0.28, -0.9, 0.28), V(-0.12, -0.95, 0.24)];
  [0.036, 0.034, 0.026].forEach((L, k) => { const e = c.clone().addScaledVector(td[k].normalize(), L); F.push([c.x, c.y, c.z, e.x, e.y, e.z, [0.0135, 0.0102, 0.0094][k], [0.0104, 0.0096, 0.0076][k]]); c = e; });
  const S = side; void nails;
  const sdf = (X, y, z) => { const x = -X * S; // 局部坐标里拇指在 -x
    let d = ell(x, y, z, 0, -0.05, -0.001, 0.039, 0.05, 0.0135); d = smin(d, ell(x, y, z, 0.0, -0.077, -0.001, 0.0395, 0.019, 0.0115), 0.014); d = smin(d, ell(x, y, z, -0.023, -0.043, 0.009, 0.0145, 0.026, 0.0115), 0.013); d = smin(d, ell(x, y, z, 0.027, -0.05, 0.006, 0.011, 0.028, 0.0105), 0.013); d = smin(d, ell(x, y, z, 0, 0.012, -0.001, 0.0262, 0.05, 0.0195), 0.022);
    for (let i = 0; i < F.length; i++) { const f = F[i], q = cap(x, y, z, f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7]); d = i % 3 === 0 && i < 12 ? smin(d, q, 0.0085) : i === 12 ? smin(d, q, 0.012) : smin(d, q, 0.0026); if (i < 12 && i % 3) d = smin(d, sph(x, y, z, f[0], f[1], f[2], f[6] * 1.05), 0.003); }
    for (let f = 0; f < 4; f++) d -= 0.0009 * Math.exp(-(((x - xs[f] * (0.6 + 0.4 * mixS(0, -0.09, y))) / 0.0022) ** 2)) * mixS(0.0, -0.03, y) * mixS(-0.095, -0.08, y) * mixS(-0.004, -0.01, z); // 手背肌腱
    return d; };
  const col = (X, y, z) => { const x = -X * S; let r = 1, g = 1, b = 1; for (const f of F) { const k = Math.exp(-((x - f[0]) ** 2 + (y - f[1]) ** 2 + (z - f[2]) ** 2) / 9e-5); r *= 1 - k * 0.03; g *= 1 - k * 0.13; b *= 1 - k * 0.13; } if (z > 0.004) { g *= 0.95; b *= 0.94; } const m = 1 + noise3(X * 110, y * 110, z * 110) * 0.05; return [r * m, g * m, b * m]; };
  const g = sculpt(sdf, [-0.075, -0.2, -0.05, 0.075, 0.065, 0.1], cell, { color: col, ao: 0.012 }); handCache.set(key, g); return g;
}

/* ---------------- 带褶皱的旋转体（袍服） ---------------- */
export function foldedLathe(profile, { segs = 96, folds = 10, amp = t => 0.04 * t * t, seed = 0, zScale = 0.8 } = {}) {
  const pts = new THREE.SplineCurve(profile.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(Math.max(26, profile.length * 4)), g = new THREE.LatheGeometry(pts, segs), p = g.attributes.position; let y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < p.count; i++) { y0 = Math.min(y0, p.getY(i)); y1 = Math.max(y1, p.getY(i)); }
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), a = Math.atan2(x, z), t = 1 - (y - y0) / (y1 - y0 || 1);
    const w = a * folds + seed + noise3(Math.sin(a) * 1.6 + seed, t * 2.4, Math.cos(a) * 1.6) * 2.2, k = 1 + amp(t) * ((1 - Math.abs(Math.sin(w * 0.5)) ** 0.8 * 2) * 0.55 + Math.sin(a * (folds * 2 + 1) + seed * 2.1 + t * 2) * 0.2 + noise3(Math.sin(a) * 4, t * 3 + seed, Math.cos(a) * 4) * 0.5);
    p.setXYZ(i, x * k, y, z * k * zScale);
  }
  g.rotateY(Math.PI); g.computeVertexNormals();
  const n = g.attributes.normal, S = segs + 1, R = p.count / S; void R; const L = pts.length; // 缝合接缝处法线
  for (let j = 0; j < L; j++) { const a = j, b = segs * L + j; const v = V(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize(); n.setXYZ(a, v.x, v.y, v.z); n.setXYZ(b, v.x, v.y, v.z); }
  return g;
}
export function profileRadius(profile, y) {
  for (let i = 0; i < profile.length - 1; i++) { const [r0, y0] = profile[i], [r1, y1] = profile[i + 1]; if ((y >= y0 && y <= y1) || (y <= y0 && y >= y1)) return lerp(r0, r1, (y - y0) / (y1 - y0 || 1)); }
  return profile[profile.length - 1][0];
}
/* ---------------- 贴合曲面的飘带（交领、绶带、腰带垂绦） ---------------- */
export function ribbon(points, width, { outward = null, twist = 0 } = {}) {
  const n = points.length;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const t = (i < n - 1 ? points[i + 1].clone().sub(p) : p.clone().sub(points[i - 1])).normalize();
    const o = outward ? outward(p, i / (n - 1)) : V(p.x, 0, p.z).normalize();
    const side = new THREE.Vector3().crossVectors(o, t).normalize();
    if (twist) side.applyAxisAngle(t, twist * i / (n - 1));
    const w = typeof width === 'function' ? width(i / (n - 1)) : width;
    const a = p.clone().addScaledVector(side, w / 2), b = p.clone().addScaledVector(side, -w / 2);
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
    uv.push(0, i / (n - 1), 1, i / (n - 1));
    if (i < n - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* ---------------- 广袖：随手臂姿态与重力实时变形 ---------------- */
export class Sleeve {
  constructor(material, { NS = 18, NR = 30, r0 = 0.075, r1 = 0.2, sag = 0.3, len = 0.6, s0 = 0.06, s1 = 0.93, floor = 0.03 } = {}) {
    Object.assign(this, { NS, NR, r0, r1, sag, len, s0, s1, floor });
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(NS * (NR + 1) * 3), uv = new Float32Array(NS * (NR + 1) * 2), idx = [];
    for (let i = 0; i < NS; i++) for (let r = 0; r <= NR; r++) {
      uv[(i * (NR + 1) + r) * 2] = r / NR; uv[(i * (NR + 1) + r) * 2 + 1] = 1 - i / (NS - 1);
      if (i < NS - 1 && r < NR) { const a = i * (NR + 1) + r, b = a + NR + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this._v = [V(0, 0, 0), V(0, 0, 0), V(0, 0, 0), V(0, 0, 0), V(0, 0, 0)];
  }
  update(S, q, t = 0, down = DOWN, phase = 0) {
    const { NS, NR } = this;
    const pos = this.mesh.geometry.attributes.position.array;
    const [dir, sv, wv, A, off] = this._v;
    dir.set(0, -1, 0).applyQuaternion(q);
    sv.crossVectors(dir, down); if (sv.lengthSq() < 1e-4) sv.set(1, 0, 0); sv.normalize();
    wv.crossVectors(dir, sv).normalize();
    const upness = Math.max(0, -dir.dot(down));
    for (let i = 0; i < NS; i++) {
      const f = i / (NS - 1);
      const s = lerp(this.s0, this.s1, f) * (1 - upness * 0.45);
      A.copy(S).addScaledVector(dir, s * this.len);
      const r = lerp(this.r0, this.r1, Math.pow(f, 1.25));
      const sag = this.sag * Math.pow(f, 1.6) * (1 - upness * 0.6);
      for (let k = 0; k <= NR; k++) {
        const a = (k / NR) * Math.PI * 2;
        off.copy(sv).multiplyScalar(Math.cos(a) * r).addScaledVector(wv, Math.sin(a) * r);
        const low = Math.max(0, off.dot(down) / r);
        const fold = 1 + (Math.sin(a * 5 + f * 2) * 0.05 + Math.sin(a * 11 - f * 5) * 0.035 + Math.sin(f * 21 + a * 2) * 0.02) * f;
        const o = (i * (NR + 1) + k) * 3;
        pos[o] = A.x + off.x * fold + down.x * sag * low * low + Math.sin(t * 1.3 + f * 3 + phase) * 0.01 * f;
        pos[o + 1] = Math.max(this.floor, A.y + off.y * fold + down.y * sag * low * low);
        pos[o + 2] = A.z + off.z * fold + down.z * sag * low * low + Math.sin(t * 1.7 + f * 2 + phase) * 0.008 * f;
      }
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.computeVertexNormals();
  }
}
