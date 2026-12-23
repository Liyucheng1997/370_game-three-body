import * as THREE from 'three';

/*
 * PBR 材质工坊：所有表面（沙、龟裂泥、岩石、夯土、木、茅草、青铜、麻布、甲片……）
 * 都在载入时由 GPU 烘焙成可无缝平铺的 反照率 / 法线 / 粗糙度 贴图，没有任何外部图片。
 */
const BAKE_LIB = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform int uOut;
float h1(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 h2(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(.1031,.1030,.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
/* 周期噪声：P 为周期（整数格数），保证贴图无缝 */
float pn(vec2 p, vec2 P){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*f*(f*(f*6.-15.)+10.);
  float a = h1(mod(i, P)), b = h1(mod(i + vec2(1,0), P)), c = h1(mod(i + vec2(0,1), P)), d = h1(mod(i + vec2(1,1), P));
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y); }
float fb(vec2 uv, vec2 P, int oct){ float s = 0., a = .5, n = 0.; for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * pn(uv * P + float(i) * 7., P); n += a; P *= 2.; a *= .5; } return s / n; }
/* 返回 F1、到边界的距离、格子编号 */
vec3 vor(vec2 uv, vec2 P, float jit){
  vec2 p = uv * P, i = floor(p), f = fract(p); vec2 mg, mr; float md = 9.; vec2 id = vec2(0.);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y); vec2 c = mod(i + g, P); vec2 r = g + .5 + (h2(c) - .5) * jit - f; float d = dot(r, r); if (d < md) { md = d; mr = r; mg = g; id = c; } }
  float ed = 9.;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 g = mg + vec2(x, y); vec2 c = mod(i + g, P); vec2 r = g + .5 + (h2(c) - .5) * jit - f; if (dot(mr - r, mr - r) > 1e-5) ed = min(ed, dot(.5 * (mr + r), normalize(r - mr))); }
  return vec3(sqrt(md), ed, h1(id + 3.7));
}
vec3 S(float r, float g, float b){ return pow(vec3(r, g, b) / 255., vec3(2.2)); }
float sat(float x){ return clamp(x, 0., 1.); }
struct Surf { vec3 c; float h; float r; float m; float ao; };
`;

const SURF = {
  sand: `Surf surf(vec2 uv){ Surf s;
    float warp = fb(uv, vec2(3.), 4);
    float a = uv.y * 11. + (warp - .5) * 3.4 + sin(uv.x * 6.2832) * .25;
    float rp = abs(fract(a) - .42); rp = 1. - smoothstep(0., .55, rp);
    float big = fb(uv + .3, vec2(4.), 5);
    float grain = pn(uv * 420., vec2(420.)), g2 = pn(uv * 190., vec2(190.));
    vec3 v = vor(uv, vec2(46.), .9);
    float peb = smoothstep(.32, .12, v.x) * step(.9, v.z);
    s.h = rp * .34 * smoothstep(.25, .7, big) + big * .5 + grain * .05 + g2 * .04 + peb * .28;
    s.c = mix(S(172., 142., 108.), S(208., 180., 144.), rp * .5 + big * .5) * (.82 + .3 * grain);
    s.c = mix(s.c, S(120., 98., 78.), step(.93, grain) * .45);
    s.c = mix(s.c, S(126., 106., 88.) * (.7 + v.z * .5), peb);
    s.r = mix(.92, .8, peb); s.m = 0.; s.ao = mix(.86, 1., rp); return s; }`,
  clay: `Surf surf(vec2 uv){ Surf s;
    vec2 w = vec2(fb(uv, vec2(7.), 4), fb(uv + .37, vec2(7.), 4)) - .5;
    vec3 v = vor(uv + w * .05, vec2(7.), .95), v2 = vor(uv + w * .03 + .13, vec2(19.), .95);
    float ck = smoothstep(.0, .075, v.y), ck2 = smoothstep(.0, .05, v2.y);
    float curl = smoothstep(.0, .3, v.y);
    float n = fb(uv, vec2(14.), 6), g = pn(uv * 300., vec2(300.));
    s.h = ck * (.55 + .12 * (1. - curl) + v.z * .1) + n * .16 + g * .03 - (1. - ck2) * .1 * step(.45, v.z);
    s.c = mix(S(154., 128., 100.), S(190., 163., 130.), n) * (.86 + v.z * .22) * (.93 + g * .12);
    s.c = mix(s.c * .4, s.c, ck) * mix(.8, 1., mix(1., ck2, step(.45, v.z)));
    s.r = .94; s.m = 0.; s.ao = mix(.35, 1., ck); return s; }`,
  rock: `Surf surf(vec2 uv){ Surf s;
    float w = fb(uv, vec2(3.), 5);
    float st = fb(vec2(uv.x + w * .1, uv.y), vec2(3., 14.), 6);
    float rd = 1. - abs(fb(uv + w * .12, vec2(5.), 7) * 2. - 1.); rd *= rd;
    vec3 v = vor(uv + (w - .5) * .16, vec2(4.), 1.);
    float ck = smoothstep(0., .035, v.y);
    float g = pn(uv * 260., vec2(260.));
    s.h = st * .42 + rd * .3 + ck * .2 + g * .035 + v.z * .1;
    s.c = mix(S(108., 90., 74.), S(166., 142., 114.), st) * (.72 + .5 * rd) * (.86 + g * .2);
    s.c = mix(s.c, S(170., 118., 74.), smoothstep(.55, .8, fb(uv + .6, vec2(4.), 5)) * .4);
    s.c *= mix(.45, 1., ck);
    s.r = .86 + .1 * g; s.m = 0.; s.ao = mix(.5, 1., ck) * mix(.75, 1., rd); return s; }`,
  gravel: `Surf surf(vec2 uv){ Surf s;
    vec3 a = vor(uv, vec2(15.), .9), b = vor(uv + .21, vec2(34.), .95);
    float A = smoothstep(.0, .22, a.y) * step(.35, a.z), B = smoothstep(.0, .25, b.y);
    float n = fb(uv, vec2(24.), 5);
    s.h = max(A * (.5 + a.z * .4), B * .35 * b.z) + n * .1;
    vec3 base = S(158., 128., 96.) * (.7 + n * .5);
    vec3 ca = mix(S(128., 108., 90.), S(176., 156., 134.), a.z) * (.75 + n * .45), cb = mix(S(112., 92., 76.), S(168., 142., 112.), b.z);
    s.c = mix(mix(base, cb, B * step(.3, b.z)), ca, A);
    s.r = .88; s.m = 0.; s.ao = .45 + .55 * max(A, B * .7); return s; }`,
  /* 风化石灰石：凿痕、蜂窝孔洞、水渍 */
  stone: `Surf surf(vec2 uv){ Surf s;
    float n = fb(uv, vec2(4.), 7), n2 = fb(uv + .5, vec2(11.), 5);
    float ch = pn(vec2(uv.x * 9. + n * 5., uv.y * 64. + n2 * 4.), vec2(9., 64.));
    vec3 v = vor(uv + n * .03, vec2(26.), 1.);
    float pit = smoothstep(.3, .06, v.x) * step(.62, v.z) * smoothstep(.45, .65, n2);
    float g = pn(uv * 330., vec2(330.));
    float ck = smoothstep(.0, .012, abs(fb(uv + .17, vec2(3.), 6) - .5));
    s.h = n * .5 + ch * .1 - pit * .35 + g * .04 - (1. - ck) * .16;
    s.c = mix(S(150., 128., 100.), S(200., 178., 146.), n) * (.86 + ch * .12 + g * .1);
    s.c = mix(s.c, S(96., 82., 68.), smoothstep(.5, .78, fb(uv * vec2(1., 1.) + .8, vec2(6., 2.), 5)) * .5);
    s.c *= mix(1., .5, pit) * mix(.6, 1., ck);
    s.r = .9; s.m = 0.; s.ao = mix(1., .5, pit) * mix(.6, 1., ck); return s; }`,
  /* 夯土：一层层夯筑的水平纹、草筋、剥落 */
  earth: `Surf surf(vec2 uv){ Surf s;
    float n = fb(uv, vec2(4.), 6), n2 = fb(uv + .3, vec2(15.), 5);
    float ly = uv.y * 9. + (n - .5) * .7; float f = fract(ly); float id = mod(floor(ly), 9.);
    float seam = smoothstep(.0, .1, f) * smoothstep(1., .93, f);
    float straw = smoothstep(.74, .8, pn(vec2(uv.x * 46. + n2 * 3., uv.y * 210.), vec2(46., 210.))) * step(.5, n2);
    float fl = smoothstep(.56, .62, fb(uv + .71, vec2(5.), 6));
    float g = pn(uv * 280., vec2(280.));
    s.h = n * .3 + n2 * .2 + seam * .2 + g * .05 + straw * .08 - fl * .2;
    s.c = mix(S(146., 106., 70.), S(188., 146., 102.), n * .6 + h1(vec2(id, 2.)) * .4) * (.84 + n2 * .22 + g * .08);
    s.c = mix(s.c, S(206., 176., 116.), straw * .7);
    s.c *= mix(.72, 1., seam) * mix(1., .82, fl);
    s.r = .96; s.m = 0.; s.ao = mix(.65, 1., seam); return s; }`,
  /* 老木：v 方向为木纹走向 */
  wood: `Surf surf(vec2 uv){ Surf s;
    float w = fb(uv, vec2(3., 2.), 4);
    float gr = pn(vec2(uv.x * 40. + w * 7., uv.y * 3.), vec2(40., 3.)), f = pn(vec2(uv.x * 190. + w * 12., uv.y * 7.), vec2(190., 7.));
    float ck = smoothstep(.83, .9, pn(vec2(uv.x * 22. + w * 3., uv.y * 2. + 4.), vec2(22., 2.)));
    s.h = gr * .4 + f * .3 - ck * .6 + .3;
    s.c = mix(S(66., 46., 31.), S(136., 102., 70.), gr * .55 + f * .45);
    s.c = mix(s.c, S(140., 126., 108.), fb(uv + .4, vec2(6., 2.), 4) * .3) * mix(1., .28, ck);
    s.r = .82; s.m = 0.; s.ao = mix(1., .4, ck); return s; }`,
  thatch: `Surf surf(vec2 uv){ Surf s; s.h = 0.; s.c = S(64., 46., 26.); s.r = .95; s.m = 0.; s.ao = .4;
    for (int k = 0; k < 4; k++) { float K = float(k); vec2 P = vec2(52. + K * 14., 3. + K);
      vec2 p = vec2(uv.x + sin(uv.y * 6.2832 * (1. + K) + K) * .008, uv.y) * P; vec2 i = mod(floor(p), P); float r = h1(i + K * 11.);
      float e = abs(fract(p.x) - .5) * 2.; float st = sqrt(max(0., 1. - e * e)) * step(.22, r) * smoothstep(0., .06, fract(p.y + r));
      float h = st * (.35 + K * .17 + r * .2);
      if (h > s.h) { s.h = h; s.c = mix(S(118., 90., 50.), S(208., 172., 104.), h1(i + 5. + K)) * (.45 + .6 * st) * (.6 + K * .13); s.ao = .5 + .5 * st; } }
    return s; }`,
  /* 青铜：雷纹浮雕 + 铜绿 */
  bronze: `Surf surf(vec2 uv){ Surf s;
    vec2 P = vec2(8.); vec2 p = uv * P, c = fract(p) - .5; float flip = mod(floor(p.x) + floor(p.y), 2.) * 2. - 1.; c.x *= flip;
    float rr = max(abs(c.x), abs(c.y)); float ang = atan(c.y, c.x) / 6.2832 + .5;
    float sp = fract(rr * 6.5 - ang); float pat = smoothstep(.12, .24, sp) * smoothstep(.88, .7, sp) * step(rr, .44);
    pat = max(pat, smoothstep(.455, .465, rr) * .8);
    float n = fb(uv, vec2(5.), 6), g = pn(uv * 220., vec2(220.));
    float pt = smoothstep(.42, .66, n + (1. - pat) * .13);
    s.h = pat * .42 + n * .12 + g * .03;
    s.c = mix(S(186., 136., 74.) * (.75 + n * .4), mix(S(48., 92., 78.), S(92., 146., 120.), g), pt * .82);
    s.r = mix(.34, .88, pt); s.m = mix(1., .15, pt); s.ao = mix(.55, 1., pat); return s; }`,
  /* 麻布：经纬交织，颜色由材质着色 */
  cloth: `Surf surf(vec2 uv){ Surf s; float N = 64.;
    float sx = pn(vec2(uv.x * N, uv.y * 6.), vec2(N, 6.)), sy = pn(vec2(uv.x * 6., uv.y * N + 9.), vec2(6., N));
    vec2 p = uv * N; vec2 f = abs(fract(p) - .5) * 2.; float ck = mod(floor(p.x) + floor(p.y), 2.);
    float wx = sqrt(max(0., 1. - f.x * f.x)) * (.7 + .3 * sx), wy = sqrt(max(0., 1. - f.y * f.y)) * (.7 + .3 * sy);
    float h = mix(wx * (.55 + .45 * (1. - f.y)), wy * (.55 + .45 * (1. - f.x)), ck);
    float n = fb(uv, vec2(3.), 5);
    s.h = h; s.c = vec3(.74 + .26 * h) * (.86 + .16 * mix(sx, sy, ck)) * (.86 + .24 * n);
    s.r = .93; s.m = 0.; s.ao = .7 + .3 * h; return s; }`,
  /* 漆皮甲片：层层叠压，穿组绳 */
  lamellar: `Surf surf(vec2 uv){ Surf s; vec2 P = vec2(8., 10.); vec2 p = uv * P; p.x += mod(floor(p.y), 2.) * .5;
    vec2 i = mod(floor(p), P), f = fract(p); float r = h1(i + 2.);
    float e = min(min(f.x, 1. - f.x) * 1.05, min(f.y, 1. - f.y)); float pl = smoothstep(.02, .09, e);
    float n = fb(uv, vec2(6.), 6), g = pn(uv * 240., vec2(240.));
    vec2 q = f - vec2(.5, .8), q2 = f - vec2(.5, .24); q.x = abs(q.x) - .14; q2.x = abs(q2.x) - .14;
    float cord = smoothstep(.055, .03, length(q * vec2(1., .55))) + smoothstep(.055, .03, length(q2 * vec2(1., .55)));
    s.h = pl * (.38 + .42 * (1. - f.y)) + cord * .3 + n * .08 + g * .02;
    s.c = mix(S(52., 34., 26.), S(98., 66., 46.), r * .5 + n * .5);
    s.c = mix(s.c, S(150., 112., 78.), smoothstep(.09, .03, e) * pl * .8);
    s.c = mix(s.c, S(150., 44., 30.), sat(cord)) * mix(.25, 1., pl);
    s.r = mix(.52 + n * .25, .9, sat(cord)); s.m = 0.; s.ao = mix(.3, 1., pl); return s; }`,
  skin: `Surf surf(vec2 uv){ Surf s;
    vec3 v = vor(uv, vec2(52.), 1.), v2 = vor(uv + .4, vec2(23.), 1.); float n = fb(uv, vec2(5.), 6);
    float pore = smoothstep(.3, .05, v.x);
    s.h = smoothstep(0., .2, v.y) * .3 + smoothstep(0., .14, v2.y) * .22 - pore * .25 + n * .25;
    s.c = vec3(1.) * mix(vec3(.93, .87, .85), vec3(1.04, 1., .98), n); s.c *= 1. - pore * .07;
    s.c = mix(s.c, vec3(.75, .6, .52), step(.972, v.z) * smoothstep(.3, .1, v.x) * .5);
    s.r = .5 + n * .14 + pore * .1; s.m = 0.; s.ao = 1.; return s; }`,
  /* 御道方砖：错缝、磨损 */
  paving: `Surf surf(vec2 uv){ Surf s; vec2 P = vec2(4., 4.); vec2 p = uv * P; p.x += mod(floor(p.y), 2.) * .5; vec2 i = mod(floor(p), P), f = fract(p); float r = h1(i + 9.);
    float n = fb(uv, vec2(7.), 7), n2 = fb(uv + .4, vec2(3.), 5), g = pn(uv * 300., vec2(300.));
    float e = min(min(f.x, 1. - f.x), min(f.y, 1. - f.y)) + (n - .5) * .03; float j = smoothstep(.008, .035, e);
    float ck = smoothstep(.0, .014, abs(fb(uv + r, vec2(4.), 6) - .5)); ck = mix(1., ck, step(.6, r));
    s.h = j * (.5 + r * .1) + n * .16 + g * .03 - (1. - ck) * .12;
    s.c = mix(S(126., 112., 96.), S(176., 158., 134.), r * .5 + n2 * .5) * (.82 + n * .3) * (.94 + g * .1);
    s.c = mix(S(78., 62., 48.), s.c, j) * mix(.6, 1., ck);
    s.r = mix(.95, .62 + n * .3, j); s.m = 0.; s.ao = mix(.45, 1., j) * mix(.7, 1., ck); return s; }`,
};

const MAIN = /* glsl */`
void main(){ Surf s = surf(vUv);
  if (uOut == 0) gl_FragColor = vec4(max(s.c, 0.), 1.);
  else if (uOut == 1) gl_FragColor = vec4(s.ao, clamp(s.r, .04, 1.), s.m, 1.);
  else gl_FragColor = vec4(s.h, 0., 0., 1.); }`;
const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const NORMAL_FS = /* glsl */`varying vec2 vUv; uniform sampler2D tH; uniform float uTexel, uStrength;
  float H(vec2 o){ return texture2D(tH, vUv + o * uTexel).r; }
  void main(){ float l = H(vec2(-1,0)), r = H(vec2(1,0)), d = H(vec2(0,-1)), u = H(vec2(0,1));
    gl_FragColor = vec4(normalize(vec3((l - r) * uStrength, (d - u) * uStrength, 1.)) * .5 + .5, H(vec2(0.))); }`;
/* 凹凸强度，按贴图对应的真实起伏调 */
const STRENGTH = { sand: 9, clay: 14, rock: 26, gravel: 12, stone: 16, earth: 14, wood: 8, thatch: 9, bronze: 9, cloth: 5, lamellar: 14, skin: 3.4, paving: 13 };
const SIZE = { cloth: 512, skin: 512, thatch: 1024 };

export const PBR = {
  renderer: null, cache: new Map(),
  init(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene(); this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.scene.add(this.quad);
    this.nmat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: NORMAL_FS, uniforms: { tH: { value: null }, uTexel: { value: 1 }, uStrength: { value: 1 } }, depthTest: false, depthWrite: false });
  },
  _rt(size, o = {}) {
    const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, anisotropy: 8, ...o });
    rt.texture.userData.shared = true; // disposeTree 不会释放共享贴图
    return rt;
  },
  _draw(mat, rt) {
    const r = this.renderer, prev = r.getRenderTarget();
    this.quad.material = mat; r.setRenderTarget(rt); r.render(this.scene, this.cam); r.setRenderTarget(prev);
  },
  /** 把烘焙好的法线贴图回读成普通贴图，供需要独立平铺次数的 UV 材质使用 */
  tileNormal(name, rx, ry = rx) {
    const rt = this.rts.get(name) || (this.get(name), this.rts.get(name)), n = rt.width; this.px ||= new Map();
    if (!this.px.has(name)) { const d = new Uint8Array(n * n * 4); this.renderer.readRenderTargetPixels(rt, 0, 0, n, n, d); this.px.set(name, d); }
    const t = new THREE.DataTexture(this.px.get(name), n, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.repeat.set(rx, ry); t.needsUpdate = true; return t;
  },
  rts: new Map(),
  /** 取一组贴图 { map, normalMap, orm } */
  get(name) {
    if (this.cache.has(name)) return this.cache.get(name);
    const size = SIZE[name] || 1024;
    const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: BAKE_LIB + SURF[name] + MAIN, uniforms: { uOut: { value: 0 } }, depthTest: false, depthWrite: false });
    const map = this._rt(size, { colorSpace: THREE.SRGBColorSpace }), orm = this._rt(size), nor = this._rt(size);
    const h = this._rt(size, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter });
    this._draw(mat, map); mat.uniforms.uOut.value = 1; this._draw(mat, orm); mat.uniforms.uOut.value = 2; this._draw(mat, h);
    this.nmat.uniforms.tH.value = h.texture; this.nmat.uniforms.uTexel.value = 1 / size; this.nmat.uniforms.uStrength.value = STRENGTH[name] * size / 1024;
    this._draw(this.nmat, nor);
    this.rts.set(name, nor); h.dispose(); mat.dispose();
    const set = { map: map.texture, normalMap: nor.texture, orm: orm.texture };
    this.cache.set(name, set);
    return set;
  },
};

/*
 * 三向投影材质：不依赖 UV，直接按空间坐标贴图，石块、墙体、布料都没有拉伸。
 *  scale  每米平铺次数；space 'world' 固定在世界里，'object' 跟随物体（可用于骨骼蒙皮）
 *  macro  大尺度明暗变化，消除重复感；swap 让木纹沿 Y 轴走
 */
const matCache = new Map();
export function pbrMat(name, { scale = 0.5, space = 'object', color = '#ffffff', normal = 1, rough = 1, macro = 0.25, side = THREE.FrontSide, vertexColors = false, dirt = 0, sheen = 0, wind = 0, unique = false, metal = 1, key = '' } = {}) {
  const k = [name, scale, space, color, normal, rough, macro, side, vertexColors, dirt, sheen, wind, metal, key].join('|');
  if (!unique && matCache.has(k)) return matCache.get(k);
  const set = PBR.get(name);
  const m = new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: name === 'bronze' ? 1 : 0, side, vertexColors });
  const U = { tA: { value: set.map }, tN: { value: set.normalMap }, tO: { value: set.orm }, uTri: { value: new THREE.Vector4(scale, normal, rough, macro) }, uDirt: { value: dirt }, uSheen: { value: sheen }, uTimeW: PBR_TIME, uWind: { value: wind }, uMetal: { value: metal } };
  m.userData.u = U; m.userData.shared = !unique;
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vPP; varying vec3 vPN; varying vec3 vWP2; uniform float uTimeW, uWind;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        { vec4 pp = vec4(position, 1.); vec3 nn = normal;
        #ifdef USE_INSTANCING
          mat3 im = mat3(instanceMatrix);
          ${space === 'world' ? 'pp = instanceMatrix * pp; nn = normalize(im * (nn / vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2]))));' : 'pp.xyz = pp.xyz * vec3(length(im[0]), length(im[1]), length(im[2])) + fract(instanceMatrix[3].xyz * 7.13) * 9.;'}
        #endif
        ${space === 'world' ? 'pp = modelMatrix * pp; nn = normalize(mat3(modelMatrix) * nn);' : ''}
        vPP = pp.xyz; vPN = nn; }
        if (uWind > 0.) { vec4 w0 = modelMatrix * vec4(position, 1.); float k = uWind * smoothstep(1.05, .1, position.y) * smoothstep(.0, .3, position.y + .3);
          transformed.xz += vec2(sin(uTimeW * 2.1 + w0.x * 1.7 + position.y * 6.), cos(uTimeW * 1.7 + w0.z * 1.9 + position.x * 9.)) * .022 * k; }`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 wq = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          wq = instanceMatrix * wq;
        #endif
        vWP2 = (modelMatrix * wq).xyz; }`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vPP; varying vec3 vPN; varying vec3 vWP2; uniform sampler2D tA, tN, tO; uniform vec4 uTri; uniform float uDirt, uSheen, uMetal; vec3 triW; vec3 triO;
      #ifndef USE_NORMALMAP_OBJECTSPACE
      uniform mat3 normalMatrix;
      #endif
      float hN(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(mix(mix(hN(i), hN(i+vec3(1,0,0)), f.x), mix(hN(i+vec3(0,1,0)), hN(i+vec3(1,1,0)), f.x), f.y), mix(mix(hN(i+vec3(0,0,1)), hN(i+vec3(1,0,1)), f.x), mix(hN(i+vec3(0,1,1)), hN(i+vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <map_fragment>', `
        triW = pow(abs(normalize(vPN)), vec3(6.)); triW /= triW.x + triW.y + triW.z;
        vec3 tp = vPP * uTri.x;
        vec3 ta = texture2D(tA, tp.zy).rgb * triW.x + texture2D(tA, tp.xz).rgb * triW.y + texture2D(tA, tp.xy).rgb * triW.z;
        triO = texture2D(tO, tp.zy).rgb * triW.x + texture2D(tO, tp.xz).rgb * triW.y + texture2D(tO, tp.xy).rgb * triW.z;
        float mac = n3(vWP2 * .33) * .6 + n3(vWP2 * 1.4) * .4;
        diffuseColor.rgb *= ta * (1. + (mac - .5) * 2. * uTri.w) * mix(1., triO.r, .6);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(roughness * triO.g * uTri.z, .05, 1.);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalness * triO.b * uMetal;')
      .replace('#include <normal_fragment_maps>', `{
        vec3 on = normalize(vPN);
        vec3 x1 = texture2D(tN, tp.zy).xyz * 2. - 1., y1 = texture2D(tN, tp.xz).xyz * 2. - 1., z1 = texture2D(tN, tp.xy).xyz * 2. - 1.;
        vec3 dn = vec3(0., x1.y, x1.x) * triW.x + vec3(y1.x, 0., y1.y) * triW.y + vec3(z1.x, z1.y, 0.) * triW.z;
        dn -= on * dot(dn, on);
        ${space === 'world' ? 'vec3 vd = (viewMatrix * vec4(dn, 0.)).xyz;' : 'vec3 vd = normalMatrix * dn;'}
        normal = normalize(normal + vd * uTri.y * faceDirection);
        if (uDirt > 0.) { float dk = smoothstep(uDirt, 0., ${space === 'world' ? 'vWP2.y' : 'vPP.y'}) * (.55 + .45 * mac); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.42, .27, .155), dk * .6); }
      }`)
      .replace('#include <opaque_fragment>', `
        if (uSheen > 0.) { float fz = pow(1. - saturate(dot(normal, normalize(vViewPosition))), 3.5); outgoingLight += diffuseColor.rgb * fz * uSheen * (reflectedLight.indirectDiffuse + reflectedLight.directDiffuse * .5) * 3.; }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'tri|' + space;
  if (!unique) matCache.set(k, m);
  return m;
}
export const PBR_TIME = { value: 0 };
