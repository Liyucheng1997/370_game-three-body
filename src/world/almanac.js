import { mulberry32, clamp } from '../core/utils.js';

/*
 * 三颗恒星 + 一颗行星的数值积分（蛙跳法，G = m = 1，带软化与远端约束，长期不逃逸）。
 * 地表温度由辐射平衡得出：T ∝ (Σ L/d²)^¼。游戏里的天空、气温、预报全部来自这里。
 */
export const H = 0.01, LUM = [1.0, 0.72, 1.32], F0 = 0.335;
export function newState(seed) {
  const r = mulberry32(seed), s = new Float64Array(24), j = () => (r() - 0.5) * 0.24; // 每个天体 6 个量：位置、速度；0~2 恒星，3 行星
  [[0.97, -0.243, 0.466, 0.4324], [-0.97, 0.243, 0.466, 0.4324], [0, 0, -0.9324, -0.8647]].forEach((q, i) => { s[i * 6] = q[0] + j(); s[i * 6 + 1] = q[1] + j(); s[i * 6 + 2] = j() * 0.8; s[i * 6 + 3] = q[2] + j() * 0.5; s[i * 6 + 4] = q[3] + j() * 0.5; s[i * 6 + 5] = j() * 0.5; });
  const R = 2.75 + r() * 0.7, a = r() * 6.283, v = Math.sqrt(3 / R) * (0.9 + r() * 0.16); s[18] = Math.cos(a) * R; s[19] = Math.sin(a) * R; s[20] = (r() - 0.5) * 0.5; s[21] = -Math.sin(a) * v; s[22] = Math.cos(a) * v; s[23] = (r() - 0.5) * 0.2; return s;
}
const A = new Float64Array(12);
function acc(s) {
  A.fill(0);
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) { const x = s[j * 6] - s[i * 6], y = s[j * 6 + 1] - s[i * 6 + 1], z = s[j * 6 + 2] - s[i * 6 + 2], q = x * x + y * y + z * z + 0.02, k = 1 / (q * Math.sqrt(q)); A[i * 3] += x * k; A[i * 3 + 1] += y * k; A[i * 3 + 2] += z * k; A[j * 3] -= x * k; A[j * 3 + 1] -= y * k; A[j * 3 + 2] -= z * k; }
  for (let i = 0; i < 3; i++) { const x = s[18] - s[i * 6], y = s[19] - s[i * 6 + 1], z = s[20] - s[i * 6 + 2], q = x * x + y * y + z * z + 0.01, d = Math.sqrt(q), k = (-1 / q + 0.42 / (q * q)) / d; A[9] += x * k; A[10] += y * k; A[11] += z * k; }
  for (let i = 0; i < 4; i++) { const o = i * 6, d = Math.hypot(s[o], s[o + 1], s[o + 2]), L = i < 3 ? 1.7 : 4.0; if (d > L) { const k = -(d - L) * (i < 3 ? 1.6 : 0.55) / d; A[i * 3] += s[o] * k; A[i * 3 + 1] += s[o + 1] * k; A[i * 3 + 2] += s[o + 2] * k; } }
}
export function step(s, n = 1) {
  acc(s);
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < 4; i++) for (let c = 0; c < 3; c++) { s[i * 6 + 3 + c] += A[i * 3 + c] * H * 0.5; s[i * 6 + c] += s[i * 6 + 3 + c] * H; }
    acc(s); for (let i = 0; i < 4; i++) for (let c = 0; c < 3; c++) s[i * 6 + 3 + c] += A[i * 3 + c] * H * 0.5;
  }
}
export const dist = (s, i) => Math.hypot(s[i * 6] - s[18], s[i * 6 + 1] - s[19], s[i * 6 + 2] - s[20]);
export function temperature(s) { let f = 0; for (let i = 0; i < 3; i++) { const d = dist(s, i); f += LUM[i] / (d * d); } return clamp(289 * Math.pow(f / F0, 0.25) - 273, -95, 190); }

/** 挑一个可玩的初始条件：开局温和，之后冷热灾变交替且单次不至于无解 */
export function pickSeed(rate, total, base = (Math.random() * 1e6) | 0) {
  let best = base, bs = -1e9;
  for (let q = 0; q < 160; q++) {
    const s = newState(base + q), dtS = 0.05 / rate; let hot = 0, cold = 0, mode = 0, run = 0, worst = 0, early = 0, mild = 0, t = 0;
    while (t < total) { step(s, 5); t += dtS; const T = temperature(s), m = T > 58 ? 1 : T < -28 ? -1 : 0; if (m) { if (t < 85) early++; if (m !== mode) { if (m > 0) hot++; else cold++; run = 0; } run += dtS; worst = Math.max(worst, run); } else mild += dtS; mode = m; }
    const sc = Math.min(hot, 6) + Math.min(cold, 5) * 1.3 - early * 0.6 - Math.max(0, worst - 75) * 0.12 - Math.abs(mild / total - 0.58) * 16; if (sc > bs) { bs = sc; best = base + q; }
  }
  return best;
}
