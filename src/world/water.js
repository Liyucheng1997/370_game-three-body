import * as THREE from 'three';
import { GLSL_NOISE } from '../core/utils.js';
import { SKY_LUT_GLSL } from './sky.js';

/* 湖面：大气查找表反射 + 透出湖底 + 岸边泡沫 + 涟漪 + 结冰 / 沸腾 */
export class Lake {
  constructor(radius = 26, y = -0.6, heightAt = null) {
    this.ripples = Array.from({ length: 12 }, () => new THREE.Vector4(0, 0, -100, 0)); this._ri = 0;
    this.u = {
      uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() }, uFreeze: { value: 0 }, uBoil: { value: 0 }, uWindy: { value: 1 },
      uRip: { value: this.ripples }, uLut: { value: null }, uY: { value: y },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.u, transparent: true,
      vertexShader: /* glsl */`attribute float aDepth; varying vec3 vW; varying float vD; void main(){ vD = aDepth; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */`
        uniform float uTime, uFreeze, uBoil, uWindy; uniform vec3 uSunDir, uSunCol, uAmb; uniform vec4 uRip[12]; uniform sampler2D uLut; varying vec3 vW; varying float vD;
        ${GLSL_NOISE}
        ${SKY_LUT_GLSL}
        float wave(vec2 p){ float s = 0., a = .5, f = .55; for (int i = 0; i < 6; i++) { vec2 d = vec2(cos(float(i) * 1.9 + .4), sin(float(i) * 1.9 + .4)); s += a * (1. - abs(vnoise(p * f + d * uTime * (.35 + float(i) * .16)) * 2. - 1.)); a *= .48; f *= 2.05; } return s; }
        void main(){
          if (vD < -.02) discard;
          vec2 p = vW.xz; float dist = length(cameraPosition - vW), e = max(.03, dist * .0022), am = mix(.16, .1, smoothstep(10., 80., dist)) * uWindy * (1. - uFreeze) * smoothstep(0., .6, vD) + .01;
          float h0 = wave(p), hx = wave(p + vec2(e, 0.)), hz = wave(p + vec2(0., e));
          vec3 n = normalize(vec3((h0 - hx) / e * am, 1., (h0 - hz) / e * am));
          for (int i = 0; i < 12; i++) { float age = uTime - uRip[i].z; if (age < 0. || age > 5.) continue; vec2 dd = p - uRip[i].xy; float r = length(dd); float ring = sin((r - age * 2.4) * 7.) * exp(-abs(r - age * 2.4) * 1.8) * (1. - age / 5.); n.xz += normalize(dd + 1e-4) * ring * .4 * uRip[i].w * (1. - uFreeze); }
          n = normalize(n); vec3 v = normalize(cameraPosition - vW); float nv = max(dot(n, v), 0.), fr = .02 + .98 * pow(1. - nv, 5.);
          vec3 rd = reflect(-v, n); rd.y = abs(rd.y); vec3 refl = skyLut(uLut, rd);
          float path = vD / max(v.y, .18); vec3 ab = exp(-path * vec3(1.5, .62, .5));
          vec3 body = vec3(.018, .052, .048) * (uAmb * 1.6 + uSunCol * max(uSunDir.y, 0.) * .5) * (1. - ab);
          float ca = pow(1. - abs(vnoise(p * 1.7 + vec2(uTime * .5, h0)) * 2. - 1.), 6.) * exp(-vD * 1.6);
          vec3 col = mix(body, refl, fr); col += uSunCol * ca * .10 * max(uSunDir.y, 0.) * (1. - fr);
          vec3 hv = normalize(uSunDir + v); float nh = max(dot(n, hv), 0.); col += uSunCol * (pow(nh, 900.) * 26. + pow(nh, 120.) * .8) * step(0., uSunDir.y);
          float foam = smoothstep(.16, .0, vD + (vnoise(p * 5. + uTime * .4) - .5) * .1) * smoothstep(.35, .7, vnoise(p * 9. - uTime * .3)); col = mix(col, (uAmb + uSunCol * .3) * .6, foam * .5 * (1. - uFreeze));
          float al = clamp(1. - min(ab.g, 1.) * (1. - fr) * .92, 0., 1.) * smoothstep(0., .05, vD);
          /* 冰面：裂纹、气泡、积雪 */
          float ck = smoothstep(.03, 0., abs(vnoise(p * .55 + vnoise(p * 2.) * .3) - .5)) + smoothstep(.02, 0., abs(vnoise(p * 1.9 + 4.) - .5)) * .5, sn = smoothstep(.45, .75, fbm(p * .35)); 
          vec3 L = uAmb * 1.5 + uSunCol * max(uSunDir.y, 0.) * .35; vec3 ice = mix(vec3(.20, .29, .33), vec3(.62, .72, .78), ck * .7) * L; ice = mix(ice, vec3(.8, .87, .94) * L, sn * .8) + refl * mix(.35, .05, sn) * (.1 + fr);
          float fz = smoothstep(0., 1., uFreeze * 1.6 - vD * .35); col = mix(col, ice, fz); al = mix(al, 1. * smoothstep(0., .04, vD), fz);
          col += (uAmb + uSunCol * .25) * uBoil * smoothstep(.66, .92, vnoise(p * 2.4 + uTime * 3.1) * .6 + vnoise(p * 7. - uTime * 5.) * .4) * .7;
          gl_FragColor = vec4(col, al);
        }` });
    const R = radius + 7, geo = new THREE.PlaneGeometry(R * 2, R * 2, 90, 90); geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, mat); this.mesh.position.y = y; this.mesh.renderOrder = 1;
    this._h = heightAt; this._y = y;
  }
  /** 位置确定后，按地形高度写入每个顶点的水深 */
  bake() {
    const g = this.mesh.geometry, p = g.attributes.position, d = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) d[i] = this._h ? this._y - this._h(p.getX(i) + this.mesh.position.x, p.getZ(i) + this.mesh.position.z) : 1;
    g.setAttribute('aDepth', new THREE.BufferAttribute(d, 1));
  }
  ripple(x, z, t, amp = 1) { this.ripples[this._ri].set(x, z, t, amp); this._ri = (this._ri + 1) % 12; }
  update(t, sky, sunDir, a) {
    const u = this.u; u.uTime.value = t; u.uLut.value = sky.lutRT.texture; u.uSunDir.value.copy(sunDir); u.uSunCol.value.copy(a.lightColor).multiplyScalar(a.lightInt); u.uAmb.value.copy(a.amb);
  }
}
