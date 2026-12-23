import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { PBR, PBR_TIME } from './pbr.js';
import { SKY_LUT_GLSL } from '../world/sky.js';

/*
 * 渲染管线：
 *   场景（HDR + MSAA + 深度）→ 接触阴影 AO（半分辨率）→ 空气透视 / 贴地沙尘 / 体积光
 *   → 泛光 → 电影化调色（自动曝光、AgX 色调映射、暗角、颗粒、热浪、霜冻……）
 */
const VS = /* glsl */`varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`;
const DEPTH = /* glsl */`
uniform sampler2D tDepth; uniform mat4 uProjInv; uniform vec2 uNF;
float rawD(vec2 uv){ return texture2D(tDepth, uv).r; }
float linD(float d){ return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
vec3 viewPos(vec2 uv, float d){ vec4 p = uProjInv * vec4(uv * 2. - 1., d * 2. - 1., 1.); return p.xyz / p.w; }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }`;

const AO_FS = /* glsl */`varying vec2 vUv; ${DEPTH} uniform vec2 uTexel; uniform float uRadius, uProjY, uFrame;
void main(){
  float d = rawD(vUv); if (d >= 1.) { gl_FragColor = vec4(1., 1., 0., 1.); return; }
  vec3 p = viewPos(vUv, d); float z = -p.z;
  vec3 r = viewPos(vUv + vec2(uTexel.x, 0.), rawD(vUv + vec2(uTexel.x, 0.))), l = viewPos(vUv - vec2(uTexel.x, 0.), rawD(vUv - vec2(uTexel.x, 0.)));
  vec3 u = viewPos(vUv + vec2(0., uTexel.y), rawD(vUv + vec2(0., uTexel.y))), b = viewPos(vUv - vec2(0., uTexel.y), rawD(vUv - vec2(0., uTexel.y)));
  vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l, dy = abs(u.z - p.z) < abs(p.z - b.z) ? u - p : p - b;
  vec3 n = normalize(cross(dx, dy));
  float R = uRadius * clamp(z * .06, .45, 3.5), px = min(R * uProjY / z, .22);
  float a0 = ign(gl_FragCoord.xy) * 6.2831853, occ = 0.; const int N = 14;
  float asp = uTexel.x / uTexel.y;
  for (int i = 0; i < N; i++) {
    float f = (float(i) + .5) / float(N), a = a0 + float(i) * 2.399963; vec2 o = vec2(cos(a) * asp, sin(a)) * px * f * f;
    if (length(o / uTexel) < 1.) o = normalize(o / uTexel) * uTexel * 1.5;
    float sd = rawD(vUv + o); if (sd >= 1.) continue; vec3 s = viewPos(vUv + o, sd) - p; float L = length(s);
    occ += max(0., dot(n, s) / (L + 1e-4) - .1 - z * .0006) * smoothstep(R * 1.6, R * .2, L);
  }
  gl_FragColor = vec4(clamp(1. - occ * 2.1 / float(N), 0., 1.), z, 0., 1.);
}`;
const AOBLUR_FS = /* glsl */`varying vec2 vUv; uniform sampler2D tAO; uniform vec2 uTexel;
void main(){ vec2 c = texture2D(tAO, vUv).rg; float s = 0., w = 0.;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { vec2 q = texture2D(tAO, vUv + vec2(x, y) * uTexel).rg; float k = exp(-abs(q.g - c.g) / (c.g * .03 + .02)); s += q.r * k; w += k; }
  gl_FragColor = vec4(s / w, c.g, 0., 1.); }`;

/* 空气透视：雾色直接取自大气查找表，远山会随太阳方位呈现正确的冷暖 */
const COMP_FS = /* glsl */`varying vec2 vUv; uniform sampler2D tScene, tAO, tLut, tShaft; ${DEPTH} ${SKY_LUT_GLSL}
uniform mat4 uCamW; uniform vec3 uCam; uniform float uFogD, uFogH, uGround, uDust, uTime, uAOAmt, uShaft; uniform vec3 uDustCol, uShaftCol; uniform bool uAtmo;
float hn(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(mix(mix(hn(i), hn(i+vec3(1,0,0)), f.x), mix(hn(i+vec3(0,1,0)), hn(i+vec3(1,1,0)), f.x), f.y), mix(mix(hn(i+vec3(0,0,1)), hn(i+vec3(1,0,1)), f.x), mix(hn(i+vec3(0,1,1)), hn(i+vec3(1,1,1)), f.x), f.y), f.z); }
void main(){
  vec3 c = texture2D(tScene, vUv).rgb; c = min(max(c, 0.), vec3(80.));
  float d = rawD(vUv);
  if (uAtmo) {
    vec3 vp = viewPos(vUv, min(d, .9999999)); vec3 dir = normalize(mat3(uCamW) * vp); float dist = d >= 1. ? 30000. : length(vp);
    if (d < 1.) {
      float ao = texture2D(tAO, vUv).r; ao = mix(1., ao, uAOAmt * smoothstep(400., 60., dist));
      c *= mix(vec3(ao), vec3(1.), vec3(.12, .06, .03) * (1. - ao));
      float h0 = uCam.y - uGround, k = dir.y * dist / uFogH; float od = uFogD * dist * exp(-max(h0, 0.) / uFogH) * (abs(k) > 1e-3 ? (1. - exp(-k)) / k : 1.);
      float f = 1. - exp(-od); vec3 fd = normalize(vec3(dir.x, max(dir.y, .035), dir.z));
      c = mix(c, skyLut(tLut, fd), f * vec3(.94, .97, 1.));
    }
    if (uDust > .001) { /* 贴地流沙与沙暴：几步光线步进的动态浓度 */
      float md = min(dist, 160.), a = 0.; float j = ign(gl_FragCoord.xy + fract(uTime) * 60.);
      for (int i = 0; i < 9; i++) { float t = md * pow((float(i) + j) / 9., 1.6); vec3 q = uCam + dir * t; float h = max(q.y - uGround, 0.);
        float n = n3(vec3(q.x * .05 - uTime * .55, h * .16, q.z * .05 + uTime * .12)) * n3(vec3(q.x * .17 - uTime * 1.7, h * .4, q.z * .17)) * 2.6;
        a += n * exp(-h / mix(1.4, 34., uDust)) * md / 9.; }
      a = 1. - exp(-a * mix(.006, .055, uDust) * min(uDust * 4., 1.)); c = mix(c, uDustCol, a);
    }
  }
  c += texture2D(tShaft, vUv).rgb * uShaft * uShaftCol;
  gl_FragColor = vec4(c, 1.);
}`;
const SHAFT_FS = /* glsl */`varying vec2 vUv; uniform sampler2D tScene, tDepth; uniform vec2 uSunUv; uniform float uAsp;
void main(){ vec2 dv = (uSunUv - vUv) / 40.; vec2 p = vUv + dv * fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(.0671, .00584)))); float s = 0., w = 1.;
  for (int i = 0; i < 40; i++) { if (p.x > 0. && p.x < 1. && p.y > 0. && p.y < 1.) { float sky = step(1., texture2D(tDepth, p).r); vec2 q = (p - uSunUv) * vec2(uAsp, 1.); s += sky * exp(-dot(q, q) * 9.) * min(dot(texture2D(tScene, p).rgb, vec3(.33)), 5.) * w; } w *= .965; p += dv; }
  gl_FragColor = vec4(vec3(s / 40.), 1.); }`;

const FINAL_FS = /* glsl */`
uniform sampler2D tDiffuse; uniform float uTime, uVignette, uGrain, uAberr, uDesat, uRed, uFlash, uGlitch, uHaze, uFrost, uExposure, uWarm, uBlink, uSharp; uniform vec2 uRes, uMotion;
uniform vec3 uTint; varying vec2 vUv;
float h(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
/* AgX（Troy Sobotka）近似拟合：高光柔和去饱和，不会像 ACES 那样发橙 */
vec3 agx(vec3 v){
  v = mat3(.842479062253094, .0423282422610123, .0423756549057051, .0784335999999992, .878468636469772, .0784336, .0792237451477643, .0791661274605434, .879142973793104) * v;
  v = clamp((log2(max(v, 1e-10)) + 12.47393) / 16.5, 0., 1.); vec3 x2 = v * v, x4 = x2 * x2;
  v = 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + .4298 * x2 + .1191 * v - .00232;
  /* 胶片观感：提高对比与饱和 */
  float l = dot(v, vec3(.2126, .7152, .0722)); v = pow(max(v, 0.), vec3(1.34)); l = pow(l, 1.34); v = l + (v - l) * 1.14;
  v = mat3(1.19687900512017, -.0528968517574562, -.0529716355144438, -.0980208811401368, 1.15190312990417, -.0980434501171241, -.0990297440797205, -.0989611768448433, 1.15107367264116) * v;
  return clamp(v, 0., 1.);
}
void main(){
  vec2 uv = vUv;
  if (uHaze > 0.) { float m = smoothstep(.72, .2, uv.y); uv += (vec2(vn(vec2(uv.x * 40., uv.y * 70. - uTime * 2.4)), vn(vec2(uv.x * 44. + 9., uv.y * 60. - uTime * 2.))) - .5) * .0055 * uHaze * m; }
  if (uGlitch > 0.) { float line = floor(uv.y * 48.), g = step(1. - uGlitch * .35, h(vec2(line, floor(uTime * 24.)))); uv.x += (h(vec2(line, uTime)) - .5) * .12 * g * uGlitch; }
  vec2 d = uv - .5; float r = length(d), ab = uAberr + uGlitch * .01; vec3 c;
  c.r = texture2D(tDiffuse, uv - d * ab * r * 3.).r; c.g = texture2D(tDiffuse, uv).g; c.b = texture2D(tDiffuse, uv + d * ab * r * 3.).b;
  if (dot(uMotion, uMotion) > 1e-7) { vec3 s = c; for (int i = 1; i < 7; i++) s += texture2D(tDiffuse, uv + uMotion * (float(i) / 6. - .5)).rgb; c = s / 7.; }
  /* 轻微锐化，抵消 MSAA 解析的柔化 */
  vec2 t = 1. / uRes; vec3 nb = (texture2D(tDiffuse, uv + vec2(t.x, 0.)).rgb + texture2D(tDiffuse, uv - vec2(t.x, 0.)).rgb + texture2D(tDiffuse, uv + vec2(0., t.y)).rgb + texture2D(tDiffuse, uv - vec2(0., t.y)).rgb) * .25;
  c = max(c + clamp((c - nb) * uSharp, -.12, .12), 0.);
  c *= uExposure * uTint; c *= mix(vec3(1.), vec3(1.05, 1., .93), uWarm);
  c *= mix(1., .34, uVignette * smoothstep(.28, .95, r));
  c = agx(c * 1.5);
  float l = dot(c, vec3(.299, .587, .114));
  c = mix(c, l * vec3(1.06, .9, .7), uDesat);
  c = mix(c, vec3(l * 1.25 + .12, l * .34, l * .14), uRed * (.35 + .4 * smoothstep(.2, .7, r)));
  if (uFrost > 0.) { float n = vn(uv * vec2(uRes.x / uRes.y, 1.) * 26.) * .5 + vn(uv * 90.) * .3 + vn(uv * 210.) * .2; float cr = abs(vn(uv * vec2(60., 34.)) - .5) * 2.; float e = smoothstep(.42, .86, r + (n - .5) * .34 + uFrost * .1); c = mix(c, vec3(.74, .86, .96) * (.72 + .4 * cr), e * uFrost * .8); }
  c += (h(gl_FragCoord.xy + fract(uTime) * 917.) - .5) * uGrain * (1.15 - l);
  if (uBlink > 0.) { float e = mix(.8, 0., uBlink); c *= smoothstep(e + .07, e - .07, abs(d.y) + d.x * d.x * .25 * uBlink); }
  c = mix(c, vec3(1.), clamp(uFlash, 0., 1.));
  gl_FragColor = vec4(c, 1.);
}`;

export class Engine {
  constructor(container) {
    const r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', depth: false, stencil: false });
    this.renderer = r;
    this.hq = true;
    this.pixelRatio = Math.min(devicePixelRatio, 1.5);
    r.setPixelRatio(this.pixelRatio); r.setSize(innerWidth, innerHeight);
    r.outputColorSpace = THREE.LinearSRGBColorSpace; // 色调映射与显示编码都在最终着色器里完成
    r.toneMapping = THREE.NoToneMapping; r.toneMappingExposure = 1;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap; r.info.autoReset = false;
    container.appendChild(r.domElement);
    PBR.init(r);

    this.camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 40000);
    this.camera.rotation.order = 'YXZ';
    this.baseFov = 65; this.fovKick = 0;
    this.scene = new THREE.Scene();
    this.pmrem = new THREE.PMREMGenerator(r);
    this.sky = null; this.stats = { fps: 60, ms: 16 };
    /* 大气参数，由场景每帧写入 */
    this.air = { density: 0.0004, height: 220, ground: 0, dust: 0, ao: 1, shaft: 0.5, dustCol: new THREE.Color(0.5, 0.36, 0.22), sun: null, sunCol: new THREE.Color(1, 0.9, 0.7) };

    const u = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
    const M = (fs, un) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms: u(un), depthTest: false, depthWrite: false });
    const D = { tDepth: null, uProjInv: new THREE.Matrix4(), uNF: new THREE.Vector2() };
    this.mAO = M(AO_FS, { ...D, uTexel: new THREE.Vector2(), uRadius: 0.7, uProjY: 1, uFrame: 0 });
    this.mBlur = M(AOBLUR_FS, { tAO: null, uTexel: new THREE.Vector2() });
    this.mShaft = M(SHAFT_FS, { tScene: null, tDepth: null, uSunUv: new THREE.Vector2(), uAsp: 1 });
    this.mComp = M(COMP_FS, { ...D, tScene: null, tAO: null, tLut: null, tShaft: null, uCamW: new THREE.Matrix4(), uCam: new THREE.Vector3(), uFogD: 0, uFogH: 200, uGround: 0, uDust: 0, uTime: 0, uAOAmt: 1, uShaft: 0, uDustCol: new THREE.Color(), uShaftCol: new THREE.Color(), uAtmo: false });
    this.mFinal = M(FINAL_FS, { tDiffuse: null, uTime: 0, uVignette: 0.5, uGrain: 0.03, uAberr: 0.0005, uDesat: 0, uTint: new THREE.Color(1, 1, 1), uRed: 0, uFlash: 0, uGlitch: 0, uHaze: 0, uFrost: 0, uExposure: 1, uWarm: 0.5, uBlink: 0, uSharp: 0.35, uRes: new THREE.Vector2(1, 1), uMotion: new THREE.Vector2() });
    this.fx = this.mFinal.uniforms;
    this._fsScene = new THREE.Scene(); this._fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._fsq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this._fsq.frustumCulled = false; this._fsScene.add(this._fsq);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.75, 1.1);
    this.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); this.black.needsUpdate = true;
    this._makeTargets();

    this.shake = 0; this._off = new THREE.Vector3(); this._pq = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._t = 0;
    addEventListener('resize', () => this.resize());
  }

  _makeTargets() {
    const w = Math.max(2, Math.round(innerWidth * this.pixelRatio)), h = Math.max(2, Math.round(innerHeight * this.pixelRatio));
    for (const k of ['rtScene', 'rtMain', 'rtAO', 'rtAO2', 'rtShaft']) if (this[k]) { if (this[k].depthTexture) this[k].depthTexture.dispose(); this[k].dispose(); }
    const H = THREE.HalfFloatType, hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    this.rtScene = new THREE.WebGLRenderTarget(w, h, { type: H, samples: this.hq ? 4 : 0, depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType) });
    this.rtMain = new THREE.WebGLRenderTarget(w, h, { type: H, depthBuffer: false });
    this.rtAO = new THREE.WebGLRenderTarget(hw, hh, { type: H, depthBuffer: false }); this.rtAO2 = this.rtAO.clone();
    this.rtShaft = new THREE.WebGLRenderTarget(Math.ceil(w / 4), Math.ceil(h / 4), { type: H, depthBuffer: false });
    this.bloom.setSize(w, h);
    this.fx.uRes.value.set(w, h);
    this.W = w; this.H = h;
  }
  setQuality(hq) {
    this.hq = hq; this.pixelRatio = hq ? Math.min(devicePixelRatio, 1.5) : 0.8;
    this.resize();
  }
  resize() {
    this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.pixelRatio); this.renderer.setSize(innerWidth, innerHeight);
    this._makeTargets();
  }
  setScene(scene, sky = null) { this.scene = scene; this.sky = sky; if (sky) sky._envT = 0; }

  resetFX() {
    const f = this.fx;
    f.uVignette.value = 0.5; f.uGrain.value = 0.03; f.uAberr.value = 0.0005; f.uDesat.value = 0; f.uWarm.value = 0.5; f.uBlink.value = 0;
    f.uTint.value.setRGB(1, 1, 1); f.uRed.value = 0; f.uFlash.value = 0; f.uGlitch.value = 0; f.uHaze.value = 0; f.uFrost.value = 0;
    this.shake = 0; this.fovKick = 0; this.renderer.toneMappingExposure = 1; this.bloom.strength = 0.32;
    Object.assign(this.air, { density: 0.0004, height: 220, ground: 0, dust: 0, ao: 1, shaft: 0.5, sun: null });
  }
  _pass(mat, rt) { this._fsq.material = mat; this.renderer.setRenderTarget(rt); this.renderer.render(this._fsScene, this._fsCam); }

  render(dt, time) {
    const r = this.renderer, cam = this.camera, A = this.air, fx = this.fx; r.info.reset();
    fx.uTime.value = time % 1000; PBR_TIME.value = time; this._t += dt;
    const fov = this.baseFov + this.fovKick; if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    // 镜头震动：连续噪声而不是逐帧随机，更像真实的震颤
    const s = this.shake, T = this._t; this._off.set(0, 0, 0); let roll = 0;
    if (s > 0.0001) { this._off.set(Math.sin(T * 41) + Math.sin(T * 67.3), Math.sin(T * 53.7) + Math.sin(T * 38.1), Math.sin(T * 47.9)).multiplyScalar(s * 0.28); roll = (Math.sin(T * 31) + Math.sin(T * 23.7)) * s * 0.02; }
    cam.position.add(this._off); cam.rotateZ(roll); cam.updateMatrixWorld();

    if (this.sky) this.sky.render(r, dt, this.pmrem, this.scene);
    r.setRenderTarget(this.rtScene); r.render(this.scene, cam);

    const atmo = !!this.sky && !this.sky.space, P = cam.projectionMatrixInverse, dep = this.rtScene.depthTexture;
    const setD = m => { m.uniforms.tDepth.value = dep; m.uniforms.uProjInv.value.copy(P); m.uniforms.uNF.value.set(cam.near, cam.far); };
    if (atmo && this.hq) {
      setD(this.mAO); this.mAO.uniforms.uTexel.value.set(1 / this.W, 1 / this.H); this.mAO.uniforms.uProjY.value = cam.projectionMatrix.elements[5] * 0.5;
      this._pass(this.mAO, this.rtAO);
      this.mBlur.uniforms.tAO.value = this.rtAO.texture; this.mBlur.uniforms.uTexel.value.set(1 / this.rtAO.width, 1 / this.rtAO.height); this._pass(this.mBlur, this.rtAO2);
    }
    const c = this.mComp.uniforms; setD(this.mComp);
    let shaft = 0;
    if (atmo && A.sun && A.shaft > 0) {
      const v = this._v.copy(A.sun).multiplyScalar(1000).add(cam.position).project(cam);
      if (v.z < 1 && Math.abs(v.x) < 1.6 && Math.abs(v.y) < 1.6) {
        shaft = A.shaft * (1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(v.x), Math.abs(v.y)), 0.9, 1.6));
        const m = this.mShaft.uniforms; m.tScene.value = this.rtScene.texture; m.tDepth.value = dep; m.uSunUv.value.set(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5); m.uAsp.value = cam.aspect; this._pass(this.mShaft, this.rtShaft);
      }
    }
    c.tScene.value = this.rtScene.texture; c.tAO.value = this.rtAO2.texture; c.tLut.value = atmo ? this.sky.lutRT.texture : this.black; c.tShaft.value = shaft ? this.rtShaft.texture : this.black;
    c.uCamW.value.copy(cam.matrixWorld); c.uCam.value.copy(cam.position); c.uFogD.value = A.density; c.uFogH.value = A.height; c.uGround.value = A.ground; c.uDust.value = A.dust; c.uTime.value = time % 1000;
    c.uAOAmt.value = this.hq ? A.ao : 0; c.uShaft.value = shaft; c.uShaftCol.value.copy(A.sunCol); c.uDustCol.value.copy(A.dustCol); c.uAtmo.value = atmo;
    this._pass(this.mComp, this.rtMain);
    this.bloom.render(r, null, this.rtMain, dt, false);

    // 转动镜头时的轻微动态模糊
    const q = this._pq.invert().premultiply(cam.quaternion); fx.uMotion.value.set(0, 0);
    if (dt > 0 && this.hq && q.w > 0.995) fx.uMotion.value.set(THREE.MathUtils.clamp(q.y * 0.35, -0.02, 0.02), THREE.MathUtils.clamp(-q.x * 0.35, -0.02, 0.02));
    this._pq.copy(cam.quaternion);
    fx.tDiffuse.value = this.rtMain.texture; fx.uExposure.value = r.toneMappingExposure;
    // 低画质没有多重采样：关掉色差与锐化，避免细边出现彩色锯齿
    const ab = fx.uAberr.value; fx.uSharp.value = this.hq ? 0.35 : 0; if (!this.hq) fx.uAberr.value = 0;
    this._pass(this.mFinal, null); fx.uAberr.value = ab;
    cam.position.sub(this._off); if (roll) cam.rotateZ(-roll);
  }
}
