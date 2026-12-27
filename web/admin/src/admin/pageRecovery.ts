import { shallowRef } from 'vue';
import {
  isNavigationFailure,
  NavigationFailureType,
  type RouteLocationNormalized,
  type Router,
} from 'vue-router';

class PageUnavailable extends Error {}

// Router.onError handles failed page imports. A navigation launched by an
// action must not turn that handled failure into an unhandled rejection.
export async function navigatePage(navigation: Promise<unknown>) {
  try {
    await navigation;
  } catch (error) {
    if (!(error instanceof PageUnavailable)) throw error;
  }
}

// A failed import must reject the navigation. Replacing the component with an
// error page would destroy the previous page and cache the failure in Vue Router.
export function page<T>(load: () => Promise<T>) {
  return async () => {
    try {
      return await load();
    } catch (cause) {
      throw new PageUnavailable('Admin page unavailable', { cause });
    }
  };
}

export const pageLoading = shallowRef(false);
export const unavailablePage = shallowRef('');
export const canDismissPageError = shallowRef(false);

export function bindPageRecovery(router: Router) {
  let latest: RouteLocationNormalized | undefined;
  let delay: ReturnType<typeof setTimeout> | undefined;
  const stopLoading = () => {
    clearTimeout(delay);
    pageLoading.value = false;
  };
  router.beforeEach((to) => {
    latest = to;
    stopLoading();
    delay = setTimeout(() => {
      pageLoading.value = true;
    }, 350);
  });
  router.afterEach((to, _from, failure) => {
    if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
      // Selecting the current route supersedes a pending import but skips beforeEach.
      latest = undefined;
      stopLoading();
      unavailablePage.value = '';
      return;
    }
    if (latest !== to) return;
    stopLoading();
    if (!failure) unavailablePage.value = '';
  });
  router.onError((error, to) => {
    if (latest !== to) return;
    stopLoading();
    if (!(error instanceof PageUnavailable)) return;
    // A normal same-site link requests fresh HTML without reloading the tab
    // containing an unsaved form. Never use a URL from the exception text.
    canDismissPageError.value = router.currentRoute.value.matched.length > 0;
    const href = router.resolve(to.fullPath).href;
    unavailablePage.value = safePageLink(href);
  });
}

function safePageLink(href: string) {
  if (href.startsWith('/') && !href.startsWith('//')) {
    try {
      const origin = globalThis.location.origin;
      if (new URL(href, origin).origin === origin) return href;
    } catch {
      // Invalid URLs must not disable recovery.
    }
  }
  return '/overview';
}
