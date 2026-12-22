<script setup lang="ts">
import { computed } from 'vue';
import { BrandMark } from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import DesktopDownload from '../components/DesktopDownload.vue';
import AurigaBackdrop from '../components/AurigaBackdrop.vue';

const { locale } = useI18n();
const messages = {
  'zh-CN': {
    login: '登录工作台',
    home: 'Auriga DSH 首页',
    eyebrow: '次世代智能体空间',
    title: '探索未至之境',
    sub: '汇聚智能，连接一切，让每一种可能自由发生',
    signals: ['自主演进', '全域互联', '瞬息抵达'],
  },
  en: {
    login: 'Sign in',
    home: 'Auriga DSH home',
    eyebrow: 'NEXT-GEN AGENT HORIZON',
    title: 'Explore the uncharted',
    sub: 'Gather intelligence, connect everything, and let every possibility unfold freely',
    signals: ['Autonomous Evolution', 'Borderless Mesh', 'Instant Presence'],
  },
};
const copy = computed(() => messages[locale.value === 'en' ? 'en' : 'zh-CN']);
</script>

<template>
  <div class="landing">
    <AurigaBackdrop variant="hero" />
    <header class="landing-nav">
      <a class="landing-brand" href="/" :aria-label="copy.home">
        <BrandMark :size="32" />
        <span class="brand-wordmark"
          >Auriga <span class="brand-sub">DSH</span></span
        >
      </a>
      <nav>
        <button
          class="language"
          @click="locale = locale === 'en' ? 'zh-CN' : 'en'"
        >
          {{ locale === 'en' ? '中文' : 'EN' }}
        </button>
        <a class="sign-in" href="/login">
          <span>{{ copy.login }}</span>
          <svg
            class="sign-in-arrow"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M3.5 8h9m-3.25-3.25L12.5 8l-3.25 3.25"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </a>
      </nav>
    </header>

    <section class="hero" :lang="locale === 'en' ? 'en' : 'zh-CN'">
      <div class="hero-content">
        <div class="hero-badge">
          <span class="badge-dot" aria-hidden="true" />
          <span>{{ copy.eyebrow }}</span>
        </div>
        <h1>{{ copy.title }}</h1>
        <p class="hero-sub">{{ copy.sub }}</p>
        <div class="hero-actions">
          <DesktopDownload />
        </div>
        <div class="hero-signals" aria-hidden="true">
          <template v-for="(item, idx) in copy.signals" :key="item">
            <span v-if="idx > 0" class="signal-sep" />
            <span class="signal-item">{{ item }}</span>
          </template>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.landing {
  position: relative;
  isolation: isolate;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  display: grid;
  grid-template-rows: auto 1fr;
  background: #04070e;
  color: #edf3fa;
  overflow-x: hidden;
  overflow-y: auto;
}
.landing-nav {
  position: relative;
  z-index: 2;
  box-sizing: border-box;
  width: 100%;
  max-width: 1200px;
  margin: 0 auto;
  padding: 24px 36px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.landing-nav::after {
  content: '';
  position: absolute;
  left: 36px;
  right: 36px;
  bottom: 0;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(148, 184, 224, 0.14) 24%,
    rgba(148, 184, 224, 0.14) 76%,
    transparent 100%
  );
}
.landing-brand {
  display: inline-flex;
  gap: 11px;
  align-items: center;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: #f3f7fc;
  text-decoration: none;
  transition: opacity 0.18s ease;
}
.landing-brand:hover {
  opacity: 0.9;
}
.brand-sub {
  font-weight: 450;
  color: #8aa4c2;
  letter-spacing: 0.02em;
}
nav {
  display: flex;
  align-items: center;
  gap: 14px;
}
.language {
  border: 1px solid transparent;
  background: transparent;
  color: #93a7be;
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  padding: 7px 12px;
  border-radius: 9px;
  cursor: pointer;
  transition:
    color 0.18s ease,
    background-color 0.18s ease,
    border-color 0.18s ease;
}
.language:hover {
  color: #eef4fb;
  background: rgba(148, 184, 224, 0.08);
  border-color: rgba(148, 184, 224, 0.14);
}
.sign-in {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #eef4fb;
  text-decoration: none;
  border: 1px solid rgba(164, 198, 236, 0.24);
  background: rgba(14, 23, 38, 0.62);
  backdrop-filter: blur(14px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  padding: 8px 16px;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 550;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    box-shadow 0.18s ease,
    transform 0.18s ease;
}
.sign-in:hover {
  border-color: rgba(164, 206, 252, 0.45);
  background: rgba(24, 39, 64, 0.78);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.14),
    0 8px 24px -10px rgba(56, 139, 253, 0.45);
  transform: translateY(-1px);
}
.sign-in-arrow {
  opacity: 0.78;
  transition:
    transform 0.18s ease,
    opacity 0.18s ease;
}
.sign-in:hover .sign-in-arrow {
  opacity: 1;
  transform: translateX(2px);
}
.hero {
  position: relative;
  z-index: 1;
  min-height: 0;
  display: grid;
  align-items: center;
  text-align: center;
  padding: 0 32px 4vh;
}
.hero-content {
  width: 100%;
  max-width: 880px;
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  animation: heroReveal 0.6s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes heroReveal {
  from {
    opacity: 0;
    transform: translateY(12px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.hero-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 26px;
  padding: 6px 14px 6px 11px;
  border-radius: 999px;
  border: 1px solid rgba(148, 188, 236, 0.2);
  background: rgba(12, 22, 38, 0.62);
  backdrop-filter: blur(12px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 8px 24px -12px rgba(37, 99, 235, 0.35);
  font-size: 12.5px;
  font-weight: 500;
  letter-spacing: 0.06em;
  color: #b8d3ee;
}
.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7dd3fc;
  box-shadow:
    0 0 0 3px rgba(125, 211, 252, 0.18),
    0 0 10px rgba(125, 211, 252, 0.65);
}
h1 {
  font-size: clamp(42px, 5.8vw, 72px);
  font-weight: 680;
  line-height: 1.12;
  letter-spacing: -0.04em;
  text-wrap: balance;
  margin: 0 0 22px;
  background: linear-gradient(180deg, #ffffff 12%, #dbeafe 68%, #9cc4ec 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 12px 36px rgba(4, 10, 22, 0.6));
}
.hero-sub {
  color: #97adc5;
  font-size: clamp(16px, 1.45vw, 19px);
  font-weight: 420;
  line-height: 1.72;
  margin: 0 auto 42px;
  max-width: 560px;
}
.hero-actions {
  position: relative;
  z-index: 10;
  display: flex;
  justify-content: center;
  width: 100%;
}
.hero-signals {
  margin-top: 48px;
  padding-top: 22px;
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px 16px;
  color: #8da4be;
  font-size: 12.5px;
  letter-spacing: 0.02em;
}
.hero-signals::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: min(360px, 72vw);
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgba(148, 184, 224, 0.2) 50%,
    transparent 100%
  );
}
.signal-sep {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(148, 184, 224, 0.35);
}
@media (prefers-reduced-motion: reduce) {
  .hero-content {
    animation: none;
  }
}
a:focus-visible,
button:focus-visible {
  outline: 2px solid #8fb9d6;
  outline-offset: 4px;
}
@media (max-width: 600px) {
  .landing-nav {
    padding: 18px 20px;
  }
  .landing-nav::after {
    left: 20px;
    right: 20px;
  }
  .landing-brand {
    gap: 8px;
    font-size: 16.5px;
  }
  nav {
    gap: 8px;
  }
  .sign-in {
    padding: 7px 13px;
    font-size: 13px;
  }
  .hero {
    padding: 2vh 20px 8vh;
  }
  .hero-badge {
    margin-bottom: 20px;
    font-size: 11.5px;
  }
  .hero-sub {
    font-size: 15px;
    margin-bottom: 32px;
  }
  .hero-signals {
    margin-top: 36px;
    font-size: 12px;
  }
}
@media (max-height: 580px) {
  .landing-nav {
    padding-block: 14px;
  }
  .hero {
    padding-bottom: 18px;
  }
  .hero-badge {
    margin-bottom: 14px;
  }
  h1 {
    font-size: 34px;
    margin-bottom: 12px;
  }
  .hero-sub {
    margin-bottom: 22px;
    font-size: 14px;
  }
  .hero-signals {
    margin-top: 24px;
    padding-top: 14px;
  }
}
@media (max-height: 700px) {
  .hero :deep(.release-panel) {
    position: fixed;
    top: auto;
    bottom: 12px;
    max-height: calc(100dvh - 100px);
    overflow-y: auto;
  }
}
</style>
