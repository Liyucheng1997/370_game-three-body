import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTex, speckle, rand, clamp, smoothstep, lerp, easeInOut, mulberry32 } from '../core/utils.js';
import { pbrMat, PBR } from '../core/pbr.js';
import { buildHead, handGeometry } from './anatomy.js';
import { sculpt, wrapStrip, smin, smax, sph, ell, cap, mixS, noise3 } from './sculpt.js';

/* ======================= 骨骼（绑定姿势：手臂外张约 24°） ======================= */
const SH = [0.178, 1.405, -0.012], EL = [0.294, 1.146, -0.018], WR = [0.392, 0.912, 0.008], HP = [0.09, 0.93, 0], KN = [0.099, 0.5, 0.012], AN = [0.104, 0.088, -0.016];
const mir = (p, s) => [p[0] * s, p[1], p[2]];
const B = { hips: 0, spine: 1, chest: 2, neck: 3, uaL: 4, faL: 5, haL: 6, uaR: 7, faR: 8, haR: 9, thL: 10, shL: 11, ftL: 12, thR: 13, shR: 14, ftR: 15 };
const JOINT = [[0, 0.95, 0], [0, 1.1, 0], [0, 1.28, 0], [0, 1.49, -0.012], SH, EL, WR, mir(SH, -1), mir(EL, -1), mir(WR, -1), HP, KN, AN, mir(HP, -1), mir(KN, -1), mir(AN, -1)];
const PARENT = [-1, 0, 1, 2, 2, 4, 5, 2, 7, 8, 0, 10, 11, 0, 13, 14];
const SEG = [[0, 0.88, 0, 0, 1.04, 0], [0, 1.04, 0, 0, 1.2, 0], [0, 1.22, 0, 0, 1.42, 0], [0, 1.48, -0.01, 0, 1.6, 0], [...SH, ...EL], [...EL, ...WR], [...WR, 0.46, 0.75, 0.02], null, null, null, [...HP, ...KN], [...KN, ...AN], [...AN, 0.106, 0.03, 0.15], null, null, null];
for (const [r, l] of [[7, 4], [8, 5], [9, 6], [13, 10], [14, 11], [15, 12]]) { const q = SEG[l]; SEG[r] = [-q[0], q[1], q[2], -q[3], q[4], q[5]]; }
const segD = (x, y, z, s) => Math.max(0.004, cap(x, y, z, s[0], s[1], s[2], s[3], s[4], s[5], 0));

/* 蒙皮权重：group 决定允许哪些骨骼参与；裙摆按左右腿平滑过渡 */
function skinIt(g, group) {
  const p = g.attributes.position, n = p.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), L = x >= 0, w = [];
    const inv = (b, pw = 5) => w.push([b, Math.pow(1 / segD(x, y, z, SEG[b]), pw)]);
    if (group === 'body') {
      const skirt = mixS(0.98, 0.74, y), s = mixS(-0.075, 0.075, x), ax = Math.abs(x), arm = ax > 0.12 && y > 0.6 && Math.min(segD(x, y, z, SEG[L ? 4 : 7]), segD(x, y, z, SEG[L ? 5 : 8])) < 0.23 && ax > lerp(0.272, 0.13, mixS(0.86, 1.3, y));
      if (arm) { inv(2, 4); inv(L ? 4 : 7); inv(L ? 5 : 8); const t = w.map(q => q[1]); const near = Math.max(...t); w.forEach(q => (q[1] = q[1] < near * 0.004 ? 0 : q[1])); }
      else if (skirt > 0) { const low = mixS(0.62, 0.2, y) * 0.62; w.push([0, 1 - skirt * 0.86]); const k = skirt * 0.86; w.push([10, k * s * (1 - low)], [13, k * (1 - s) * (1 - low)]); if (low > 0) w.push([s > 0.5 ? 11 : 14, k * low]); }
      else { inv(0); inv(1); inv(2); if (y > 1.4 && ax < 0.13) inv(3, 4); if (ax > 0.13) inv(L ? 4 : 7, 4); }
    } else if (group === 'legs') { if (y > 0.86) inv(0); inv(L ? 10 : 13); inv(L ? 11 : 14); if (y < 0.16) inv(L ? 12 : 15, 6); }
    w.sort((a, b) => b[1] - a[1]); w.length = Math.min(4, w.length); const S = w.reduce((a, q) => a + q[1], 0) || 1;
    w.forEach((q, k) => { si[i * 4 + k] = q[0]; sw[i * 4 + k] = q[1] / S; });
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); return g;
}

/* ======================= 衣着：身体曲面 + 褶皱 ======================= */
const STYLE = {
  tunic: { hem: 0.56, flare: 0.262, top: 0.018, sleeve: [0.064, 0.06, 0.062, 0.86], leg: 'wrap', folds: 1, waist: 0.145 },
  robe: { hem: 0.045, flare: 0.335, top: 0.022, sleeve: [0.074, 0.098, 0.15, 0.97], leg: null, folds: 1.25, waist: 0.155, wide: true },
  coat: { hem: 0.5, flare: 0.27, top: 0.02, sleeve: [0.062, 0.058, 0.07, 0.9], leg: 'stocking', folds: 0.6, waist: 0.138, open: true },
  suit: { hem: 0.79, flare: 0.186, top: 0.018, sleeve: [0.06, 0.054, 0.049, 0.95], leg: 'trouser', folds: 0.3, waist: 0.138, open: true },
  armor: { hem: 0.6, flare: 0.262, top: 0.02, sleeve: [0.066, 0.06, 0.055, 0.9], leg: 'wrap', folds: 1, waist: 0.155 },
};
function torso(x, y, z, k) { // 躯干（已含衣物厚度 k）
  const ax = Math.abs(x);
  let d = ell(x, y, z, 0, 1.27, -0.004, 0.152 + k, 0.185, 0.104 + k); d = smin(d, cap(ax, y, z, 0.02, 1.405, -0.014, 0.158, 1.396, -0.012, 0.05 + k, 0.05 + k), 0.07); d = smin(d, cap(ax, y, z, 0, 1.5, -0.014, 0.11, 1.432, -0.014, 0.036 + k, 0.03 + k), 0.05);
  d = smin(d, ell(ax, y, z, 0.062, 1.325, 0.05, 0.07, 0.056, 0.045 + k), 0.05); d = smin(d, ell(x, y, z, 0, 1.075, 0, 0.128 + k, 0.17, 0.094 + k), 0.07); return smin(d, ell(x, y, z, 0, 0.945, -0.004, 0.147 + k, 0.115, 0.104 + k), 0.06);
}
function garmentSDF(S, seed, sleeves = true) {
  const o = seed * 5.7, [r0, r1, r2, len] = S.sleeve, W = [EL[0] + (WR[0] - EL[0]) * len, EL[1] + (WR[1] - EL[1]) * len, EL[2] + (WR[2] - EL[2]) * len];
  return (x, y, z) => {
    const ax = Math.abs(x); let d = 1;
    if (y > 0.8) { d = torso(x, y, z, S.top); if (y > 1.02) { const n = noise3(x * 13 + y * 4 + o, y * 5.5, z * 9), m = noise3(x * 24 + o, y * 11 + ax * 16, z * 20); d -= (0.0055 * (1 - Math.sqrt(n * n + 0.012) * 2) + 0.0028 * m) * mixS(1.42, 1.3, y) * S.folds * (S.open ? 0.5 : 1); } if (!S.open) d += 0.010 * Math.exp(-(((y - 1.0) / 0.03) ** 2)); }
    if (y < 1.03) { // 裙摆：越往下褶越深
      const t = clamp((1.0 - y) / (1.0 - S.hem), 0, 1), a = Math.atan2(x, z), R = lerp(S.waist, S.flare, Math.pow(t, 0.85)), sx = Math.sin(a), cx = Math.cos(a), w = a * 7 + o + noise3(sx * 1.5 + o, y * 1.5, cx * 1.5) * 3.4, f = 1 - Math.abs(Math.sin(w * 0.5)) * 1.7, f2 = noise3(sx * 5.5 + o, y * 2.6, cx * 5.5);
      const rr = R * (1 + t * S.folds * (f * 0.062 + f2 * 0.075)) + noise3(sx * 11, y * 7 + o, cx * 11) * 0.0035, zs = lerp(0.72, 0.8, t); let q = (Math.hypot(x, z / zs) - rr) * 0.72; const hemY = S.hem + noise3(sx * 2 + o, 1, cx * 2) * 0.008;
      q = smax(q, hemY - y, 0.012); q = Math.max(q, -(Math.max((Math.hypot(x, z / zs) - rr + 0.03) * 0.75, y - hemY - 0.07))); if (S.open) { const gap = lerp(-0.004, 0.05, t); q = smax(q, -Math.max(ax - gap, -z), 0.01); }
      d = smin(d, smax(q, y - 1.03, 0.02), 0.03);
    }
    if (sleeves && ax > 0.05 && y > 0.68) { // 袖
      const u = clamp((SH[1] - y) / (SH[1] - W[1]), 0, 1); let q = cap(ax, y, z, SH[0] - 0.012, SH[1] - 0.004, SH[2], EL[0], EL[1], EL[2], r0, r1); let f = cap(ax, y, z, EL[0], EL[1], EL[2], W[0], W[1], W[2], r1, r2);
      if (S.wide) f = cap(ax, y, z / 1.5, EL[0], EL[1], EL[2] - 0.012, W[0], W[1], W[2] - 0.03, 0.075, 0.098) * 0.9;
      const along = (ax - W[0]) * 0.387 + (y - W[1]) * -0.922; f = smax(f, along, 0.012); f = smax(f, -Math.max(S.wide ? cap(ax, y, z / 1.5, W[0] - 0.05, W[1] + 0.12, W[2] - 0.03, W[0] + 0.05, W[1] - 0.12, W[2] - 0.03, 0.07) * 0.9 : cap(ax, y, z, W[0], W[1], W[2], W[0] + 0.05, W[1] - 0.12, W[2], r2 - 0.024), -along - (S.wide ? 0.13 : 0.035)), 0.006);
      q = smin(q, f, 0.03); const el = Math.exp(-(((y - EL[1]) / 0.075) ** 2)); q -= (0.0052 * Math.sin(y * 118 + noise3(ax * 18, y * 8 + o, z * 18) * 4.5 + z * 40) * (0.3 + el) * (S.wide ? 0.7 : 1) + 0.005 * noise3(ax * 15 + o, y * 9, z * 22)) * S.folds * mixS(1.42, 1.32, y);
      d = smin(d, q, 0.032);
    }
    // 领口：露出颈根
    if (y > 1.42) d = smax(d, -cap(x, y, z, 0, 1.44, 0.012, 0, 1.62, -0.012, 0.052, 0.068), 0.01);
    return d;
  };
}
const legsSDF = kind => (x, y, z) => { // 裤腿 / 绑腿 / 长袜
  const ax = Math.abs(x), th = kind === 'stocking' ? [0.082, 0.058] : kind === 'trouser' ? [0.088, 0.071] : [0.086, 0.064], s2 = kind === 'trouser' ? [0.068, 0.062] : kind === 'stocking' ? [0.052, 0.036] : [0.056, 0.043];
  let d = cap(ax, y, z, HP[0], HP[1], HP[2], KN[0], KN[1], KN[2], th[0], th[1]); let q = cap(ax, y, z, KN[0], KN[1] - (kind === 'stocking' ? 0.03 : 0), KN[2], AN[0], AN[1] - (kind === 'trouser' ? 0.035 : 0.01), AN[2], s2[0], s2[1]); if (kind !== 'trouser') q = smin(q, ell(ax, y, z, 0.101, 0.345, -0.02, 0.05, 0.1, 0.052), 0.03);
  const nf = noise3(ax * 14, y * 8, z * 14); if (kind === 'wrap') { const a = Math.atan2(ax - 0.102, z), v = (y * 26 + a / 6.2832) % 1; q -= 0.0032 * mixS(0, 0.16, v) * mixS(1, 0.7, v) - 0.001; d -= (0.006 * nf + 0.006 * Math.sin(y * 95 + nf * 5) * Math.exp(-(((y - 0.5) / 0.09) ** 2))); d = smax(d, 0.435 - y, 0.012); }
  else if (kind === 'trouser') { q -= 0.004 * nf + 0.004 * Math.sin(y * 70 + nf * 6) * mixS(0.3, 0.1, y); d -= 0.004 * nf; q -= 0.004 * Math.exp(-(((ax - 0.1) / 0.008) ** 2)) * mixS(0, 0.03, z); } else { d -= 0.004 * nf; d = smax(d, 0.47 - y, 0.01); }
  return smin(d, q, kind === 'trouser' ? 0.03 : 0.006);
};
const shoeSDF = (x, y, z) => { const ax = Math.abs(x), u = ax - 0.106; let d = cap(u, y, z, 0, 0.045, -0.032, -0.002, 0.032, 0.115, 0.044, 0.038); d = smin(d, cap(u, y, z, 0, 0.05, -0.02, 0, 0.115, -0.018, 0.046, 0.043), 0.03); d = smin(d, sph(u, y, z, 0.002, 0.032, 0.132, 0.034), 0.03); d = smax(d, 0.004 - y, 0.006); const sole = Math.max(Math.max(cap(u, 0, z, 0, 0, -0.035, 0, 0, 0.13, 0.047, 0.044), y - 0.014), 0.0 - y); d = smin(d, sole, 0.003); return smax(d, -Math.max(Math.hypot(u, z + 0.018) - 0.04, 0.095 - y), 0.004); };
const armorSDF = (x, y, z) => { // 札甲：前后身甲 + 甲裙
  const ax = Math.abs(x); let d = torso(x, y, z, 0.041); const t = clamp((1.0 - y) / 0.24, 0, 1), sk = (Math.hypot(x, z / 0.76) - lerp(0.175, 0.232, t)) * 0.75; d = smin(d, Math.max(sk, y - 1.04), 0.035); d += 0.006 * Math.exp(-(((y - 1.0) / 0.02) ** 2)); d = smax(d, 0.77 - y, 0.01); d = smax(d, y - 1.455 + ax * 0.12, 0.01); d = smax(d, -cap(ax, y, z, SH[0] + 0.045, SH[1] - 0.045, 0, 0.33, 1.32, 0, 0.082), 0.012); d = smax(d, -cap(x, y, z, 0, 1.47, 0.03, 0, 1.6, 0.02, 0.075), 0.01); return d; };
const spaulderSDF = (x, y, z) => { const ax = Math.abs(x); let d = cap(ax, y, z, SH[0] + 0.008, SH[1] + 0.004, SH[2], 0.262, 1.235, -0.016, 0.083, 0.088); d = smax(d, -cap(ax, y, z, SH[0] - 0.01, SH[1] - 0.02, SH[2], 0.3, 1.14, -0.016, 0.07, 0.077), 0.004); d = smax(d, -(ax - 0.128) , 0.01); return smax(d, (ax - 0.262) * 0.387 - (y - 1.225) * 0.922, 0.006); };

const cache = new Map(), once = (k, f) => { if (!cache.has(k)) cache.set(k, f()); return cache.get(k); };
const BODY = [-0.55, 0, -0.42, 0.55, 1.56, 0.42];
function bodyParts(style, v) {
  return once(style + v, () => {
    const S = STYLE[style], sdf = garmentSDF(S, v), core = garmentSDF(S, v, false), P = [], b = [...BODY]; b[1] = S.hem - 0.03;
    const mk = (g, mat, grp) => P.push({ g: skinIt(g, grp), mat });
    mk(sculpt(sdf, b, S.wide ? 0.0135 : 0.0118, { ao: 0.045 }), 'robe', 'body');
    if (S.wide) { const under = garmentSDF({ ...S, hem: 0.02, flare: S.flare - 0.03, top: 0.008, sleeve: [0.06, 0.05, 0.05, 1] }, v + 3); mk(sculpt((x, y, z) => Math.max(under(x, y, z), Math.max(y - 0.16, -1)), [-0.4, 0, -0.35, 0.4, 0.2, 0.35], 0.014, { ao: 0.04 }), 'inner', 'body'); mk(sculpt((x, y, z) => cap(Math.abs(x), y, z, ...EL, ...WR, 0.044, 0.038), [-0.5, 0.82, -0.12, 0.5, 1.2, 0.12], 0.013), 'inner', 'body'); }
    if (S.leg) mk(sculpt(legsSDF(S.leg), [-0.22, 0.03, -0.12, 0.22, S.hem + 0.2, 0.14], 0.0095, { ao: 0.03 }), S.leg === 'trouser' ? 'robe' : S.leg === 'stocking' ? 'white' : 'inner', 'legs');
    mk(sculpt(shoeSDF, [-0.18, -0.005, -0.1, 0.18, 0.18, 0.19], 0.0065, { ao: 0.02 }), 'dark', 'legs');
    const strip = (path, n, w, th, mat, base = core, rmax = 0.6) => mk(wrapStrip(base, path, n, w, th, { rmax }), mat, 'body');
    if (style === 'armor') strip(t => [t * 6.2832 + 0.4, 1.0], 90, 0.05, 0.0135, 'belt', armorSDF); else if (!S.open) { // 右衽交领、腰带、垂绦、下摆镶边
      const COL = a => (Math.abs(a) > 0.8 ? lerp(0.6, 0.083, mixS(0.8, 1.15, Math.abs(a))) : 0.6), nk = (a, a0, a1, drop) => 1.506 - drop * Math.pow(clamp((a0 - a) / (a0 - a1), 0, 1), 1.12); strip(t => { const a = lerp(2.9, -0.5, t); return [-a, nk(a, 0.95, -0.62, 0.2)]; }, 60, 0.04, 0.006, 'trim', core, COL); strip(t => { const a = lerp(2.9, -1.0, t); return [a, nk(a, 0.95, -1.0, 0.47)]; }, 70, 0.044, 0.0105, 'trim', core, COL);
      strip(t => [t * 6.2832 + 0.4, 1.0 + Math.sin(t * 6.28 * 3) * 0.002], 90, S.wide ? 0.075 : 0.05, 0.0135, 'belt', style === 'armor' ? armorSDF : core);
      if (style !== 'armor') { strip(t => [0.12 + Math.sin(t * 5) * 0.02, 1.0 - t * (S.wide ? 0.62 : 0.3)], 26, 0.034, 0.017, 'belt'); strip(t => [0.02 - Math.sin(t * 4) * 0.03, 1.0 - t * (S.wide ? 0.55 : 0.25)], 24, 0.03, 0.019, 'belt'); mk(sculpt((x, y, z) => smin(ell(x, y, z, 0.018, 1.0, 0.125, 0.021, 0.017, 0.016), ell(x, y, z, -0.006, 1.004, 0.127, 0.02, 0.012, 0.012), 0.006), [-0.06, 0.95, 0.07, 0.07, 1.05, 0.17], 0.006), 'belt', 'body'); }
      strip(t => [t * 6.2832, S.hem + (S.wide ? 0.05 : 0.026)], 150, S.wide ? 0.085 : 0.036, 0.004, 'trim');
      mk(sculpt((x, y, z) => { let d = torso(x, y, z, 0.012); return Math.max(smax(d, -cap(x, y, z, 0, 1.45, 0.02, 0, 1.6, 0.0, 0.05, 0.058), 0.008), 1.3 - y); }, [-0.14, 1.28, -0.12, 0.14, 1.56, 0.14], 0.0105), 'inner', 'body');
    } else {
      const vest = (x, y, z) => { let d = torso(x, y, z, 0.005); d = smax(d, 0.8 - y, 0.01); return smax(d, -cap(x, y, z, 0, 1.47, 0.0, 0, 1.65, -0.01, 0.05), 0.008); }; mk(sculpt(vest, [-0.2, 0.78, -0.17, 0.2, 1.56, 0.17], 0.011, { ao: 0.03 }), style === 'coat' ? 'inner' : 'white', 'body');
      const cut = (x, y, z) => smax(sdf(x, y, z), -Math.max(Math.abs(x) - (y > 1.0 ? mixS(1.06, 1.5, y) * (style === 'coat' ? 0.07 : 0.062) + 0.002 : mixS(1.06, 0.55, y) * 0.07), -z), 0.008); P[0] = { g: skinIt(sculpt(cut, b, 0.0112, { ao: 0.045 }), 'body'), mat: 'robe' };
      for (const s of [-1, 1]) strip(t => [s * lerp(0.95, 0.14, mixS(0, 1, t)), lerp(1.5, 1.1, Math.pow(t, 1.15))], 34, t => 0.05 * Math.sin(Math.min(1, t * 1.15 + 0.12) * Math.PI) + 0.012, 0.008, style === 'coat' ? 'trim' : 'robe');
      if (style === 'suit') { strip(t => [Math.sin(t * 8) * 0.004, lerp(1.468, 1.0, t)], 28, t => 0.03 + t * 0.026 - mixS(0.94, 1, t) * 0.05, 0.007, 'tie', vest); mk(sculpt((x, y, z) => cap(x, y, z, 0, 1.468, 0.082, 0, 1.448, 0.09, 0.017, 0.012), [-0.04, 1.42, 0.05, 0.04, 1.5, 0.12], 0.0055), 'tie', 'body'); }
      strip(t => [t * 6.2832 + 3.14, 1.5 + Math.cos(t * 6.2832) * 0.012], 40, 0.035, 0.012, 'white', (x, y, z) => cap(x, y, z, 0, 1.44, -0.006, 0, 1.6, -0.01, 0.056, 0.054));
      if (style === 'coat') mk(sculpt((x, y, z) => { let d = ell(x, y, z, 0, 1.45, 0.088, 0.03, 0.03, 0.02); for (let i = 0; i < 4; i++) d = smin(d, ell(x, y, z, Math.sin(i * 2.1) * 0.008, 1.42 - i * 0.027, 0.108 + i * 0.003, 0.03 + i * 0.004, 0.017, 0.013) + Math.sin(x * 260 + i) * 0.0022, 0.004); return d; }, [-0.07, 1.29, 0.04, 0.07, 1.5, 0.15], 0.0055, { ao: 0.02 }), 'white', 'body');
      const bt = []; for (let i = 0; i < 6; i++) { const y = 1.33 - i * 0.075; let r = 0.3; for (let k = 0; k < 40; k++) r -= Math.max(0.0005, vest(style === 'suit' ? 0.07 : 0.016, y, r) * 0.8); bt.push(new THREE.SphereGeometry(0.0075, 10, 8).scale(1, 1, 0.5).translate(style === 'suit' ? 0.07 : 0.016, y, r + 0.003)); }
      const bg = mergeGeometries(bt); bg.deleteAttribute('uv'); bg.setAttribute('color', new THREE.Float32BufferAttribute(new Array(bg.attributes.position.count * 3).fill(1), 3)); bg.userData.shared = true; if (style === 'coat') mk(bg, 'brass', 'body');
    }
    if (style === 'armor') { mk(sculpt(armorSDF, [-0.3, 0.74, -0.24, 0.3, 1.5, 0.24], 0.0105, { ao: 0.03 }), 'armor', 'body'); const sp = sculpt(spaulderSDF, [-0.4, 1.15, -0.13, 0.4, 1.52, 0.13], 0.0095, { ao: 0.03 }); const n = sp.attributes.position.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4); for (let i = 0; i < n; i++) { si[i * 4] = sp.attributes.position.getX(i) > 0 ? 4 : 7; si[i * 4 + 1] = 2; sw[i * 4] = 0.62; sw[i * 4 + 1] = 0.38; } sp.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); sp.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); P.push({ g: sp, mat: 'armor' }); mk(sculpt((x, y, z) => { const r = Math.hypot(x, z + 0.004); return Math.hypot(r - 0.067, (y - 1.478 + z * 0.25) * 0.9) - 0.022 - Math.sin(Math.atan2(x, z) * 9) * 0.003; }, [-0.12, 1.42, -0.12, 0.12, 1.55, 0.12], 0.0075, { ao: 0.02 }), 'scarf', 'body'); }
    return P;
  });
}

const HAT = { knot: 'bun', none: 'short', crown: 'bun', wig: 'wig', short: 'short', bun: 'bun', sidebun: 'sidebun' };
const BEARD = { false: 'none', true: 'goatee', long: 'long', mustache: 'mustache', full: 'full', none: 'none' };
const cloth = (color, o = {}) => pbrMat('cloth', { scale: 8, color, normal: 0.75, macro: 0.16, vertexColors: true, unique: true, sheen: 0.1, dirt: 0.35, side: THREE.DoubleSide, ...o });
const _e = new THREE.Euler(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

/* ======================= 人形 ======================= */
export class Humanoid {
  constructor(o = {}) {
    this.opts = o;
    const { robe = '#5b4634', trim = '#2b1d14', skin = '#c99a74', hair = '#15100c', scale = 1, hat = 'knot', beard = false, seed = (Math.random() * 1e6) | 0, face = null, iris = '#2a1a10' } = o;
    const style = o.style === 'robe' || !o.style ? (o.long ? 'robe' : 'tunic') : o.style, rnd = mulberry32(seed); this.style = style;
    this.root = new THREE.Group(); this.pivot = new THREE.Group(); this.root.add(this.pivot);
    this.mats = { robe: cloth(robe), inner: cloth(o.inner || trim), trim: cloth(trim, { macro: 0.1 }), belt: cloth(o.belt || trim, { macro: 0.1 }), dark: pbrMat('lamellar', { scale: 0.7, color: '#3a2a20', normal: 0.15, unique: true, vertexColors: true }), white: cloth('#d8d0c0') };
    if (style === 'suit') { this.mats.tie = cloth('#5c1a1e'); this.mats.dark.color.set('#171210'); } if (style === 'coat') { this.mats.brass = new THREE.MeshStandardMaterial({ color: '#c89a4a', metalness: 1, roughness: 0.32 }); }
    if (style === 'armor') { this.mats.armor = pbrMat('lamellar', { scale: 2.5, color: o.armor || '#ffffff', normal: 1, vertexColors: true, macro: 0.2, dirt: 0.3 }); this.mats.scarf = cloth(o.scarf || '#4a6a58'); }
    // 骨骼
    const bones = JOINT.map((j, i) => { const b = new THREE.Bone(), p = PARENT[i] < 0 ? [0, 0, 0] : JOINT[PARENT[i]]; b.position.set(j[0] - p[0], j[1] - p[1], j[2] - p[2]); b.rotation.order = 'XYZ'; return b; }); PARENT.forEach((p, i) => { if (p >= 0) bones[p].add(bones[i]); }); this.pivot.add(bones[0]); this.bones = bones; this.root.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(bones); this.parts = [];
    for (const { g, mat } of bodyParts(style, seed % (style === 'tunic' ? 2 : 1))) { const m = new THREE.SkinnedMesh(g, this.mats[mat]); m.castShadow = m.receiveShadow = true; m.bind(this.skeleton, new THREE.Matrix4()); m.frustumCulled = true; m.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 1.35); this.pivot.add(m); this.parts.push(m); }
    // 头
    const fid = o.faceId ?? seed % 6, fr = mulberry32(fid * 977 + 3), P = face || { jaw: 0.72 + fr() * 0.2, nose: 0.78 + fr() * 0.5, cheek: 0.75 + fr() * 0.5, brow: 0.7 + fr() * 0.6, lips: 0.85 + fr() * 0.3, chin: 0.8 + fr() * 0.4, age: fr() * 0.8, stubble: fr() * 0.5, browAngle: fr() * 0.5, w: 0.72 + fr() * 0.04 };
    const head = buildHead({ skin, hair, iris, style: HAT[hat] || 'bun', beard: BEARD[String(beard)] || 'none', face: P, seed: fid });
    this.headG = new THREE.Group(); this.headG.rotation.order = 'YXZ'; this.headG.position.set(0, 0.06, 0.004); bones[3].add(this.headG); head.group.position.set(0, 0.088, 0.018); this.headG.add(head.group); this.head = head;
    this.mats.skin = head.mats.skin; this.mats.skinPlain = head.mats.skin; this.mats.hair = head.mats.hair;
    if (hat === 'crown') { const gm = pbrMat('bronze', { scale: 9, normal: 0.8, metal: 0.8 }), cr = new THREE.Group(); cr.position.set(0, 0.118, -0.03); head.group.add(cr); const add = (g, x, y, z) => { const m = new THREE.Mesh(g, gm); m.position.set(x, y, z); m.castShadow = true; cr.add(m); return m; }; add(new THREE.LatheGeometry([[0.031, -0.02], [0.034, 0], [0.032, 0.03], [0.036, 0.05], [0.03, 0.056]].map(p => new THREE.Vector2(...p)), 28), 0, 0, 0); add(new THREE.BoxGeometry(0.014, 0.05, 0.074, 1, 1, 1), 0, 0.062, 0); add(new THREE.CapsuleGeometry(0.0032, 0.13, 4, 10), 0, 0.018, 0).rotation.z = Math.PI / 2; for (const s of [-1, 1]) add(new THREE.SphereGeometry(0.0065, 12, 10), s * 0.067, 0.018, 0); }
    if (o.scarfHead) { const m = new THREE.Mesh(once('headwrap', () => wrapStrip((x, y, z) => ell(x, y, z, 0, 0.036, -0.018, 0.0815, 0.09, 0.104), t => [t * 6.2832 + 3.1, 0.062 + Math.sin(t * 6.28 + 1.5) * 0.008], 60, 0.036, 0.006, { cz: -0.018 })), this.mats.trim); m.castShadow = true; head.group.add(m); }
    // 手
    this.hands = [1, -1].map((s, i) => { const m = new THREE.Mesh(handGeometry(o.hands || 'relaxed', s, 0.0044), this.mats.skin); m.castShadow = m.receiveShadow = true; m.rotation.order = 'YXZ'; m.rotation.set(0, -s * Math.PI / 2, 0); const w = new THREE.Group(); w.rotation.z = s * 0.4; w.add(m); bones[s > 0 ? 6 : 9].add(w); void i; return m; });
    // 兼容旧接口：外部通过这两个对象驱动手臂的前后摆
    this.armL = bones[4]; this.armR = bones[7];
    this.root.scale.setScalar(scale); this.phase = rnd() * 10; this.gesture = 0; this.near = true; this.walkK = 0; this.idleT = rnd() * 20; this.look = null; this._yaw = 0; this._pit = 0; this.blinkT = rnd() * 4; this.act = null; this.actK = 0; this.pose = null;
    this._base = {}; for (const k in this.mats) this._base[k] = this.mats[k].color.clone();
    this._pose(0, 0, 0);
  }
  setTint(target, k) { for (const key of ['robe', 'inner', 'skin', 'hair', 'trim', 'belt', 'white']) if (this.mats[key]) this.mats[key].color.copy(this._base[key]).lerp(target, k); }
  setLod(near) { if (near === this._lod) return; this._lod = near; this.head.setLod(near); }

  /* 步态：相位驱动髋、膝、踝、骨盆起伏与反向摆臂；k 为行走强度，run 为跑动程度 */
  _pose(dt, k, run) {
    const b = this.bones, t = this.idleT, p = this.phase, S = Math.sin, C = Math.cos, long = this.style === 'robe' ? 0.72 : 1, a = lerp(0.46, 0.78, run) * k * long, br = S(t * 1.5) * 0.5 + 0.5, sway = S(t * 0.55 + 1) * (1 - k), g = this.gesture, act = this.act, q = this.actK;
    b[0].position.y = JOINT[0][1] - 0.012 - (0.012 + 0.03 * run) * k + Math.abs(S(p)) * lerp(0.028, 0.07, run) * k - (act === 'sit' ? 0.62 : act === 'kneel' ? 0.36 : 0) * q; b[0].position.x = sway * 0.014 + C(p) * 0.016 * k; b[0].rotation.set(run * 0.14 * k, S(p) * 0.09 * k, sway * 0.02 + C(p) * 0.03 * k);
    for (const [th, sh, ft, o, s] of [[10, 11, 12, 0, 1], [13, 14, 15, Math.PI, -1]]) {
      const f = S(p + o), lift = Math.max(0, C(p + o)); let hip = -f * a, knee = (0.1 + lift * lerp(0.85, 1.5, run) + Math.max(0, f) * 0.12) * k * long + 0.035, ank = (f * 0.22 - lift * 0.3) * k; const ho = sway * s * 0.03; let sp = s * 0.02;
      if (act === 'sit') { hip = lerp(hip, -1.62 + s * 0.05, q); knee = lerp(knee, 1.9, q); ank = lerp(ank, 0.05, q); sp += s * 0.32 * q; } if (act === 'kneel') { hip = lerp(hip, s > 0 ? -1.5 : 0.12, q); knee = lerp(knee, s > 0 ? 1.55 : 1.45, q); ank = lerp(ank, s > 0 ? 0 : 0.5, q); }
      b[th].rotation.set(hip - run * 0.14 * k - ho, 0, sp); b[sh].rotation.set(knee, 0, 0); b[ft].rotation.set(-hip - knee + ank + (f < 0 ? f * 0.35 * k : 0), s * 0.12, 0);
      if (act === 'sit') b[ft].rotation.x = lerp(b[ft].rotation.x, 0.2, q);
    }
    b[1].rotation.set(0.02 + br * 0.008 + run * 0.1 * k + (act === 'work' ? 0.42 * q : 0) + (act === 'kneel' ? 0.3 * q : 0) + (act === 'sit' ? 0.12 * q : 0), -S(p) * 0.08 * k, -sway * 0.02); b[2].rotation.set(-0.01 - br * 0.018 + (act === 'work' ? 0.2 * q : 0), -S(p) * 0.1 * k, 0); b[3].rotation.set(-0.02 - (act === 'work' ? 0.25 * q : 0), S(p) * 0.09 * k, 0);
    const sw = S(p) * lerp(0.42, 0.85, run) * k, wk = S(t * 3.1), beat = S(t * 2.6) * 0.5 + S(t * 4.3 + 1) * 0.3;
    for (const [ua, fa, ha, s] of [[4, 5, 6, 1], [7, 8, 9, -1]]) {
      let x = s * sw + 0.04, z = -s * (0.29 - run * 0.06 * k) - s * br * 0.012, y = 0, e = -(0.2 + run * 0.95 * k + Math.max(0, -s * S(p)) * 0.25 * k), hx = 0;
      if (g > 0.01) { const G = s > 0 ? g : g * 0.45; x = lerp(x, -0.62 + beat * 0.12 * s, G); e = lerp(e, -1.25 - beat * 0.2, G); z = lerp(z, -s * 0.16, G); y = s * 0.35 * G; hx = -0.2 * G + beat * 0.12 * G; }
      if (act === 'work') { x = lerp(x, -1.0 + wk * 0.28, q); e = lerp(e, -0.7 - wk * 0.3, q); } if (act === 'sit') { x = lerp(x, -0.78, q); e = lerp(e, -0.72, q); z = lerp(z, -s * 0.22, q); } if (act === 'kneel') { x = lerp(x, -0.75 + wk * 0.2, q); e = lerp(e, -0.8, q); } if (act === 'gaze') { if (s > 0) { x = lerp(x, -1.55, q); e = lerp(e, -2.05, q); z = lerp(z, s * 0.42, q); } } if (act === 'fear') { x = lerp(x, -1.7 + wk * 0.06, q); e = lerp(e, -2.0, q); z = lerp(z, s * 0.1, q); } if (act === 'carry') { x = lerp(x, -0.55, q); e = lerp(e, -1.15, q); z = lerp(z, -s * 0.24, q); } if (act === 'folded') { x = lerp(x, -0.42, q); e = lerp(e, -1.35, q); y = -s * 0.75 * q; z = lerp(z, -s * 0.2, q); }
      if (this.pose) this.pose(s, (nx, nz, ne, ny = 0, nh = 0) => { x = nx; z = nz; e = ne; y = ny; hx = nh; });
      b[ua].rotation.set(x, y, z); b[fa].rotation.set(e, 0, -s * 0.06); b[ha].rotation.set(hx - 0.05, 0, 0);
    }
  }
  setAct(a) { if (this.act !== a && this.actK < 0.05) this.act = a; this._wantAct = a; }

  animate(dt, moving, speed = 1.2) {
    const run = smoothstep(1.8, 3.4, speed) * (moving ? 1 : 0); this._run = lerp(this._run || 0, run, Math.min(1, dt * 6)); this.walkK = lerp(this.walkK, moving ? 1 : 0, Math.min(1, dt * 7)); this.idleT += dt;
    if (moving) this.phase += dt * speed / lerp(0.215, 0.30, this._run) * 0.5 * (this.style === 'robe' ? 1.25 : 1);
    const want = moving && this._wantAct !== 'carry' && this._wantAct !== 'fear' ? null : this._wantAct ?? null; if (want !== this.act) { this.actK -= dt * 2.2; if (this.actK <= 0) { this.actK = 0; this.act = want; } } else if (this.act) this.actK = Math.min(1, this.actK + dt * 1.8);
    if (!this.near && !moving && this._still > 2) { this._still++; if (this._still % 6) return; } else this._still = moving ? 0 : (this._still || 0) + 1;
    this._pose(dt, this.walkK, this._run);
    // 头部注视与眨眼
    let ty = S1(this.idleT * 0.4 + this.phase * 0.1) * 0.26 * (1 - this.walkK), tp = S1(this.idleT * 0.31) * 0.05;
    if (this.look) { this.headG.getWorldPosition(_w); _v.copy(this.look).sub(_w); const yaw = Math.atan2(_v.x, _v.z) - this.root.rotation.y; const d = Math.atan2(Math.sin(yaw), Math.cos(yaw)); if (Math.abs(d) < 1.75) { ty = clamp(d, -1.05, 1.05); tp = clamp(-Math.atan2(_v.y, Math.hypot(_v.x, _v.z)), -0.7, 0.5); } }
    const k = Math.min(1, dt * 4.5); this._yaw += (ty - this._yaw) * k; this._pit += (tp - this._pit) * k; this.headG.rotation.set(this._pit * 0.8, this._yaw * 0.85, 0); for (const e of this.head.eyes) { e.rotation.y = clamp(ty * 1.05 - this._yaw * 0.85, -0.4, 0.4); e.rotation.x = clamp(tp - this._pit * 0.8, -0.25, 0.25); }
    void _e;
  }
}
const S1 = Math.sin;

let _sheetTex = null;
function sheetTexture() {
  if (_sheetTex) return _sheetTex;
  _sheetTex = canvasTex(512, 1024, (g, w, h) => {
    g.clearRect(0, 0, w, h); g.scale(4, 4); w /= 4; h /= 4;
    const path = () => {
      g.beginPath();
      g.ellipse(64, 26, 17, 21, 0, 0, Math.PI * 2);
      g.moveTo(54, 44); g.lineTo(74, 44); g.lineTo(100, 60); g.lineTo(121, 138); g.lineTo(109, 146);
      g.lineTo(95, 98); g.lineTo(106, 250); g.lineTo(22, 250); g.lineTo(33, 98); g.lineTo(19, 146); g.lineTo(7, 138); g.lineTo(28, 60);
      g.closePath();
    };
    const grd = g.createLinearGradient(0, 0, w, 0);
    grd.addColorStop(0, '#5b3a22'); grd.addColorStop(0.5, '#8a5d38'); grd.addColorStop(1, '#5b3a22');
    g.fillStyle = grd; path(); g.fill();
    g.save(); path(); g.clip();
    speckle(g, w, h, 1800, ['#3a2414', '#a8794c', '#2a1a0e'], 0.6, 2.4, 0.4);
    g.strokeStyle = 'rgba(40,22,10,.55)'; g.lineWidth = 1;
    for (let i = 0; i < 70; i++) { // 皱纹
      const y = rand(10, 250), x = rand(10, 118);
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + rand(-12, 12), y + rand(-4, 4), x + rand(-20, 20), y + rand(-3, 3)); g.stroke();
    }
    g.restore();
    g.strokeStyle = '#2a170a'; g.lineWidth = 3; path(); g.stroke();
  });
  _sheetTex.userData.shared = true; return _sheetTex;
}

/* ---------------- 脱水后的纤维卷（可卷起的皮） ---------------- */
const SHEET_L = 1.8, SHEET_W = 0.8, R0 = 0.085, K = 0.012 / (Math.PI * 2);
export function makeSheetGeometry() {
  const geo = new THREE.PlaneGeometry(SHEET_W, SHEET_L, 24, 150);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, -SHEET_L / 2); // 头在 z=-L，脚在 z=0
  geo.userData.base = Float32Array.from(geo.attributes.position.array);
  return geo;
}
export function applyRoll(geo, p) {
  const base = geo.userData.base, pos = geo.attributes.position.array;
  const sc = p * SHEET_L, zc = sc - SHEET_L;
  for (let i = 0; i < pos.length; i += 3) {
    const x = base[i], z = base[i + 2];
    const s = z + SHEET_L;
    let y = 0.004, zz = z;
    if (s < sc) {
      const a = sc - s;
      const disc = Math.max(0, R0 * R0 - 2 * K * a);
      const th = (R0 - Math.sqrt(disc)) / K;
      const r = R0 - K * th;
      y = R0 - r * Math.cos(th) + 0.004;
      zz = zc - r * Math.sin(th);
    }
    const wr = noise3(x * 9, s * 7, 3) * 0.012 + noise3(x * 24, s * 5, 8) * 0.005;
    pos[i] = x; pos[i + 1] = Math.max(0.003, y + wr * (0.35 + 0.65 * (1 - p))); pos[i + 2] = zz;
  }
  geo.attributes.position.needsUpdate = true;
  geo.computeVertexNormals();
}
let _scrollGeo = null;
export function scrollGeometry() { // 完全卷好的静态卷轴（用于干仓里的存货）
  if (_scrollGeo) return _scrollGeo;
  _scrollGeo = makeSheetGeometry(); applyRoll(_scrollGeo, 1); _scrollGeo.userData.shared = true;
  return _scrollGeo;
}
export function sheetMaterial() {
  return new THREE.MeshStandardMaterial({ map: sheetTexture(), normalMap: PBR.get('rock').normalMap, normalScale: new THREE.Vector2(0.55, 0.55), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.88 });
}

const LEATHER = new THREE.Color('#5e3d24');
const CHAR = new THREE.Color('#0d0806');
const ICE = new THREE.Color('#a9c6e0');

/* 三体人：可脱水、浸泡复苏、被烤焦或冻死 */
export class Trisolaran extends Humanoid {
  constructor(o) {
    super(o);
    this.sheetGeo = makeSheetGeometry();
    this.sheetMat = sheetMaterial();
    this.sheet = new THREE.Mesh(this.sheetGeo, this.sheetMat);
    this.sheet.castShadow = true; this.sheet.receiveShadow = true;
    this.sheet.visible = false;
    this.root.add(this.sheet);
    this.state = 'alive';  // alive | dehydrating | scroll | rehydrating | dead
    this.dry = 0;          // 0 活体 → 1 完全卷起
    this.burn = 0; this.freeze = 0;
    this.charred = 0;      // 卷轴被烤焦程度
    this.name = o.name || '';
  }

  setDry(p) {
    this.dry = p;
    const pv = this.pivot;
    if (p <= 0) {
      pv.visible = true; this.sheet.visible = false;
      pv.rotation.set(0, 0, 0); pv.scale.set(1, 1, 1); pv.position.set(0, 0, 0);
      this.setTint(LEATHER, 0);
      return;
    }
    // 阶段一：颤抖、失去水分
    const a = clamp(p / 0.3, 0, 1);
    // 阶段二：后仰倒地、被压扁
    const b = easeInOut(clamp((p - 0.3) / 0.27, 0, 1));
    // 阶段三：卷起
    const c = clamp((p - 0.62) / 0.38, 0, 1);
    this.setTint(LEATHER, Math.min(1, a * 0.7 + b * 0.3));
    this._pose(0, 0, 0);
    const thin = lerp(1, 0.8, a);
    pv.scale.set(thin, lerp(1, 0.97, b), lerp(thin, 0.1, b));
    pv.rotation.x = -Math.PI / 2 * b;
    pv.position.set(p < 0.3 ? (Math.random() - 0.5) * 0.03 * a : 0, 0.04 * b, 0);
    const showSheet = p >= 0.58;
    pv.visible = !showSheet;
    this.sheet.visible = showSheet;
    if (showSheet) applyRoll(this.sheetGeo, easeInOut(c));
  }

  setCharred(k) {
    this.charred = k;
    this.sheetMat.color.setRGB(1, 1, 1).lerp(CHAR, k);
  }
  setBurn(k) {
    this.burn = k;
    this.setTint(CHAR, k);
    const e = k * (0.6 + Math.random() * 0.4);
    for (const key of ['robe', 'skin']) { this.mats[key].emissive.setRGB(1, 0.25, 0.02).multiplyScalar(e * (1 - smoothstep(0.7, 1, k)) * 1.5); }
    this.pivot.scale.y = lerp(1, 0.55, smoothstep(0.6, 1, k));
    this.pivot.rotation.x = lerp(0, 0.25, smoothstep(0.5, 1, k));
  }
  setFreeze(k) {
    this.freeze = k;
    this.setTint(ICE, k * 0.85);
    for (const key of ['robe', 'skin']) this.mats[key].roughness = lerp(0.9, 0.25, k);
  }
}
