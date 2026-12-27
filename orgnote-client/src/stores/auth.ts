import { defineStore } from 'pinia';
import { storeKeyVariants } from './persisted-store-key';
import { nextTick, ref } from 'vue';
import {
  I18N,
  RouteNames,
  RoutePaths,
  type AuthStore,
  type PersonalInfo,
  type OAuthProvider,
} from 'orgnote-api';
import { api } from 'src/boot/api';
import { encodeAuthState, isAuthEnvironment, type AuthState } from 'orgnote-api';
import { sdk } from 'src/boot/axios';
import { to } from 'orgnote-api/utils';
import { hasWindow } from 'src/utils/platform-specific';
import { platformSpecificValue } from 'src/utils/platform-specific-value';
import { platformMatch } from 'src/utils/platform-detection';
import { reporter } from 'src/boot/report';

interface AuthParams {
  provider: string;
  environment?: string;
  redirectUrl?: string;
}

class AuthRedirectUrlMissingError extends Error {
  constructor() {
    super('No redirect URL received from auth server');
    this.name = 'AuthRedirectUrlMissingError';
  }
}

const authStoreId = 'auth';

export const useAuthStore = defineStore<typeof authStoreId, AuthStore>(
  authStoreId,
  (): AuthStore => {
    const token = ref<string>('');
    const user = ref<PersonalInfo | null>(null);
    const provider = ref<OAuthProvider>('github');

    let sessionGeneration = 0;

    const resetAuthInfo = () => {
      // Pinia normally persists ref changes on the next tick, too late for a crash.
      const cleared = to(() => {
        if (hasWindow()) storeKeyVariants(authStoreId).forEach((key) => window.localStorage.removeItem(key));
      }, 'Failed to remove saved credentials')();
      sessionGeneration++;
      user.value = null;
      token.value = '';
      if (process.env.CLIENT) api.core.useSettings().$patch({ tokens: [] });
      if (cleared.isErr()) reporter.reportError(cleared.error);
    };

    const getEnvironment = (): AuthState['environment'] =>
      platformSpecificValue<{ data: AuthState['environment'] }>({
        data: 'web',
        nativeMobile: 'mobile',
        electron: 'electron',
      });

    const getAuthUrl = (authProvider: string, state: AuthState): string => {
      const strState = encodeURIComponent(encodeAuthState(state));
      const baseUrl = process.env.AUTH_URL || '';
      return `${baseUrl}/${RoutePaths.AUTH_LOGIN}/${authProvider}/login?state=${strState}`;
    };

    const fetchAuthRedirectUrl = async (
      authProvider: string,
      state: AuthState,
    ): Promise<string> => {
      const response = await sdk.auth.authProviderLoginGet(authProvider, encodeAuthState(state));
      const redirectUrl = response.data.data?.redirectUrl;
      if (!redirectUrl) {
        throw new AuthRedirectUrlMissingError();
      }
      return redirectUrl;
    };

    const openExternalBrowser = async (url: string): Promise<void> => {
      await platformMatch({
        ios: async () => {
          const { InAppBrowser } = await import('@capacitor/inappbrowser');
          await InAppBrowser.openInExternalBrowser({ url });
        },
        default: async () => {
          const { Browser } = await import('@capacitor/browser');
          await Browser.open({ url });
        },
      });
    };

    const authViaNativeMobile = async (authProvider: string, state: AuthState): Promise<void> => {
      const redirectUrl = await fetchAuthRedirectUrl(authProvider, state);
      await openExternalBrowser(redirectUrl);
    };

    const authViaElectron = async (authUrl: string): Promise<void> => {
      if (!window.electron) {
        throw new Error('Electron API not available');
      }
      const result = await window.electron.auth(authUrl);
      if (result.error) {
        throw new Error(result.error);
      }
    };

    const authViaWeb = async (authProvider: string, state: AuthState): Promise<void> => {
      const redirectUrl = await fetchAuthRedirectUrl(authProvider, state);
      window.location.replace(redirectUrl);
    };

    const auth = async (params: AuthParams): Promise<void> => {
      if (!process.env.CLIENT) {
        return;
      }

      const state: AuthState = {
        environment: isAuthEnvironment(params.environment) ? params.environment : getEnvironment(),
        redirectUrl: params.redirectUrl,
      };
      const authUrl = getAuthUrl(params.provider, state);

      await platformMatch({
        nativeMobile: () => authViaNativeMobile(params.provider, state),
        electron: () => authViaElectron(authUrl),
        default: () => authViaWeb(params.provider, state),
      });
    };

    const authViaGithub = async (redirectUrl: string): Promise<void> => {
      await to(() => auth({ provider: provider.value ?? 'github', redirectUrl }))();
    };
    const isAuthError = (error: unknown): boolean => {
      const axiosError = error as { response?: { status: number } };
      const status = axiosError.response?.status;
      return status === 400 || status === 401;
    };

    const verifyUser = async (): Promise<void> => {
      if (!process.env.CLIENT || !token.value) return resetAuthInfo();

      const generation = sessionGeneration;
      const verifiedToken = token.value;
      const result = await to(() => sdk.auth.authVerifyGet())();
      if (generation !== sessionGeneration || token.value !== verifiedToken) return;

      if (result.isErr()) {
        if (isAuthError(result.error)) resetAuthInfo();
        return;
      }

      if (result.value.data.data) user.value = result.value.data.data;
    };

    const authUser = async (u: PersonalInfo, t: string): Promise<void> => {
      sessionGeneration++;
      user.value = u;
      token.value = t;
    };

    const logout = async (): Promise<void> => {
      resetAuthInfo();
      const generation = sessionGeneration;
      await nextTick();
      if (generation !== sessionGeneration) return;
      const result = await to(() => sdk.auth.authLogoutGet(), 'Failed to sign out on server')();
      if (result.isErr()) reporter.reportWarning(result.error);
      if (generation !== sessionGeneration) return;
      await api.vue.router.push({ name: RouteNames.Home });
    };

    const subscribe = async (subscriptionToken: string, email?: string): Promise<boolean> => {
      const sub = await to(sdk.auth.authSubscribePost)({ token: subscriptionToken, email });
      if (sub.isErr()) {
        reporter.reportError(sub.error);
        return false;
      }
      await verifyUser();
      return true;
    };

    const notify = (message: string, level: 'info' | 'warning'): void => {
      api.core.useNotifications().notify({ message, level });
    };

    const isReauthRequired = (error: unknown): boolean =>
      (error as { response?: { status?: number } }).response?.status === 403;

    const removeUserAccount = async (): Promise<void> => {
      if (!user.value) return;
      const generation = sessionGeneration;
      const result = await to(() => sdk.auth.authAccountDelete())();
      if (result.isErr() && isReauthRequired(result.error))
        return notify(I18N.ACCOUNT_ERASE_REAUTH, 'warning');
      if (result.isErr()) throw result.error;
      if (generation !== sessionGeneration) return;
      // The sync binding stays, so these notes never sync into another account unreviewed.
      resetAuthInfo();
      notify(I18N.ACCOUNT_ERASE_STARTED, 'info');
      await api.vue.router.push({ name: RouteNames.Home });
      window.location.reload();
    };

    return {
      token,
      user,
      provider,
      auth,
      authViaGithub,
      verifyUser,
      authUser,
      logout,
      subscribe,
      removeUserAccount,
    };
  },
  { persist: true },
);
