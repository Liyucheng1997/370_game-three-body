import * as THREE from 'three';
import { noise3 } from '../world/scatter.js';

/*
 * 数字雕刻：用有向距离场（SDF）捏形体，再用窄带 Surface Nets 提取网格，
 * 顶点投影回曲面并取解析法线。比拼接球体/圆柱自然得多：衣褶、眼睑、鼻翼都是连成一体的。
 */
export const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
export const smax = (a, b, k) => -smin(-a, -b, k);
export const sph = (x, y, z, a, b, c, r) => Math.sqrt((x - a) ** 2 + (y - b) ** 2 + (z - c) ** 2) - r;
export const ell = (x, y, z, a, b, c, rx, ry, rz) => { // 椭球（近似距离）
  const X = x - a, Y = y - b, Z = z - c, k0 = Math.sqrt((X / rx) ** 2 + (Y / ry) ** 2 + (Z / rz) ** 2), k1 = Math.sqrt((X / (rx * rx)) ** 2 + (Y / (ry * ry)) ** 2 + (Z / (rz * rz)) ** 2);
  return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
};
export const cap = (x, y, z, ax, ay, az, bx, by, bz, r1, r2 = r1) => { // 圆锥胶囊
  const dx = bx - ax, dy = by - ay, dz = bz - az, px = x - ax, py = y - ay, pz = z - az;
  let t = (px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz); t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2) - (r1 + (r2 - r1) * t);
};
export const mixS = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
export { noise3 };

export function sculpt(sdf, b, cell, { color = null, ao = 0.03, project = 2 } = {}) {
  const [x0, y0, z0] = b, nx = Math.ceil((b[3] - x0) / cell) + 1, ny = Math.ceil((b[4] - y0) / cell) + 1, nz = Math.ceil((b[5] - z0) / cell) + 1;
  const val = new Float32Array(nx * ny * nz).fill(NaN), vi = new Int32Array(nx * ny * nz).fill(-1);
  const at = (i, j, k) => { const o = (k * ny + j) * nx + i; let v = val[o]; if (v !== v) v = val[o] = sdf(x0 + i * cell, y0 + j * cell, z0 + k * cell); return v; };
  const B = 4, lim = B * cell * 0.87 * 1.5 + cell, act = [];
  for (let k = 0; k < nz - 1; k += B) for (let j = 0; j < ny - 1; j += B) for (let i = 0; i < nx - 1; i += B)
    if (Math.abs(sdf(x0 + (i + B / 2) * cell, y0 + (j + B / 2) * cell, z0 + (k + B / 2) * cell)) < lim) act.push(i, j, k);
  const pos = [], cells = [], c = new Float64Array(8);
  for (let a = 0; a < act.length; a += 3) for (let k = act[a + 2]; k < Math.min(act[a + 2] + B, nz - 1); k++) for (let j = act[a + 1]; j < Math.min(act[a + 1] + B, ny - 1); j++) for (let i = act[a]; i < Math.min(act[a] + B, nx - 1); i++) {
    let m = 0; for (let q = 0; q < 8; q++) { c[q] = at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2)); if (c[q] < 0) m |= 1 << q; }
    if (m === 0 || m === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let q = 0; q < 8; q++) for (let ax = 1; ax < 8; ax <<= 1) { if (q & ax) continue; const w = q | ax; if ((c[q] < 0) === (c[w] < 0)) continue; const t = c[q] / (c[q] - c[w]); sx += (q & 1) + (ax === 1 ? t : 0); sy += (q >> 1 & 1) + (ax === 2 ? t : 0); sz += (q >> 2) + (ax === 4 ? t : 0); n++; }
    vi[(k * ny + j) * nx + i] = pos.length / 3; pos.push(x0 + (i + sx / n) * cell, y0 + (j + sy / n) * cell, z0 + (k + sz / n) * cell); cells.push(i, j, k);
  }
  const idx = [], V = (i, j, k) => vi[(k * ny + j) * nx + i];
  const quad = (a, b2, d, e, f) => { if (a < 0 || b2 < 0 || d < 0 || e < 0) return; if (!f) idx.push(a, b2, d, a, d, e); else idx.push(a, d, b2, a, e, d); };
  for (let q = 0; q < cells.length; q += 3) {
    const i = cells[q], j = cells[q + 1], k = cells[q + 2], s = at(i, j, k) < 0;
    if (j && k && s !== at(i + 1, j, k) < 0) quad(V(i, j, k), V(i, j - 1, k), V(i, j - 1, k - 1), V(i, j, k - 1), !s);
    if (i && k && s !== at(i, j + 1, k) < 0) quad(V(i, j, k), V(i, j, k - 1), V(i - 1, j, k - 1), V(i - 1, j, k), !s);
    if (i && j && s !== at(i, j, k + 1) < 0) quad(V(i, j, k), V(i - 1, j, k), V(i - 1, j - 1, k), V(i, j - 1, k), !s);
  }
  const N = pos.length / 3, P = new Float32Array(pos), nor = new Float32Array(N * 3), e = cell * 0.35, col = color || ao ? new Float32Array(N * 3) : null;
  for (let i = 0; i < N; i++) {
    let x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], gx = 0, gy = 1, gz = 0;
    for (let it = 0; it <= project; it++) {
      gx = sdf(x + e, y, z) - sdf(x - e, y, z); gy = sdf(x, y + e, z) - sdf(x, y - e, z); gz = sdf(x, y, z + e) - sdf(x, y, z - e);
      const l = Math.hypot(gx, gy, gz) || 1; const gl = l / (2 * e); gx /= l; gy /= l; gz /= l;
      if (it < project) { let d = sdf(x, y, z) / Math.max(gl, 0.5); d = Math.max(-cell * 0.6, Math.min(cell * 0.6, d)); x -= gx * d; y -= gy * d; z -= gz * d; }
    }
    P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z; nor[i * 3] = gx; nor[i * 3 + 1] = gy; nor[i * 3 + 2] = gz;
    if (col) { // 曲面自遮蔽：沿法线探一段距离，缝隙和褶皱底部变暗
      let o = 1; if (ao) { const d1 = sdf(x + gx * ao, y + gy * ao, z + gz * ao) / ao, d2 = sdf(x + gx * ao * 0.4, y + gy * ao * 0.4, z + gz * ao * 0.4) / (ao * 0.4); o = 0.4 + 0.6 * Math.max(0, Math.min(1, (d1 * 0.6 + d2 * 0.4))); }
      const k = color ? color(x, y, z, gx, gy, gz) : null; col[i * 3] = o * (k ? k[0] : 1); col[i * 3 + 1] = o * (k ? k[1] : 1); col[i * 3 + 2] = o * (k ? k[2] : 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx); g.userData.shared = true; return g;
}

/* 把一条带子（衣领、腰带、绑带）贴到曲面上：path 返回 [角度, 高度]，width 米，thick 厚度 */
export function wrapStrip(sdf, path, n, width, thick = 0.007, { cx = 0, cz = 0, closed = false, across = 5, rmax = 0.6 } = {}) {
  const hit = (a, y) => { const s = Math.sin(a), c = Math.cos(a); let r = typeof rmax === 'function' ? rmax(a) : rmax; for (let i = 0; i < 48; i++) { const d = sdf(cx + s * r, y, cz + c * r); if (d < 0.0005) break; r -= Math.max(d * 0.75, 0.0006); if (r < 0.01) break; } return [cx + s * r, y, cz + c * r, r]; };
  const pos = [], idx = [], M = across + 2;
  for (let i = 0; i <= n; i++) {
    const t = i / n, [a, y] = path(t), [a2, y2] = path(Math.min(1, t + 0.01)), [a1, y1] = path(Math.max(0, t - 0.01)); const [, , , r] = hit(a, y);
    let ta = (a2 - a1) * r, ty = y2 - y1; const l = Math.hypot(ta, ty) || 1; ta /= l; ty /= l; const w = typeof width === 'function' ? width(t) : width;
    for (let k = 0; k < M; k++) {
      const edge = k === 0 || k === M - 1, u = edge ? (k ? 1 : -1) : -1 + 2 * (k - 1) / (across - 1), q = hit(a - ty * u * w * 0.5 / r, y + ta * u * w * 0.5), e = 0.002;
      let gx = sdf(q[0] + e, q[1], q[2]) - sdf(q[0] - e, q[1], q[2]), gy = sdf(q[0], q[1] + e, q[2]) - sdf(q[0], q[1] - e, q[2]), gz = sdf(q[0], q[1], q[2] + e) - sdf(q[0], q[1], q[2] - e); const gl = Math.hypot(gx, gy, gz) || 1, h = edge ? -0.004 : thick * (1 - 0.25 * u * u);
      pos.push(q[0] + gx / gl * h, q[1] + gy / gl * h, q[2] + gz / gl * h);
    }
    if (i < n) for (let k = 0; k < M - 1; k++) { const A = i * M + k, B = A + M; idx.push(A, A + 1, B, B, A + 1, B + 1); }
  }
  void closed; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length).fill(1), 3)); g.userData.shared = true; return g;
}
