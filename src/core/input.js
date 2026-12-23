import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './utils.js';

export class Input {
  constructor(dom) {
    this.dom = dom;
    this.keys = new Set();
    this.handlers = new Set();
    this.mdx = 0; this.mdy = 0;
    this.dragging = false;
    this.locked = false;
    this.active = false; // 游戏中才允许锁定

    addEventListener('keydown', e => {
      if (e.target && e.target.tagName === 'INPUT') return;
      if (['Space', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.code) || (e.ctrlKey && this.locked)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      for (const h of this.handlers) h(e.code, e);
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    dom.addEventListener('mousedown', e => {
      if (!this.active) return;
      this.dragging = true;
      if (!this.locked && dom.requestPointerLock) {
        try { const p = dom.requestPointerLock({ unadjustedMovement: true }); if (p && p.catch) p.catch(() => { try { dom.requestPointerLock(); } catch (_) { /* 忽略 */ } }); } catch (_) { /* 不支持就用拖动 */ }
      }
    });
    addEventListener('mouseup', () => (this.dragging = false));
    addEventListener('mousemove', e => {
      if (this.locked || this.dragging) { const lim = 260; this.mdx += clamp(e.movementX || 0, -lim, lim); this.mdy += clamp(e.movementY || 0, -lim, lim); }
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === dom;
      const hint = document.getElementById('lockhint');
      if (hint) hint.style.display = this.locked ? 'none' : '';
    });
  }
  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
  down(code) { return this.keys.has(code); }
  consumeMouse() { const r = { x: this.mdx, y: this.mdy }; this.mdx = 0; this.mdy = 0; return r; }
  exitLock() { if (document.pointerLockElement) document.exitPointerLock(); }
}

/*
 * 第一人称身体：
 *  - 速度带惯性：起步、急停、转向、空中各有不同的响应
 *  - 坡度影响速度，奔跑消耗体力；可跳跃、下蹲
 *  - 镜头跟随步伐起伏、横移侧倾、落地下沉，奔跑时视野张开
 */
export class FirstPerson {
  constructor(camera, input, audio = null) {
    Object.assign(this, { camera, input, audio });
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0; this.roll = 0; this.eye = 1.68; this.eyeOffset = 0;
    this.speed = 2.9; this.runSpeed = 6.4; this.crouchSpeed = 1.5; this.load = 0;
    this.enabled = false; this.look = false; this.sens = Number(localStorage.getItem('tb.sens')) || 1;
    this.stamina = 1; this.tired = false; this.grounded = true; this.crouch = 0; this.stepD = 0; this.foot = 1;
    this.groundFn = () => 0; this.boundFn = null; this.surfaceFn = () => 'sand'; this.onStep = null; this.colliders = [];
    this._bob = 0; this._bobA = 0; this._dip = 0; this._dipV = 0; this._tilt = 0; this._eyeY = null; this._lagX = 0; this._lagY = 0; this._coyote = 0; this.hands = null; this.engine = null;
  }
  setPose(pos, yaw = 0, pitch = 0) { this.pos.copy(pos); this.pos.y = this.groundFn(pos.x, pos.z); this.vel.set(0, 0, 0); this.yaw = yaw; this.pitch = pitch; this._eyeY = null; }
  lookAt(target) { const cam = this.camera.position, dx = target.x - cam.x, dy = target.y - cam.y, dz = target.z - cam.z; this.yaw = Math.atan2(-dx, -dz); this.pitch = Math.atan2(dy, Math.hypot(dx, dz)); }
  syncFromCamera() { const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ'); this.yaw = e.y; this.pitch = e.x; this.pos.set(this.camera.position.x, this.camera.position.y - this.eye, this.camera.position.z); this._eyeY = null; }
  jump() { if (!this.enabled || this._coyote <= 0 || this.stamina < 0.06) return; this.vel.y = 4.3 * (1 - this.load * 0.35); this._coyote = 0; this.grounded = false; this.stamina -= 0.06; this._dipV -= 0.6; this.audio?.step(this.surfaceFn(this.pos.x, this.pos.z), 0.7); }
  update(dt) {
    const inp = this.input, m = inp.consumeMouse(), K = c => inp.down(c), wasX = this.vel.x, wasZ = this.vel.z;
    if (this.look) { const s = 0.0019 * this.sens * (this.camera.fov / 65); this.yaw -= m.x * s; this.pitch = clamp(this.pitch - m.y * s, -1.45, 1.45); this._lagX += m.x; this._lagY += m.y; }
    let f = 0, s = 0, run = false;
    if (this.enabled) { f = (K('KeyW') || K('ArrowUp') ? 1 : 0) - (K('KeyS') || K('ArrowDown') ? 1 : 0); s = (K('KeyD') || K('ArrowRight') ? 1 : 0) - (K('KeyA') || K('ArrowLeft') ? 1 : 0); }
    const cr = this.enabled && (K('KeyC') || K('ControlLeft')); this.crouch = lerp(this.crouch, cr ? 1 : 0, 1 - Math.exp(-dt * 11));
    run = (K('ShiftLeft') || K('ShiftRight')) && f > 0 && !cr && !this.tired; if (this.stamina <= 0) this.tired = true; if (this.stamina > 0.28) this.tired = false;
    let tx = 0, tz = 0; const len = Math.hypot(f, s);
    if (len) {
      const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), dx = (-sy * f + cy * s) / len, dz = (-cy * f - sy * s) / len; let sp = cr ? this.crouchSpeed : run ? this.runSpeed : this.speed; sp *= f < 0 ? 0.72 : f === 0 ? 0.86 : 1; sp *= 1 - this.load * 0.42;
      const g0 = this.groundFn(this.pos.x, this.pos.z), slope = (this.groundFn(this.pos.x + dx * 0.6, this.pos.z + dz * 0.6) - g0) / 0.6; sp *= clamp(1 - slope * 0.75, 0.32, 1.14); tx = dx * sp; tz = dz * sp;
    }
    const k = !this.grounded ? 1.6 : len ? (run ? 6.5 : 9.5) : 12, a = 1 - Math.exp(-dt * k); this.vel.x += (tx - this.vel.x) * a; this.vel.z += (tz - this.vel.z) * a;
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    if (this.enabled) { for (const c of this.colliders) { const dx = this.pos.x - c.x, dz = this.pos.z - c.z, R = c.r + 0.34, d2 = dx * dx + dz * dz; if (d2 < R * R && d2 > 1e-6) { const d = Math.sqrt(d2), nx = dx / d, nz = dz / d; this.pos.x = c.x + nx * R; this.pos.z = c.z + nz * R; const vn = this.vel.x * nx + this.vel.z * nz; if (vn < 0) { this.vel.x -= vn * nx; this.vel.z -= vn * nz; } } } const bx = this.pos.x, bz = this.pos.z; if (this.boundFn) this.boundFn(this.pos); if (Math.abs(bx - this.pos.x) > 1e-4) this.vel.x *= 0.4; if (Math.abs(bz - this.pos.z) > 1e-4) this.vel.z *= 0.4; }
    // 竖直方向
    const gy = this.groundFn(this.pos.x, this.pos.z); this.vel.y -= 13.5 * dt; this.pos.y += this.vel.y * dt;
    if (this.pos.y <= gy || (this.grounded && this.vel.y <= 0 && this.pos.y - gy < 0.4)) { if (!this.grounded && this.vel.y < -2) { const hit = Math.min(1, -this.vel.y / 9); this._dipV -= hit * 2.6; this.audio?.step(this.surfaceFn(this.pos.x, this.pos.z), 0.7 + hit); } this.pos.y = gy; this.vel.y = 0; this.grounded = true; this._coyote = 0.12; } else { this.grounded = false; this._coyote -= dt; }
    const v = Math.hypot(this.vel.x, this.vel.z), running = run && v > this.speed * 1.05; this.v = v; this.running = running;
    this.stamina = clamp(this.stamina + (running ? -dt / 11 * (1 + this.load) : dt / (len ? 9 : 5.5)), 0, 1);
    // 步伐：按走过的距离落脚
    if (this.grounded && v > 0.35) { const stride = lerp(0.72, 1.25, smoothstep(2.5, 6, v)); this.stepD += v * dt / stride; this._bob += v * dt / stride * Math.PI; if (this.stepD >= 1) { this.stepD -= 1; this.foot *= -1; const srf = this.surfaceFn(this.pos.x, this.pos.z); this.audio?.step(srf, (cr ? 0.2 : 0.42) + v * 0.07); this.onStep?.(this.pos, this.yaw, this.foot, srf, running); this._dipV -= running ? 0.34 : 0.1; } }
    this._bobA = lerp(this._bobA, this.grounded ? smoothstep(0.2, 5.5, v) : 0, 1 - Math.exp(-dt * 8));
    // 弹簧：落地与步伐冲击
    this._dipV += (-this._dip * 190 - this._dipV * 17) * dt; this._dip = clamp(this._dip + this._dipV * dt, -0.34, 0.12);
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), lat = this.vel.x * cy - this.vel.z * sy; this._tilt = lerp(this._tilt, -lat * 0.0058, 1 - Math.exp(-dt * 7));
    const by = Math.sin(this._bob * 2) * 0.026 * this._bobA + 0.0, bx = Math.sin(this._bob) * 0.022 * this._bobA, T = performance.now() / 1000, br = Math.sin(T * (1.3 + (1 - this.stamina) * 2.6)) * (0.004 + (1 - this.stamina) * 0.011);
    this._eyeY = this._eyeY === null ? this.pos.y : lerp(this._eyeY, this.pos.y, 1 - Math.exp(-dt * (this.grounded ? 16 : 60)));
    this.camera.position.set(this.pos.x + cy * bx, this._eyeY + (this.eye - this.crouch * 0.72) + this.eyeOffset + by + this._dip + br, this.pos.z - sy * bx);
    this.camera.rotation.set(this.pitch + this._dip * 0.12 + Math.sin(this._bob * 2 + 0.6) * 0.0028 * this._bobA, this.yaw + Math.sin(this._bob) * 0.002 * this._bobA, this.roll + this._tilt + Math.sin(this._bob) * 0.0042 * this._bobA, 'YXZ');
    if (this.engine) this.engine.fovKick = lerp(this.engine.fovKick, running ? 7 * smoothstep(3, 6, v) : cr ? -3 : 0, 1 - Math.exp(-dt * 6));
    this._lagX *= Math.exp(-dt * 9); this._lagY *= Math.exp(-dt * 9); this.hands?.update(dt, this, Math.hypot(this.vel.x - wasX, this.vel.z - wasZ));
  }
  forward(out = new THREE.Vector3()) { return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); }
}
