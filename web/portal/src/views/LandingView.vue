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
    open: '登录云端工作台',
    title: '探索未至之境',
    sub: '在浏览器中使用云端助手，或下载桌面客户端。',
  },
  en: {
    login: 'Sign in',
    home: 'Auriga DSH home',
    open: 'Sign in to your workspace',
    title: 'Explore the uncharted',
    sub: 'Use a cloud agent in your browser or download the desktop app.',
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
        <a class="nav-login" href="/login">{{ copy.login }}</a>
      </nav>
    </header>

    <section class="hero" :lang="locale === 'en' ? 'en' : 'zh-CN'">
      <div class="hero-content">
        <h1>{{ copy.title }}</h1>
        <p class="hero-sub">{{ copy.sub }}</p>
        <a class="sign-in" href="/login">{{ copy.open }}</a>
        <DesktopDownload class="hero-downloads" />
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
  font-size: 17px;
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
.nav-login {
  color: #eef4fb;
  font-size: 14px;
  text-decoration: none;
  padding: 7px 12px;
}
.nav-login:hover {
  text-decoration: underline;
}
.hero {
  position: relative;
  z-index: 1;
  min-height: 0;
  display: grid;
  align-items: center;
  text-align: center;
  padding: 36px 5% 8vh;
}
.hero-content {
  width: 100%;
  max-width: 660px;
  margin: auto;
  min-width: 0;
}
h1 {
  font-size: clamp(34px, 4.5vw, 60px);
  font-weight: 660;
  line-height: 1.18;
  letter-spacing: -0.02em;
  text-wrap: balance;
  margin: 0 0 18px;
  color: #f3f8ff;
  text-shadow: 0 2px 14px #06132c;
}
.hero-sub {
  color: #bdcfe4;
  font-size: clamp(15px, 1.4vw, 17px);
  line-height: 1.7;
  margin: 0 auto 28px;
  text-wrap: balance;
}
.sign-in {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 46px;
  padding: 0 26px;
  border-radius: 10px;
  font-size: 16px;
  font-weight: 600;
  text-decoration: none;
  color: #07342e;
  background: #68ebdb;
}
.sign-in:hover {
  background: #92f6e7;
}
.hero-downloads {
  margin-top: clamp(36px, 7vh, 76px);
}
a:focus-visible,
button:focus-visible {
  outline: 2px solid #8fb9d6;
  outline-offset: 4px;
}
@media (max-width: 600px) {
  .landing-nav {
    padding: 14px 5%;
    gap: 6px;
    flex-wrap: wrap;
  }
  .landing-brand {
    font-size: 15px;
  }
  .hero {
    padding-block: 24px 36px;
  }
}
</style>
