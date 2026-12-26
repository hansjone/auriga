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
import AurigaBackdrop from '../components/AurigaBackdrop.vue';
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
  <AurigaBackdrop v-if="!deviceContinuation" variant="workspace" />
  <LoginTopBar v-if="!deviceContinuation" />
  <section
    class="auriga-login login-panel"
    :class="{ 'auriga-qr-login': uacActive }"
  >
    <header class="qr-heading">
      <h1>{{ heading }}</h1>
    </header>
    <div class="login-content">
      <p v-if="error" class="auriga-login-error" role="alert">{{ error }}</p>
      <p v-if="loading && !uacActive" class="auriga-login-status" role="status">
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
      :providers="providers"
      :selected-id="selectedProvider?.id"
      :disabled="busy || loading"
      @select="selectProvider"
    />
  </section>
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
</style>
