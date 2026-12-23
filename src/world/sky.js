import * as THREE from 'three';
import { GLSL_NOISE, clamp, smoothstep, lerp } from '../core/utils.js';

/*
 * 物理大气：瑞利 + 米氏 + 臭氧单次散射，外加多次散射近似。
 * 每帧把整个天空烘进一张 256×128 的查找表，同时供给：
 *   天空穹顶、地面的空气透视（后期）、环境反射光（PMREM）、湖面反射。
 * 最多三颗太阳同时参与散射，所以"三日凌空"的天光也是算出来的。
 */
const ATMO = /* glsl */`
const float RG = 6360., RT = 6440.;
uniform vec3 uSunDir[3]; uniform vec3 uSunCol[3]; uniform float uSunInt[3];
uniform float uMie, uHeat; uniform vec3 uNight;
const vec3 bR = vec3(5.8, 13.5, 33.1) * 1e-3; const vec3 bO = vec3(.65, 1.88, .085) * 1e-3;
vec3 mieExt(){ return mix(vec3(1., 1.12, 1.32), vec3(1., 1.5, 2.3), uHeat) * uMie; }
vec3 mieSca(){ return mix(vec3(.96, .9, .8), vec3(.95, .62, .34), uHeat) * mieExt(); }
vec2 sphere(vec3 o, vec3 d, float r){ float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c; if (h < 0.) return vec2(-1.); h = sqrt(h); return vec2(-b - h, -b + h); }
vec3 dens(float h){ return vec3(exp(-h / 8.), exp(-h / 1.25), max(0., 1. - abs(h - 25.) / 15.)); }
vec3 sunT(vec3 p, vec3 l){
  vec2 g = sphere(p, l, RG); if (g.x > 0.) return vec3(0.);
  float t = sphere(p, l, RT).y, dt = t / 6.; vec3 od = vec3(0.);
  for (int i = 0; i < 6; i++) { float x = (float(i) + .5) / 6.; vec3 q = p + l * t * x * x; od += dens(max(length(q) - RG, 0.)) * dt * 2. * x; }
  return exp(-(bR * od.x + mieExt() * od.y + bO * od.z));
}
vec3 scatter(vec3 d){
  vec3 o = vec3(0., RG + .35, 0.);
  vec2 g = sphere(o, d, RG); float t = sphere(o, d, RT).y; if (g.x > 0.) t = min(t, g.x);
  vec3 L = vec3(0.), od = vec3(0.); float prev = 0.;
  const int N = 20;
  for (int i = 0; i < N; i++) {
    float x = (float(i) + 1.) / float(N); float tt = t * x * x, dt = tt - prev; vec3 p = o + d * (prev + dt * .5); prev = tt;
    float h = max(length(p) - RG, 0.); vec3 r = dens(h); od += r * dt;
    vec3 T = exp(-(bR * od.x + mieExt() * od.y + bO * od.z));
    for (int s = 0; s < 3; s++) { if (uSunInt[s] <= .001) continue;
      float mu = dot(d, uSunDir[s]); vec3 st = sunT(p, uSunDir[s]) * uSunCol[s] * uSunInt[s];
      float pr = .0597 * (1. + mu * mu), gg = .76, pm = .1194 * (1. - gg * gg) * (1. + mu * mu) / ((2. + gg * gg) * pow(1. + gg * gg - 2. * gg * mu, 1.5));
      float up = smoothstep(-.16, .25, uSunDir[s].y);
      vec3 ms = (bR * r.x + mieSca() * r.y) * .042 * up * uSunCol[s] * uSunInt[s] * mix(vec3(1., .62, .38), vec3(1.), smoothstep(-.05, .3, uSunDir[s].y));
      L += T * dt * (st * (bR * r.x * pr + mieSca() * r.y * pm) + ms);
    }
  }
  return L * 17. * mix(vec3(1.), vec3(.92, .40, .15) * .62, uHeat) + uNight * (.35 + .65 * exp(-max(d.y, 0.) * 5.));
}
`;
export const SKY_LUT_GLSL = /* glsl */`
vec2 lutUV(vec3 d){ float el = asin(clamp(d.y, -1., 1.)) / 1.5708; return vec2(atan(d.x, d.z) / 6.2831853 + .5, .5 + .5 * sign(el) * sqrt(abs(el))); }
vec3 skyLut(sampler2D t, vec3 d){ return textureLod(t, lutUV(d), 0.).rgb; }
`;
const QVS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const LUT_FS = /* glsl */`varying vec2 vUv; ${ATMO}
void main(){ float az = (vUv.x - .5) * 6.2831853, v = vUv.y * 2. - 1., el = sign(v) * v * v * 1.5708;
  gl_FragColor = vec4(scatter(normalize(vec3(cos(el) * sin(az), max(sin(el), -.02), cos(el) * cos(az)))), 1.); }`;

const CLOUDS = /* glsl */`
uniform float uCloud, uTime; uniform vec3 uCloudSun, uCloudAmb;
float cd(vec2 p, float cov){ vec2 q = p + vec2(fbm(p * .7 + 3.), fbm(p * .7 + 9.)) * 1.1; float n = fbm(q * vec2(.85, 1.25) + uTime * .004) * .62 + fbm(q * 3.7 - uTime * .006) * .26 + fbm(q * 11.) * .12; return smoothstep(1. - cov, 1. - cov + .42, n); }
vec4 clouds(vec3 d, vec3 sd){
  if (d.y < .012 || uCloud < .01) return vec4(0.);
  vec2 p = d.xz / (d.y + .16) * 3.1 + uTime * .006; vec2 sp = normalize(sd.xz + 1e-4) * .11;
  float a = cd(p, uCloud); if (a < .002) return vec4(0.);
  float sh = cd(p + sp, uCloud) * .6 + cd(p + sp * 2.4, uCloud) * .4;
  float mu = max(dot(d, sd), 0.); float fw = pow(mu, 9.) * 1.5 + pow(mu, 90.) * 3.;
  vec3 c = uCloudSun * (exp(-sh * 2.7) * (.85 + fw * exp(-a * 2.2)) + .06) + uCloudAmb * (1.15 - .45 * a);
  return vec4(c, a * .92 * smoothstep(.012, .16, d.y));
}`;

const frag = /* glsl */`
uniform sampler2D uLut; uniform float uStars, uSpace; uniform float uSunSize[3]; uniform vec4 uFly[4]; uniform float uSunVis[3];
uniform vec3 uSunDir[3]; uniform vec3 uSunCol[3]; uniform float uSunInt[3]; uniform vec3 uSunTr[3];
varying vec3 vDir;
${GLSL_NOISE}
${SKY_LUT_GLSL}
${CLOUDS}
void main(){
  vec3 d = normalize(vDir); float h = d.y;
  vec3 col = uSpace > .5 ? vec3(.0006, .0008, .002) : skyLut(uLut, d);
  if (uStars > .001 && (h > -.06 || uSpace > .5)) {
    float vis = uStars * max(uSpace, smoothstep(-.02, .3, h));
    for (int k = 0; k < 2; k++) {
      vec3 sd = d * (k == 0 ? 170. : 340.), id = floor(sd), f = fract(sd) - .5; float r = hash13(id + float(k) * 31.); float th = k == 0 ? .987 : .978;
      if (r > th) { vec3 off = (vec3(hash13(id + 1.7), hash13(id + 2.3), hash13(id + 3.1)) - .5) * .5; float dd = length(f - off);
        float tw = mix(.55 + .45 * sin(uTime * (2. + r * 9.) + r * 900.), 1., max(uSpace, h)); float mag = pow((r - th) / (1. - th), 3.);
        col += mix(vec3(.62, .76, 1.), vec3(1., .78, .55), hash13(id + 9.)) * smoothstep(k == 0 ? .16 : .24, 0., dd) * (mag * 6. + .05) * tw * vis; }
    }
    /* 银河：多层星云 + 暗尘带 */
    vec3 gal = normalize(vec3(.35, .55, .76)), gx = normalize(cross(gal, vec3(0., 1., 0.))), gy = cross(gal, gx);
    float lat = dot(d, gal), lon = atan(dot(d, gy), dot(d, gx)); vec2 gp = vec2(lon * 2.6, lat * 7.);
    float n1 = fbm(gp * 1.3 + 2.), n2 = fbm(gp * 3.4 + 11.), core = exp(-pow((lon - .6) * .8, 2.));
    float band = exp(-lat * lat * 26.), dust = smoothstep(.38, .72, fbm(gp * vec2(1.6, 2.6) + 20.) ) * exp(-lat * lat * 160.);
    vec3 mw = mix(vec3(.30, .38, .62), vec3(.92, .66, .46), core * .8) * band * (.25 + n1 * n1 * 1.6 + n2 * .35) * (.5 + core);
    col += (mw * (1. - dust * .85) + vec3(.5, .16, .22) * band * smoothstep(.62, .85, n2) * .35) * .13 * vis;
  }
  vec3 disc = vec3(0.); float cover = 0.;
  for (int i = 0; i < 3; i++) {
    if (uSunInt[i] <= 0.) continue;
    vec3 sdn = uSunDir[i]; float ang = acos(clamp(dot(d, sdn), -1., 1.)), sz = uSunSize[i];
    float dk = 1. - smoothstep(sz * .97, sz * 1.01, ang);
    vec3 tg = normalize(cross(sdn, vec3(0., 1., .001))), bt = cross(sdn, tg); vec2 sp = vec2(dot(d, tg), dot(d, bt)) / sz;
    float big = smoothstep(.05, .16, sz); float rr = clamp(ang / sz, 0., 1.), mu = sqrt(max(0., 1. - rr * rr));
    vec3 sc = uSunCol[i] * uSunInt[i] * uSunTr[i];
    if (big > 0.) { /* 巨日：米粒组织、黑子、临边昏暗、日珥 */
      vec2 q = sp / (mu * .5 + .5); float w = fbm(q * 3. + uTime * .03);
      float gr = fbm(q * 11. + w * 2. + uTime * .12), cell = abs(vnoise(q * 30. + w * 4. - uTime * .2) - .5) * 2.;
      float spot = smoothstep(.66, .78, fbm(q * 2.1 + 4. + uTime * .01));
      float I = (.55 + .6 * gr + .25 * cell) * mix(1., .16, spot) * pow(mu, .55);
      vec3 hot = mix(vec3(1., .16, .02), vec3(1., .74, .36), smoothstep(.25, 1., I));
      disc += mix(sc * 26. * mix(.55, 1., mu), sc * hot * I * 2.6, big) * dk;
      float th = atan(sp.y, sp.x), out_ = max(ang - sz, 0.) / sz;
      float pr = fbm(vec2(th * 5., out_ * 9. - uTime * .22)) * fbm(vec2(th * 14. + 3., out_ * 5. - uTime * .1));
      disc += sc * vec3(1., .3, .08) * big * (1. - dk) * (exp(-out_ * 13.) * (.4 + 5. * pr) + exp(-out_ * 3.4) * .16);
    } else disc += sc * 26. * mix(.45, 1., mu) * dk;
    if (uSpace < .5) disc += sc * (exp(-max(ang - sz, 0.) * 26.) * .5 + exp(-ang * 7.) * .09) * mix(1., .4, big);
    cover = max(cover, dk);
  }
  for (int i = 0; i < 4; i++) {
    if (uFly[i].w <= 0.) continue;
    vec3 fd = normalize(uFly[i].xyz); float ang = acos(clamp(dot(d, fd), -1., 1.));
    vec3 tg = normalize(cross(fd, vec3(0., 1., .001))), bt = cross(fd, tg); vec2 sp = vec2(dot(d, tg), dot(d, bt));
    float ray = exp(-abs(sp.x) * 900.) * exp(-abs(sp.y) * 70.) + exp(-abs(sp.y) * 900.) * exp(-abs(sp.x) * 70.);
    disc += vec3(1., .93, .84) * uFly[i].w * (smoothstep(.0042, .002, ang) * 22. + exp(-ang * 190.) * 1.5 + exp(-ang * 26.) * .05 + ray * .8);
  }
  if (uSpace < .5) { vec4 cl = clouds(d, uSunDir[0]); col = mix(col, cl.rgb, cl.a); disc *= 1. - cl.a * .93; col += disc * smoothstep(-.012, .004, h); }
  else col += disc;
  gl_FragColor = vec4(min(col, vec3(60.)), 1.);
}`;
const vert = /* glsl */`varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.); gl_Position = p.xyww; }`;

/* 供环境光使用的等距柱状图：天空 + 云 + 被照亮的地面 */
const ENV_FS = /* glsl */`varying vec2 vUv; uniform sampler2D uLut; uniform vec3 uGroundLit; uniform vec3 uSunDir[3]; uniform vec3 uSunCol[3]; uniform float uSunInt[3], uSunSize[3];
${GLSL_NOISE}
${SKY_LUT_GLSL}
${CLOUDS}
void main(){ float az = (vUv.x - .5) * 6.2831853, el = (vUv.y - .5) * 3.14159265; vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 c = skyLut(uLut, vec3(d.x, max(d.y, 0.), d.z)); vec4 cl = clouds(d, uSunDir[0]); c = mix(c, cl.rgb, cl.a);
  for (int i = 0; i < 3; i++) { float big = smoothstep(.06, .2, uSunSize[i]); c += uSunCol[i] * uSunInt[i] * big * smoothstep(uSunSize[i] * 1.1, uSunSize[i] * .8, acos(clamp(dot(d, uSunDir[i]), -1., 1.))) * vec3(3., 1.5, .7); }
  gl_FragColor = vec4(mix(c, uGroundLit, smoothstep(.02, -.06, d.y)), 1.); }`;

export class Sky {
  constructor({ space = false } = {}) {
    this.space = space;
    this.suns = [0, 1, 2].map(() => ({ dir: new THREE.Vector3(0, 1, 0), size: 0.03, intensity: 0, color: new THREE.Color(1, 0.95, 0.88) }));
    this.fly = [0, 1, 2, 3].map(() => ({ dir: new THREE.Vector3(0, 1, 0), intensity: 0 }));
    this.params = { mie: 0.012, heat: 0, cloud: 0.42, stars: 0, night: 1 };
    this.lutRT = new THREE.WebGLRenderTarget(256, 128, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, wrapS: THREE.RepeatWrapping });
    this.equiRT = new THREE.WebGLRenderTarget(256, 128, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, wrapS: THREE.RepeatWrapping });
    this.equiRT.texture.mapping = THREE.EquirectangularReflectionMapping;
    const U = this.uniforms = {
      uLut: { value: this.lutRT.texture }, uStars: { value: 0 }, uTime: { value: 0 }, uSpace: { value: space ? 1 : 0 },
      uSunDir: { value: this.suns.map(s => s.dir) }, uSunCol: { value: this.suns.map(s => s.color) },
      uSunSize: { value: [0.03, 0.03, 0.03] }, uSunInt: { value: [0, 0, 0] }, uSunTr: { value: [0, 1, 2].map(() => new THREE.Vector3(1, 1, 1)) },
      uFly: { value: [0, 1, 2, 3].map(() => new THREE.Vector4()) },
      uMie: { value: 0.01 }, uHeat: { value: 0 }, uNight: { value: new THREE.Color() },
      uCloud: { value: 0.4 }, uCloudSun: { value: new THREE.Color() }, uCloudAmb: { value: new THREE.Color() }, uGroundLit: { value: new THREE.Color() },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: vert, fragmentShader: frag, side: THREE.BackSide, depthWrite: false });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = -10;
    this._s = new THREE.Scene(); this._c = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const q = o => new THREE.ShaderMaterial({ uniforms: U, vertexShader: QVS, depthTest: false, depthWrite: false, ...o });
    this._lutM = q({ fragmentShader: LUT_FS }); this._envM = q({ fragmentShader: ENV_FS });
    this._q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this._lutM); this._q.frustumCulled = false; this._s.add(this._q);
    this._envT = 0; this.envMap = null;
  }
  update(camera, time) {
    const u = this.uniforms, P = this.params;
    u.uTime.value = time;
    this.suns.forEach((s, i) => { u.uSunSize.value[i] = s.size; u.uSunInt.value[i] = s.intensity; sunTransmittance(s.dir.y, P.mie, P.heat, u.uSunTr.value[i], this.space); });
    this.fly.forEach((f, i) => u.uFly.value[i].set(f.dir.x, f.dir.y, f.dir.z, f.intensity));
    u.uMie.value = P.mie; u.uHeat.value = P.heat; u.uCloud.value = P.cloud;
    u.uStars.value = P.stars; u.uNight.value.setRGB(0.0035, 0.0052, 0.011).multiplyScalar(P.night);
    const s0 = this.suns[0], tr = u.uSunTr.value[0], up = smoothstep(-0.06, 0.12, s0.dir.y);
    u.uCloudSun.value.setRGB(tr.x * s0.color.r, tr.y * s0.color.g, tr.z * s0.color.b).multiplyScalar(s0.intensity * up * 1.5);
  }
  /** 每帧由引擎调用：刷新大气查找表，间隔地刷新环境光 */
  render(renderer, dt, pmrem, scene, ground, lightInt) {
    if (this.space) return;
    const prev = renderer.getRenderTarget(), u = this.uniforms;
    this._q.material = this._lutM; renderer.setRenderTarget(this.lutRT); renderer.render(this._s, this._c);
    this._envT -= dt;
    if (this._envT <= 0 || !this.envMap) {
      this._envT = 0.35;
      this._q.material = this._envM; renderer.setRenderTarget(this.equiRT); renderer.render(this._s, this._c);
      const rt = pmrem.fromEquirectangular(this.equiRT.texture, this.envMap);
      this.envMap = rt; scene.environment = rt.texture; scene.environmentIntensity = 1;
    }
    renderer.setRenderTarget(prev);
    void ground; void lightInt; void u;
  }
  dispose() { this.lutRT.dispose(); this.equiRT.dispose(); if (this.envMap) this.envMap.dispose(); this._lutM.dispose(); this._envM.dispose(); }
}

/* CPU 端用同一套系数算太阳光穿过大气后的颜色 */
export function sunTransmittance(sy, mie, heat, out = new THREE.Vector3(), space = false) {
  if (space) return out.set(1, 1, 1);
  const RG = 6360, RT = 6440, r0 = RG + 0.35, y = Math.max(sy, -0.03);
  const b = r0 * y, t = -b + Math.sqrt(b * b - r0 * r0 + RT * RT), N = 24;
  let r = 0, m = 0, o = 0;
  for (let i = 0; i < N; i++) {
    const x = (i + 0.5) / N, s = t * x * x, ds = t / N * 2 * x, h = Math.max(0, Math.sqrt(r0 * r0 + s * s + 2 * s * b) - RG);
    r += Math.exp(-h / 8) * ds; m += Math.exp(-h / 1.25) * ds; o += Math.max(0, 1 - Math.abs(h - 25) / 15) * ds;
  }
  const me = [1, lerp(1.12, 1.5, heat), lerp(1.32, 2.3, heat)], bR = [5.8e-3, 13.5e-3, 33.1e-3], bO = [0.65e-3, 1.88e-3, 0.085e-3];
  const f = i => Math.exp(-(bR[i] * r + me[i] * mie * m + bO[i] * o));
  return out.set(f(0), f(1), f(2));
}

export function dirFromAzEl(az, el, out = new THREE.Vector3()) {
  // az: 0=+z(南) 90=+x(东) 180=-z(北)；el: 仰角（弧度）
  return out.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
}

/* 根据太阳状态推导光照参数，并写回天空 */
const _tr = new THREE.Vector3();
export function atmosphere(sky, { heat = 0, cold = 0, dust = 0, cloud = null, main = 0 } = {}, out = {}) {
  const s = sky.suns[main], el = s.dir.y, P = sky.params;
  P.heat = heat; P.mie = lerp(0.011, 0.024, heat) + dust * 0.12;
  if (cloud !== null) P.cloud = cloud;
  sunTransmittance(el, P.mie, heat, _tr);
  const on = Math.min(1, s.intensity), up = smoothstep(-0.03, 0.05, el);
  out.day = clamp(smoothstep(-0.12, 0.25, el) * on, 0, 1);
  out.lightColor = (out.lightColor || new THREE.Color()).setRGB(_tr.x * s.color.r, _tr.y * s.color.g, _tr.z * s.color.b);
  const mx = Math.max(out.lightColor.r, 0.001); out.lightColor.multiplyScalar(1 / mx);
  out.lightInt = 5.4 * mx * up * s.intensity;
  P.stars = (1 - smoothstep(-0.12, 0.06, on > 0.05 ? el : -1)) * 1.1; P.night = 1 + cold * 0.6;
  // 自动曝光：天上所有太阳的总光量越大，瞳孔缩得越小
  let E = 0; for (const q of sky.suns) E += q.intensity * smoothstep(-0.12, 0.25, q.dir.y);
  out.stop = 1 / Math.pow(Math.max(1, E * (1 + heat * 0.55)), 0.92);
  // 供自定义着色器（军阵、湖面）使用的近似环境光
  const amb = out.amb = (out.amb || new THREE.Color());
  amb.setRGB(0.30, 0.40, 0.58).lerp(new THREE.Color(0.75, 0.36, 0.16), heat * 0.8).multiplyScalar(out.day * (0.55 + 0.45 * Math.min(1.4, s.intensity))).add(new THREE.Color(0.012, 0.017, 0.034));
  sky.uniforms.uCloudAmb.value.copy(amb).multiplyScalar(0.85);
  const g = sky.uniforms.uGroundLit.value; // 地面把阳光反弹上来的暖光
  g.copy(out.lightColor).multiplyScalar(out.lightInt * Math.max(0, el) * 0.32).add(amb).multiply(new THREE.Color(0.42, 0.31, 0.21));
  return out;
}
