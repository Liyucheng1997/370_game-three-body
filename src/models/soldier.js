import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lerp } from '../core/utils.js';
import { pbrMat } from '../core/pbr.js';
import { Humanoid } from './humanoid.js';
import { logGeo } from './structures.js';

/* 逻辑门演示用的士兵：一手白旗、一手黑旗。黑旗=1，白旗=0 */
const _q = new THREE.Quaternion(), _t = new THREE.Quaternion(), _e = new THREE.Euler();
export class FlagSoldier {
  constructor(seed = 1) {
    this.h = new Humanoid({ style: 'armor', robe: ['#7a2c1a', '#3f5a48', '#6a3a22'][seed % 3], trim: '#3a332c', inner: '#3a342e', skin: ['#a87452', '#b5825c', '#98684a'][seed % 3], hat: 'sidebun', beard: ['mustache', false, 'goatee'][seed % 3], seed: 30 + seed, faceId: seed % 6, hands: 'fist', scale: 1.02 });
    this.root = this.h.root; this.bit = 0; this.seed = seed * 1.7; this.r = [1, 0]; this.flags = [];
    const flagMat = c => pbrMat('cloth', { scale: 4, color: c, side: THREE.DoubleSide, normal: 0.6, unique: true, sheen: 0.15 });
    [[1, '#efe9da'], [-1, '#0b0a0a']].forEach(([s, c], i) => {
      const P = new THREE.Group(), pole = new THREE.Mesh(logGeo(2.5, 0.017, 0.014, s + seed).translate(0, 0.62, 0), pbrMat('wood', { scale: 3, color: '#8a5a3c' })), bz = pbrMat('bronze', { scale: 9 });
      const tip = new THREE.Mesh(mergeGeometries([new THREE.LatheGeometry([[0.018, 0], [0.024, 0.03], [0.016, 0.05], [0.034, 0.09], [0.022, 0.16], [0.001, 0.25]].map(p => new THREE.Vector2(...p)), 14)]), bz); tip.position.y = 1.86;
      const geo = new THREE.PlaneGeometry(0.95, 0.66, 30, 16); geo.translate(s * 0.485, 0, 0); const flag = new THREE.Mesh(geo, flagMat(c)); flag.position.y = 1.5; flag.userData.base = Float32Array.from(geo.attributes.position.array);
      P.add(pole, tip, flag); P.traverse(o => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; } }); const bone = this.h.bones[s > 0 ? 6 : 9]; P.position.set(s * 0.028, -0.085, 0.02); bone.add(P); this.flags.push({ P, flag, s, i, bone });
    });
    this.h.pose = (s, set) => { const r = this.r[s > 0 ? 0 : 1]; set(lerp(-0.55, -2.55, r), s * lerp(-0.2, -0.12, r), lerp(-0.75, -0.38, r), 0, 0); };
  }
  setBit(b) { this.bit = b ? 1 : 0; }
  update(dt, t) {
    const k = 1 - Math.exp(-dt * 8); this.r[0] += ((this.bit ? 0 : 1) - this.r[0]) * k; this.r[1] += ((this.bit ? 1 : 0) - this.r[1]) * k; this.h.near = true; this.h.animate(dt, false); this.root.updateMatrixWorld(true); this.root.getWorldQuaternion(_t);
    for (const f of this.flags) {
      const r = this.r[f.i]; f.bone.getWorldQuaternion(_q).invert(); f.P.quaternion.copy(_q).multiply(_t).multiply(new THREE.Quaternion().setFromEuler(_e.set(lerp(0.3, 0.04, r), 0, -f.s * lerp(0.42, 0.05, r))));
      const g = f.flag.geometry, b = f.flag.userData.base, p = g.attributes.position.array; for (let i = 0; i < p.length; i += 3) { const u = Math.abs(b[i]) / 0.96, d = 0.35 + 0.65 * r; p[i + 2] = (Math.sin(u * 6 - t * 8.5 + this.seed) * 0.085 + Math.sin(u * 13 - t * 12 + b[i + 1] * 5) * 0.02) * u * d + Math.sin(b[i + 1] * 5 + t * 3) * 0.02 * u; p[i + 1] = b[i + 1] - u * u * 0.16 * (1 - r * 0.6) - Math.sin(u * 5 - t * 7) * 0.02 * u; p[i] = b[i] * (1 - 0.05 * u); } g.attributes.position.needsUpdate = true; g.computeVertexNormals();
    }
  }
}
