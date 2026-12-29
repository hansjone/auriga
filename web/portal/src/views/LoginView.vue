<script setup lang="ts">
import { resumeLoginCallback } from '../../../shared/src/login-callback';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  createUacLoginView,
  type UacPageEvent,
} from '../../../shared/src/native-login/uac';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import {
  StepContainer,
  type ClientStep,
  type LoginProvider,
  type LoginTransaction,
  type StepInput,
  isApiError,
} from '@auriga/shared';
import { iamApi as portalIamApi } from '../api';
import { loginReturnTo } from '../login-return';
import type { IamApi } from '@auriga/shared';
import {
  navigationCorrelationId,
  takeNavigationContext,
} from '../../../shared/src/api/correlation';
import LoginMethods from '../../../shared/src/LoginMethods.vue';
import LoginTopBar from '../../../shared/src/LoginTopBar.vue';
import { pickLocalized } from '@auriga/shared';
import {
  loginPreference,
  preferredLoginProvider,
} from '../../../shared/src/login-preference';

const { t, locale } = useI18n();
const props = defineProps<{ deviceContinuation?: boolean; authApi?: IamApi }>();
const iamApi = props.authApi ?? portalIamApi;
const emit = defineEmits<{ authEvent: [event: UacPageEvent]; signedIn: [] }>();
const route = useRoute(),
  router = useRouter();
const providers = ref<LoginProvider[]>([]),
  tx = ref<LoginTransaction | null>(null);
const selectedProvider = ref<LoginProvider | null>(null);
const heading = computed(() => {
  const kind = selectedProvider.value?.connectorType;
  if (kind === 'uac')
    return locale.value === 'en' ? 'Scan to sign in' : '扫码登录';
  if (!props.deviceContinuation && providers.value.length > 1)
    return locale.value === 'en' ? 'Sign in' : '登录工作台';
  if (kind === 'team-account')
    return locale.value === 'en' ? 'Team account' : '团队账号';
  if (kind === 'emergency')
    return locale.value === 'en' ? 'Emergency account' : '应急账号';
  return selectedProvider.value
    ? pickLocalized(selectedProvider.value.displayName, locale.value)
    : locale.value === 'en'
      ? 'Sign in to your workspace'
      : '登录团队工作台';
});
const error = ref(''),
  loading = ref(true),
  busy = ref(false);
const uacRoot = ref<globalThis.HTMLElement>(),
  uacActive = ref(false);
let uacView: ReturnType<typeof createUacLoginView> | undefined;
watch(locale, (value) => uacView?.setLocale(value));
let alive = true,
  generation = 0;
const current = (version: number) => alive && generation === version;
function describe(error: unknown) {
  const code = isApiError(error) ? error.problem.code : '';
  const known = [
    'iam.invalid_credentials',
    'common.forbidden',
    'common.unauthenticated',
    'common.validation_failed',
    'common.rate_limited',
    'common.unavailable',
  ];
  const key = known.includes(code) ? 'errors.' + code : 'errors.unknown';
  const message = t(key);
  // Never render upstream problem detail/title, which may contain secrets.
  return message === key ? t('errors.unknown') : message;
}
async function cancelTx(value: LoginTransaction | null) {
  if (value?.purpose === 'login' && value.status === 'pending')
    await iamApi.cancelLoginTransaction(value.id);
}
function leaveDocument() {
  if (!alive) return;
  alive = false;
  generation++;
  void uacView?.dispose();
  // Navigation to the identity provider is part of the pending transaction.
  if (tx.value?.step.type !== 'redirect')
    void cancelTx(tx.value).catch(() => {});
}
function restoreDocument(event: globalThis.PageTransitionEvent) {
  if (event.persisted && !props.deviceContinuation)
    globalThis.location.reload();
}
onUnmounted(() => {
  leaveDocument();
  globalThis.removeEventListener('pagehide', leaveDocument);
  globalThis.removeEventListener('pageshow', restoreDocument);
});
onMounted(async () => {
  globalThis.addEventListener('pagehide', leaveDocument);
  globalThis.addEventListener('pageshow', restoreDocument);
  const version = generation;
  try {
    const res = await iamApi.listLoginProviders();
    if (!current(version)) return;
    providers.value = res.items;
    if (!props.deviceContinuation && route.query.tx !== undefined) {
      const resumed = await resumeLoginCallback(
        route.query.tx,
        res.items,
        (id) => iamApi.getLoginTransaction(id),
      );
      if (!current(version)) return;
      selectedProvider.value = resumed.provider;
      tx.value = resumed.tx;
      return;
    }
    const initial =
      preferredLoginProvider(res.items, document) ??
      res.items.find((p) => p.connectorType !== 'emergency') ??
      res.items[0];
    if (initial) await selectProvider(initial);
  } catch (e) {
    if (current(version))
      error.value =
        providers.value.length && route.query.tx !== undefined
          ? locale.value === 'en'
            ? 'Could not resume sign-in. Choose a sign-in method again.'
            : '无法继续登录，请重新选择登录方式。'
          : describe(e);
  } finally {
    if (alive) loading.value = false;
  }
});
function validate(value: LoginTransaction) {
  if (value.purpose !== 'login') throw new Error('Invalid login purpose');
  return value;
}
async function selectProvider(provider: LoginProvider, restart = false) {
  if (!alive || busy.value) return;
  if (
    !restart &&
    selectedProvider.value?.id === provider.id &&
    (uacActive.value || tx.value)
  )
    return;
  selectedProvider.value = provider;
  const version = ++generation;
  busy.value = true;
  loading.value = true;
  error.value = '';
  const previous = tx.value;
  tx.value = null;
  const oldView = uacView;
  uacView = undefined;
  uacActive.value = false;
  try {
    await oldView?.dispose();
    await cancelTx(previous);
    if (!current(version)) return;
    if (provider.connectorType === 'uac' && uacRoot.value) {
      uacActive.value = true;
      const context = takeNavigationContext(document, provider.id);
      const navigation =
        loginPreference(document) === 'company' ? context : undefined;
      uacView = createUacLoginView(uacRoot.value, {
        api: iamApi,
        providerId: provider.id,
        targetName: provider.displayName,
        navigation,
        initialCorrelationId: navigationCorrelationId(document),
        locale: locale.value,
        onEvent: (event) => emit('authEvent', event),
        invitationCode:
          typeof route.query.invitation === 'string'
            ? route.query.invitation
            : undefined,
        onComplete: (result) => {
          if (!current(version)) return;
          if (result.state === 'authenticated') finishLogin();
          else if (result.state === 'additional_step_required') {
            busy.value = true;
            void iamApi
              .getLoginTransaction(result.transactionId)
              .then((value) => {
                if (!current(version)) return;
                tx.value = validate(value);
                uacActive.value = false;
                void uacView?.dispose();
              })
              .catch((e) => {
                if (current(version)) error.value = describe(e);
              })
              .finally(() => {
                if (current(version)) busy.value = false;
              });
          }
        },
      });
      return;
    }
    uacActive.value = false;
    const value = await iamApi.createLoginTransaction({
      providerId: provider.id,
      purpose: 'login',
      returnTo: props.deviceContinuation ? route.fullPath : destination(),
      invitationCode:
        typeof route.query.invitation === 'string'
          ? route.query.invitation
          : undefined,
    });
    if (!current(version)) {
      await cancelTx(value);
      return;
    }
    tx.value = validate(value);
  } catch (e) {
    if (current(version)) error.value = describe(e);
  } finally {
    if (current(version)) {
      busy.value = false;
      loading.value = false;
    }
  }
}
async function onSubmit(input: StepInput) {
  if (!tx.value || busy.value || !alive) return;
  const version = generation,
    value = tx.value;
  busy.value = true;
  error.value = '';
  try {
    const result = await iamApi.advanceLoginTransaction(value.id, input);
    if (current(version)) tx.value = validate(result);
  } catch (e) {
    if (current(version)) error.value = describe(e);
  } finally {
    if (current(version)) busy.value = false;
  }
}
async function onRetry() {
  if (!tx.value) return;
  const provider = providers.value.find((p) => p.id === tx.value?.provider.id);
  if (provider) await selectProvider(provider, true);
}
function destination() {
  const path = loginReturnTo(route.query.returnTo);
  return path?.split(/[?#]/, 1)[0] === '/account/security' ? path : '/';
}
function callbackDestination(redirectTo: unknown) {
  const path = loginReturnTo(redirectTo);
  if (!path) return '/';
  if (path.split(/[?#]/, 1)[0] === '/account/security') return path;
  return /^\/device\/[BCDFGHJKLMNPQRSTVWXZ]{4}-?[BCDFGHJKLMNPQRSTVWXZ]{4}(?:\?mode=manual)?$/i.test(
    path,
  )
    ? path
    : '/';
}
function finishLogin(redirectTo?: string) {
  if (!alive) return;
  if (props.deviceContinuation) emit('signedIn');
  else if (tx.value && route.query.tx === tx.value.id)
    void router.replace(callbackDestination(redirectTo));
  else void router.replace(destination());
}
const step = (): ClientStep | null =>
  (tx.value?.step as ClientStep | undefined) ?? null;
</script>

<template>
  <div :class="deviceContinuation ? 'login-embedded' : 'portal-login'">
    <LoginTopBar v-if="!deviceContinuation" />
    <section
      class="auriga-login login-panel"
      :class="{ 'auriga-qr-login': uacActive }"
    >
      <header class="qr-heading">
        <h1>{{ heading }}</h1>
      </header>
      <LoginMethods
        v-if="!deviceContinuation"
        show-labels
        :providers="providers"
        :selected-id="selectedProvider?.id"
        :disabled="busy || loading"
        @select="selectProvider"
      />
      <div class="login-content">
        <p v-if="error" class="auriga-login-error" role="alert">{{ error }}</p>
        <p
          v-if="loading && !uacActive"
          class="auriga-login-status"
          role="status"
        >
          {{ t('login.loading') }}
        </p>
        <div v-show="uacActive" ref="uacRoot" />
        <fieldset v-if="step()" class="auriga-login-step" :disabled="busy">
          <StepContainer
            :key="tx!.id"
            :step="step()!"
            @submit="onSubmit"
            @retry="onRetry"
            @complete="finishLogin"
          />
        </fieldset>
        <div v-if="!loading && !tx && !uacActive" class="login-idle">
          <button
            v-if="selectedProvider"
            class="restart"
            type="button"
            :disabled="busy"
            @click="selectProvider(selectedProvider)"
          >
            {{ locale === 'en' ? 'Continue sign-in' : '继续登录' }}
          </button>
          <p v-else role="status">
            {{
              locale === 'en'
                ? 'No sign-in methods available. Contact your administrator.'
                : '暂无可用登录方式，请联系管理员。'
            }}
          </p>
        </div>
      </div>
      <LoginMethods
        v-if="deviceContinuation"
        :providers="providers"
        :selected-id="selectedProvider?.id"
        :disabled="busy || loading"
        @select="selectProvider"
      />
    </section>
  </div>
</template>
<style scoped>
.login-panel {
  position: relative;
  z-index: 1;
  width: min(392px, 100%);
  min-height: 0;
  padding: 30px 28px 22px;
  border-radius: 22px;
  border: 1px solid rgba(154, 190, 232, 0.16);
  background: rgba(10, 17, 30, 0.78);
  backdrop-filter: blur(24px) saturate(145%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.09),
    0 28px 64px -26px rgba(0, 0, 0, 0.78);
}
.login-panel.auriga-qr-login {
  min-height: 0;
}
.qr-heading {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
  flex-shrink: 0;
  width: 100%;
  text-align: center;
}
.qr-heading h1 {
  font-size: 18px;
  line-height: 24px;
  font-weight: 500;
  margin: 0;
  color: var(--auriga-text);
}
.login-content {
  width: 100%;
}
.login-panel :deep(.form-step[data-form-id='password'] > .title) {
  display: none;
}
.auriga-qr-login :deep([data-testid='uac-target']),
.auriga-qr-login :deep(.uac-cancel),
.auriga-qr-login :deep(.uac-actions) {
  display: none;
}
.auriga-qr-login :deep(.uac-status-row) {
  height: 28px;
}
.auriga-login-step {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.login-idle {
  text-align: center;
  color: var(--auriga-muted);
  font-size: 13px;
  padding: 20px 0 8px;
}
.login-panel :deep(.login-methods) {
  margin-top: 10px;
}
.restart {
  font: inherit;
  color: var(--auriga-text);
  background: transparent;
  border: 1px solid var(--auriga-border);
  border-radius: 8px;
  padding: 12px;
  cursor: pointer;
}
button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--auriga-accent-line);
  outline-offset: 2px;
}
@media (max-width: 390px) {
  .login-panel {
    padding-inline: 24px;
  }
}
.login-embedded {
  display: contents;
}
.portal-login {
  --auriga-text: #f4f9ff;
  --auriga-muted: #c0d2e4;
  --auriga-accent: #72eddb;
  --auriga-on-accent: #07342e;
  --auriga-accent-line: #72eddb;
  --auriga-field-bg: rgb(15 39 64 / 88%);
  --auriga-border: rgb(180 212 241 / 25%);
  --auriga-border-strong: #8eb5d4;
  --auriga-danger: #ffd1c7;
  --auriga-danger-soft: #562d38;
  width: 100%;
  min-height: 100vh;
  min-height: 100dvh;
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: min(86%, 1360px);
  grid-template-rows: auto 1fr;
  justify-content: center;
  color: var(--auriga-text);
  background: #02142a;
}
.portal-login::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    linear-gradient(180deg, #010f23b3, transparent 22%),
    linear-gradient(90deg, #021329bd, #0213299c 32%, transparent 66%),
    url('./auriga-night.webp') 62% 54% / cover no-repeat;
}
.portal-login .auriga-login-topbar {
  position: static;
  max-width: none;
  padding: clamp(20px, 3.8vh, 42px) 0;
  color: inherit;
  flex-wrap: wrap;
  gap: 8px;
}
.portal-login :deep(.brand) {
  font-size: 19px;
  letter-spacing: -0.02em;
  gap: 10px;
}
.portal-login :deep(.auriga-mark) {
  width: 32px;
  height: 32px;
}
.portal-login :deep(nav) {
  gap: 16px;
}
.portal-login :deep(nav button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  border-radius: 9px;
  font-size: 14px;
  font-weight: 600;
  padding: 0 10px;
  color: #d2e5f7;
}
.portal-login :deep(.back) {
  padding-inline: 16px;
  background: #0b20389c;
  border-color: #ffffff42;
  gap: 9px;
  color: #f4f9ff;
}
.portal-login :deep(.back::before) {
  content: '';
  width: 6px;
  height: 6px;
  border: solid currentColor;
  border-width: 0 0 1.5px 1.5px;
  transform: rotate(45deg);
}
.portal-login :deep(nav button:hover) {
  background: #ffffff1a;
}
.portal-login .login-panel {
  align-self: center;
  width: min(376px, 65%);
  margin: 28px 0 max(11vh, 56px) 4%;
  min-width: 0;
  color-scheme: dark;
  padding: 0;
  border: 0;
  background: none;
  backdrop-filter: none;
  box-shadow: none;
}
.portal-login .qr-heading {
  justify-content: flex-start;
  margin-bottom: 18px;
  text-align: left;
}
.portal-login h1 {
  font-size: clamp(30px, 2.7vw, 40px);
  font-weight: 650;
  letter-spacing: 0.02em;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.portal-login .login-panel :deep(.login-methods) {
  margin-top: 0;
}
.portal-login :deep(.form-step) {
  gap: 20px;
}
.portal-login :deep(.field) {
  font-size: 14px;
  gap: 8px;
}
.portal-login :deep(.field:not(.field-otp) input),
.portal-login :deep(.field select),
.portal-login :deep(.primary) {
  height: 46px;
  border-radius: 10px;
  font-size: 16px;
}
.portal-login :deep(.field input:focus),
.portal-login :deep(.field select:focus) {
  border-color: var(--auriga-accent-line);
  box-shadow: 0 0 0 3px rgb(114 237 219 / 13%);
}
.portal-login :deep(.field input:autofill) {
  -webkit-text-fill-color: var(--auriga-text);
  box-shadow: inset 0 0 0 40px #142f4b;
  caret-color: var(--auriga-text);
}
.portal-login :deep(.primary) {
  margin-top: 6px;
  color: var(--auriga-on-accent);
  background: var(--auriga-accent);
}
.portal-login :deep(.primary:focus-visible) {
  outline-color: white;
  outline-offset: 4px;
}
.portal-login .login-idle,
.portal-login .auriga-login-status {
  text-align: left;
  align-self: flex-start;
}
@media (max-aspect-ratio: 1/1), (max-width: 630px) and (min-height: 521px) {
  .portal-login {
    grid-template-columns: 88%;
  }
  .portal-login::before {
    inset: auto 0 0;
    height: min(50vh, 56%);
    mask-image: linear-gradient(transparent, black 45%);
    background: url('./auriga-night.webp') 79% 54% / cover no-repeat;
  }
  .portal-login .login-panel {
    align-self: start;
    justify-self: center;
    margin: clamp(16px, 4vh, 54px) 0 34vh;
    width: min(100%, 400px);
  }
}
@media (max-width: 600px) {
  .portal-login :deep(.brand) {
    gap: 7px;
    font-size: 16px;
  }
  .portal-login :deep(nav) {
    gap: 4px;
  }
  .portal-login :deep(.back) {
    padding-inline: 12px;
  }
  .portal-login .qr-heading {
    margin-bottom: 12px;
  }
  .portal-login :deep(.form-step) {
    gap: 16px;
  }
}
@media (max-width: 355px) {
  .portal-login :deep(.brand) {
    font-size: 15px;
    gap: 5px;
  }
  .portal-login :deep(.auriga-mark) {
    width: 28px;
    height: 28px;
  }
  .portal-login :deep(nav button) {
    padding-inline: 7px;
  }
  .portal-login :deep(.back::before) {
    display: none;
  }
}
@media (max-height: 520px) and (orientation: landscape) {
  .portal-login .auriga-login-topbar {
    padding-block: 8px;
  }
  .portal-login .login-panel {
    margin-block: 4px 10px;
  }
  .portal-login .qr-heading {
    margin-bottom: 4px;
  }
  .portal-login h1 {
    font-size: 24px;
  }
  .portal-login .login-panel :deep(.login-methods) {
    margin-bottom: 12px;
  }
  .portal-login :deep(.login-methods button) {
    min-height: 38px;
  }
  .portal-login :deep(.form-step) {
    gap: 12px;
  }
  .portal-login :deep(.field) {
    gap: 4px;
  }
  .portal-login :deep(.field:not(.field-otp) input),
  .portal-login :deep(.field select),
  .portal-login :deep(.primary) {
    height: 40px;
  }
  .portal-login :deep(.primary) {
    margin-top: 2px;
  }
}
@media (max-height: 350px) and (orientation: landscape) {
  .portal-login .qr-heading:has(+ .login-methods) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
</style>
