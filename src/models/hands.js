import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/utils.js';
import { pbrMat } from '../core/pbr.js';
import { handGeometry, skinMaterial } from './anatomy.js';
import { sculpt, cap, smax, noise3, wrapStrip } from './sculpt.js';
import { scrollGeometry, sheetMaterial } from './humanoid.js';

/* 第一人称双手：随步伐摆动、随视角滞后；下令、拾取、搬运、观测各有动作 */
const POSE = { // [x, y, z, 俯仰, 偏航, 翻滚]，右手为准
  low: [0.27, -0.66, -0.34, 1.75, 0.12, 0], run: [0.21, -0.30, -0.46, 2.25, 0.3, 0.1], carry: [0.21, -0.35, -0.50, 1.78, 0.38, -0.35],
  command: [0.20, -0.10, -0.52, 2.45, 0.1, 0.1], reach: [0.12, -0.25, -0.62, 1.72, 0.12, -0.3], shield: [0.33, -0.10, -0.52, 2.55, 0.35, 0.55], work: [0.15, -0.26, -0.54, 1.8, 0.2, -0.2],
};
export class Hands {
  constructor(camera) {
    this.root = new THREE.Group(); camera.add(this.root); this.t = 0; this.act = null; this.actT = 0; this.carry = 0; this._carryK = 0; this.dry = 0; this.hidden = false;
    const skin = skinMaterial('#c08d68'), cloth = pbrMat('cloth', { scale: 9, color: '#4c5058', normal: 0.9, vertexColors: true, unique: true, side: THREE.DoubleSide, sheen: 0.12 }), trim = pbrMat('cloth', { scale: 9, color: '#8a2f22', vertexColors: true, unique: true, side: THREE.DoubleSide }); cloth.userData.shared = trim.userData.shared = skin.userData.shared = true; this.skin = skin; this._skin0 = skin.color.clone();
    const sl = (x, y, z) => { let d = cap(x, y, z, 0, 0.05, 0, 0, 0.5, 0.01, 0.05, 0.068); d -= 0.005 * Math.sin(y * 105 + noise3(x * 20, y * 9, z * 20) * 5) * (0.5 + y) + noise3(x * 22, y * 11, z * 22) * 0.0045; d = smax(d, 0.055 - y, 0.012); return smax(d, -cap(x, y, z, 0, 0, 0, 0, 0.12, 0, 0.036, 0.034), 0.005); };
    const g = sculpt(sl, [-0.1, 0.03, -0.1, 0.1, 0.56, 0.1], 0.0072, { ao: 0.025 }), cuff = wrapStrip(sl, t => [t * 6.2832, 0.083], 50, 0.04, 0.005);
    this.h = [1, -1].map(s => { const G = new THREE.Group(), w = new THREE.Group(), meshes = {}; for (const p of ['relaxed', 'fist', 'open', 'carry', 'point']) { const m = new THREE.Mesh(handGeometry(p, s, 0.0029), skin); m.rotation.y = -s * Math.PI / 2; m.visible = false; w.add(m); meshes[p] = m; } const a = new THREE.Mesh(g, cloth), c = new THREE.Mesh(cuff, trim); w.add(a, c); G.add(w); this.root.add(G); G.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.frustumCulled = false; } }); return { G, w, meshes, s, p: [...POSE.low], cur: 'relaxed' }; });
    this.bundle = new THREE.Group(); this.bundle.position.set(0, -0.4, -0.55); this.root.add(this.bundle); const sm = sheetMaterial(); sm.userData.shared = true; this.rolls = Array.from({ length: 8 }, (_, i) => { const m = new THREE.Mesh(scrollGeometry(), sm); m.scale.setScalar(0.78); const row = i < 3 ? [i - 1, 0] : i < 6 ? [i - 4, 1] : [i - 6.5, 2]; m.position.set(0, row[1] * 0.125, row[0] * 0.14); m.rotation.y = (i % 2) * Math.PI + 0.02 * i; m.visible = false; m.frustumCulled = false; this.bundle.add(m); return m; });
  }
  play(a) { this.act = a; this.actT = 0; }
  setCarry(n) { this.carry = n; }
  update(dt, fp, jolt) {
    this.t += dt; this.root.visible = !this.hidden; const D = { command: 1.5, reach: 0.55, work: 0.6 }; if (this.act && !this.hold) { this.actT += dt; if (this.actT > (D[this.act] || 0.8)) this.act = null; }
    this._carryK = lerp(this._carryK, this.carry ? 1 : 0, 1 - Math.exp(-dt * 9)); const b = fp._bob, A = fp._bobA, lx = clamp(-fp._lagX * 0.00028, -0.05, 0.05), ly = clamp(fp._lagY * 0.00028, -0.05, 0.05); void jolt;
    for (const h of this.h) {
      const s = h.s; let P = POSE.low, pose = 'relaxed'; if (fp.running) { P = POSE.run; pose = 'fist'; } if (this.carry) { P = POSE.carry; pose = 'carry'; } if (this.act === 'command' && s > 0) { P = POSE.command; pose = 'open'; } if (this.act === 'reach' && !this.carry) { P = POSE.reach; pose = this.actT > 0.25 ? 'carry' : 'open'; } if (this.act === 'work') { P = POSE.work; pose = 'carry'; } if (this.shield > 0.3 && !this.carry && !this.act && s < 0) { P = POSE.shield; pose = 'open'; }
      const k = 1 - Math.exp(-dt * (this.act ? 13 : 8)); for (let i = 0; i < 6; i++) h.p[i] += (P[i] - h.p[i]) * k; if (pose !== h.cur || !h.meshes[pose].visible) { h.meshes[h.cur].visible = false; h.meshes[pose].visible = true; h.cur = pose; }
      const sw = Math.sin(b + (s > 0 ? 0 : Math.PI)), run = fp.running ? 1 : 0, wk = this.act === 'work' ? Math.sin(this.t * 9 + s) * 0.05 : 0, br = Math.sin(this.t * 1.5 + s) * 0.004;
      h.G.position.set(s * h.p[0] + lx + sw * 0.012 * A * (1 - this._carryK), h.p[1] + ly + br + Math.abs(sw) * -0.012 * A + sw * run * 0.085 + fp._dip * 0.35 + wk, h.p[2] - sw * run * 0.12); h.G.rotation.set(h.p[3] + sw * run * 0.35, s * h.p[4] - lx * 2, s * h.p[5], 'YXZ');
    }
    this.bundle.position.set(lx, -0.62 + 0.21 * this._carryK + ly - Math.abs(Math.sin(b)) * 0.014 * A + fp._dip * 0.3, -0.56); this.bundle.rotation.set(0.12, Math.PI / 2 + Math.sin(b) * 0.012 * A, 0); this.rolls.forEach((r, i) => { r.visible = i < this.carry; });
    this.skin.color.copy(this._skin0).lerp(DRY, this.dry * 0.8); this.skin.normalMap = null; void smoothstep;
  }
}
const DRY = new THREE.Color('#6b4a30');
