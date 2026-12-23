/* 角色配音：播放 tools/voice.py 预先用 Edge TTS 生成的音频（assets/voice） */
const DIR = new URL('../../assets/voice/', import.meta.url);
const HALL = { 秦始皇: 0.5 }; // 混响量：帝王之声在金字塔顶回荡
const DUCK = 0.5;             // 说话时环境声压低到的比例

export class Voice {
  constructor(audio) {
    this.audio = audio; this.on = true; this.cur = null; this.clips = new Map();
    this.index = fetch(new URL('manifest.json', DIR)).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
  }

  /** 进入场景前把这一章的配音取回来，开口时就不用等网络 */
  async preload(scene) {
    this.clips.clear();
    if (!this.on) return;
    const clips = this.clips, set = (await this.index)[scene] || {};
    if (clips !== this.clips) return;
    for (const [key, name] of Object.entries(set)) {
      const p = fetch(new URL(name, DIR)).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); });
      p.catch(() => {});
      clips.set(key, p);
    }
  }

  /** 念一句；返回 { state: loading | playing | done | fail, stop() }，没有配音时返回 null */
  speak(speaker, text) {
    this.stop();
    const A = this.audio, key = `${speaker || ''}|${text}`, clip = this.clips.get(key);
    if (!this.on || !A.ok || !clip) return null;
    const st = { state: 'loading', src: null, stop: () => { if (this.cur === st) this.stop(); } };
    this.cur = st;
    // decodeAudioData 会清空传入的缓冲，所以每次用副本
    clip.then(b => A.ctx.decodeAudioData(b.slice(0))).then(buf => {
      if (this.cur !== st) return;
      const C = A.ctx, s = C.createBufferSource(), g = C.createGain(), wet = C.createGain();
      s.buffer = buf; wet.gain.value = HALL[speaker] ?? 0.08;
      s.connect(g); g.connect(A.master); g.connect(wet); wet.connect(A.rev);
      s.onended = () => { st.state = 'done'; if (this.cur === st) { this.cur = null; A.duck(1); } };
      st.src = s; st.g = g; st.state = 'playing';
      A.duck(DUCK); s.start();
    }).catch(() => { st.state = 'fail'; if (this.cur === st) this.cur = null; });
    return st;
  }

  stop() {
    const st = this.cur; if (!st) return;
    this.cur = null; st.state = 'done';
    if (st.src) { const t = this.audio.now; st.g.gain.setTargetAtTime(0, t, 0.02); st.src.stop(t + 0.12); this.audio.duck(1); }
  }
}
