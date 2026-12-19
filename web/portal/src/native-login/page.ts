import {
  createUacLoginView,
  type UacLoginOptions,
} from '../../../shared/src/native-login/uac';
import {
  navigationCorrelationId,
  takeNavigationContext,
} from '../../../shared/src/api/correlation';
import {
  createLoginView,
  type LoginView,
} from '../../../shared/src/native-login/index.js';
import type {
  ClientStep,
  StepInput,
} from '../../../shared/src/generated/steps';
import { createApiClient } from '../../../shared/src/api/client';
import {
  createIamApi,
  type LoginProvider,
  type LoginTransaction,
} from '../../../shared/src/api/iam';
import { isApiError } from '../../../shared/src/api/problem';
import {
  loginPreference,
  orderLoginProviders,
  preferredLoginProvider,
} from '../../../shared/src/login-preference';

const entry = '/instance-login.html';
const transactionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messages = {
  'zh-CN': {
    title: '登录 Auriga DSH',
    scope: '登录后选择要进入的 Agent。',
    portal: '打开门户登录页',
    language: '语言 / Language',
    checking: '正在确认登录会话…',
    providers: '请选择登录方式',
    empty: '当前没有可用的登录方式，请联系管理员。',
    signing: '正在处理登录…',
    form: '请完成登录表单',
    unsupported: '请前往门户登录页完成此验证步骤。',
    error: '暂时无法完成请求，请重试。',
    forbidden: '没有访问权限，请联系管理员。',
    limited: '请求过于频繁，请稍后重试。',
    expired: '登录或认证事务已失效，请重新登录。',
    timeout: '等待超时，可重新尝试。',
    cancelled: '登录已取消。',
    retry: '重试',
    cancel: '取消',
    change: '更换登录方式',
  },
  en: {
    title: 'Sign in to Auriga DSH',
    scope: 'Choose an agent after signing in.',
    portal: 'Open the sign-in portal',
    language: '语言 / Language',
    checking: 'Checking your sign-in session…',
    providers: 'Choose a sign-in method',
    empty: 'No sign-in methods are available. Contact an administrator.',
    signing: 'Processing sign-in…',
    form: 'Complete the sign-in form',
    unsupported: 'Complete this verification step in the sign-in portal.',
    error: 'The request could not be completed. Please retry.',
    forbidden: 'Access denied. Contact an administrator.',
    limited: 'Too many requests. Try again later.',
    expired: 'Your session or sign-in transaction expired. Sign in again.',
    timeout: 'Waiting timed out. You can try again.',
    cancelled: 'Sign-in cancelled.',
    retry: 'Retry',
    cancel: 'Cancel',
    change: 'Choose another sign-in method',
  },
};
type Locale = keyof typeof messages;
type Message = keyof (typeof messages)['en'];
class ExpiredLogin extends Error {}

/** Dependencies belong to this page, never to a shared portal/admin client. */
export interface InstanceLoginOptions {
  fetch?: typeof fetch;
  navigate?: (path: string) => void;
  uacObservability?: Pick<UacLoginOptions, 'onEvent'>;
}

/** Mount the cloud-only entry. Credentials and transactions stay in memory/cookies. */
export function mountInstanceLogin(
  root: HTMLElement,
  options: InstanceLoginOptions = {},
) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new Error('A browser document is required');
  let locale: Locale = doc.documentElement.lang.startsWith('en')
    ? 'en'
    : 'zh-CN';
  let disposed = false;
  let epoch = 0;
  let authBusy = false;
  let verifying = false;
  let status: Message = 'checking';
  let alert = false;
  let retryable = false;
  let retryAt = 0;
  let restoreRetry = false;
  let providers: LoginProvider[] = [];
  let tx: LoginTransaction | undefined;
  let providerId: string | undefined;
  let view: LoginView | undefined;
  let uacView: ReturnType<typeof createUacLoginView> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const shell = doc.createElement('section');
  shell.className = 'instance-login';
  const header = doc.createElement('header');
  const title = doc.createElement('h1');
  const languageLabel = doc.createElement('label');
  const language = doc.createElement('select');
  for (const [value, label] of [
    ['zh-CN', '中文'],
    ['en', 'English'],
  ]) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = label;
    language.append(option);
  }
  language.value = locale;
  languageLabel.append(language);
  header.append(title, languageLabel);
  const scope = doc.createElement('p');
  const notice = doc.createElement('p');
  const choices = doc.createElement('div');
  choices.className = 'providers';
  const loginRoot = doc.createElement('div');
  const actions = doc.createElement('div');
  actions.className = 'actions';
  const retry = doc.createElement('button');
  const cancel = doc.createElement('button');
  const change = doc.createElement('button');
  for (const button of [retry, cancel, change]) button.type = 'button';
  actions.append(retry, cancel, change);
  const portal = doc.createElement('a');
  portal.className = 'portal-link';
  portal.href = '/login';
  shell.append(header, scope, notice, choices, loginRoot, actions, portal);
  root.append(shell);

  const client = createApiClient({
    getLocale: () => locale,
    getCookie: () => doc.cookie,
    fetch: (input, init) => {
      // All callers below use fixed same-origin API paths. Refuse redirects,
      // including a successful HTML login page masquerading as an API response.
      const target = new URL(String(input), win.location.href);
      if (target.origin !== win.location.origin)
        return Promise.reject(new Error('Same-origin API required'));
      return (options.fetch ?? globalThis.fetch)(input, {
        ...init,
        credentials: 'same-origin',
        redirect: 'error',
      });
    },
  });
  const iam = createIamApi(client);
  const current = (version: number) => !disposed && version === epoch;
  const words = () => messages[locale];

  function render() {
    if (disposed) return;
    shell.lang = locale;
    title.textContent = words().title;
    scope.textContent = words().scope;
    language.setAttribute('aria-label', words().language);
    language.disabled = authBusy;
    notice.textContent = words()[status];
    notice.setAttribute('role', alert ? 'alert' : 'status');
    shell.setAttribute('aria-busy', String(authBusy || verifying));
    retry.textContent = words().retry;
    cancel.textContent = words().cancel;
    change.textContent = words().change;
    portal.textContent = words().portal;
    retry.hidden = !retryable;
    retry.disabled = authBusy || verifying || Date.now() < retryAt;
    cancel.hidden = !(authBusy || verifying || tx || uacView);
    cancel.disabled = status === 'cancelled';
    change.hidden = !tx && !uacView;
    change.disabled = authBusy || verifying;
    choices.replaceChildren();
    if (!tx && !uacView && !verifying) {
      for (const provider of providers) {
        const button = doc.createElement('button');
        button.type = 'button';
        const text = provider.buttonText ?? provider.displayName;
        button.textContent = text[locale] ?? text.en ?? '';
        button.disabled = authBusy;
        button.onclick = () => void selectProvider(provider.id);
        choices.append(button);
      }
    }
  }

  function show(message: Message, isAlert = false, canRetry = false) {
    status = message;
    alert = isAlert;
    retryable = canRetry;
    render();
  }

  function endVerification() {
    verifying = false;
    win!.clearTimeout(timeout);
    timeout = undefined;
  }

  function invalidate() {
    epoch++;
    endVerification();
    win!.clearTimeout(retryTimer);
    retryTimer = undefined;
    retryAt = 0;
    // Set epoch first: the renderer abort callback cannot revive this lifecycle.
    uacView?.dispose();
    uacView = undefined;
    view?.dispose();
    view = undefined;
  }

  function fail(error: unknown) {
    endVerification();
    let message: Message = 'error';
    if (error instanceof ExpiredLogin) message = 'expired';
    if (isApiError(error)) {
      if (error.status === 401) {
        tx = undefined;
        message = 'expired';
      } else if (error.status === 403) message = 'forbidden';
      else if (error.status === 429) {
        message = 'limited';
        const seconds = error.retryAfter;
        const delay =
          seconds && /^\d+$/.test(seconds)
            ? Number(seconds) * 1000
            : Date.parse(seconds ?? '') - Date.now();
        const wait = Math.min(
          2_147_483_647,
          Number.isFinite(delay) && delay > 0 ? delay : 1000,
        );
        retryAt = Date.now() + wait;
        retryTimer = setTimeout(render, wait);
      }
    }
    show(message, true, true);
  }

  async function cancelTransaction(transaction: LoginTransaction | undefined) {
    if (
      transaction?.purpose === 'login' &&
      transaction.status === 'pending' &&
      transactionIdPattern.test(transaction.id)
    )
      await iam.cancelLoginTransaction(transaction.id);
  }

  async function cancelAuthentication() {
    const uacCleanup = uacView?.dispose();
    uacView = undefined;
    const previous = tx;
    tx = undefined;
    const wasBusy = authBusy;
    invalidate();
    show('cancelled', false, true);
    if (uacCleanup) {
      authBusy = true;
      render();
      try {
        await uacCleanup;
      } finally {
        authBusy = false;
        render();
      }
      return;
    }
    // A pending create/advance owns cleanup until it settles. Do not race a
    // replacement transaction against a late Set-Cookie from that operation.
    if (wasBusy) return;
    if (previous?.status === 'pending') {
      authBusy = true;
      render();
      try {
        await cancelTransaction(previous);
      } catch {
        /* Cancellation failure never exposes server details. */
      } finally {
        authBusy = false;
        render();
      }
    }
  }

  function validateTransaction(value: LoginTransaction): ClientStep {
    if (
      !value ||
      value.purpose !== 'login' ||
      typeof value.id !== 'string' ||
      !transactionIdPattern.test(value.id) ||
      !value.step ||
      !['pending', 'completed', 'failed', 'expired', 'cancelled'].includes(
        value.status,
      )
    )
      throw new Error('Invalid login transaction');
    if (value.status === 'expired' || value.status === 'cancelled')
      throw new ExpiredLogin();
    if ((value.status === 'completed') !== (value.step.type === 'complete'))
      throw new Error('Inconsistent login completion');
    if (value.status === 'failed' && value.step.type !== 'fail')
      throw new Error('Inconsistent login failure');
    return value.step as ClientStep;
  }

  async function mutation(
    action: () => Promise<LoginTransaction>,
    version: number,
    signal?: AbortSignal,
  ) {
    if (authBusy || !current(version)) throw new Error('Inactive login');
    authBusy = true;
    const previous = tx;
    let cleaned = false;
    render();
    const onAbort = () => {
      if (current(version)) void cancelAuthentication();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (signal?.aborted) throw new Error('Cancelled login');
      const result = await action();
      if (!current(version) || signal?.aborted) {
        try {
          await cancelTransaction(result);
        } catch {
          /* Best effort, no retry loop. */
        }
        cleaned = true;
        throw new Error('Inactive login');
      }
      const step = validateTransaction(result);
      tx = result;
      status = ['form', 'fail', 'complete'].includes(step.type)
        ? 'form'
        : 'unsupported';
      alert = status === 'unsupported';
      return step;
    } catch (error) {
      if (!current(version) && !cleaned) {
        try {
          await cancelTransaction(previous);
        } catch {
          /* Best effort. */
        }
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      authBusy = false;
      render();
    }
  }

  function installView(step: ClientStep) {
    const version = epoch;
    view = createLoginView(loginRoot, {
      locale,
      onSubmit: (input: StepInput, { signal }) => {
        const transaction = tx;
        if (!transaction || transaction.status !== 'pending')
          return Promise.reject(new Error('No pending login'));
        return mutation(
          () => iam.advanceLoginTransaction(transaction.id, input),
          version,
          signal,
        ).catch((error: unknown) => {
          if (current(version)) fail(error);
          throw error;
        });
      },
      onRestart: async ({ signal }) => {
        const id = providerId!;
        if (
          current(version) &&
          !signal.aborted &&
          ((tx?.provider.id === id && tx.provider.connectorType === 'uac') ||
            providers.some(
              (provider) =>
                provider.id === id && provider.connectorType === 'uac',
            ))
        ) {
          await selectProvider(id, true);
          // The provider switch disposes this step view, so it ignores the return value.
          return step;
        }
        return mutation(
          async () => {
            await cancelTransaction(tx);
            if (!current(version)) throw new Error('Inactive login');
            return iam.createLoginTransaction({
              providerId: id,
              purpose: 'login',
              returnTo: entry,
            });
          },
          version,
          signal,
        ).catch((error: unknown) => {
          if (current(version)) fail(error);
          throw error;
        });
      },
      onComplete: () => {
        if (current(version) && tx?.status === 'completed' && !verifying)
          void verifyPortalSession();
      },
    });
    view.setStep(step);
    render();
  }

  async function selectProvider(id: string, freshScan = false) {
    if (authBusy || verifying || disposed) return;
    const previous = tx;
    invalidate();
    tx = undefined;
    providerId = id;
    const selected =
      providers.find((p) => p.id === id) ??
      (previous?.provider.id === id ? previous.provider : undefined);
    if (selected?.connectorType === 'uac') {
      const version = epoch;
      if (freshScan && previous?.status === 'pending') {
        authBusy = true;
        render();
        try {
          await cancelTransaction(previous);
        } catch (error) {
          if (current(version)) fail(error);
          return;
        } finally {
          authBusy = false;
          render();
        }
        if (!current(version)) return;
      }
      const context = freshScan ? undefined : takeNavigationContext(doc, id);
      const navigation =
        loginPreference(doc) === 'company' ? context : undefined;
      uacView = createUacLoginView(loginRoot, {
        api: iam,
        providerId: id,
        targetName: selected.displayName,
        locale,
        navigation,
        initialCorrelationId: navigationCorrelationId(doc),
        onEvent: options.uacObservability?.onEvent,
        onBusyChange: (busy) => {
          if (current(version)) {
            authBusy = busy;
            render();
          }
        },
        onComplete: (result) => {
          if (!current(version)) return;
          if (result.state === 'authenticated') void verifyPortalSession();
          else if (result.state === 'additional_step_required') {
            void mutation(
              () => iam.getLoginTransaction(result.transactionId),
              version,
            )
              .then((step) => {
                if (current(version)) {
                  uacView?.dispose();
                  uacView = undefined;
                  installView(step);
                }
              })
              .catch((error: unknown) => {
                if (current(version)) fail(error);
              });
          }
        },
      });
      render();
      return;
    }

    const version = epoch;
    show('signing');
    try {
      const step = await mutation(async () => {
        await cancelTransaction(previous);
        if (!current(version)) throw new Error('Inactive login');
        return iam.createLoginTransaction({
          providerId: id,
          purpose: 'login',
          returnTo: entry,
        });
      }, version);
      if (current(version)) installView(step);
    } catch (error) {
      if (current(version)) fail(error);
    }
  }

  async function loadProviders(version: number) {
    const result = await iam.listLoginProviders();
    if (!current(version)) return;
    if (
      !Array.isArray(result?.items) ||
      result.items.some(
        (provider) =>
          !provider ||
          typeof provider.id !== 'string' ||
          typeof provider.displayName?.en !== 'string' ||
          (provider.buttonText && typeof provider.buttonText.en !== 'string'),
      )
    )
      throw new Error('Invalid login providers');
    providers = orderLoginProviders(result.items, doc);
    const initial = preferredLoginProvider(providers, doc);
    if (initial) void selectProvider(initial.id);
    else show(providers.length ? 'providers' : 'empty');
  }

  function startVerification(version: number) {
    verifying = true;
    timeout = setTimeout(() => {
      if (!current(version)) return;
      invalidate();
      show('timeout', true, true);
    }, 120_000);
  }

  async function verifyPortalSession() {
    if (disposed || authBusy || verifying) return;
    const completing = tx?.status === 'completed';
    restoreRetry = false;
    invalidate();
    const version = epoch;
    startVerification(version);
    show('checking');
    try {
      const me = await iam.getMe();
      if (!current(version)) return;
      if (
        me?.session?.audience !== 'portal' ||
        me.session.current !== true ||
        !me.account?.id ||
        me.account.status !== 'active'
      )
        throw new Error('Portal session required');
      endVerification();
      tx = undefined;
      (options.navigate ?? ((target) => win!.location.replace(target)))('/');
    } catch (error) {
      if (!current(version)) return;
      if (isApiError(error) && error.status === 401 && !completing) {
        endVerification();
        tx = undefined;
        try {
          await loadProviders(version);
        } catch (providerError) {
          if (current(version)) fail(providerError);
        }
      } else fail(error);
    }
  }

  async function start() {
    if (disposed || authBusy || verifying) return;
    const params = new URLSearchParams(win!.location.search);
    const ids = params.getAll('tx');
    if (ids.length) {
      restoreRetry = true;
      invalidate();
      const version = epoch;
      show('checking');
      if (ids.length !== 1 || !transactionIdPattern.test(ids[0])) {
        show('expired', true);
        return;
      }
      try {
        const step = await mutation(
          () => iam.getLoginTransaction(ids[0]),
          version,
        );
        if (!current(version)) return;
        providerId = tx?.provider.id;
        installView(step);
      } catch (error) {
        if (current(version)) fail(error);
      }
    } else await verifyPortalSession();
  }

  function setLocale(value: string) {
    if (authBusy) {
      language.value = locale;
      return;
    }
    locale = value.startsWith('en') ? 'en' : 'zh-CN';
    language.value = locale;
    view?.setLocale(locale);
    uacView?.setLocale(locale);
    render();
  }
  const onLanguage = () => setLocale(language.value);
  const onRetry = () => {
    if (!retry.disabled && !disposed)
      void (restoreRetry ? start() : verifyPortalSession());
  };
  const onCancel = () => void cancelAuthentication();
  const onChange = () => void cancelAuthentication();
  function dispose() {
    if (disposed) return;
    disposed = true;
    const previous = tx;
    tx = undefined;
    invalidate();
    if (!authBusy) void cancelTransaction(previous).catch(() => {});
    client.invalidatePendingRequests();
    language.removeEventListener('change', onLanguage);
    retry.removeEventListener('click', onRetry);
    cancel.removeEventListener('click', onCancel);
    change.removeEventListener('click', onChange);
    win!.removeEventListener('pagehide', dispose);
    choices.replaceChildren();
    shell.remove();
  }
  language.addEventListener('change', onLanguage);
  retry.addEventListener('click', onRetry);
  cancel.addEventListener('click', onCancel);
  change.addEventListener('click', onChange);
  win.addEventListener('pagehide', dispose);
  render();
  void start();
  return { setLocale, dispose };
}
