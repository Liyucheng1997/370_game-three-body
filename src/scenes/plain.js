import * as THREE from 'three';
import { UI } from '../core/ui.js';
import { wait, waitUntil, tween, clamp, lerp, smoothstep, rand, fbm2, noise2, easeInOut, easeOut, disposeTree, mulberry32 } from '../core/utils.js';
import { Sky, atmosphere, dirFromAzEl } from '../world/sky.js';
import { Terrain } from '../world/terrain.js';
import { Lake } from '../world/water.js';
import { Particles } from '../world/particles.js';
import { scatterGround, deadTreeGeometry, Footprints } from '../world/scatter.js';
import { pbrMat } from '../core/pbr.js';
import { Interact } from '../core/interact.js';
import { Trisolaran } from '../models/humanoid.js';
import { buildPyramid, buildGranary, buildHut, buildPendulum, Props } from '../models/structures.js';

export const OBS = { x: 21, z: -27 }, WELL = { x: 13, z: 7 }, FIRE = { x: -1.5, z: -1 };
export const LAKE = { x: 46, z: 30, r: 24, y: -1.15 };
export const GRANARY = { x: -36, z: -6 };
const PYRAMID = { x: 0, z: -290 };
export const SPAWN = new THREE.Vector3(8, 0, 118);

const PATHS = [[SPAWN.x, SPAWN.z, 0, 14], [0, 14, GRANARY.x + 9, GRANARY.z + 4], [0, 14, LAKE.x - 20, LAKE.z - 6], [0, 6, 0, -200]];
const segDist = (x, z, [ax, az, bx, bz]) => { const dx = bx - ax, dz = bz - az, t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1); return Math.hypot(x - ax - dx * t, z - az - dz * t); };
export function heightAt(x, z) {
  const r = Math.hypot(x, z);
  let h = fbm2(x * 0.004, z * 0.004, 4) * 16 + fbm2(x * 0.02, z * 0.02, 3) * 1.8;
  const m = smoothstep(480, 1150, r);
  if (m > 0) { const rg = 1 - Math.abs(fbm2(x * 0.0017 + 5, z * 0.0017, 5)) * 1.9; h += m * (Math.max(0, rg) ** 1.5 * 185 + fbm2(x * 0.009, z * 0.009, 4) * 34 + Math.abs(fbm2(x * 0.0024 + 5, z * 0.0024, 4)) * 120 + 20); }
  // 沙丘：迎风坡缓、背风坡陡
  const dn = smoothstep(130, 300, r) * (1 - m * 0.8);
  if (dn > 0) { const u = (x * 0.82 + z * 0.57) * 0.021 + fbm2(x * 0.006, z * 0.006, 3) * 2.4, f = u - Math.floor(u); h += dn * (f < 0.76 ? smoothstep(0, 0.76, f) : 1 - smoothstep(0.76, 1, f)) * 7 * (0.4 + 0.6 * smoothstep(-0.3, 0.5, noise2(x * 0.008, z * 0.008))); }
  h *= smoothstep(60, 170, r);
  h *= smoothstep(70, 140, Math.hypot(x - PYRAMID.x, z - PYRAMID.z)) * 0.9 + 0.1 * smoothstep(60, 70, r);
  h += (noise2(x * 0.11, z * 0.11) * 0.16 + noise2(x * 0.45, z * 0.45) * 0.045) * (1 - m);   // 村落地面的微起伏
  if (r < 90) { const k = Math.min(Math.hypot(x - GRANARY.x, z - GRANARY.z) / 15, Math.hypot(x - OBS.x, z - OBS.z) / 8); if (k < 1) h *= smoothstep(0.55, 1, k); }
  const dl = Math.hypot(x - LAKE.x, z - LAKE.z) + noise2(x * 0.12, z * 0.12) * 1.6;
  h -= 3.2 * (1 - smoothstep(LAKE.r * 0.55, LAKE.r + 6, dl));
  return h;
}
let _pd = 0;
function splatAt(x, z) {
  const dl = Math.hypot(x - LAKE.x, z - LAKE.z) + noise2(x * 0.2, z * 0.2) * 1.5, r = Math.hypot(x, z);
  const wet = 1 - smoothstep(LAKE.r - 2, LAKE.r + 4, dl), mud = smoothstep(LAKE.r + 15, LAKE.r + 4, dl);
  _pd = 1e9; if (r < 260) for (const p of PATHS) _pd = Math.min(_pd, segDist(x, z, p));
  const path = 1 - smoothstep(1.1, 3.2, _pd + noise2(x * 0.3, z * 0.3) * 0.9), yard = (1 - smoothstep(10, 34, r)) * 0.55;
  return [Math.max(mud, smoothstep(75, 30, r) * 0.2), path * 0.25, wet, Math.max(path, yard)];
}

const ROBES = [['#6b5a46', '#2e2318'], ['#5a4636', '#2a1a10'], ['#4a4a52', '#22222a'], ['#7a6040', '#3a2a18'], ['#544034', '#6a2018'],
  ['#3e4a4a', '#1a2424'], ['#6a4a3a', '#2a1a12'], ['#58503e', '#2a2418'], ['#5e3a2a', '#2a120a'], ['#46403a', '#7a5a2a']];

export class PlainScene {
  constructor(game) {
    this.game = game;
    this.scene = new THREE.Scene();
    this.time = 0;          // 世界时间
    this.timeScale = 1;
    this.temp = -25;
    this.targetTemp = -25;
    this.mode = 'chaosNight';
    this.modeT = 0;
    this.dayU = 0;
    this.heatSun = null;
    this.flags = {};
    this.selfDry = 0;       // 0 正常 → 1 完全脱水
    this.selfDryTarget = 0;
    this.playerHeat = 0;
    this.carry = [];
    this.stats = { revived: 0 };
    this.atm = {}; this._c1 = new THREE.Color(); this._c2 = new THREE.Color();
  }

  async init() {
    const S = this.scene;
    this.sky = new Sky();
    S.add(this.sky.mesh);
    this.terrain = new Terrain({ size: 2600, segs: 480, height: heightAt, splat: splatAt, dense: 0.1 });
    S.add(this.terrain.mesh);

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.mapSize.set(4096, 4096); const sc = this.sun.shadow.camera; sc.left = -60; sc.right = 60; sc.top = 60; sc.bottom = -60; sc.near = 1; sc.far = 560;
    this.sun.shadow.bias = -0.00025; this.sun.shadow.normalBias = 0.035; this.sun.shadow.radius = 2.2;
    S.add(this.sun, this.sun.target);

    // 湖
    this.lake = new Lake(LAKE.r, LAKE.y, heightAt);
    this.lake.mesh.position.set(LAKE.x, LAKE.y, LAKE.z);
    this.lake.bake(); S.add(this.lake.mesh);

    // 干仓
    this.granary = buildGranary();
    this.granary.position.set(GRANARY.x, heightAt(GRANARY.x, GRANARY.z), GRANARY.z);
    this.granary.rotation.y = Math.atan2(-GRANARY.x, -GRANARY.z);
    S.add(this.granary);
    this.granary.updateMatrixWorld(true);
    this.slots = this.granary.userData.slots.map(s => this.granary.localToWorld(s.clone()));
    this.slotUsed = this.slots.map(() => false);

    // 金字塔（纣王的宫殿）
    this.pyramid = buildPyramid({ base: 150, height: 84, levels: 9, top: 26, temple: true });
    this.pyramid.position.set(PYRAMID.x, heightAt(PYRAMID.x, PYRAMID.z) - 1, PYRAMID.z);
    S.add(this.pyramid);

    // 巨摆
    this.pendulums = [[-185, -205, 0.5, 74], [190, -230, -0.45, 80], [-30, -520, 0.05, 110]].map(([x, z, ry, h], i) => {
      const p = buildPendulum(h, h * 0.48, h * 0.085);
      p.position.set(x, heightAt(x, z) - 0.5, z); p.rotation.y = ry;
      p.userData.phase = i * 2.1; p.userData.period = 9 + i * 2.5;
      S.add(p);
      return p;
    });

    // 土屋
    const rng = mulberry32(7);
    this.huts = [];
    const hutAngles = [0.2, 0.75, 1.25, 1.75, 2.4, 3.6, 4.1, 4.6, 5.1, 5.7];
    hutAngles.forEach(a => {
      const r = 44 + rng() * 14;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 8 || Math.hypot(x - GRANARY.x, z - GRANARY.z) < 16) return;
      const h = buildHut(2.6 + rng() * 0.9, 1 + this.huts.length);
      h.position.set(x, heightAt(x, z), z);
      h.rotation.y = Math.atan2(-x, -z);
      S.add(h); this.huts.push(h);
    });

    await this.game.tick?.(0.2);
    // 碎石、枯草、岩石、枯树
    const clear = (x, z) => { const l = this._granaryLocal(x, z); if (Math.abs(l.x) < 11 && Math.abs(l.z) < 8) return 0; if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 1) return 0; if (Math.abs(x - PYRAMID.x) < 80 && Math.abs(z - PYRAMID.z) < 80) return 0; for (const h of this.huts) if (Math.hypot(x - h.position.x, z - h.position.z) < 4.6) return 0; if (Math.hypot(x - OBS.x, z - OBS.z) < 5.2 || Math.hypot(x - WELL.x, z - WELL.z) < 2 || Math.hypot(x - FIRE.x, z - FIRE.z) < 3) return 0; return 1 - splatAt(x, z)[3] * 0.96; };
    this.scatter = scatterGround(S, heightAt, { seed: 5, mask: clear });
    const tm = pbrMat('wood', { scale: 0.7, color: '#b9aa98', macro: 0.3 });
    for (let i = 0, n = 0; i < 80 && n < 16; i++) { const a = rng() * 6.283, d = 34 + rng() * 130, x = Math.sin(a) * d, z = Math.cos(a) * d; if (clear(x, z) < 0.6) continue; const t = new THREE.Mesh(deadTreeGeometry(1 + n), tm); const sc = 0.8 + rng() * 0.9; t.position.set(x, heightAt(x, z), z); t.scale.setScalar(sc); t.rotation.y = rng() * 6.283; t.castShadow = t.receiveShadow = true; S.add(t); this.scatter.colliders.push({ x, z, r: 0.35 * sc }); n++; }

    this._props(rng);
    // 村民
    this.villagers = [];
    const vr = mulberry32(42);
    for (let i = 0; i < (this.headcount || 24); i++) {
      const [robe, trim] = ROBES[i % ROBES.length];
      const v = new Trisolaran({ robe, trim, skin: ['#b98660', '#a67650', '#c4946e', '#946642'][i % 4], scale: 0.93 + vr() * 0.12, hat: 'knot', beard: [false, true, false, 'mustache', false, 'full'][i % 6], seed: i, scarfHead: i % 4 === 1, inner: ['#3b332b', '#4a4034', '#2e2a28'][i % 3], hair: i % 7 === 3 ? '#4a4440' : '#120d0a' }); await this.game.tick?.(0.3 + 0.6 * i / 24);
      let x, z;
      do { const a = vr() * Math.PI * 2, r = 8 + vr() * 26; x = Math.sin(a) * r; z = Math.cos(a) * r; }
      while (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 3 || Math.hypot(x - GRANARY.x, z - GRANARY.z) < 13);
      v.root.position.set(x, heightAt(x, z), z);
      v.root.rotation.y = vr() * Math.PI * 2;
      v.mode = 'idle'; v.waitT = vr() * 4; v.target = null;
      S.add(v.root);
      this.villagers.push(v);
    }
    // 周文王
    if (!this.noKing) this.king = new Trisolaran({ robe: '#2e2620', trim: '#7a1a12', skin: '#b98a64', hair: '#4a443e', hat: 'crown', beard: 'long', long: true, scale: 1.04, seed: 9, name: '周文王', face: { jaw: 0.8, nose: 1.12, cheek: 1.05, brow: 1.1, lips: 0.95, chin: 1, age: 0.85, browThick: 0.8 } });
    if (this.king) { this.king.isKing = true;
    this.king.root.position.set(SPAWN.x - 3, heightAt(SPAWN.x - 3, SPAWN.z - 4), SPAWN.z - 4);
    this.king.root.rotation.y = Math.PI * 0.85;
    this.king.mode = 'idle'; this.king.waitT = 0;
    S.add(this.king.root);
    this.villagers.push(this.king); }

    // 粒子
    this.pfx = new Particles(4000);
    this.pfxAdd = new Particles(2500, { additive: true });
    S.add(this.pfx.points, this.pfxAdd.points);

    // 玩家
    const fp = this.game.fp;
    this.prints = new Footprints(S, heightAt); fp.colliders = [...this.scatter.colliders, ...this.solid];
    fp.groundFn = (x, z) => this.ground(x, z);
    fp.surfaceFn = (x, z) => { if (this._inGranary(x, z) || Math.hypot(x - OBS.x, z - OBS.z) < 4.4) return 'stone'; const d = heightAt(x, z) - LAKE.y; if (d < 0.03 && Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 4) return this.temp < -30 ? 'snow' : 'water'; if (this.temp < -30) return 'snow'; return splatAt(x, z)[3] > 0.4 ? 'clay' : 'sand'; };
    fp.onStep = (p, yaw, foot, srf, run) => { if (srf !== 'stone' && srf !== 'water') this.prints.add(p.x, p.z, yaw + Math.PI, foot); if (srf === 'water') this.lake.ripple(p.x, p.z, this.lake.u.uTime.value, 0.5); if (run && srf !== 'water' && srf !== 'stone') for (let i = 0; i < 5; i++) this.pfx.emit(p.x + rand(-0.2, 0.2), p.y + 0.05, p.z + rand(-0.2, 0.2), rand(-0.4, 0.4), rand(0.2, 0.7), rand(-0.4, 0.4), { life: 1.3, size: 0.28, grow: 2.2, color: this._dustC(), alpha: 0.2, drag: 1.5 }); };
    fp.boundFn = p => {
      const r = Math.hypot(p.x, p.z);
      if (r > 600) { p.x *= 600 / r; p.z *= 600 / r; }
      // 湖里走不进去太深
      const dl = Math.hypot(p.x - LAKE.x, p.z - LAKE.z);
      if (dl < LAKE.r - 3) { const k = (LAKE.r - 3) / dl; p.x = LAKE.x + (p.x - LAKE.x) * k; p.z = LAKE.z + (p.z - LAKE.z) * k; }
      this._collideGranary(p);
    };
    fp.setPose(SPAWN, 0.12, 0.02);
    fp.eyeOffset = 0; fp.roll = 0;
    this._applySky(0);
  }

  ground(x, z) { const d = Math.hypot(x - OBS.x, z - OBS.z); if (d < 4.4) return this.obsY + (d < 2.62 ? 1.26 : d < 3.5 ? 0.84 : 0.42); return heightAt(x, z); }
  _snowC() { const a = this.atm, k = 0.2 * (a.lightInt || 0); return [a.amb.r * 1.2 + a.lightColor.r * k + 0.05, a.amb.g * 1.2 + a.lightColor.g * k + 0.06, a.amb.b * 1.2 + a.lightColor.b * k + 0.08]; }
  _dustC() { const a = this.atm, k = 0.16 * (a.lightInt || 0), c = a.lightColor, m = a.amb; return [0.62 * (m.r * 0.8 + c.r * k), 0.46 * (m.g * 0.8 + c.g * k), 0.32 * (m.b * 0.8 + c.b * k)]; }
  /* ---------------- 村落陈设 ---------------- */
  _props(rng) {
    const S = this.scene; this.solid = []; this.fires = []; this.act = new Interact(this.game);
    const put = (o, x, z, ry = 0, r = 0) => { o.position.set(x, heightAt(x, z), z); o.rotation.y = ry; S.add(o); if (r) this.solid.push({ x, z, r }); return o; };
    this.obs = put(Props.observatory(), OBS.x, OBS.z, 0.4); this.obsY = this.obs.position.y; this.solid.push({ x: OBS.x, z: OBS.z, r: 0.98 }); put(Props.well(), WELL.x, WELL.z, 0.7, 1.15);
    this.firepit = put(Props.firepit(), FIRE.x, FIRE.z, 0, 0.75); this.fires.push(this.firepit); for (const [x, z] of [[-24, 5], [-29.5, 8.5], [16, -20], [7, 24]]) { const t = put(Props.torch(), x, z); this.fires.push(t); this.solid.push({ x, z, r: 0.12 }); }
    put(Props.cart(), -17, 13, 2.2, 1.0); put(Props.rack(), -9, 17, 0.5); put(Props.rack(), -12.5, 18.5, 0.9); put(Props.woodpile(5), -22, -14, 0.4, 0.95); put(Props.woodpile(3), 8, -16, 1.9, 0.8); put(Props.fence(7), 4, -34, 0.3); put(Props.fence(6), -12, -34, -0.2);
    this.huts.forEach((h, i) => { this.solid.push({ x: h.position.x, z: h.position.z, r: h.userData.r }); const a = h.rotation.y, R = h.userData.r + 0.55; for (const [k, da] of [[i % 3, 0.75], [(i + 1) % 3, 0.98], [1, -0.8]]) if (rng() < 0.85) put(Props.jar(k, 0.8 + rng() * 0.5), h.position.x + Math.sin(a + da) * R, h.position.z + Math.cos(a + da) * R, rng() * 6); if (i % 2) put(Props.basket(0.9 + rng() * 0.3), h.position.x + Math.sin(a - 1.05) * R, h.position.z + Math.cos(a - 1.05) * R); if (i % 3 === 0) put(Props.woodpile(3), h.position.x + Math.sin(a + 1.6) * (R + 0.4), h.position.z + Math.cos(a + 1.6) * (R + 0.4), a, 0.7); });
    for (let i = 0; i < 5; i++) put(Props.jar(i % 3, 1.05), -24.5 - i * 0.62, -13.2 + i * 0.5 + (i % 2) * 0.4, i, 0.25);
  }
  /* 灯火、观天台、巨摆等随时间变化的物件 */
  _ambient(dt, t) {
    const cam = this.game.engine.camera, night = 1 - smoothstep(0.1, 0.55, this.atm.day ?? 1), on = Math.max(night, 0.0); let near = 0;
    this.fires.forEach((f, i) => { const k = i === 0 ? (this.fireK ?? 0.75) : on; f.userData.update(t + i * 7, cam, k); near = Math.max(near, k * smoothstep(16, 1.5, f.position.distanceTo(cam.position))); if (k > 0.2 && Math.random() < 0.16 && f.position.distanceTo(cam.position) < 60) this.pfxAdd.emit(f.position.x + rand(-0.15, 0.15), f.position.y + (i ? 2.7 : 0.6), f.position.z + rand(-0.15, 0.15), rand(-0.3, 0.3), rand(0.8, 2.1), rand(-0.3, 0.3), { life: 1.7, size: 0.035, color: [3, 1.1, 0.25] }); });
    if (Math.random() < 0.5 && (this.fireK ?? 1) > 0.2) { const p = this.firepit.position, c = this._dustC(); this.pfx.emit(p.x, p.y + 1.1, p.z, rand(-0.1, 0.4), rand(0.7, 1.2), rand(-0.1, 0.2), { life: 6, size: 0.5, grow: 4, color: [c[0] * 0.7, c[1] * 0.8, c[2]], alpha: 0.12 }); }
    this.game.audio.setFire(near); this.granary.userData.update(t, cam); this.obs.userData.update(t, this.sky.suns[0].intensity > 0 ? this.sky.suns[0].dir : null);
  }
  /* 站在观天台上，用准星对准一颗天体并保持，即记录一次观测 */
  _sighting(dt, targets, done) {
    const g = this.game, cam = g.engine.camera, on = Math.hypot(cam.position.x - OBS.x, cam.position.z - OBS.z) < 3.2, d = cam.getWorldDirection(this._sd || (this._sd = new THREE.Vector3())); let hit = null;
    if (on) for (const t of targets) if (t.dir.y > -0.02 && Math.acos(clamp(d.dot(t.dir), -1, 1)) < 0.05 + (t.size || 0)) hit = t;
    this._sk = hit && hit === this._sh ? this._sk + dt / 1.6 : 0; this._sh = hit; document.getElementById('crosshair').classList.toggle('focus', !!hit); if (hit) UI.interact('保持对准 · ' + hit.name, Math.min(1, this._sk)); if (this._sk >= 1) { this._sk = -0.6; g.audio.blip(990, 0.1); g.audio.blip(1320, 0.07); done(hit); } return on && hit;
  }

  /* ---------------- 干仓碰撞 / 判断 ---------------- */
  _granaryLocal(x, z) { return this.granary.worldToLocal(new THREE.Vector3(x, this.granary.position.y + 1, z)); }
  _inGranary(x, z) { const l = this._granaryLocal(x, z); return Math.abs(l.x) < 8.4 && Math.abs(l.z) < 5.4; }
  _collideGranary(p) {
    const l = this._granaryLocal(p.x, p.z);
    const OX = 9.7, OZ = 6.7, IX = 8.4, IZ = 5.4;
    if (Math.abs(l.x) >= OX || Math.abs(l.z) >= OZ) return;
    if (Math.abs(l.x) < IX && Math.abs(l.z) < IZ) return;
    if (Math.abs(l.x) < 2.6 && l.z > 0) return; // 大门
    const c = [
      [OX - Math.abs(l.x), () => (l.x = Math.sign(l.x) * OX)],
      [OZ - Math.abs(l.z), () => (l.z = Math.sign(l.z) * OZ)],
    ];
    if (Math.abs(l.z) < IZ) c.push([Math.abs(l.x) - IX, () => (l.x = Math.sign(l.x) * (IX - 0.01))]);
    if (Math.abs(l.x) < IX) c.push([Math.abs(l.z) - IZ, () => (l.z = Math.sign(l.z) * (IZ - 0.01))]);
    c.sort((a, b) => a[0] - b[0]);
    c[0][1]();
    const w = this.granary.localToWorld(l);
    p.x = w.x; p.z = w.z;
  }

  /* ---------------- 天空 / 纪元 ---------------- */
  setMode(m) { this.mode = m; this.modeT = 0; if (m === 'stable' || m === 'dawnStable') this.dayU = 0; }

  _skyState(dtw) {
    const s0 = this.sky.suns[0];
    const fly = this.sky.fly;
    fly.forEach(f => (f.intensity = 0));
    this.sky.suns[1].intensity = 0; this.sky.suns[2].intensity = 0;
    const T = this.modeT;
    let heat = 0, cold = 0, sunLabel = '';
    switch (this.mode) {
      case 'chaosNight': {
        s0.intensity = 0;
        dirFromAzEl(1.2 + T * 0.004, 0.12 + Math.sin(T * 0.05) * 0.03, fly[0].dir); fly[0].intensity = 1;
        dirFromAzEl(4.3 - T * 0.006, 0.42, fly[1].dir); fly[1].intensity = 0.55;
        this.targetTemp = -28; cold = 0.6; sunLabel = '无太阳 · 飞星 ×2';
        break;
      }
      case 'stable': case 'dawnStable': {
        const dayLen = 80, nightLen = 22;
        this.dayU += dtw / dayLen;
        let u = this.dayU % ((dayLen + nightLen) / dayLen);
        if (u <= 1) {
          const az = Math.PI / 2 + Math.PI * u;
          const el = Math.sin(Math.PI * u) * 1.0 - 0.06;
          dirFromAzEl(az, el, s0.dir);
          s0.size = 0.035; s0.intensity = 1; s0.color.setRGB(1, 0.93, 0.82);
          this.targetTemp = 12 + 16 * Math.max(0, Math.sin(Math.PI * u));
          sunLabel = '太阳：东升西落，运行正常';
        } else {
          s0.intensity = 0; this.targetTemp = 2; sunLabel = '夜晚 · 太阳将按时升起';
        }
        break;
      }
      case 'chaosHeat': {
        // 太阳停滞、抖动、膨胀为巨日
        const h = this.heatSun;
        const grow = smoothstep(0, this.prep?.sky ? 38 : 28, T);
        const set = smoothstep(46, 56, T);
        const az = h.az + Math.sin(T * 0.37) * 0.05 + T * 0.006;
        const el = lerp(h.el, -0.35, set) + Math.sin(T * 0.53) * 0.02;
        dirFromAzEl(az, el, s0.dir);
        s0.size = lerp(0.035, 0.24, grow);
        s0.intensity = lerp(1, 2.3, grow) * (1 - set * 0.6);
        s0.color.setRGB(1, lerp(0.93, 0.78, grow), lerp(0.82, 0.55, grow));
        this.targetTemp = lerp(30, 150, grow) * (1 - set) + set * -10;
        heat = grow * (1 - set * 0.8);
        sunLabel = set > 0.1 ? '巨日正在落下' : grow > 0.4 ? '巨日悬空 · 大地在燃烧' : '太阳停滞不动，正在变大……';
        if (T > 58) this.setMode('chaosCold');
        break;
      }
      case 'chaosCold': {
        s0.intensity = 0;
        dirFromAzEl(0.6 + T * 0.012, 0.35 + Math.sin(T * 0.07) * 0.1, fly[0].dir); fly[0].intensity = 1.1;
        dirFromAzEl(3.1 - T * 0.01, 0.6, fly[1].dir); fly[1].intensity = 0.8;
        dirFromAzEl(5.0 + T * 0.02, 0.18, fly[2].dir); fly[2].intensity = 0.5 * smoothstep(8, 14, T);
        this.targetTemp = -80; cold = 1;
        sunLabel = '长夜 · 三颗飞星';
        if (T > 46) this.setMode('dawnStable');
        break;
      }
    }
    this.modeT += dtw;
    this.heatK = heat; this.coldK = cold;
    this._sunLabel = sunLabel;
  }

  _applySky() {
    const s0 = this.sky.suns[0], eng = this.game.engine, heat = this.heatK || 0, coldT = smoothstep(-5, -60, this.temp);
    const a = atmosphere(this.sky, { heat, cold: coldT, dust: (this.storm || 0) * 0.5, cloud: lerp(0.46, 0.12, heat) + (this.storm || 0) * 0.2 }, this.atm);
    this.scene.fog = null;
    const cam = eng.camera.position, A = eng.air;
    if (s0.intensity > 0.01 && s0.dir.y > -0.03) { this.sun.color.copy(a.lightColor); this.sun.intensity = a.lightInt * (1 - (this.storm || 0) * 0.8); this._lightDir = s0.dir; }
    else { this.sun.color.setRGB(0.55, 0.68, 1); this.sun.intensity = 0.16; this._lightDir = this._moon || (this._moon = new THREE.Vector3(0.35, 0.8, 0.3).normalize()); }
    // 阴影相机按纹素对齐，走动时阴影边缘不会闪烁
    const L = this._lightDir, tx = 120 / 4096, F = this._F || (this._F = new THREE.Vector3()), R = this._R || (this._R = new THREE.Vector3()), U = this._U || (this._U = new THREE.Vector3());
    const fwd = eng.camera.getWorldDirection(this._fw || (this._fw = new THREE.Vector3())); F.copy(cam).addScaledVector(fwd.setY(0), 26);
    R.set(0, 1, 0).cross(L).normalize(); U.crossVectors(L, R); const r = F.dot(R), u = F.dot(U); F.addScaledVector(R, Math.round(r / tx) * tx - r).addScaledVector(U, Math.round(u / tx) * tx - u);
    this.sun.target.position.copy(F); this.sun.position.copy(F).addScaledVector(L, 260);
    eng.renderer.toneMappingExposure = lerp(3.4, 0.92, smoothstep(0, 0.6, a.day)) * a.stop;
    A.density = lerp(0.00042, 0.0008, heat) + coldT * 0.0007 + (this.storm || 0) * 0.012; A.height = 160; A.ground = heightAt(cam.x, cam.z); A.dust = Math.max(this.storm || 0, 0.05 + heat * 0.12 - coldT * 0.05);
    A.dustCol.setRGB(0.60, 0.42, 0.25).multiply(this._c1.copy(a.amb).multiplyScalar(0.9).add(this._c2.copy(a.lightColor).multiplyScalar(a.lightInt * 0.22))); A.sun = s0.intensity > 0.01 ? s0.dir : null; A.sunCol.copy(a.lightColor); A.shaft = lerp(0.35, 0.7, heat);
    this.lake.update(this.time, this.sky, s0.dir, a);
    const su = this.scatter.u; su.scorch.value = Math.max(su.scorch.value * (this.mode === 'stable' || this.mode === 'dawnStable' ? 0.9995 : 1), smoothstep(60, 110, this.temp)); su.frost.value = smoothstep(-15, -50, this.temp); su.wind.value = 1 + (this.storm || 0) * 2.5 + heat;
  }

  /* ---------------- 村民行为 ---------------- */
  _pickTarget(v) {
    if (Math.random() < 0.28) { const a = Math.random() * 6.28; return new THREE.Vector3(FIRE.x + Math.sin(a) * 2.7, 0, FIRE.z + Math.cos(a) * 2.7); }
    for (let k = 0; k < 10; k++) {
      const a = Math.random() * Math.PI * 2, r = 6 + Math.random() * 32;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 2) continue;
      if (Math.hypot(x - GRANARY.x, z - GRANARY.z) < 12) continue;
      return new THREE.Vector3(x, 0, z);
    }
    return new THREE.Vector3(rand(-10, 10), 0, rand(-10, 10));
  }
  _walkTo(v, target, dt, speed = 1.15, stopDist = 0.4) {
    const p = v.root.position;
    const dx = target.x - p.x, dz = target.z - p.z, d = Math.hypot(dx, dz);
    if (d < stopDist) { v.animate(dt, false); return true; }
    const yaw = Math.atan2(dx, dz);
    let dy = yaw - v.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    v.root.rotation.y += dy * Math.min(1, dt * 5);
    const st = Math.min(d, speed * dt);
    p.x += dx / d * st; p.z += dz / d * st; for (const c of this.solid) { const ox = p.x - c.x, oz = p.z - c.z, R = c.r + 0.35, q = Math.hypot(ox, oz); if (q < R && q > 0.01) { p.x = c.x + ox / q * R + oz / q * st * 0.8; p.z = c.z + oz / q * R - ox / q * st * 0.8; } } v._stuck = (v._stuck || 0) + dt; if (v._stuck > 30) { v._stuck = 0; if (v.mode === 'walk' && !v.isKing) return true; }
    p.y = Math.max(heightAt(p.x, p.z), v.mode === 'toShore' ? LAKE.y - 0.9 : -99);
    v.animate(dt, true, speed);
    return false;
  }
  _face(v, target, dt) {
    const p = v.root.position;
    const yaw = Math.atan2(target.x - p.x, target.z - p.z);
    let dy = yaw - v.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    v.root.rotation.y += dy * Math.min(1, dt * 3);
  }

  _updateVillagers(dt, dtw) {
    const player = this.game.fp.pos;
    const hot = this.temp, chaos = this.mode === 'chaosHeat' || this.mode === 'chaosCold';
    const camP = this.game.engine.camera.position;
    for (const v of this.villagers) {
      const p = v.root.position;
      const cd = Math.hypot(p.x - camP.x, p.z - camP.z); v.near = cd < 34; v.setLod(cd < 7); v.look = cd < 9 && v.mode !== 'dead' ? camP : null;
      switch (v.mode) {
        case 'idle':
        case 'walk': {
          if (v.isKing && v.follow) {
            const d = Math.hypot(player.x - p.x, player.z - p.z);
            if (d > 5.5) { v.mode = 'walk'; this._walkTo(v, player, dt, d > 12 ? 3 : 1.5, 4.2); }
            else { v.animate(dt, false); this._face(v, player, dt); }
            break;
          }
          if (v.isKing && v.goal) { if (this._walkTo(v, v.goal, dt, 1.5)) { v.goal = null; } break; }
          if (chaos) { // 乱纪元里惊慌地跑向干仓方向
            v.target = v.panic || (v.panic = new THREE.Vector3(GRANARY.x + rand(-12, 12), 0, GRANARY.z + rand(8, 18)).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0));
            v.setAct(hot > 70 ? 'fear' : null); this._walkTo(v, v.target, dt, 3.1, 1.5);
          } else if (v.mode === 'idle') {
            v.animate(dt, false);
            v.waitT -= dt; if (!v.isKing && !v._chose) { v._chose = true; const f = Math.hypot(p.x - FIRE.x, p.z - FIRE.z); v.setAct(f < 5 ? 'sit' : [null, 'work', 'folded', 'kneel', 'gaze', null][(Math.random() * 6) | 0]); if (v.act !== null || v._wantAct) v.waitT += rand(3, 9); }
            if (v.waitT <= 0 && !v.isKing) { v._chose = false; v.setAct(null); v._stuck = 0; v.target = this._pickTarget(v); v.mode = 'walk'; }
          } else if (this._walkTo(v, v.target, dt)) { v.mode = 'idle'; v.waitT = rand(2, 7); }
          // 高温烧伤 / 低温冻伤
          if (hot > 62) {
            v.burn = Math.min(1, v.burn + dtw * 0.012 * (hot - 58) / 20);
            v.setBurn(v.burn);
            if (Math.random() < 0.3) this.pfx.emit(p.x + rand(-0.3, 0.3), p.y + 1 + rand(0, 0.8), p.z + rand(-0.3, 0.3), rand(-0.2, 0.2), rand(0.8, 1.6), rand(-0.2, 0.2), { life: 2.5, size: 0.6, grow: 2, color: [0.08, 0.06, 0.05], alpha: 0.6 });
            if (Math.random() < 0.25) this.pfxAdd.emit(p.x + rand(-0.3, 0.3), p.y + rand(0.3, 1.6), p.z + rand(-0.3, 0.3), rand(-0.3, 0.3), rand(0.5, 2), rand(-0.3, 0.3), { life: 1.2, size: 0.08, color: [1, 0.4, 0.1] });
            if (v.burn >= 1) { v.mode = 'dead'; v.deathT = 0; v.cause = 'burn'; this.game.audio.crackle(0.8); }
          } else if (hot < -38) {
            v.freeze = Math.min(1, v.freeze + dtw * 0.02 * (-hot - 30) / 30);
            v.setFreeze(v.freeze);
            if (v.freeze >= 1) { v.mode = 'dead'; v.deathT = 0; v.cause = 'freeze'; }
          }
          break;
        }
        case 'dehydrating': {
          v.dryT += dtw / 5.5;
          v.setDry(Math.min(1, v.dryT));
          if (v.dryT < 0.55 && Math.random() < 0.6) {
            this.pfx.emit(p.x + rand(-0.4, 0.4), p.y + rand(0.2, 1.6), p.z + rand(-0.4, 0.4), rand(-0.2, 0.2), rand(0.6, 1.4), rand(-0.2, 0.2), { life: 2.2, size: 0.5, grow: 2.5, color: [0.92, 0.92, 0.95], alpha: 0.35 });
          }
          if (v.dryT >= 1) { v.mode = 'scroll'; }
          break;
        }
        case 'scroll': case 'carried': {
          if (v.mode === 'carried') {
            const i = this.carry.indexOf(v);
            const fp = this.game.fp;
            const fwd = fp.forward(new THREE.Vector3()), right = new THREE.Vector3(-fwd.z, 0, fwd.x);
            const tgt = new THREE.Vector3().copy(fp.pos).addScaledVector(right, 0.75).addScaledVector(fwd, -0.4);
            tgt.y = fp.pos.y + 0.75 + i * 0.24 + Math.sin(this.time * 2 + i) * 0.03;
            p.lerp(tgt, Math.min(1, dt * 8)); v.sheet.visible = false;
            v.root.rotation.y = lerp(v.root.rotation.y, fp.yaw, Math.min(1, dt * 6));
          }
          // 地面上的卷轴在巨日下被烤焦
          if (hot > 92 && !this._inGranary(p.x, p.z)) {
            v.setCharred(Math.min(1, v.charred + dtw * (this.prep?.door ? 0.0075 : 0.011) * (hot - 88) / 25));
            if (Math.random() < 0.1) this.pfx.emit(p.x + rand(-0.4, 0.4), p.y + 0.2, p.z + rand(-0.4, 0.4), 0, rand(0.5, 1), 0, { life: 2, size: 0.4, grow: 2, color: [0.1, 0.08, 0.06], alpha: 0.5 });
            if (v.charred >= 1 && !v.lost) { v.lost = true; if (v.mode === 'carried') this.carry.splice(this.carry.indexOf(v), 1); v.mode = 'lost'; }
          }
          break;
        }
        case 'flying': {
          v.flyT += dt / v.flyDur;
          const k = Math.min(1, v.flyT);
          p.lerpVectors(v.flyFrom, v.flyTo, easeInOut(k));
          p.y += Math.sin(k * Math.PI) * v.flyArc;
          v.root.rotation.y += dt * (v.flySpin || 0);
          if (k >= 1) {
            v.root.rotation.y = v.flyYaw ?? v.root.rotation.y;
            if (v.flyNext === 'stored') { v.mode = 'stored'; }
            else if (v.flyNext === 'soak') { v.mode = 'soaking'; v.soakT = 0; this._splash(p); }
          }
          break;
        }
        case 'soaking': {
          v.soakT += dt;
          p.y = LAKE.y - 0.02 + Math.sin(this.time * 2 + v.phase) * 0.03;
          if (v.soakT > 1.2) { v.mode = 'rehydrating'; v.dryT = 1; }
          break;
        }
        case 'rehydrating': {
          v.dryT -= dt / 4.2;
          v.setDry(Math.max(0, v.dryT));
          p.y = lerp(LAKE.y - 0.02, LAKE.y - 0.9, smoothstep(0.55, 0.0, v.dryT));
          if (Math.random() < 0.3) this.pfx.emit(p.x + rand(-0.5, 0.5), LAKE.y + 0.05, p.z + rand(-0.5, 0.5), rand(-0.5, 0.5), rand(0.5, 1.5), rand(-0.5, 0.5), { life: 0.8, size: 0.12, color: [0.7, 0.8, 0.9], alpha: 0.6, gravity: 4 });
          if (v.dryT <= 0) {
            v.mode = 'toShore';
            const d = new THREE.Vector3(p.x - LAKE.x, 0, p.z - LAKE.z).normalize();
            v.target = new THREE.Vector3(LAKE.x + d.x * (LAKE.r + 4), 0, LAKE.z + d.z * (LAKE.r + 4));
            this.stats.revived++;
          }
          break;
        }
        case 'toShore': {
          if (this._walkTo(v, v.target, dt, 1.2)) { v.mode = 'idle'; v.waitT = rand(1, 5); v.panic = null; }
          break;
        }
        case 'dead': {
          v.deathT += dt;
          if (v.cause === 'burn') {
            const k = smoothstep(1.5, 5, v.deathT);
            v.pivot.scale.y = lerp(0.55, 0.06, k);
            v.pivot.scale.x = v.pivot.scale.z = lerp(1, 1.6, k);
            for (const key of ['robe', 'skin']) v.mats[key].emissive.multiplyScalar(0.97);
          }
          v.animate(0, false);
          break;
        }
        case 'stored': case 'lost': default: break;
      }
    }
  }

  _splash(p) {
    this.game.audio.splash();
    this.lake.ripple(p.x, p.z, this.lake.u.uTime.value);
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * Math.PI * 2, s = rand(1, 4);
      this.pfx.emit(p.x, LAKE.y + 0.1, p.z, Math.cos(a) * s * 0.4, rand(2, 6), Math.sin(a) * s * 0.4, { life: 1.4, size: 0.14, color: [0.75, 0.85, 0.95], alpha: 0.8, gravity: 9 });
    }
  }

  /* ---------------- 玩家指令 ---------------- */
  orderDehydrate() {
    if (this.flags.dehydrateOrdered) return;
    this.flags.dehydrateOrdered = true;
    const pl = this.game.fp.pos;
    const alive = this.villagers.filter(v => v.mode === 'idle' || v.mode === 'walk');
    alive.forEach(v => {
      const d = v.root.position.distanceTo(pl);
      const delay = v.isKing ? 9 : 0.4 + d * 0.06 + Math.random() * 1.2;
      wait(delay).then(() => {
        if (v.mode !== 'idle' && v.mode !== 'walk') return;
        v.mode = 'dehydrating'; v.dryT = 0; v.follow = false;
        this.game.audio.crackle(1.2); this.game.audio.hiss(2.5);
      });
    });
  }
  orderSoak() {
    if (this.flags.soakOrdered) return;
    this.flags.soakOrdered = true;
    const targets = this.villagers.filter(v => (v.mode === 'stored' || v.mode === 'scroll' || v.mode === 'carried') && !v.lost);
    this.carry.length = 0;
    targets.forEach((v, i) => {
      wait(i * 0.35 + Math.random() * 0.2).then(() => {
        if (v.slot !== undefined) { this.slotUsed[v.slot] = false; v.slot = undefined; }
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * LAKE.r * 0.62;
        v.sheet.visible = true; v.flyFrom = v.root.position.clone();
        v.flyTo = new THREE.Vector3(LAKE.x + Math.cos(a) * r, LAKE.y, LAKE.z + Math.sin(a) * r);
        v.flyDur = 1.6 + v.flyFrom.distanceTo(v.flyTo) * 0.02; v.flyArc = 10 + Math.random() * 5; v.flySpin = rand(-4, 4); v.flyT = 0;
        v.flyNext = 'soak'; v.flyYaw = Math.random() * Math.PI * 2;
        v.mode = 'flying';
        this.game.audio.whoosh(0.8);
      });
    });
    return targets.length;
  }
  tryPickup() {
    const pl = this.game.fp.pos;
    let best = null, bd = 3.2;
    for (const v of this.villagers) {
      if (v.mode !== 'scroll') continue;
      const d = Math.hypot(v.root.position.x - pl.x, v.root.position.z - pl.z);
      if (d < bd) { bd = d; best = v; }
    }
    if (best && this.carry.length < 8) {
      best.mode = 'carried'; this.carry.push(best);
      this.game.audio.blip(660);
      return true;
    }
    return false;
  }
  _depositIfInGranary() {
    const pl = this.game.fp.pos;
    if (!this.carry.length || !this._inGranary(pl.x, pl.z)) return;
    while (this.carry.length) {
      const v = this.carry.shift();
      const si = this.slotUsed.findIndex(u => !u);
      if (si < 0) { v.mode = 'scroll'; continue; }
      this.slotUsed[si] = true; v.slot = si;
      v.sheet.visible = true; v.root.position.copy(this.game.engine.camera.position).addScaledVector(this.game.fp.forward(), 0.6); v.root.position.y -= 0.35; v.flyFrom = v.root.position.clone(); v.flyTo = this.slots[si].clone();
      v.flyDur = 0.9; v.flyArc = 0.6; v.flyT = 0; v.flySpin = 0; v.flyNext = 'stored'; v.flyYaw = this.granary.rotation.y;
      v.mode = 'flying';
    }
    this.game.audio.blip(990, 0.1);
  }
  setSelfDry(on) {
    if (on === (this.selfDryTarget === 1)) return;
    this.selfDryTarget = on ? 1 : 0;
    const a = this.game.audio;
    a.muffle(on);
    if (on) { a.crackle(1.5); a.hiss(2); }
    // 携带的卷轴掉在地上
    if (on && this.carry.length) {
      this.carry.forEach(v => { v.sheet.visible = true; v.mode = 'scroll'; v.root.position.y = heightAt(v.root.position.x, v.root.position.z); });
      this.carry.length = 0;
    }
  }

  onKey(code) {
    if (code === 'Space') { if (UI._say) UI.skip(); else this.game.fp.jump(); }
    if (code === 'KeyF' && this.flags.canDehydrate && !this.flags.dehydrateOrdered) { this.game.fp.hands?.play('command'); this.game.audio.shout(); this.orderDehydrate(); UI.prompt(null); }
    if (code === 'KeyE' && this.selfDryTarget === 0 && this.tryPickup()) { this.game.fp.hands?.play('reach'); this.game.audio.cloth(0.8); }
    if (code === 'KeyX' && this.flags.canSelfDry) this.setSelfDry(this.selfDryTarget === 0);
    if (code === 'KeyR' && this.flags.canSoak && !this.flags.soakOrdered) { this.game.fp.hands?.play('command'); this.game.audio.shout(); this.orderSoak(); UI.prompt(null); }
    if (code === 'Enter' && this.flags.canNext) this.game.goto('qin');
  }

  /* ---------------- 剧情脚本 ---------------- */
  async start() {
    const g = this.game, k = this.king;
    const say = (t, o = {}) => UI.say(o.name || '周文王', t, { who: o.who || 'king', ...o });
    const talk = async (t, o) => { k.gesture = 1; await say(t, o); k.gesture = 0; };
    UI.setCiv(`三体 · 第 <b>${g.civ}</b> 号文明 · 商周时期`);
    UI.setKeys([['W A S D', '移动'], ['Shift', '奔跑'], ['空格', '跳过对白']]);
    g.audio.setWind(0.7); g.audio.setDrone(0.5, [55, 82.4, 110, 130.8]);
    g.fp.enabled = true; g.fp.look = true;
    await wait(0.5);
    await UI.card('第一章 · 乱纪元', '寒冷的大地上，一颗飞星挂在地平线附近', 3.5);
    this.flags.intro = true;
    await talk('你醒了。我是周文王，一直在研究太阳运行的规律。');
    await talk('看到天边那颗明亮的飞星了吗？飞星出现，说明太阳正在远离我们。这是乱纪元。');
    await talk('但我已经推算出来了：恒纪元马上就要到来。跟我回村庄，族人们都在等太阳。');
    UI.hideSay();
    UI.setObjective('跟随周文王前往村庄');
    UI.marker(new THREE.Vector3(0, 3, 0), '村庄');
    k.goal = new THREE.Vector3(4, 0, 16);
    await Promise.race([waitUntil(() => g.fp.pos.distanceTo(new THREE.Vector3(0, g.fp.pos.y, 0)) < 42), wait(55)]);
    UI.marker(null);

    // —— 恒纪元 ——
    this.setMode('stable');
    g.audio.chord([261.6, 329.6, 392, 523.3], 7, 0.05);
    g.audio.setDrone(0.4, [65.4, 98, 130.8, 164.8]);
    k.follow = true; k.goal = null;
    await wait(4);
    await talk('看！太阳按时升起来了。恒纪元！我的推算没有错！');
    await UI.say('族人', '恒纪元来了！大家快出来干活！', { who: 'folk' });
    await talk('你还不知道吧：在乱纪元来临时，我们能把身体里的水全部排出去，变成一张干燥的纤维卷。');
    await talk('纤维卷存放在那座干仓里，就能熬过酷热和严寒。');
    await talk('等恒纪元来了，再把它们投进湖里浸泡，族人就会重新活过来。文明就是这样一次次熬过灾难的。');
    UI.hideSay();
    this._beginPrep();
    await Promise.race([wait(75), waitUntil(() => Object.values(this.prep).every(Boolean) && this.dayU > 0.42), waitUntil(() => this.dayU > 0.8)]);
    this._tasks = null; this.act.clear(); UI.marker(null); document.getElementById('crosshair').classList.remove('focus');

    // —— 乱纪元：巨日 ——
    const s0 = this.sky.suns[0];
    const az = Math.atan2(s0.dir.x, s0.dir.z), el = Math.asin(clamp(s0.dir.y, -1, 1));
    this.heatSun = { az, el: Math.max(0.5, el) };
    this.setMode('chaosHeat');
    g.audio.alarm();
    g.audio.setDrone(0.6, [55, 58.3, 82.4, 87.3]);
    UI.setEra('乱纪元', 'chaos', '太阳失去了规律');
    await wait(3);
    await talk('不……太阳怎么停住了？它……它在变大！');
    this.flags.canDehydrate = true;
    await talk('我推算错了！快！快下令脱水！');
    UI.hideSay();
    UI.setObjective('在烈日烤焦族人之前下令全体脱水');
    UI.prompt('按 <kbd>F</kbd> 下令：全体脱水！', true);
    UI.setKeys([['F', '下令脱水'], ['W A S D', '移动'], ['Shift', '奔跑']]);
    await waitUntil(() => this.flags.dehydrateOrdered || this.temp > 72);
    UI.prompt(null);
    if (!this.flags.dehydrateOrdered) {
      await UI.say('族人', '好热……我们要被烤焦了……', { who: 'folk' });
      UI.prompt('按 <kbd>F</kbd> 下令脱水，还来得及救下一些人！', true);
      await waitUntil(() => this.flags.dehydrateOrdered || this.temp > 110);
      UI.prompt(null);
    } else {
      UI.say('周文王', '脱水！全体脱水！把纤维卷收进干仓！', { who: 'king' });
    }
    this.flags.canSelfDry = true;
    UI.setObjective('把地上的纤维卷搬进干仓（靠近按 <kbd>E</kbd> 拾取，走进干仓自动存放）<br>温度过高时，按 <kbd>X</kbd> 让自己也脱水');
    UI.marker(new THREE.Vector3(GRANARY.x, 9, GRANARY.z), '干仓');
    UI.setKeys([['E', '拾取纤维卷'], ['X', '自身脱水 / 复原'], ['W A S D', '移动'], ['Shift', '奔跑']]);
    await wait(9);
    if (this.flags.dehydrateOrdered && k.mode === 'dehydrating') await UI.say('周文王', '我也要脱水了……记得把我放进干仓……', { who: 'king' });
    await waitUntil(() => this.mode === 'chaosCold');
    UI.hideSay();

    // —— 乱纪元：长夜严寒 ——
    UI.setEra('乱纪元', 'night', '长夜 · 严寒');
    g.audio.setDrone(0.5, [41.2, 61.7, 82.4, 92.5]);
    if (this.selfDryTarget === 0) this.basePrompt = '严寒将至。按 <kbd>X</kbd> 让自己脱水，等待恒纪元';
    await waitUntil(() => this.mode === 'dawnStable');
    this.basePrompt = null;
    UI.prompt(null);

    // —— 恒纪元：浸泡复苏 ——
    UI.setEra('恒纪元', 'stable', '太阳重新按时升起');
    g.audio.setDrone(0.4, [65.4, 98, 130.8, 164.8]);
    this.timeScale = 1;
    if (this.selfDryTarget === 1) {
      await wait(3);
      this.setSelfDry(false);
      await UI.say('', '恒纪元的阳光照在你干瘪的身体上。你被浸湿，慢慢舒展开来……', { who: 'sys' });
    }
    await wait(2);
    this.flags.canSelfDry = false;
    this.flags.canSoak = true;
    UI.setObjective('下令浸泡：把纤维卷投进湖里，让族人复苏');
    UI.prompt('按 <kbd>R</kbd> 下令：浸泡！', false);
    UI.marker(new THREE.Vector3(LAKE.x, 2, LAKE.z), '湖');
    UI.setKeys([['R', '下令浸泡'], ['W A S D', '移动']]);
    await waitUntil(() => this.flags.soakOrdered);
    UI.marker(null);
    g.audio.chord([196, 246.9, 293.7, 392], 8, 0.05);
    await wait(10);
    await waitUntil(() => !this.villagers.some(v => ['flying', 'soaking', 'rehydrating'].includes(v.mode)));
    const kingAlive = k.mode === 'idle' || k.mode === 'walk' || k.mode === 'toShore';
    const sp = kingAlive ? '周文王' : '族人';
    this._rating();
    const lost = this.villagers.filter(v => v.mode === 'dead' || v.mode === 'lost').length;
    if (kingAlive) { k.follow = true; }
    await UI.say(sp, lost ? `复苏了……可还有 ${lost} 个人再也回不来了。` : '所有人都复苏了。又一轮文明开始了。', { who: kingAlive ? 'king' : 'folk' });
    await UI.say(sp, '我还是算不准太阳。这个世界的太阳，好像根本没有规律。', { who: kingAlive ? 'king' : 'folk' });
    await UI.say(sp, '听说东方有位君主叫秦始皇，他统一了大地，召集了牛顿、冯·诺伊曼这些学者，要用他的军队来计算太阳的运行。', { who: kingAlive ? 'king' : 'folk' });
    await UI.say(sp, '去看看吧。也许他能做到我做不到的事。', { who: kingAlive ? 'king' : 'folk' });
    UI.hideSay();
    this.flags.canNext = true;
    UI.setObjective('前往下一个文明：秦始皇的人列计算机');
    UI.prompt('按 <kbd>Enter</kbd> 进入第二章', false);
    UI.setKeys([['Enter', '进入第二章'], ['W A S D', '自由漫步']]);
  }

  /* ---------------- 灾前准备（三件事都有实际收益） ---------------- */
  _beginPrep() {
    this.prep = { water: false, door: false, sky: false }; const P = this.prep, au = this.game.audio, w = this.granary.localToWorld(new THREE.Vector3(3.6, 0, 7.2)); let logs = 0;
    const show = () => { const c = b => (b ? '<s>' : '') , e = b => (b ? '</s> ✓' : ''); UI.setObjective(`趁恒纪元做好准备<br>${c(P.water)}· 到井边汲水，浸湿衣物（更耐热）${e(P.water)}<br>${c(P.door)}· 加固干仓大门（仓内额外防护）${e(P.door)}<br>${c(P.sky)}· 登上观天台，对准太阳记录方位（争取时间）${e(P.sky)}`); UI.marker(!P.water ? new THREE.Vector3(WELL.x, 3.2, WELL.z) : !P.door ? new THREE.Vector3(w.x, 3.4, w.z) : !P.sky ? new THREE.Vector3(OBS.x, 4.6, OBS.z) : null, !P.water ? '水井' : !P.door ? '干仓大门' : '观天台'); void logs; };
    const done = (k, t) => { P[k] = true; UI.toast(t, 'good'); au.chord([392, 523.3, 659.3], 1.6, 0.05); show(); };
    this.act.add({ pos: new THREE.Vector3(WELL.x, heightAt(WELL.x, WELL.z), WELL.z), r: 2.9, hold: 2.6, label: '汲水浸衣', sound: 'splash', when: () => !P.water, fn: () => done('water', '衣物浸透了井水：酷热伤害降低 45%') });
    this.act.add({ pos: w, r: 3.2, hold: 3.4, label: '加固仓门', when: () => !P.door, fn: () => done('door', '仓门已加固：遗落在仓外的纤维卷更耐烤') });
    this._tasks = dt => { const s = this.sky.suns[0]; let busy = false; if (!P.sky) busy = this._sighting(dt, [{ dir: s.dir, size: s.size, name: '太阳' }], () => done('sky', '方位已记录：巨日来临前会多出十秒')); if (!busy) this.act.update(dt); }; show();
  }
  _rating() {
    const vs = this.villagers, n = vs.length, lost = vs.filter(v => v.mode === 'dead' || v.mode === 'lost').length, k = 1 - lost / n, r = k >= 0.999 ? '甲上' : k > 0.85 ? '甲' : k > 0.6 ? '乙' : k > 0.3 ? '丙' : '丁', prev = Number(localStorage.getItem('tb.save')) || 0; if (n - lost > prev) localStorage.setItem('tb.save', String(n - lost));
    UI.toast(`本轮评定 <b>${r}</b> · 存活 ${n - lost} / ${n}` + (n - lost > prev && prev ? ' · 新纪录' : ''), k > 0.6 ? 'good' : 'bad');
  }

  /* ---------------- 每帧 ---------------- */
  update(dt, t) {
    const g = this.game, fx = g.engine.fx;
    // 自身脱水
    this.selfDry = lerp(this.selfDry, this.selfDryTarget, Math.min(1, dt * 1.2));
    const sd = this.selfDry;
    this.timeScale = this.selfDryTarget === 1 && (this.mode === 'chaosHeat' || this.mode === 'chaosCold') ? 7 : 1;
    const dtw = dt * this.timeScale;
    this.time += dtw;
    if (!this._down) g.fp.enabled = this.selfDryTarget === 0;
    g.fp.eyeOffset = -1.45 * smoothstep(0.2, 0.9, sd);
    g.fp.roll = 1.35 * smoothstep(0.3, 1, sd);
    g.fp.update(dt);

    this._skyState(dtw);
    if (!this.sim) this.temp += (this.targetTemp - this.temp) * Math.min(1, dtw * (this.mode === 'chaosHeat' ? 0.09 : 0.12));
    this._applySky(dt);
    this.sky.update(g.engine.camera, t);
    this.terrain.heat = smoothstep(55, 140, this.temp);
    this.terrain.frost = smoothstep(-15, -60, this.temp);
    this.terrain.tick(t);
    this.lake.u.uFreeze.value = smoothstep(-20, -55, this.temp);
    this.lake.u.uBoil.value = smoothstep(70, 110, this.temp);

    // 巨摆
    for (const p of this.pendulums) p.userData.swing.rotation.z = Math.sin(this.time * Math.PI * 2 / p.userData.period + p.userData.phase) * 0.42;

    this._updateVillagers(dt, dtw);
    this._depositIfInGranary();

    // 玩家受热 / 受冻
    const pl = g.fp.pos;
    const shade = this._inGranary(pl.x, pl.z);
    let dmg = 0;
    if (this.selfDryTarget === 0 && !this.god) {
      if (this.temp > 78 && !shade) dmg = (this.temp - 78) / 40 * (this.prep?.water ? 0.55 : 1);
      if (this.temp < -42 && !(this.shelter && shade)) dmg = (-this.temp - 42) / 30;
    }
    this.playerHeat = clamp(this.playerHeat + (dmg > 0 ? dmg * dt * 0.13 : -dt * 0.15), 0, 1);
    if (this.playerHeat >= 1 && this._collapse) this._collapse();
    else if (this.playerHeat >= 1 && this.selfDryTarget === 0) {
      this.flags.canSelfDry = true;
      this.setSelfDry(true);
      UI.say('', this.temp > 0 ? '酷热超出了身体的极限，你本能地脱水了。' : '严寒冻僵了你的身体，你本能地脱水了。', { who: 'sys' });
      this.playerHeat = 0.6;
    }

    // 粒子环境
    const cam = g.engine.camera.position;
    if (this.heatK > 0.3 && Math.random() < this.heatK) {
      for (let i = 0; i < 2; i++) this.pfxAdd.emit(cam.x + rand(-25, 25), heightAt(cam.x, cam.z) + rand(0, 3), cam.z + rand(-25, 25), rand(-0.5, 0.5), rand(1, 3), rand(-0.5, 0.5), { life: 3, size: 0.09, color: [1, 0.45, 0.12] });
    }
    if (this.temp < -20) {
      for (let i = 0; i < 4; i++) this.pfx.emit(cam.x + rand(-20, 20), cam.y + rand(4, 12), cam.z + rand(-20, 20), rand(1, 3), rand(-2.5, -1.2), rand(-0.5, 0.5), { life: 5, size: 0.1, color: this._snowC(), alpha: 0.85 });
    } else if (this.mode !== 'chaosHeat' && Math.random() < 0.3) {
      this.pfx.emit(cam.x + rand(-30, 30), heightAt(cam.x, cam.z) + rand(0.2, 2), cam.z + rand(-30, 30), rand(2, 5), rand(-0.1, 0.3), rand(-1, 1), { life: 4, size: 0.6, grow: 2.4, color: this._dustC(), alpha: 0.10 });
    }
    this.pfx.update(dtw > dt ? dt * 2 : dt);
    this.pfxAdd.update(dt);

    // 声音
    g.audio.setHeat(smoothstep(40, 130, this.temp));
    g.audio.setWind(0.4 + this.coldK * 0.6 + this.heatK * 0.3 + (this.storm || 0) * 0.9);

    // 画面效果
    this._ambient(dt, t); g.fp.load = Math.min(0.75, this.carry.length * 0.1); if (g.fp.hands) { g.fp.hands.setCarry(this.carry.length); g.fp.hands.dry = sd; g.fp.hands.shield = this.playerHeat * (this.temp > 0 ? 1 : 0) + (this.storm || 0); g.fp.hands.hidden = sd > 0.5; } UI.vitals(g.fp.stamina, 1 - this.playerHeat); this._vt = (this._vt || 0) - dt; if (this._vt < 0) { this._vt = lerp(1.1, 0.62, this.playerHeat); if (this.playerHeat > 0.35) g.audio.heart(this.playerHeat); if (g.fp.stamina < 0.35 && Math.random() < 0.6) g.audio.breath(1 - g.fp.stamina); }
    if (this._tasks) this._tasks(dt);
    fx.uDesat.value = lerp(fx.uDesat.value, 0.85 * sd, 0.1);
    fx.uVignette.value = 0.55 + sd * 0.5 + this.playerHeat * 0.4;
    fx.uRed.value = this.playerHeat * (this.temp > 0 ? 1 : 0);
    fx.uFrost.value = smoothstep(-25, -70, this.temp) * (1 - sd * 0.5) + (this.temp < 0 ? this.playerHeat * 0.5 : 0);
    fx.uHaze.value = smoothstep(50, 120, this.temp);
    fx.uTint.value.setRGB(1, 1, 1).lerp(new THREE.Color(1, 0.8, 0.6), sd * 0.5);
    g.engine.bloom.strength = lerp(0.3, 0.45, this.heatK || 0);
    g.engine.shake = this.heatK > 0.7 ? 0.02 * (this.heatK - 0.7) : 0;

    // HUD
    if (this.flags.intro) {
      const era = { chaosNight: ['乱纪元', 'night', '寒夜 · 飞星当空'], stable: ['恒纪元', 'stable', '昼夜交替有序'], dawnStable: ['恒纪元', 'stable', '太阳重新按时升起'], chaosHeat: ['乱纪元', 'chaos', '巨日'], chaosCold: ['乱纪元', 'night', '长夜 · 严寒'] }[this.mode];
      UI.setEra(era[0], era[1], this.timeScale > 1 ? '⏩ 你已脱水 · 时间加速流逝' : era[2]);
      UI.setSunLine(this._sunLabel);
      UI.setTemp(this.temp);
      const vs = this.villagers;
      const alive = vs.filter(v => ['idle', 'walk', 'toShore'].includes(v.mode)).length;
      const dry = vs.filter(v => ['dehydrating', 'scroll', 'carried', 'flying', 'soaking', 'rehydrating'].includes(v.mode)).length;
      const stored = vs.filter(v => v.mode === 'stored').length;
      const dead = vs.filter(v => v.mode === 'dead' || v.mode === 'lost').length;
      UI.setStat(`族人 ${vs.length} 人<br>清醒 ${alive} · 脱水 ${dry + stored}（入仓 ${stored}）· 死亡 ${dead}` + (this.carry.length ? `<br>你携带着 ${this.carry.length} 卷纤维` : ''));
    }
    // 拾取提示
    if (this.flags.dehydrateOrdered && this.selfDryTarget === 0 && !this.flags.canSoak) {
      const near = this.villagers.some(v => v.mode === 'scroll' && Math.hypot(v.root.position.x - pl.x, v.root.position.z - pl.z) < 3.2);
      const want = near ? '按 <kbd>E</kbd> 拾起纤维卷' : (this.selfDryTarget === 0 ? this.basePrompt : null) || null;
      if (want !== this._lastPrompt) { UI.prompt(want); this._lastPrompt = want; }
    }
  }

  dispose() {
    disposeTree(this.scene); this.sky.dispose();
    this.game.audio.muffle(false);
  }
}
