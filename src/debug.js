// 仅在 URL 带 ?debug 时加载：方便在后台标签页里逐帧推进、跳转剧情、摆镜头
const g = window.__game;
const sleep = ms => new Promise(r => setTimeout(r, ms));
window.__boot = async (name) => {
  g.ui.voice.on = false;
  document.getElementById('title-screen').classList.add('hidden');
  for (let i = 0; i < 40 && g.busy; i++) { window.__step(2); await sleep(60); }
  g.goto(name);
  for (let i = 0; i < 150; i++) { window.__step(2); await sleep(80); if (g.sceneName === name && !g.busy) break; }
  const f = document.getElementById('fade'); f.style.transitionDuration = '0s'; f.style.opacity = '0';
  return g.sceneName;
};
window.__ff = async (n, cond, skip = true) => {
  for (let i = 0; i < n; i++) { if (skip) g.ui.skip(); window.__step(6); await sleep(0); if (cond && cond()) break; }
  window.__step(1);
};
window.__freeze = true;
window.__shot = (p, l) => {
  const S = g.scene; S.cine = true;
  g.engine.camera.position.set(...p); g.engine.camera.lookAt(...l);
  if (S._applySky) S._applySky(0); if (S._applyLight) S._applyLight(0);
  S.sky.update(g.engine.camera, g.time); S.sky._envT = 0;
  g.engine.fx.uBlink.value = 0;
  g.engine.render(0.016, g.time); g.engine.render(0.016, g.time);
  document.querySelectorAll('#card,#lockhint,#subtitle,#keys').forEach(e => (e.style.visibility = 'hidden'));
};
window.__speaker = () => document.querySelector('#subtitle .speaker').textContent + '：' + document.querySelector('#subtitle .text').textContent;

/* 《观天者》自动玩家：用来检查数值平衡（只跑逻辑不渲染） */
window.__observer = async (ms = 20000) => {
  await window.__boot('observer'); const S = g.scene, E = g.engine, ev = {}, tt = g.ui.toast; g.ui.toast = t => { const k = t.replace(/<[^>]+>/g, '').slice(0, 8); ev[k] = (ev[k] || 0) + 1; }; E.render = () => {}; const t0 = performance.now(), V = S.obs.position.constructor;
  for (let i = 0; !S.over && performance.now() - t0 < ms; i++) {
    g.ui.skip(); const vis = S.dirs.filter(d => d.dir.y > 0.08), L = S.lostV || S.villagers.find(v => v.mode === 'follow'), P = g.fp.pos, home = () => { const c = S.granary.localToWorld(new V(0, 0, 2)); P.x = c.x; P.z = c.z; };
    if (S.storm < 0.3 && L && S.temp < 50 && S.temp > -25) { const p = L.root.position, r = Math.hypot(p.x, p.z) || 1; if (L.mode === 'lost') { P.x = p.x + 1; P.z = p.z + 1; } else { P.x = p.x * (1 - 4 / r); P.z = p.z * (1 - 4 / r); } }
    else if (!vis.length || S.temp > 60 || S.temp < -30) home(); else { P.x = 21; P.z = -27; const d = vis.sort((a, b) => S.err[b.i] - S.err[a.i])[0].dir; g.fp.yaw = Math.atan2(-d.x, -d.z); g.fp.pitch = Math.asin(d.y); }
    const danger = !!(S.temp > 54 || S.temp < -24 || (S.warn && S.warn.t < 10)); if (danger !== S.called && (danger || !(S.warn && S.warn.t < 14))) S.onKey('KeyF');
    if (i % 40 === 0) { const r = S.res, m = ['grain', 'water', 'wood'], k = m.indexOf([...m].sort((a, b) => r[a] - r[b])[0]), f = r[m[k]] < 22 ? k : -1; if (S.focus !== f) S.onKey('Digit' + ((f < 0 ? S.focus : f) + 1)); }
    window.__step(1, 1 / 20); if (i % 60 === 0) await sleep(0);
  }
  delete E.render; g.ui.toast = tt; return { day: S.day, pop: S.pop, res: Object.values(S.res).map(Math.round), obs: S.obsN, seed: S.seed, over: S.over, ev };
};
