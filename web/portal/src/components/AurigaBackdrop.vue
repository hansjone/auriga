<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    light?: boolean;
    variant?: 'hero' | 'workspace';
  }>(),
  {
    light: false,
    variant: 'hero',
  },
);

const canvasRef = ref<globalThis.HTMLCanvasElement>();

interface Star {
  x: number;
  y: number;
  r: number;
  alpha: number;
  phase: number;
  speed: number;
  depth: number;
}

interface Meteor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  life: number;
  maxLife: number;
}

// Auriga constellation inspired pentagon vertices (normalized around focal center)
const CONSTELLATION: ReadonlyArray<{ x: number; y: number; mag: number }> = [
  { x: 0.0, y: -0.34, mag: 1.38 }, // Capella (Alpha Aurigae)
  { x: 0.31, y: -0.11, mag: 1.08 }, // Menkalinan (Beta)
  { x: 0.2, y: 0.27, mag: 0.98 }, // Mahasim (Theta)
  { x: -0.2, y: 0.27, mag: 1.04 }, // Elnath (Beta Tauri / Gamma Aur)
  { x: -0.31, y: -0.11, mag: 0.94 }, // Hassaleh (Iota)
];

const EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 0],
];

// Deterministic PRNG so layout is balanced and repeatable across reloads
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

let rafId = 0;
let lightMode = props.light;
let variantMode = props.variant;
let renderStatic: (() => void) | null = null;
let cleanup: (() => void) | null = null;

onBeforeUnmount(() => {
  cleanup?.();
  cleanup = null;
});

watch(
  () => props.light,
  (val) => {
    lightMode = val;
    renderStatic?.();
  },
);

watch(
  () => props.variant,
  (val) => {
    variantMode = val;
    renderStatic?.();
  },
);

onMounted(() => {
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (/jsdom/i.test(globalThis.navigator?.userAgent ?? '')) return;

  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  const rand = createRng(20261222);
  const stars: Star[] = Array.from({ length: 92 }, () => ({
    x: rand(),
    y: rand(),
    r: 0.5 + rand() * 1.25,
    alpha: 0.2 + rand() * 0.58,
    phase: rand() * Math.PI * 2,
    speed: 0.9 + rand() * 1.5,
    depth: 0.35 + rand() * 0.9,
  }));

  let meteor: Meteor | null = null;
  let nextMeteorAt = 1.4;
  let lastSec = 0;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let pointerTargetX = 0;
  let pointerTargetY = 0;
  let pointerX = 0;
  let pointerY = 0;

  const resize = () => {
    dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    width = globalThis.innerWidth || 1280;
    height = globalThis.innerHeight || 720;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
  };

  const drawLuminousArc = (
    radius: number,
    startAngle: number,
    sweep: number,
    isLight: boolean,
    isHero: boolean,
  ) => {
    const steps = 18;
    const stepAngle = sweep / steps;
    for (let i = 0; i < steps; i++) {
      const t = (i + 1) / steps;
      const a0 = startAngle + i * stepAngle;
      const a1 = a0 + stepAngle * 1.15;
      const alpha = t * t * (isLight ? 0.32 : isHero ? 0.52 : 0.32);
      ctx.beginPath();
      ctx.arc(0, 0, radius, a0, a1);
      ctx.strokeStyle = isLight
        ? `rgba(37, 99, 235, ${alpha})`
        : `rgba(125, 211, 252, ${alpha})`;
      ctx.lineWidth = 1.25 + t * 0.9;
      ctx.stroke();
    }

    // Leading luminous head
    const headAngle = startAngle + sweep;
    const hx = Math.cos(headAngle) * radius;
    const hy = Math.sin(headAngle) * radius;
    const glint = ctx.createRadialGradient(hx, hy, 0, hx, hy, 14);
    glint.addColorStop(
      0,
      isLight ? 'rgba(37, 99, 235, 0.58)' : 'rgba(224, 242, 254, 0.92)',
    );
    glint.addColorStop(
      0.35,
      isLight ? 'rgba(59, 130, 246, 0.22)' : 'rgba(96, 165, 250, 0.42)',
    );
    glint.addColorStop(1, 'rgba(96, 165, 250, 0)');
    ctx.fillStyle = glint;
    ctx.beginPath();
    ctx.arc(hx, hy, 14, 0, Math.PI * 2);
    ctx.fill();
  };

  const drawFrame = (rawElapsedSec: number) => {
    const elapsedSec = Math.max(0, rawElapsedSec);
    const dt = Math.min(0.05, Math.max(0, elapsedSec - lastSec));
    lastSec = elapsedSec;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Smooth pointer parallax easing
    pointerX += (pointerTargetX - pointerX) * 0.08;
    pointerY += (pointerTargetY - pointerY) * 0.08;

    const isHero = variantMode === 'hero';
    const cx = width * 0.5 + pointerX * 20;
    const cy = height * (isHero ? 0.45 : 0.3) + pointerY * 14;
    const minDim = Math.min(width, height);
    const orbitScale = Math.max(
      190,
      Math.min(minDim * (isHero ? 0.54 : 0.48), 460),
    );

    // 1. Living atmospheric aurora / nebula light fields
    const driftX = Math.sin(elapsedSec * 0.42) * width * 0.09;
    const driftY = Math.cos(elapsedSec * 0.31) * height * 0.04;
    const breathe = 0.86 + 0.14 * Math.sin(elapsedSec * 0.75);

    if (lightMode) {
      const topGlow = ctx.createRadialGradient(
        width * 0.5 + driftX + pointerX * 30,
        -height * 0.04 + driftY,
        0,
        width * 0.5 + driftX * 0.5,
        height * 0.22,
        Math.max(width, height) * 0.76,
      );
      topGlow.addColorStop(0, `rgba(56, 130, 246, ${0.14 * breathe})`);
      topGlow.addColorStop(0.45, `rgba(99, 102, 241, ${0.06 * breathe})`);
      topGlow.addColorStop(1, 'rgba(244, 247, 251, 0)');
      ctx.fillStyle = topGlow;
      ctx.fillRect(0, 0, width, height);
    } else {
      const primaryGlow = ctx.createRadialGradient(
        width * 0.5 + driftX + pointerX * 34,
        height * (isHero ? 0.14 : 0.0) + driftY,
        0,
        width * 0.5 + driftX * 0.4,
        height * 0.26,
        Math.max(width, height) * 0.75,
      );
      primaryGlow.addColorStop(
        0,
        `rgba(56, 139, 253, ${(isHero ? 0.22 : 0.14) * breathe})`,
      );
      primaryGlow.addColorStop(
        0.38,
        `rgba(99, 102, 241, ${(isHero ? 0.11 : 0.065) * breathe})`,
      );
      primaryGlow.addColorStop(0.75, 'rgba(14, 26, 48, 0.03)');
      primaryGlow.addColorStop(1, 'rgba(5, 8, 15, 0)');
      ctx.fillStyle = primaryGlow;
      ctx.fillRect(0, 0, width, height);

      // Secondary drifting cyan-indigo glow
      const driftX2 = Math.cos(elapsedSec * 0.36) * width * 0.12;
      const accentGlow = ctx.createRadialGradient(
        width * 0.68 + driftX2 - pointerX * 22,
        height * 0.8 + Math.sin(elapsedSec * 0.28) * height * 0.06,
        0,
        width * 0.68 + driftX2 * 0.5,
        height * 0.8,
        Math.max(width, height) * 0.52,
      );
      accentGlow.addColorStop(0, `rgba(56, 189, 248, ${0.095 * breathe})`);
      accentGlow.addColorStop(0.55, `rgba(56, 189, 248, ${0.025 * breathe})`);
      accentGlow.addColorStop(1, 'rgba(5, 8, 15, 0)');
      ctx.fillStyle = accentGlow;
      ctx.fillRect(0, 0, width, height);
    }

    // 2. Subtle precision dot matrix
    const gridSpacing = 44;
    const dotAlpha = lightMode ? 0.065 : isHero ? 0.06 : 0.04;
    ctx.fillStyle = lightMode
      ? `rgba(30, 58, 95, ${dotAlpha})`
      : `rgba(186, 214, 247, ${dotAlpha})`;
    const offsetX = (width % gridSpacing) * 0.5 + pointerX * 5;
    const offsetY = (height % gridSpacing) * 0.5 + pointerY * 5;
    for (let x = offsetX; x < width; x += gridSpacing) {
      for (let y = offsetY; y < height; y += gridSpacing) {
        const dx = (x - cx) / (width * 0.6);
        const dy = (y - cy) / (height * 0.6);
        if (dx * dx + dy * dy > 1.25) continue;
        ctx.fillRect(x, y, 1, 1);
      }
    }

    // 3. Concentric astronomical orbital rings with sweeping luminous arcs
    const ringColor = lightMode ? '30, 64, 110' : '165, 206, 250';
    const radii = [orbitScale * 0.66, orbitScale * 0.96, orbitScale * 1.28];

    radii.forEach((radius, idx) => {
      ctx.save();
      ctx.translate(cx, cy);
      const ringSpeed = [0.065, -0.042, 0.028][idx]!;
      ctx.rotate(elapsedSec * ringSpeed);

      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      const ringAlpha = lightMode
        ? [0.08, 0.06, 0.04][idx]!
        : isHero
          ? [0.11, 0.08, 0.05][idx]!
          : [0.065, 0.045, 0.03][idx]!;
      ctx.strokeStyle = `rgba(${ringColor}, ${ringAlpha})`;
      ctx.lineWidth = 0.85;
      if (idx === 1) ctx.setLineDash([3, 7]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Cardinal & orbital ticks on middle ring
      if (idx === 1) {
        const tickCount = 24;
        ctx.strokeStyle = `rgba(${ringColor}, ${ringAlpha * 1.6})`;
        ctx.lineWidth = 0.8;
        for (let i = 0; i < tickCount; i++) {
          const angle = (i / tickCount) * Math.PI * 2;
          const isMajor = i % 6 === 0;
          const len = isMajor ? 9 : 4;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          ctx.beginPath();
          ctx.moveTo(cos * (radius - len), sin * (radius - len));
          ctx.lineTo(cos * radius, sin * radius);
          ctx.stroke();
        }
      }

      // Sweeping luminous orbital arcs on inner & outer rings
      if (idx === 0) {
        const head = elapsedSec * 0.42;
        drawLuminousArc(radius, head - 0.68, 0.68, lightMode, isHero);
      } else if (idx === 2) {
        const head = -elapsedSec * 0.26 + 2.2;
        drawLuminousArc(radius, head - 0.52, 0.52, lightMode, isHero);
      }

      ctx.restore();
    });

    // 4. Auriga Pentagon Constellation with traveling energy pulses
    const polyRadius = orbitScale * 0.92;
    const polyRot = Math.sin(elapsedSec * 0.25) * 0.045;
    const cosR = Math.cos(polyRot);
    const sinR = Math.sin(polyRot);
    const pts = CONSTELLATION.map((v) => {
      const rx = v.x * cosR - v.y * sinR;
      const ry = v.x * sinR + v.y * cosR;
      return {
        x: cx + rx * polyRadius * 1.38,
        y: cy + ry * polyRadius * 1.08,
        mag: v.mag,
      };
    });

    // Constellation base edges
    ctx.lineWidth = 1;
    const edgeAlpha = lightMode ? 0.1 : isHero ? 0.14 : 0.08;
    ctx.strokeStyle = `rgba(${ringColor}, ${edgeAlpha})`;
    ctx.beginPath();
    for (const [aIdx, bIdx] of EDGES) {
      const a = pts[aIdx]!;
      const b = pts[bIdx]!;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Two opposing traveling light comets along the pentagon edges
    const vertexBoost = new Array<number>(pts.length).fill(0);
    for (let pIdx = 0; pIdx < 2; pIdx++) {
      const rawCycle = elapsedSec * 0.58 + pIdx * (EDGES.length * 0.5);
      const cycle = ((rawCycle % EDGES.length) + EDGES.length) % EDGES.length;
      const activeEdgeIdx = Math.floor(cycle) % EDGES.length;
      const edgeT = cycle - Math.floor(cycle);
      const [ea, eb] = EDGES[activeEdgeIdx]!;
      const pa = pts[ea]!;
      const pb = pts[eb]!;

      // Boost nearby anchor stars as pulse passes
      if (edgeT < 0.22) {
        vertexBoost[ea] = Math.max(vertexBoost[ea]!, 1 - edgeT / 0.22);
      }
      if (edgeT > 0.78) {
        vertexBoost[eb] = Math.max(vertexBoost[eb]!, (edgeT - 0.78) / 0.22);
      }

      const tailT = Math.max(0, edgeT - 0.34);
      const tx = pa.x + (pb.x - pa.x) * tailT;
      const ty = pa.y + (pb.y - pa.y) * tailT;
      const hx = pa.x + (pb.x - pa.x) * edgeT;
      const hy = pa.y + (pb.y - pa.y) * edgeT;

      const trailGrad = ctx.createLinearGradient(tx, ty, hx, hy);
      trailGrad.addColorStop(0, 'rgba(125, 211, 252, 0)');
      trailGrad.addColorStop(
        1,
        lightMode ? 'rgba(37, 99, 235, 0.55)' : 'rgba(186, 230, 253, 0.85)',
      );
      ctx.strokeStyle = trailGrad;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      const headGlow = ctx.createRadialGradient(hx, hy, 0, hx, hy, 18);
      headGlow.addColorStop(
        0,
        lightMode ? 'rgba(37, 99, 235, 0.45)' : 'rgba(224, 242, 254, 0.85)',
      );
      headGlow.addColorStop(
        0.4,
        lightMode ? 'rgba(59, 130, 246, 0.16)' : 'rgba(96, 165, 250, 0.32)',
      );
      headGlow.addColorStop(1, 'rgba(96, 165, 250, 0)');
      ctx.fillStyle = headGlow;
      ctx.beginPath();
      ctx.arc(hx, hy, 18, 0, Math.PI * 2);
      ctx.fill();
    }

    // Constellation anchor stars with reactive ripple rings
    pts.forEach((p, idx) => {
      const boost = vertexBoost[idx] ?? 0;
      const twinkle =
        0.65 + 0.35 * Math.sin(elapsedSec * 1.9 + idx * 1.4) + boost * 0.45;
      const glowR = (13 + boost * 10) * p.mag;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, glowR);
      if (lightMode) {
        g.addColorStop(
          0,
          `rgba(37, 99, 235, ${Math.min(0.55, 0.34 * twinkle)})`,
        );
        g.addColorStop(1, 'rgba(37, 99, 235, 0)');
      } else {
        g.addColorStop(
          0,
          `rgba(224, 242, 254, ${Math.min(0.95, 0.62 * twinkle)})`,
        );
        g.addColorStop(
          0.38,
          `rgba(96, 165, 250, ${Math.min(0.5, 0.24 * twinkle)})`,
        );
        g.addColorStop(1, 'rgba(96, 165, 250, 0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, glowR, 0, Math.PI * 2);
      ctx.fill();

      // Subtle expanding ring when pulse hits the star
      if (boost > 0.05) {
        const ringR = 5 + (1 - boost) * 18;
        ctx.beginPath();
        ctx.arc(p.x, p.y, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = lightMode
          ? `rgba(37, 99, 235, ${boost * 0.35})`
          : `rgba(186, 230, 253, ${boost * 0.5})`;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }

      ctx.fillStyle = lightMode
        ? `rgba(29, 78, 216, ${Math.min(0.9, 0.62 * twinkle)})`
        : `rgba(248, 252, 255, ${Math.min(1, 0.9 * twinkle)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (1.55 + boost * 0.6) * p.mag, 0, Math.PI * 2);
      ctx.fill();
    });

    // 5. Deep-field drifting & shimmering stars + occasional delicate meteor
    if (!lightMode) {
      for (const s of stars) {
        const sx =
          (((s.x * width +
            elapsedSec * 7.5 * s.depth +
            pointerX * 14 * s.depth) %
            width) +
            width) %
          width;
        const sy =
          (((s.y * height -
            elapsedSec * 2.2 * s.depth +
            pointerY * 10 * s.depth) %
            height) +
            height) %
          height;
        const shimmer = 0.35 + 0.65 * Math.sin(elapsedSec * s.speed + s.phase);
        const a = s.alpha * shimmer * (isHero ? 0.9 : 0.55);
        ctx.fillStyle = `rgba(219, 234, 254, ${a})`;
        ctx.beginPath();
        ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Occasional subtle shooting star in hero dark mode
      if (isHero && elapsedSec > 0) {
        if (!meteor && elapsedSec >= nextMeteorAt) {
          const fromLeft = Math.sin(elapsedSec * 12.3) > -0.2;
          meteor = {
            x: fromLeft ? width * (0.12 + (elapsedSec % 0.35)) : width * 0.78,
            y: height * (0.06 + ((elapsedSec * 0.17) % 0.22)),
            vx: (fromLeft ? 1 : -1) * (340 + (elapsedSec % 120)),
            vy: 145 + (elapsedSec % 50),
            len: 115,
            life: 0,
            maxLife: 0.95,
          };
          nextMeteorAt = elapsedSec + 3.6 + (elapsedSec % 2.4);
        }
        if (meteor) {
          meteor.life += dt;
          meteor.x += meteor.vx * dt;
          meteor.y += meteor.vy * dt;
          const progress = meteor.life / meteor.maxLife;
          if (progress >= 1) {
            meteor = null;
          } else {
            const fade = Math.sin(progress * Math.PI);
            const speed = Math.hypot(meteor.vx, meteor.vy) || 1;
            const tx = meteor.x - (meteor.vx / speed) * meteor.len;
            const ty = meteor.y - (meteor.vy / speed) * meteor.len;
            const grad = ctx.createLinearGradient(tx, ty, meteor.x, meteor.y);
            grad.addColorStop(0, 'rgba(186, 230, 253, 0)');
            grad.addColorStop(1, `rgba(224, 242, 254, ${0.72 * fade})`);
            ctx.strokeStyle = grad;
            ctx.lineWidth = 1.35;
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(meteor.x, meteor.y);
            ctx.stroke();
          }
        }
      }
    }
  };

  const motionQuery = globalThis.matchMedia?.(
    '(prefers-reduced-motion: reduce)',
  );
  let reducedMotion = motionQuery?.matches ?? false;
  let running = false;
  let startTime: number | null = null;

  const stopLoop = () => {
    running = false;
    if (rafId) {
      globalThis.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const tick = (now: number) => {
    if (!running) return;
    if (startTime === null) startTime = now;
    drawFrame(Math.max(0, (now - startTime) * 0.001));
    rafId = globalThis.requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (document.hidden) {
      stopLoop();
      return;
    }
    if (reducedMotion) {
      stopLoop();
      drawFrame(0);
      return;
    }
    if (running) return;
    running = true;
    rafId = globalThis.requestAnimationFrame(tick);
  };

  renderStatic = () => {
    if (!document.hidden && reducedMotion) drawFrame(0);
  };

  const onResize = () => {
    resize();
    if (!document.hidden && reducedMotion) drawFrame(0);
  };

  const onPointerMove = (event: globalThis.PointerEvent) => {
    if (reducedMotion || width <= 0 || height <= 0) return;
    pointerTargetX = (event.clientX / width - 0.5) * 2;
    pointerTargetY = (event.clientY / height - 0.5) * 2;
  };

  const onVisibilityChange = () => {
    if (document.hidden) stopLoop();
    else startLoop();
  };

  const onMotionChange = (e: globalThis.MediaQueryListEvent) => {
    reducedMotion = e.matches;
    startLoop();
  };

  resize();
  startLoop();

  globalThis.addEventListener('resize', onResize, { passive: true });
  globalThis.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  motionQuery?.addEventListener?.('change', onMotionChange);

  cleanup = () => {
    stopLoop();
    renderStatic = null;
    globalThis.removeEventListener('resize', onResize);
    globalThis.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    motionQuery?.removeEventListener?.('change', onMotionChange);
  };
});
</script>

<template>
  <div class="auriga-backdrop" :class="{ light }" aria-hidden="true">
    <div class="backdrop-base" />
    <canvas ref="canvasRef" class="backdrop-canvas" />
    <div class="backdrop-vignette" />
  </div>
</template>

<style scoped>
.auriga-backdrop {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  contain: strict;
}
.backdrop-base {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(
      90% 60% at 50% -10%,
      rgba(37, 99, 235, 0.16) 0%,
      rgba(15, 23, 42, 0.06) 52%,
      transparent 100%
    ),
    linear-gradient(180deg, #060b14 0%, #04070e 52%, #03050a 100%);
  transition: background 0.35s ease;
}
.auriga-backdrop.light .backdrop-base {
  background:
    radial-gradient(
      85% 55% at 50% -8%,
      rgba(59, 130, 246, 0.11) 0%,
      rgba(226, 236, 248, 0.4) 55%,
      transparent 100%
    ),
    linear-gradient(180deg, #f6f9fc 0%, #eef3f8 100%);
}
.backdrop-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.backdrop-vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    78% 72% at 50% 45%,
    transparent 52%,
    rgba(2, 4, 9, 0.56) 100%
  );
}
.auriga-backdrop.light .backdrop-vignette {
  background: radial-gradient(
    80% 74% at 50% 45%,
    transparent 60%,
    rgba(203, 217, 234, 0.22) 100%
  );
}
</style>
