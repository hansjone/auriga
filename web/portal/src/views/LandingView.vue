<script setup lang="ts">
import { computed } from 'vue';
import { BrandMark } from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import DesktopDownload from '../components/DesktopDownload.vue';
import AurigaBackdrop from '../components/AurigaBackdrop.vue';

const { locale } = useI18n();
const messages = {
  'zh-CN': {
    login: '登录',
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
        <BrandMark :size="24" />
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
        <a class="sign-in" href="/login">{{ copy.login }}</a>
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
        <div class="hero-signals">
          <template v-for="(item, idx) in copy.signals" :key="item">
            <span v-if="idx > 0" class="signal-sep" aria-hidden="true" />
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
  max-width: 1120px;
  margin: 0 auto;
  padding: 18px 28px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.landing-nav::after {
  content: '';
  position: absolute;
  left: 28px;
  right: 28px;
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
  gap: 8px;
  align-items: center;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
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
  gap: 10px;
}
.language {
  border: 1px solid transparent;
  background: transparent;
  color: #93a7be;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  padding: 5px 10px;
  border-radius: 7px;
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
  color: #eef4fb;
  text-decoration: none;
  border: 1px solid rgba(164, 198, 236, 0.24);
  background: rgba(14, 23, 38, 0.62);
  backdrop-filter: blur(14px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  padding: 6px 14px;
  border-radius: 8px;
  font-size: 12.5px;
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
  gap: 6px;
  margin-bottom: 18px;
  padding: 4px 11px 4px 9px;
  border-radius: 999px;
  border: 1px solid rgba(148, 188, 236, 0.2);
  background: rgba(12, 22, 38, 0.62);
  backdrop-filter: blur(12px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.08),
    0 8px 24px -12px rgba(37, 99, 235, 0.35);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.06em;
  color: #b8d3ee;
}
.badge-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #7dd3fc;
  box-shadow:
    0 0 0 2.5px rgba(125, 211, 252, 0.18),
    0 0 8px rgba(125, 211, 252, 0.65);
}
h1 {
  font-size: clamp(30px, 3.8vw, 48px);
  font-weight: 660;
  line-height: 1.15;
  letter-spacing: -0.035em;
  text-wrap: balance;
  margin: 0 0 14px;
  background: linear-gradient(180deg, #ffffff 12%, #dbeafe 68%, #9cc4ec 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 10px 28px rgba(4, 10, 22, 0.6));
}
.hero-sub {
  color: #97adc5;
  font-size: clamp(13px, 1.05vw, 14.5px);
  font-weight: 420;
  line-height: 1.7;
  margin: 0 auto 28px;
  max-width: 460px;
}
.hero-actions {
  position: relative;
  z-index: 10;
  display: flex;
  justify-content: center;
  width: 100%;
}
.hero-signals {
  margin-top: 32px;
  padding-top: 16px;
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px 13px;
  color: #8da4be;
  font-size: 11.5px;
  letter-spacing: 0.02em;
}
.hero-signals::before {
  content: '';
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  width: min(260px, 60vw);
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
    padding: 14px 16px;
  }
  .landing-nav::after {
    left: 16px;
    right: 16px;
  }
  .landing-brand {
    gap: 7px;
    font-size: 14px;
  }
  nav {
    gap: 8px;
  }
  .sign-in {
    padding: 5px 12px;
    font-size: 12px;
  }
  .hero {
    padding: 2vh 18px 7vh;
  }
  .hero-badge {
    margin-bottom: 14px;
    font-size: 10.5px;
  }
  .hero-sub {
    font-size: 13px;
    margin-bottom: 22px;
  }
  .hero-signals {
    margin-top: 24px;
    font-size: 11px;
  }
}
@media (max-height: 580px) {
  .landing-nav {
    padding-block: 12px;
  }
  .hero {
    padding-bottom: 16px;
  }
  .hero-badge {
    margin-bottom: 12px;
  }
  h1 {
    font-size: clamp(26px, 3.6vw, 34px);
    margin-bottom: 10px;
  }
  .hero-sub {
    margin-bottom: 18px;
    font-size: 13px;
  }
  .hero-signals {
    margin-top: 20px;
    padding-top: 12px;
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
