import * as THREE from 'three';
import { UI } from './ui.js';

/* 交互点：靠近并看向目标时出现提示，按 E 或长按 E 完成；长按有进度环、动作和音效 */
export class Interact {
  constructor(game) { this.g = game; this.list = []; this.cur = null; this.k = 0; this._v = new THREE.Vector3(); this._d = new THREE.Vector3(); this._snd = 0; this.lock = false; }
  add(o) { this.list.push(Object.assign({ r: 2.6, hold: 0, y: 1.1, when: () => true, act: 'work', sound: 'knock' }, o)); return o; }
  update(dt, enabled = true) {
    const { fp, input, audio } = this.g, cam = this.g.engine.camera; cam.getWorldDirection(this._d); let best = null, bs = -1;
    if (enabled) for (const o of this.list) {
      if (!o.when()) continue; const p = o.pos; this._v.set(p.x - cam.position.x, (p.y || 0) + o.y - cam.position.y, p.z - cam.position.z); const flat = Math.hypot(this._v.x, this._v.z); if (flat > o.r) continue;
      const s = this._v.normalize().dot(this._d) + (1 - flat / o.r) * 0.5; if (s > 0.35 && s > bs) { bs = s; best = o; }
    }
    if (best !== this.cur) { this.cur = best; this.k = 0; }
    const down = input.down('KeyE'); if (!down) this.lock = false;
    if (best) {
      const label = typeof best.label === 'function' ? best.label() : best.label;
      if (down && !this.lock) {
        if (this.k === 0 || best.hold) fp.hands?.play(best.act); this.k += best.hold ? dt / best.hold : 1; this._snd -= dt; if (best.hold && this._snd <= 0) { this._snd = 0.34; audio[best.sound]?.(0.6); }
        if (this.k >= 1) { this.k = 0; this.lock = !best.repeat; best.fn(); }
      } else this.k = Math.max(0, this.k - dt * 3);
      UI.interact(label, best.hold ? this.k : -1);
    } else UI.interact(null);
  }
  clear() { this.list = []; UI.interact(null); }
}
