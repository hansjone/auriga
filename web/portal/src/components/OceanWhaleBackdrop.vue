<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(defineProps<{ light?: boolean }>(), {
  light: false,
});

const canvasRef = ref<globalThis.HTMLCanvasElement | null>(null);
const glReady = ref(false);

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec2 u_texSize;
uniform float u_time;
uniform float u_light;

varying vec2 v_uv;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 2.02;
    a *= 0.5;
  }
  return v;
}

// Compute object-fit: cover UV with gentle underwater camera float
vec2 coverUv(vec2 uv, vec2 res, vec2 texSize, float t) {
  float screenRatio = res.x / max(res.y, 1.0);
  float texRatio = texSize.x / max(texSize.y, 1.0);
  vec2 scale = vec2(1.0);
  if (screenRatio > texRatio) {
    scale.y = texRatio / screenRatio;
  } else {
    scale.x = screenRatio / texRatio;
  }
  // Headroom so natural camera float & water refraction never expose borders
  scale *= 0.8;
  vec2 focus = vec2(0.50, 0.605);
  // Subtle handheld underwater documentary camera breathing
  vec2 drift = vec2(
    sin(t * 0.11) * 0.014 + cos(t * 0.06) * 0.004,
    cos(t * 0.08) * 0.008
  );
  return (uv - 0.5) * scale + focus + drift;
}

void main() {
  float t = u_time;
  vec2 baseUv = coverUv(v_uv, u_res, u_texSize, t);

  // 1. Crossing pelagic swells across the sunlit surface window (visible, fluid, natural)
  float surfaceFactor = smoothstep(0.36, 0.0, v_uv.y);
  float midWaterFactor = smoothstep(0.85, 0.05, v_uv.y);

  // Two crossing medium-long ocean swells for smooth, lively water motion
  float swellA = sin(baseUv.x * 7.2 - t * 0.85 + baseUv.y * 3.5);
  float swellB = cos(baseUv.x * 5.1 + t * 0.62 - baseUv.y * 4.8);
  vec2 waveDrift = vec2(
    (swellA * 0.55 + swellB * 0.45) * (0.0024 + surfaceFactor * 0.0052),
    (swellB * 0.6 - swellA * 0.4) * (0.0020 + surfaceFactor * 0.0044)
  );
  vec2 fluidCurrent = vec2(
    fbm(baseUv * vec2(3.0, 4.2) + vec2(t * 0.12, -t * 0.05)) - 0.5,
    fbm(baseUv * vec2(3.4, 3.0) + vec2(-t * 0.09, t * 0.06) + 5.7) - 0.5
  ) * (0.0038 + surfaceFactor * 0.0055);

  vec2 waterWarp = waveDrift + fluidCurrent;

  // 2. Giant blue whale slow, stately glide overhead
  float whaleMaskX = smoothstep(0.24, 0.38, baseUv.x) * (1.0 - smoothstep(0.90, 0.99, baseUv.x));
  float whaleMaskY = smoothstep(0.46, 0.58, baseUv.y) * (1.0 - smoothstep(0.86, 0.97, baseUv.y));
  float whaleMask = whaleMaskX * whaleMaskY;
  float tailProgress = clamp((baseUv.x - 0.31) / 0.64, 0.0, 1.0);
  float swimCycle = sin(t * 0.62 - tailProgress * 2.0);
  float swimY = swimCycle * pow(tailProgress, 1.7) * 0.0058 * whaleMask;

  vec2 sampleUv = clamp(baseUv + waterWarp + vec2(0.0, swimY), vec2(0.002), vec2(0.998));
  vec3 texCol = texture2D(u_tex, sampleUv).rgb;

  // 3. Animate the REAL underwater sunbeams radiating from the Snell's window above
  vec2 sunOrigin = vec2(0.44, -0.06);
  vec2 fromSun = v_uv - sunOrigin;
  float rayAngle = atan(fromSun.x, max(fromSun.y, 0.01));
  float rayPulseA = sin(rayAngle * 14.0 + t * 0.52) * 0.5 + 0.5;
  float rayPulseB = sin(rayAngle * 23.0 - t * 0.38 + 2.1) * 0.5 + 0.5;
  float radialWave = (rayPulseA * 0.6 + rayPulseB * 0.4 - 0.5) * 2.0;

  float luma = dot(texCol, vec3(0.299, 0.587, 0.114));
  // Modulate brightness along real sunlit water shafts & rippling surface crests
  float beamMod = radialWave * smoothstep(0.7, 0.05, v_uv.y) * smoothstep(0.18, 0.62, luma) * 0.07;
  float crestShimmer =
    (fbm(vec2(sampleUv.x * 7.5 - t * 0.28, sampleUv.y * 9.5 + t * 0.10)) - 0.48) *
    smoothstep(0.32, 0.80, luma) *
    (surfaceFactor * 0.22 + midWaterFactor * 0.05);

  texCol *= 1.0 + beamMod + crestShimmer;

  // Tame the bright sunlit surface and sun shafts for a deeper, calmer abyss
  float highlight = smoothstep(0.38, 0.9, luma);
  texCol = mix(texCol, texCol * vec3(0.62, 0.74, 0.86), highlight * 0.55);

  // 4. Deep abyssal sapphire grading (dark) and airy sea-mist (light)
  vec3 darkCol = texCol * vec3(0.66, 0.76, 0.88);
  float dist = length((v_uv - vec2(0.5, 0.42)) * vec2(1.0, 1.1));
  float vig = smoothstep(0.30, 1.18, dist);
  darkCol = mix(darkCol, vec3(0.008, 0.035, 0.075), vig * 0.72);
  // Deepen toward the abyss at the bottom
  darkCol = mix(darkCol, vec3(0.006, 0.028, 0.062), smoothstep(0.55, 1.0, v_uv.y) * 0.45);
  // Top veil keeps the nav crisp while letting surface ripples glimmer through
  darkCol = mix(darkCol, vec3(0.010, 0.050, 0.105), smoothstep(0.2, 0.0, v_uv.y) * 0.42);

  vec3 lightCol = mix(texCol * 1.04, vec3(0.86, 0.94, 0.98), 0.62);
  lightCol = mix(lightCol, vec3(0.92, 0.97, 1.0), smoothstep(0.34, 0.0, v_uv.y) * 0.28);

  gl_FragColor = vec4(mix(darkCol, lightCol, u_light), 1.0);
}
`;

let stopGl: (() => void) | undefined;

function initWebGL(canvas: globalThis.HTMLCanvasElement) {
  if (/jsdom/i.test(globalThis.navigator?.userAgent ?? '')) return () => {};
  const gl =
    canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    }) ||
    (canvas.getContext(
      'experimental-webgl',
    ) as globalThis.WebGLRenderingContext | null);
  if (!gl) return () => {};

  function compile(type: number, source: string) {
    const shader = gl!.createShader(type);
    if (!shader) return null;
    gl!.shaderSource(shader, source);
    gl!.compileShader(shader);
    if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) {
      gl!.deleteShader(shader);
      return null;
    }
    return shader;
  }

  const vert = compile(gl.VERTEX_SHADER, VERT_SRC);
  const frag = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return () => {};
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return () => {};
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return () => {};
  }
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const posLoc = gl.getAttribLocation(program, 'a_pos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(program, 'u_res');
  const uTexSize = gl.getUniformLocation(program, 'u_texSize');
  const uTime = gl.getUniformLocation(program, 'u_time');
  const uLight = gl.getUniformLocation(program, 'u_light');

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  let texWidth = 1920;
  let texHeight = 1080;
  let loaded = false;
  let disposed = false;
  let contextLost = false;
  let rafId = 0;
  let lightBlend = props.light ? 1 : 0;

  function resize() {
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 1.5);
    const w = Math.max(1, Math.round((globalThis.innerWidth || 1280) * dpr));
    const h = Math.max(1, Math.round((globalThis.innerHeight || 800) * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl!.viewport(0, 0, w, h);
    }
  }

  const reducedMotion =
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const startTs = globalThis.performance.now();

  function draw(now: number, snapLight = false) {
    if (!loaded || disposed || contextLost) return;
    resize();
    const targetLight = props.light ? 1 : 0;
    if (snapLight) {
      lightBlend = targetLight;
    } else {
      lightBlend += (targetLight - lightBlend) * 0.12;
      if (Math.abs(targetLight - lightBlend) < 0.002) lightBlend = targetLight;
    }

    const elapsed = reducedMotion ? 0 : (now - startTs) * 0.001;
    gl!.uniform2f(uRes, canvas.width, canvas.height);
    gl!.uniform2f(uTexSize, texWidth, texHeight);
    gl!.uniform1f(uTime, elapsed);
    gl!.uniform1f(uLight, lightBlend);
    gl!.drawArrays(gl!.TRIANGLES, 0, 6);
  }

  function loop(now: number) {
    if (disposed || contextLost) return;
    if (!document.hidden) {
      draw(now);
    }
    rafId = globalThis.requestAnimationFrame(loop);
  }

  function onResize() {
    if (reducedMotion) {
      draw(globalThis.performance.now(), true);
    } else {
      resize();
    }
  }

  function onContextLost(event: globalThis.Event) {
    event.preventDefault();
    contextLost = true;
    glReady.value = false;
    globalThis.cancelAnimationFrame(rafId);
    rafId = 0;
  }

  const stopWatch = watch(
    () => props.light,
    () => {
      if (reducedMotion) draw(globalThis.performance.now(), true);
    },
  );

  const img = new globalThis.Image();
  img.decoding = 'async';
  img.onload = () => {
    if (disposed || contextLost) return;
    texWidth = img.naturalWidth || 1920;
    texHeight = img.naturalHeight || 1080;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    loaded = true;
    draw(globalThis.performance.now(), reducedMotion);
    glReady.value = true;
    if (!reducedMotion) {
      rafId = globalThis.requestAnimationFrame(loop);
    }
  };
  img.src = '/brand/ocean-blue-whale-v2.jpg';

  globalThis.addEventListener('resize', onResize, { passive: true });
  canvas.addEventListener('webglcontextlost', onContextLost);

  return () => {
    disposed = true;
    img.onload = null;
    stopWatch();
    globalThis.cancelAnimationFrame(rafId);
    globalThis.removeEventListener('resize', onResize);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    if (!contextLost) {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
    }
  };
}

onMounted(() => {
  if (canvasRef.value) {
    stopGl = initWebGL(canvasRef.value);
  }
});

onBeforeUnmount(() => {
  stopGl?.();
});
</script>

<template>
  <div class="ocean-backdrop" :class="{ light }" aria-hidden="true">
    <img
      class="fallback-photo"
      src="/brand/ocean-blue-whale-v2.jpg"
      alt=""
      decoding="async"
    />
    <div class="fallback-vignette" />
    <canvas
      ref="canvasRef"
      class="ocean-gl-canvas"
      :class="{ ready: glReady }"
    />
  </div>
</template>

<style scoped>
.ocean-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  contain: strict;
  background: #061826;
}
.ocean-backdrop.light {
  background: #dcebf4;
}
.fallback-photo {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% 78%;
  display: block;
  filter: brightness(0.62) contrast(1.08) saturate(1.05);
}
.ocean-backdrop.light .fallback-photo {
  filter: brightness(1.06) contrast(0.92) saturate(0.8);
}
.fallback-vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    ellipse 86% 72% at 50% 42%,
    rgba(5, 22, 36, 0.14) 0%,
    rgba(4, 15, 26, 0.56) 72%,
    rgba(3, 10, 18, 0.78) 100%
  );
}
.ocean-backdrop.light .fallback-vignette {
  background: linear-gradient(
    180deg,
    rgba(232, 243, 250, 0.84) 0%,
    rgba(222, 238, 248, 0.68) 46%,
    rgba(212, 232, 245, 0.74) 100%
  );
}
.ocean-gl-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 0.45s ease;
}
.ocean-gl-canvas.ready {
  opacity: 1;
}
</style>
