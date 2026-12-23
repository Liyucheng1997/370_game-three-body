import * as THREE from 'three';
import { UI } from '../core/ui.js';
import { wait, clamp, lerp, smoothstep, rand, pick } from '../core/utils.js';
import { PlainScene, heightAt, OBS, WELL, FIRE, LAKE, GRANARY } from './plain.js';
import { H, LUM, newState, step, dist, temperature, pickSeed } from '../world/almanac.js';

/*
 * 观天者：原创生存模式
 *  天上三颗太阳按真实引力运行，气温由距离算出。你能做的是观测、推演、调度：
 *  对准太阳记录方位 → 推演误差缩小 → 提前判断何时召回族人 → 靠储备熬过去。
 */
const DAY = 50, RATE = 0.042, GOAL = 20, HOT = 58, COLD = -28, V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const YIELD = [6.6, 7.0, 5.4]; // 每名劳力每天的产出
const JOB = [{ k: 'grain', n: '采集', c: '粮' }, { k: 'water', n: '汲水', c: '水' }, { k: 'wood', n: '伐薪', c: '柴' }];

export class ObserverScene extends PlainScene {
  constructor(game) { super(game); this.noKing = true; this.headcount = 18; this.shelter = true; }
  async init() {
    await super.init(); this.seed = pickSeed(RATE, GOAL * DAY); this.sim = newState(this.seed); this.acc = 0; this.day = 0; this.clock = DAY * 0.27; this.over = false; this.storm = 0; this.stormOn = 0; this.stormT = 95 + Math.random() * 50; this.called = false; this.focus = -1;
    this.res = { grain: 40, water: 40, wood: 24 }; this.err = [0.05, 0.05, 0.05]; this.skill = 0; this.obsN = 0; this.temp = this.targetTemp = temperature(this.sim); this.hist = []; this.mode = 'stable'; this.order = [0, 1, 2]; this.swap = 1;
    this.dirs = [0, 1, 2].map(i => ({ dir: new THREE.Vector3(), size: 0.03, I: 1, name: ['金阳', '赤阳', '白阳'][i], i })); const nr = Math.random; this.bias = Array.from({ length: 5 }, () => Array.from({ length: 9 }, () => nr() * 2 - 1));
    this.villagers.forEach((v, i) => { v.active = i < 12; v.root.visible = v.active; v.job = i % 3; v.weak = 0.45 + Math.random() * 1.1; v.mode = v.active ? 'idle' : 'pool'; v.waitT = rand(0, 3); });
    this.doors = [this.granary.localToWorld(V3(0, 0, 7.4)), ...this.huts.map(h => h.position.clone().add(V3(Math.sin(h.rotation.y), 0, Math.cos(h.rotation.y)).multiplyScalar(h.userData.r + 0.5)))];
    this.spots = [Array.from({ length: 9 }, (_, i) => { const a = 3.5 + i * 0.2; return V3(LAKE.x + Math.sin(a) * (LAKE.r + 5.5), 0, LAKE.z + Math.cos(a) * (LAKE.r + 5.5)); }), Array.from({ length: 5 }, (_, i) => V3(WELL.x + Math.sin(i * 1.25) * 2.1, 0, WELL.z + Math.cos(i * 1.25) * 2.1)), [[-22, -15.6], [8, -17.5], [-20.6, -13], [9.6, -15], [-23.8, -13]].map(p => V3(p[0], 0, p[1]))];
    this.game.fp.setPose(V3(5, 0, 12), 0.35, 0.03); this._interacts(); this.fireK = 0.8;
  }
  _interacts() {
    const A = this.act, R = this.res, au = this.game.audio, get = (k, n) => { R[k] += n; UI.toast(`+${n} ${JOB.find(j => j.k === k).c}`, 'good'); au.cloth(0.8); }, at = (x, z) => V3(x, heightAt(x, z), z);
    A.add({ pos: at(WELL.x, WELL.z), r: 2.9, hold: 2.2, repeat: true, label: '汲水', sound: 'splash', when: () => this.temp > -40, fn: () => get('water', 3) });
    for (const [x, z] of [[-22, -14], [8, -16]]) A.add({ pos: at(x, z), r: 2.8, hold: 2.4, repeat: true, label: '劈柴', fn: () => get('wood', 3) });
    A.add({ pos: at(this.spots[0][4].x, this.spots[0][4].z), r: 5, hold: 2.6, repeat: true, label: '采集湖畔草籽', sound: 'cloth', when: () => this.temp > -20 && this.temp < 60, fn: () => get('grain', 3) });
    A.add({ pos: at(FIRE.x, FIRE.z), r: 2.6, hold: 1, label: () => `给篝火添柴（柴 ${Math.floor(R.wood)}）`, when: () => this.fireK < 0.7 && R.wood >= 2, fn: () => { R.wood -= 2; this.fireK = 1.2; } });
  }

  /* ---------------- 天象 ---------------- */
  _skyState(dt) {
    if (!this.sim) return; if (!this.over) { this.acc += dt * RATE; const n = Math.floor(this.acc / H); if (n > 0) { step(this.sim, n); this.acc -= n * H; } this.clock += dt; }
    const s = this.sim, phi = this.clock / DAY * Math.PI * 2, cl = Math.cos(0.62), sl = Math.sin(0.62), cp = Math.cos(phi), sp = Math.sin(phi);
    for (const D of this.dirs) { const o = D.i * 6, x = s[o] - s[18], y = s[o + 1] - s[19], z = s[o + 2] - s[20], d = Math.hypot(x, y, z), X = (x * cp + y * sp) / d, Y = (-x * sp + y * cp) / d, Z = z / d * 0.6; D.dir.set(X, Y * cl + Z * sl, -Y * sl + Z * cl).normalize(); D.d = d; D.I = clamp(LUM[D.i] / (d * d) / 0.13, 0, 2.6); D.size = clamp(0.078 / d, 0.012, 0.22); }
    // 最亮且在地平线上的太阳作为主光源；切换时先淡出再淡入
    const best = [...this.dirs].sort((a, b) => b.I * smoothstep(-0.1, 0.12, b.dir.y) - a.I * smoothstep(-0.1, 0.12, a.dir.y))[0].i; if (best !== this.order[0]) { this.swap -= dt * 0.8; if (this.swap <= 0) { this.order = [best, ...[0, 1, 2].filter(i => i !== best)]; this.swap = 0; } } else this.swap = Math.min(1, this.swap + dt * 0.8);
    const COL = [[1, 0.93, 0.8], [1, 0.72, 0.5], [0.9, 0.95, 1]]; this.sky.fly.forEach(f => (f.intensity = 0));
    this.order.forEach((id, j) => { const D = this.dirs[id], S = this.sky.suns[j], far = smoothstep(0.34, 0.16, D.I); S.dir.copy(D.dir); S.size = D.size; S.intensity = D.I * (1 - far) * (j ? 0.55 : 1); S.color.setRGB(...COL[id]); if (far > 0) { this.sky.fly[j].dir.copy(D.dir); this.sky.fly[j].intensity = far; } });
    const m = this.sky.suns[0], day = smoothstep(-0.1, 0.5, m.dir.y) * m.intensity; this.targetTemp = temperature(s) + (day - 0.5) * 12; this.temp += (this.targetTemp - this.temp) * Math.min(1, dt * 0.2); this.heatK = smoothstep(48, 125, this.temp); this.coldK = smoothstep(-20, -62, this.temp);
    this.mode = this.temp > 50 ? 'chaosHeat' : this.temp < -25 ? 'chaosCold' : 'stable'; this._sunLabel = '';
  }
  _applySky(dt) { super._applySky(dt); this.sun.intensity *= smoothstep(0, 1, this.swap); }

  /* 集合预报：在真实状态上叠加观测误差，各成员独立积分，散开的程度就是不确定性 */
  _forecast() {
    const HZ = lerp(2.0, 3.2, this.skill), N = 64, sub = Math.round(HZ * DAY * RATE / H / N), out = this.bias.map(b => { const s = this.sim.slice(); for (let i = 0; i < 3; i++) for (let c = 0; c < 3; c++) { s[i * 6 + c] += b[i * 3 + c] * this.err[i]; s[i * 6 + 3 + c] += b[(i * 3 + c + 4) % 9] * this.err[i] * 0.6; } const a = [temperature(s)]; for (let k = 0; k < N; k++) { step(s, sub); a.push(temperature(s)); } return a; });
    this.fc = { HZ, N, lo: [], hi: [], mid: [] }; for (let k = 0; k <= N; k++) { const q = out.map(o => o[k]).sort((a, b) => a - b); this.fc.lo.push(q[0]); this.fc.hi.push(q[4]); this.fc.mid.push(q[2]); }
    this.warn = null; for (let k = 1; k <= N; k++) { const T = this.fc.mid[k]; if (T > HOT || T < COLD) { this.warn = { t: k / N * HZ * DAY, hot: T > HOT }; break; } }
  }
  _drawForecast() {
    const c = UI.el.fcC, g = c.getContext('2d'), W = c.width, Hh = c.height, f = this.fc, x0 = W * 0.24, Y = T => Hh - 12 - (clamp(T, -90, 160) + 90) / 250 * (Hh - 26), X = k => x0 + (W - x0 - 6) * k / f.N; g.clearRect(0, 0, W, Hh);
    g.fillStyle = 'rgba(224,84,58,.16)'; g.fillRect(0, 0, W, Y(HOT)); g.fillStyle = 'rgba(110,160,235,.16)'; g.fillRect(0, Y(COLD), W, Hh); g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 1; for (let d = 1; d < f.HZ; d++) { const x = X(d / f.HZ * f.N); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, Hh); g.stroke(); g.fillStyle = 'rgba(255,240,215,.5)'; g.font = '18px sans-serif'; g.fillText(`+${d}天`, x + 5, Hh - 8); }
    g.beginPath(); f.hi.forEach((T, k) => g[k ? 'lineTo' : 'moveTo'](X(k), Y(T))); for (let k = f.N; k >= 0; k--) g.lineTo(X(k), Y(f.lo[k])); g.closePath(); g.fillStyle = 'rgba(240,205,140,.24)'; g.fill(); g.setLineDash([9, 7]); g.strokeStyle = '#f2cf8c'; g.lineWidth = 3; g.beginPath(); f.mid.forEach((T, k) => g[k ? 'lineTo' : 'moveTo'](X(k), Y(T))); g.stroke(); g.setLineDash([]);
    g.strokeStyle = '#fff'; g.beginPath(); const h = this.hist; h.forEach((T, i) => g[i ? 'lineTo' : 'moveTo'](x0 * (i / Math.max(1, h.length - 1)), Y(T))); g.stroke(); g.fillStyle = '#fff'; g.beginPath(); g.arc(x0, Y(this.temp), 6, 0, 7); g.fill();
    const e = Math.max(...this.err); UI.el.fcH.textContent = `误差 ${e < 0.02 ? '小' : e < 0.07 ? '中' : '大'} · 已观测 ${this.obsN} 次`;
  }

  /* ---------------- 调度 ---------------- */
  call() {
    this.called = !this.called; const P = this.game.fp.pos; this.game.fp.hands?.play('command'); this.game.audio.shout(); this.game.audio.gong(this.called ? 82 : 110); UI.toast(this.called ? '召回令：全体进屋' : '解除令：各司其职', this.called ? 'bad' : 'good');
    this.villagers.forEach(v => { if (!v.active || v.mode === 'dead' || v.lostOut) return; const c = this.called; wait(0.25 + v.root.position.distanceTo(P) / 34 + Math.random() * 0.7).then(() => { if (this.called !== c || v.mode === 'dead') return; if (c) { const p = v.root.position; v.door = [...this.doors].sort((a, b) => a.distanceTo(p) - b.distanceTo(p))[0]; v.mode = 'home'; } else if (v.mode === 'inside' || v.mode === 'home') { v.root.visible = true; v.mode = 'idle'; v.waitT = rand(0, 1.5); } }); });
  }
  onKey(code) {
    if (code === 'Space') { if (UI._say) UI.skip(); else this.game.fp.jump(); }
    if (code === 'KeyF' && this.live) this.call();
    const n = { Digit1: 0, Digit2: 1, Digit3: 2 }[code]; if (n !== undefined && this.live) { this.focus = this.focus === n ? -1 : n; this._assign(); UI.toast(this.focus < 0 ? '分工：均衡' : `分工：优先${JOB[n].n}`); }
  }
  _assign() { let i = 0; for (const v of this.villagers) if (v.active && v.mode !== 'dead') { v.job = this.focus < 0 ? i % 3 : i % 5 < 3 ? this.focus : (this.focus + (i % 2) + 1) % 3; if (v.mode === 'work') { v.mode = 'idle'; v.waitT = rand(0, 1); } i++; } }
  _kill(v, why) { v.mode = 'dead'; v.deathT = 0; v.cause = why; v.lostOut = false; if (v.root.visible === false) this.game.audio.knock(0.4); }

  _updateVillagers(dt) {
    const T = this.temp, cam = this.game.engine.camera.position, R = this.res; let pop = 0, inside = 0; const prod = [0, 0, 0];
    for (const v of this.villagers) {
      if (!v.active) continue; const p = v.root.position, cd = Math.hypot(p.x - cam.x, p.z - cam.z); v.near = cd < 34; v.setLod(cd < 7); v.look = cd < 8 && v.mode !== 'dead' ? cam : null; if (v.mode !== 'dead') pop++;
      const out = v.mode !== 'inside' && v.mode !== 'dead', dry = R.water <= 0, cold = R.wood <= 0;
      if (v.mode !== 'dead') {
        const hx = out ? Math.max(0, T - HOT) / 34 + (this.storm > 0.5 && v.lostOut ? 0.12 : 0) : T > HOT && dry ? 0.35 : 0, cx = out ? Math.max(0, COLD - T) / 26 : T < COLD && cold ? 0.35 : 0, hunger = R.grain <= 0 ? 0.12 : 0;
        if (hx > 0) { v.burn = Math.min(1, v.burn + dt * 0.045 * hx * v.weak); v.setBurn(v.burn); if (out && Math.random() < 0.12) this.pfx.emit(p.x, p.y + 1.2, p.z, 0, 1, 0, { life: 2, size: 0.4, grow: 2, color: [0.5, 0.47, 0.44], alpha: 0.2 }); } else if (v.burn > 0 && T < 45) { v.burn = Math.max(0, v.burn - dt * 0.02); v.setBurn(v.burn); if (v.burn === 0) v.setTint(_c, 0); }
        if (cx > 0) { v.freeze = Math.min(1, v.freeze + dt * 0.045 * cx * v.weak); v.setFreeze(v.freeze); } else if (v.freeze > 0 && T > -10) { v.freeze = Math.max(0, v.freeze - dt * 0.03); v.setFreeze(v.freeze); }
        v.hunger = clamp((v.hunger || 0) + (hunger ? dt * 0.012 * v.weak : -dt * 0.05), 0, 1); if (v.burn >= 1 || v.freeze >= 1 || v.hunger >= 1) { this._kill(v, v.burn >= 1 ? 'burn' : 'freeze'); v.root.visible = true; UI.toast('一名族人倒下了', 'bad'); this.game.audio.heart(1); continue; }
      }
      const sp = 1 - v.freeze * 0.6;
      switch (v.mode) {
        case 'idle': v.animate(dt, false); v.waitT -= dt; if (v.waitT <= 0) { v.target = pick(this.spots[v.job]).clone().add(V3(rand(-1, 1), 0, rand(-1, 1))); v.mode = 'walk'; v._stuck = 0; } break;
        case 'walk': if (this._walkTo(v, v.target, dt, 1.45 * sp)) { v.mode = 'work'; v.waitT = rand(34, 60); v.setAct(v.job === 0 ? 'kneel' : 'work'); } break;
        case 'work': v.animate(dt, false); if (v.job === 1) this._face(v, V3(WELL.x, 0, WELL.z), dt); if (this.storm < 0.3 && T < HOT && T > COLD) prod[v.job]++; v.waitT -= dt; if (v.waitT <= 0) { v.setAct(null); v.mode = 'idle'; v.waitT = rand(0.5, 2.5); } break;
        case 'home': v.setAct(T > 48 ? 'fear' : null); if (this._walkTo(v, v.door, dt, 3.7 * sp, 1.0)) { v.mode = 'inside'; v.root.visible = false; v.setAct(null); } break;
        case 'inside': inside++; break;
        case 'lost': v.animate(dt, false); v.setAct('kneel'); break;
        case 'follow': if (this._walkTo(v, this.game.fp.pos, dt, Math.hypot(p.x - this.game.fp.pos.x, p.z - this.game.fp.pos.z) > 6 ? 5.2 : 2.6, 2.2)) this._face(v, this.game.fp.pos, dt); if (Math.hypot(p.x, p.z) < 44) { v.mode = this.called ? 'home' : 'idle'; v.door = this.doors[0]; v.lostOut = false; v.waitT = 1; UI.toast('你把走失的族人带了回来', 'good'); this.res.grain += 6; } break;
        case 'dead': { v.deathT += dt; const k = smoothstep(0, 1.4, v.deathT); v.pivot.rotation.x = -1.45 * k; v.pivot.position.y = 0.12 * k; v.animate(dt, false); if (v.deathT > 25) { v.active = false; v.root.visible = false; v.mode = 'pool'; } break; }
        default: break;
      }
    }
    this.pop = pop; this.inside = inside; if (this.live && !this.over) {
      const eat = (pop - inside) * 0.85 + inside * 0.5, d = dt / DAY, hot = T > HOT ? 1 + (T - HOT) / 40 : 0, cold = T < COLD ? 1 + (COLD - T) / 25 : 0; R.grain += (prod[0] * YIELD[0] - eat) * d; R.water += (prod[1] * YIELD[1] - pop * (0.65 + hot * 0.5)) * d; R.wood += (prod[2] * YIELD[2] - 1.2 - pop * cold * 0.6) * d; for (const k in R) R[k] = clamp(R[k], 0, 120); this.rate = [prod[0] * YIELD[0] - eat, prod[1] * YIELD[1] - pop * (0.65 + hot * 0.5), prod[2] * YIELD[2] - 1.2 - pop * cold * 0.6];
    }
  }

  _stormTick(dt) {
    if (this.stormOn > 0) { this.stormOn -= dt; if (this.stormOn <= 0) UI.toast('风沙渐歇', 'good'); } else { this.stormT -= dt; if (this.stormT <= 0 && this.temp < HOT && this.temp > COLD) { this.stormT = rand(110, 190); this.stormOn = rand(26, 40); this.game.audio.whoosh(3); UI.toast('沙暴来袭：户外无法劳作', 'bad'); const c = this.villagers.filter(v => v.active && ['idle', 'walk', 'work'].includes(v.mode)); if (this.day >= 2 && c.length > 5) { const v = pick(c); wait(12).then(() => { if (v.mode === 'dead' || v.mode === 'inside') return; const a = rand(0, 6.28), r = rand(72, 115); v.root.position.set(Math.sin(a) * r, heightAt(Math.sin(a) * r, Math.cos(a) * r), Math.cos(a) * r); v.root.visible = true; v.mode = 'lost'; v.lostOut = true; this.lostV = v; UI.toast('有人在风沙中走失了，去把他们带回来', 'bad'); }); } } }
    this.storm = lerp(this.storm, this.stormOn > 0 ? 1 : 0, 1 - Math.exp(-dt * 0.35)); this.game.audio.setSand(this.storm);
    const L = this.lostV; if (L) { if (L.mode !== 'lost') { this.lostV = null; UI.marker(null); } else { UI.marker(L.root.position.clone().add(V3(0, 2.3, 0)), '走失的族人'); if (L.root.position.distanceTo(this.game.fp.pos) < 3) { L.mode = 'follow'; L.setAct(null); this.game.audio.blip(660); UI.toast('对方跟上了你，带回村子'); } } }
  }
  _collapse() {
    if (this._down) return; this._down = true; this.playerHeat = 0.99; const g = this.game; g.fp.enabled = false;
    Promise.all([UI.say('', '你眼前一黑，栽倒在地……', { who: 'sys' }), UI.fade(1, 1.1)]).then(() => { for (const k in this.res) this.res[k] = Math.max(0, this.res[k] - 8); const p = this.granary.localToWorld(V3(0, 0, 3.4)); g.fp.setPose(p, this.granary.rotation.y + Math.PI, 0); this.playerHeat = 0.25; this._down = false; UI.fade(0, 1.6); UI.hideSay(); UI.toast('族人把你拖回了干仓，耗去一些储备', 'bad'); });
  }

  /* ---------------- 流程 ---------------- */
  async start() {
    const g = this.game, say = t => UI.say('阿衡', t, { who: 'folk' }); UI.setCiv('观天者 · 生存'); UI.setEra('第 1 天', 'stable'); g.audio.setWind(0.4); g.audio.setDrone(0.35, [65.4, 98, 130.8, 164.8]); g.fp.enabled = g.fp.look = true;
    UI.setKeys([['F', '召回 / 放出族人'], ['1 2 3', '调整分工'], ['E', '劳作 / 交互'], ['Shift', '奔跑']]); this._forecast(); UI.forecast(true); this.live = true; this._assign();
    await UI.card('观天者', `在三颗太阳下带领族人撑过 ${GOAL} 天`, 3.2);
    UI.setObjective('登上观天台，用准星对准太阳保持片刻，记录方位'); UI.marker(V3(OBS.x, 4.8, OBS.z), '观天台');
    say('我是阿衡，替大家守着观天台。右边那条曲线是我推演的气温，色带越宽，越靠不住。').then(cut => cut || say('到台上对准太阳多记几笔，推演就会准起来。曲线碰到红区或蓝区之前，记得喊大家进屋。')).then(cut => cut || say('屋里也要靠储备撑着：酷热耗水，严寒耗柴。缺什么，你就让人去干什么。')).then(cut => cut || UI.hideSay());
  }
  _end(win) {
    if (this.over) return; this.over = true; this.live = false; const d = Math.floor(this.day), best = Number(localStorage.getItem('tb.best')) || 0; if (d > best) localStorage.setItem('tb.best', String(d)); this.game.audio.silenceAll();
    this.game.showEnding(win ? { e1: `第 ${d} 天，你交出了一本能用的历书。`, e2: `${this.pop} 名族人活了下来。你一共记录了 ${this.obsN} 次天象。<br>规律仍旧没有找到，但人们学会了怎样与它相处。`, e3: d > best ? '新纪录' : `最佳纪录 ${best} 天` } : { e1: `第 ${d} 天，篝火熄灭了。`, e2: `最后一次推演停在 ${Math.round(this.temp)}℃。<br>观天台上还留着你刻下的 ${this.obsN} 道方位线，等下一位观天者来读。`, e3: d > best ? '新纪录' : `最佳纪录 ${best} 天` });
  }
  _tasks(dt) {
    if (!this.live) return; const g = this.game, day = Math.floor(this.clock / DAY - 0.27); this.day = day; this._stormTick(dt); this.fireK = Math.max(0.12, this.fireK - dt * 0.006);
    for (let i = 0; i < 3; i++) this.err[i] = Math.min(0.16, this.err[i] + dt * lerp(0.0011, 0.00045, this.skill));
    const saw = this._sighting(dt, this.dirs.filter(D => this.storm < 0.5 && D.dir.y > 0.02), D => { this.err[D.i] = lerp(0.012, 0.003, this.skill); this.skill = Math.min(1, this.skill + 0.03); this.obsN++; UI.toast(`已记录 ${D.name}：推演误差缩小`, 'good'); this._forecast(); if (this.obsN === 1) { UI.marker(null); UI.setObjective('盯住推演曲线：进入红区 / 蓝区前按 <kbd>F</kbd> 召回，恢复后再按 <kbd>F</kbd> 放出'); } }); if (!saw) this.act.update(dt, !this._down);
    this._ft = (this._ft || 0) - dt; if (this._ft <= 0) { this._ft = 0.8; this._forecast(); this.hist.push(this.temp); if (this.hist.length > 45) this.hist.shift(); this._drawForecast(); }
    if (this._lastDay !== day) { if (this._lastDay !== undefined) { const R = this.res; if (this.pop < 18 && R.grain > this.pop * 1.4 && R.water > this.pop) { const v = this.villagers.find(q => !q.active); if (v) { v.active = true; v.burn = v.freeze = v.hunger = 0; v.setBurn(0); v.setFreeze(0); v.setTint(_c, 0); v.pivot.rotation.x = 0; v.pivot.position.set(0, 0, 0); v.mode = this.called ? 'inside' : 'idle'; v.root.visible = !this.called; v.root.position.set(rand(-8, 8), 0, rand(28, 36)); v.root.position.y = heightAt(v.root.position.x, v.root.position.z); v.waitT = 0; this._assign(); UI.toast('有流浪者慕名来投，人口 +1', 'good'); } } g.audio.blip(520, 0.07); } this._lastDay = day; }
    const T = this.temp, w = this.warn, danger = T > HOT || T < COLD, near = w && w.t < 22; UI.setEra(`第 ${day + 1} 天`, danger ? (T > 0 ? 'chaos' : 'night') : 'stable', danger ? (T > 0 ? '酷热：留在屋内' : '严寒：留在屋内') : w ? `推演：约 ${Math.round(w.t)} 秒后${w.hot ? '酷热' : '严寒'}` : '推演期内气候平稳'); UI.setTemp(T);
    if (near && !danger && !this._warned) { this._warned = true; g.audio.alarm(); } if (danger || !w) this._warned = danger;
    const want = near && !this.called && !danger ? '气候即将突变 · 按 <kbd>F</kbd> 召回族人' : danger && !this.called ? '族人正暴露在外！按 <kbd>F</kbd> 召回' : this.called && !danger && !near && this.inside > 0 ? '气候已缓和 · 按 <kbd>F</kbd> 放出族人' : null; if (want !== this._pr) { this._pr = want; UI.prompt(want, danger); }
    const r = this.rate || [0, 0, 0], f = (n, i, c) => `<span style="color:${n < 6 ? '#ff7a5a' : '#fff'}">${c} ${Math.floor(n)}</span> <small>${r[i] >= 0 ? '+' : ''}${r[i].toFixed(0)}/天</small>`; UI.setStat(`族人 ${this.pop} · 屋内 ${this.inside}<br>${f(this.res.grain, 0, '粮')}　${f(this.res.water, 1, '水')}　${f(this.res.wood, 2, '柴')}<br>分工 ${this.focus < 0 ? '均衡' : '优先' + JOB[this.focus].n}`);
    if (this.pop === 0) this._end(false); else if (day >= GOAL) this._end(true);
  }
}
const _c = new THREE.Color(); void GRANARY;
