import * as THREE from 'three';
import { GLSL_NOISE } from '../core/utils.js';
import { PBR } from '../core/pbr.js';

/*
 * 地形：中心密、远处疏的变密度网格 + 四层 PBR 材质按高度混合
 *  splat(x,z,h) → [龟裂泥, 碎石, 湿润, 踩实的路]，坡度自动露出岩石
 */
export class Terrain {
  constructor({ size = 2400, segs = 420, height, splat = () => [0, 0, 0, 0], dense = 0.12, scale = 1, center = [0, 0] }) {
    const n = segs + 1, half = size / 2;
    const pos = new Float32Array(n * n * 3), sp = new Float32Array(n * n * 4), idx = new Uint32Array(segs * segs * 6);
    const warp = t => t * (dense + (1 - dense) * t * t) * half;
    let k = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {
      const x = center[0] + warp(i / segs * 2 - 1), z = center[1] + warp(j / segs * 2 - 1), y = height(x, z);
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      sp.set(splat(x, z, y), k * 4);
    }
    k = 0;
    for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) { const a = j * n + i, b = a + n; idx[k++] = a; idx[k++] = b; idx[k++] = a + 1; idx[k++] = b; idx[k++] = b + 1; idx[k++] = a + 1; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aSplat', new THREE.BufferAttribute(sp, 4));
    geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals();

    const T = ['sand', 'clay', 'gravel', 'rock'].map(x => PBR.get(x));
    this.u = { uHeat: { value: 0 }, uFrost: { value: 0 }, uTimeT: { value: 0 }, uWet: { value: 0 }, uTS: { value: scale }, uFoot: { value: new THREE.Vector4() } };
    ['S', 'C', 'G', 'R'].forEach((c, i) => { this.u['a' + c] = { value: T[i].map }; this.u['n' + c] = { value: T[i].normalMap }; this.u['o' + c] = { value: T[i].orm }; });
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
    mat.onBeforeCompile = s => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWN; varying vec4 vSp; attribute vec4 aSplat;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.)).xyz; vWN = normal; vSp = aSplat;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vWPos; varying vec3 vWN; varying vec4 vSp; uniform float uHeat, uFrost, uTimeT, uWet, uTS;
        uniform sampler2D aS, nS, oS, aC, nC, oC, aG, nG, oG, aR, nR, oR; uniform mat3 normalMatrix;
        ${GLSL_NOISE}
        vec3 gNor; vec3 gOrm; float gFr; float gCrack;
        /* 两种尺度、不同旋转的采样混合，打散平铺感；w 通道是高度 */
        const mat2 RM = mat2(.8, .6, -.6, .8);
        vec3 two(sampler2D t, vec2 p, float m){ return mix(texture2D(t, p).rgb, texture2D(t, RM * p * .37 + .31).rgb, m); }
        vec4 twoN(sampler2D t, vec2 p, float m){ vec4 a = texture2D(t, p), b = texture2D(t, RM * p * .37 + .31); vec2 bx = (b.xy * 2. - 1.) * RM; return vec4(mix(a.xy * 2. - 1., bx, m), 1., mix(a.w, b.w, m)); }`)
        .replace('#include <map_fragment>', `
          vec2 P = vWPos.xz * uTS; vec3 wn = normalize(vWN); float dst = length(vWPos - cameraPosition);
          float n1 = vnoise(P * .045), n2 = vnoise(P * .17 + 7.), n3 = fbm(P * .012 + 2.), n4 = vnoise(P * .9);
          float far = smoothstep(18., 90., dst), mm = mix(.32 + .3 * n2, .85, far);
          float slope = 1. - wn.y;
          float wR = smoothstep(.10, .26, slope + (n2 - .5) * .09 + (n4 - .5) * .04);
          float wC = clamp(vSp.x + smoothstep(.56, .7, n3 + n1 * .12) * .85, 0., 1.);
          float wG = clamp(vSp.y + smoothstep(.62, .8, n1 * .6 + n2 * .4) * .8, 0., 1.);
          vec4 hS = twoN(nS, P * .34, mm), hC = twoN(nC, P * .42, mm * .6), hG = twoN(nG, P * .42, mm * .8);
          vec2 rp = abs(wn.x) > abs(wn.z) ? vWPos.zy : vWPos.xy; rp *= uTS; vec4 hR = twoN(nR, rp * .11, .4); vec4 hR2 = twoN(nR, P * .13, .4); float st = smoothstep(.3, .7, slope); hR = mix(hR2, hR, st);
          vec4 w = vec4(1., wC, wG, wR) + .001; w.x = max(0., 1. - max(wC, max(wG, wR))) + .05;
          vec4 hh = vec4(hS.w * .8, hC.w, hG.w * 1.05, hR.w + .2) + w * 1.9; float mxh = max(max(hh.x, hh.y), max(hh.z, hh.w)) - .28; w = max(hh - mxh, 0.) * step(.02, w); w /= dot(w, vec4(1.));
          vec3 alb = two(aS, P * .34, mm) * w.x + two(aC, P * .42, mm * .6) * w.y + two(aG, P * .42, mm * .8) * w.z + mix(two(aR, P * .13, .4), two(aR, rp * .11, .4), st) * w.w;
          gOrm = two(oS, P * .34, mm) * w.x + two(oC, P * .42, mm * .6) * w.y + two(oG, P * .42, mm * .8) * w.z + two(oR, P * .13, .4) * w.w;
          gNor = vec3(hS.xy * w.x + hC.xy * 1.15 * w.y + hG.xy * w.z + hR.xy * 1.2 * w.w, 0.);
          alb *= mix(.78, 1.16, n3) * mix(.92, 1.07, n1); alb = mix(alb, alb * vec3(1.1, .9, .74), smoothstep(.45, .75, vnoise(P * .021 + 40.)) * .6);
          alb = mix(alb, alb * vec3(.8, .76, .72), vSp.w * .75); gNor *= 1. - vSp.w * .45;
          float wet = clamp(vSp.z + uWet * .8, 0., 1.); alb *= mix(1., .4, wet); gOrm.g = mix(gOrm.g, .28, wet * .8);
          /* 灼烧 */
          alb = mix(alb, alb * vec3(.42, .3, .25), uHeat * .75 * (.5 + .5 * n2));
          float c1 = 1. - smoothstep(0., .045, abs(vnoise(P * .07 + n4 * .06) - .5)), c2 = 1. - smoothstep(0., .03, abs(vnoise(P * .29 + 7. + n4 * .1) - .5)); gCrack = max(c1, c2 * .75) * smoothstep(.45, 1., uHeat);
          alb = mix(alb, vec3(.02), gCrack * .8);
          /* 霜雪：先积在背风面与凹处 */
          gFr = smoothstep(.0, .55, uFrost * 1.5 - (1. - wn.y) * 1.3 - .5 * n4 * n2 - .3 * hS.w); alb = mix(alb, vec3(.80, .87, .95) * (.92 + .1 * n4), gFr * .94); gOrm.g = mix(gOrm.g, .62, gFr); gNor *= 1. - gFr * .55;
          diffuseColor.rgb *= alb * mix(1., gOrm.r, .75);`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gOrm.g, .08, 1.);')
        .replace('#include <normal_fragment_maps>', `{ float fade = mix(1., .4, smoothstep(30., 260., length(vWPos - cameraPosition)));
          vec3 dn = vec3(gNor.x, 0., gNor.y) * fade; if (slope > .3) dn = abs(vWN.x) > abs(vWN.z) ? vec3(0., gNor.y, gNor.x) * fade : vec3(gNor.x, gNor.y, 0.) * fade; normal = normalize(normal + (viewMatrix * vec4(dn, 0.)).xyz); }`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1., .17, .02) * gCrack * gCrack * (3.4 + 1.8 * sin(uTimeT * 1.7 + vWPos.x * .07 + vWPos.z * .05)) + vec3(.4, .07, .01) * smoothstep(.6, 1., uHeat) * .1;
`);
    };
    this.material = mat;
    this.mesh = new THREE.Mesh(geo, mat); this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
  }
  set heat(v) { this.u.uHeat.value = v; }
  set frost(v) { this.u.uFrost.value = v; }
  set wet(v) { this.u.uWet.value = v; }
  tick(t) { this.u.uTimeT.value = t; }
}
