<script setup lang="ts">
import { computed } from 'vue';
import { BrandMark } from '@auriga/shared';
import { useI18n } from 'vue-i18n';
import DesktopDownload from '../components/DesktopDownload.vue';

const { locale } = useI18n();
const messages = {
  'zh-CN': {
    login: '登录',
    home: 'Auriga DSH 首页',
    title: '探索未至之境',
    sub: '仰望星空时，我们也在回望时间',
  },
  en: {
    login: 'Sign in',
    home: 'Auriga DSH home',
    title: 'Explore the uncharted',
    sub: 'To look at the stars is to look back in time',
  },
};
const copy = computed(() => messages[locale.value === 'en' ? 'en' : 'zh-CN']);
</script>

<template>
  <div class="landing">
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
        <a class="sign-in" href="/login">{{ copy.login }}</a>
      </nav>
    </header>

    <section class="hero" :lang="locale === 'en' ? 'en' : 'zh-CN'">
      <div class="hero-content">
        <h1>{{ copy.title }}</h1>
        <p class="hero-sub">{{ copy.sub }}</p>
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
  grid-template-columns: minmax(0, 1fr);
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  grid-template-rows: auto 1fr;
  background: #02142a;
  color: #f4f9ff;
}
.landing::before {
  content: '';
  position: absolute;
  z-index: -1;
  inset: 0;
  background:
    linear-gradient(180deg, #010f23b3, transparent 22%),
    linear-gradient(90deg, #02132970, transparent 64%),
    url('./auriga-night.webp') 62% 54% / cover no-repeat;
}
.landing-nav,
.hero {
  width: min(86%, 1360px);
  margin-inline: auto;
  box-sizing: border-box;
}
.landing-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-block: clamp(20px, 3.8vh, 42px);
  gap: 8px;
  flex-wrap: wrap;
}
.landing-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: inherit;
  text-decoration: none;
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.02em;
}
.brand-sub {
  font-weight: 450;
  color: #bad2e7;
}
nav {
  display: flex;
  align-items: center;
  gap: 16px;
}
.language,
.sign-in {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  min-height: 38px;
  border-radius: 9px;
  font: inherit;
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
  text-decoration: none;
}
.language {
  color: #d2e5f7;
  background: transparent;
  padding-inline: 10px;
}
.language:hover {
  background: #ffffff1a;
}
.sign-in {
  padding: 0 22px;
  color: #07342e;
  background: #72eddb;
}
.sign-in:hover {
  background: #9af8ea;
}
.hero {
  display: flex;
  align-items: center;
  text-align: left;
  padding-block: 42px max(15vh, 80px);
}
.hero-content {
  min-width: 0;
  max-width: 56%;
  margin-left: 4%;
  text-shadow: 0 2px 14px #03122780;
}
h1 {
  margin: 0;
  font-size: clamp(38px, 5.2vw, 84px);
  font-weight: 650;
  line-height: 1.15;
  letter-spacing: 0.035em;
  text-wrap: balance;
}
h1:lang(en) {
  letter-spacing: -0.03em;
}
.hero-sub {
  margin: 22px 0 0;
  color: rgb(255 255 255 / 68%);
  font-size: clamp(16px, 1.5vw, 21px);
  line-height: 1.65;
  text-wrap: balance;
}
.hero-downloads {
  margin-top: 34px;
  text-shadow: none;
}
a:focus-visible,
button:focus-visible {
  outline: 2px solid #9af8ea;
  outline-offset: 4px;
}
@media (max-aspect-ratio: 1/1) {
  .landing::before {
    top: 25%;
    background: url('./auriga-night.webp') 80% 55% / cover no-repeat;
    mask-image: linear-gradient(transparent, black 32%);
  }
  .hero {
    align-items: flex-start;
    padding-block: 8vh 45vh;
  }
  .hero-content {
    max-width: 100%;
    margin: 0;
  }
  h1 {
    font-size: clamp(36px, 10vw, 68px);
  }
  .hero-sub {
    margin-top: 14px;
  }
  .hero-downloads {
    margin-top: 24px;
  }
}
@media (max-width: 600px) {
  .landing-nav,
  .hero {
    width: 88%;
  }
  .landing-brand {
    gap: 7px;
    font-size: 16px;
  }
  nav {
    gap: 4px;
  }
  .sign-in {
    padding-inline: 16px;
  }
}
@media (max-height: 490px) and (orientation: landscape) {
  .landing-nav {
    padding-block: 10px;
  }
  .hero {
    padding-block: 16px 40px;
  }
  .hero-sub,
  .hero-downloads {
    margin-top: 16px;
  }
}
</style>
