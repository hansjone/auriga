<script setup lang="ts">
import { computed } from 'vue';
import { BrandMark } from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import DesktopDownload from '../components/DesktopDownload.vue';
import OceanWhaleBackdrop from '../components/OceanWhaleBackdrop.vue';
const { locale } = useI18n();
const messages = {
  'zh-CN': {
    login: '登录',
    home: 'Auriga DSH 首页',
    title: '探索未至之境',
    sub: '汇聚智能，连接一切，让每一种可能自由发生',
  },
  en: {
    login: 'Sign in',
    home: 'Auriga DSH home',
    title: 'Explore the uncharted',
    sub: 'Gather intelligence, connect everything, and let every possibility unfold freely',
  },
};
const copy = computed(() => messages[locale.value === 'en' ? 'en' : 'zh-CN']);
</script>
<template>
  <div class="landing">
    <OceanWhaleBackdrop />
    <header class="landing-nav">
      <a class="landing-brand" href="/" :aria-label="copy.home"
        ><BrandMark :size="36" /><span>Auriga DSH</span></a
      >
      <nav>
        <button
          class="language"
          @click="locale = locale === 'en' ? 'zh-CN' : 'en'"
        >
          {{ locale === 'en' ? '中文' : 'EN' }}</button
        ><a class="sign-in" href="/login">{{ copy.login }}</a>
      </nav>
    </header>
    <section class="hero" :lang="locale === 'en' ? 'en' : 'zh-CN'">
      <div class="hero-content">
        <h1>{{ copy.title }}</h1>
        <p class="hero-sub">{{ copy.sub }}</p>
        <div class="hero-actions">
          <DesktopDownload />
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
  background: #040b13;
  color: #e8f0f7;
  overflow-x: hidden;
  overflow-y: auto;
}
.landing-nav {
  position: relative;
  z-index: 2;
  box-sizing: border-box;
  width: 100%;
  max-width: 1240px;
  margin: 0 auto;
  padding: 28px 40px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.landing-brand {
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.03em;
  color: inherit;
  text-decoration: none;
}
nav {
  display: flex;
  align-items: center;
  gap: 20px;
}
.language {
  border: 0;
  background: transparent;
  color: #a9bfd0;
  font: inherit;
  font-size: 14px;
  padding: 7px 12px;
  border-radius: 9px;
  cursor: pointer;
  transition:
    color 0.16s ease,
    background-color 0.16s ease;
}
.language:hover {
  color: #e8f0f7;
  background: rgba(150, 182, 208, 0.12);
}
.sign-in {
  color: #e8f0f7;
  text-decoration: none;
  border: 1px solid rgba(150, 182, 208, 0.32);
  background: rgba(14, 30, 46, 0.48);
  backdrop-filter: blur(12px);
  padding: 9px 20px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 550;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    transform 0.16s ease;
}
.sign-in:hover {
  border-color: rgba(168, 204, 232, 0.54);
  background: rgba(24, 52, 76, 0.68);
  transform: translateY(-1px);
}
.hero {
  position: relative;
  z-index: 1;
  min-height: 0;
  display: grid;
  align-items: center;
  text-align: center;
  padding: 0 32px 0;
}
.hero-content {
  width: 100%;
  max-width: 960px;
  margin: auto;
  animation: heroReveal 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes heroReveal {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
h1 {
  font-size: clamp(38px, 5.2vw, 64px);
  font-weight: 650;
  line-height: 1.18;
  letter-spacing: -0.04em;
  text-wrap: balance;
  margin: 0 0 22px;
  background: linear-gradient(180deg, #ffffff 0%, #cfe4f5 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 8px 28px rgba(2, 12, 24, 0.45));
}
.hero-sub {
  color: #c0d4e4;
  font-size: clamp(16px, 1.5vw, 19px);
  line-height: 1.75;
  margin: 0 auto 40px;
  max-width: 620px;
  text-shadow: 0 2px 16px rgba(2, 12, 24, 0.42);
}
@media (prefers-reduced-motion: reduce) {
  .hero-content {
    animation: none;
  }
}
.hero-actions {
  display: flex;
  justify-content: center;
}
a:focus-visible,
button:focus-visible {
  outline: 2px solid #8fb9d6;
  outline-offset: 4px;
}
@media (max-width: 600px) {
  .landing-nav {
    padding: 20px 20px;
  }
  .landing-brand {
    gap: 8px;
    font-size: 17px;
  }
  nav {
    gap: 12px;
  }
  .sign-in {
    padding: 7px 14px;
  }
  .hero {
    padding: 2vh 20px 9vh;
  }
  .hero-sub {
    font-size: 15px;
    margin-bottom: 32px;
  }
}
@media (max-height: 550px) {
  .landing-nav {
    padding-block: 14px;
  }
  .hero {
    padding-bottom: 18px;
  }
  h1 {
    font-size: 32px;
    margin-bottom: 12px;
  }
  .hero-sub {
    margin-bottom: 20px;
    font-size: 14px;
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
