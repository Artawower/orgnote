import { expect, test, vi, beforeEach, describe } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createPersistedState } from 'pinia-plugin-persistedstate';
import { persistedStoreKey } from './persisted-store-key';
import { createApp, watch } from 'vue';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { DefaultCommands } from 'orgnote-api';

const mockRouter = {
  push: vi.fn(),
};

const mockSyncReset = vi.fn(async () => undefined);
const mockNotify = vi.fn();
const mockApi = {
  core: {
    useAuth: vi.fn(),
    useSettings: vi.fn(),
    useSync: () => ({ reset: mockSyncReset }),
    useNotifications: () => ({ notify: mockNotify }),
  },
  vue: {
    router: mockRouter,
  },
};

vi.mock('src/boot/api', () => ({
  api: mockApi,
}));

const mockSdk = {
  auth: {
    authLogoutGet: vi.fn(() => Promise.resolve({ data: {} })),
    authVerifyGet: vi.fn(async () => ({ data: { data: { id: '1', nickName: 'test' } } })),
    authAccountDelete: vi.fn(() => Promise.resolve()),
  },
};

vi.mock('src/boot/axios', () => ({
  sdk: mockSdk,
}));

const mockReportWarning = vi.fn();
vi.mock('src/boot/report', () => ({
  reporter: {
    reportWarning: mockReportWarning,
    reportError: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  mockApi.core.useSettings.mockReturnValue({ $patch: vi.fn() });
});

const persistedPinia = () => {
  const pinia = createPinia().use(createPersistedState({ key: persistedStoreKey }));
  createApp({}).use(pinia);
  return pinia;
};

test('logout removes both the legacy and the owned saved credentials, so neither is recovered', async () => {
  const { useAuthStore } = await import('./auth');
  const saved = JSON.stringify({ user: { id: '1' }, token: 'session' });
  localStorage.setItem('auth', saved);
  localStorage.setItem('orgnote.store.auth', saved);
  const auth = useAuthStore(persistedPinia());

  await auth.logout();

  expect(localStorage.getItem('auth')).toBeNull();
  expect(useAuthStore(persistedPinia()).token).toBe('');
});

test('logout prevents recovery of credentials even before the next persistence tick', async () => {
  const { useAuthStore } = await import('./auth');
  const { useSettingsStore } = await import('./settings');
  const pinia = persistedPinia();
  const auth = useAuthStore(pinia);
  const settings = useSettingsStore(pinia);
  mockApi.core.useSettings.mockReturnValue(settings);
  auth.$patch({ user: { id: '1' }, token: 'session' });
  settings.$patch({ tokens: [{ token: 'cached' }], onboardingCompleted: true });
  const logout = auth.logout();

  const restart = persistedPinia();
  const restored = useAuthStore(restart);
  expect(restored.user).toBeNull();
  expect(restored.token).toBe('');
  expect(useSettingsStore(restart).tokens).toEqual([]);
  expect(useSettingsStore(restart).onboardingCompleted).toBe(true);
  await logout;
});

test('logout stops token watchers before contacting the server', async () => {
  const { useAuthStore } = await import('./auth');
  const auth = useAuthStore();
  auth.token = 'session';
  const disconnect = vi.fn();
  const stop = watch(() => auth.token, disconnect);
  await auth.logout();
  stop();
  expect(disconnect).toHaveBeenCalledBefore(mockSdk.auth.authLogoutGet);
});

test('logout does not send a logout request with a replacement session', async () => {
  const { useAuthStore } = await import('./auth');
  const auth = useAuthStore();
  await auth.authUser({ id: 'previous' }, 'previous-session');
  const logout = auth.logout();
  await auth.authUser({ id: 'current' }, 'current-session');
  await logout;

  expect(mockSdk.auth.authLogoutGet).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(auth.user?.id).toBe('current');
});

test('verifyUser cannot invalidate a new session that reuses the same token', async () => {
  const { useAuthStore } = await import('./auth');
  const auth = useAuthStore();
  auth.token = 'session';
  const unauthorized = Object.assign(new Error('expired'), { response: { status: 401 } });
  mockSdk.auth.authVerifyGet.mockRejectedValueOnce(unauthorized);
  const verification = auth.verifyUser();
  await auth.authUser({ id: 'new' }, 'session');
  await verification;
  expect(auth.user?.id).toBe('new');
  expect(auth.token).toBe('session');
});

test('createAuthCommands logs out without dispatching a reset or clearing local drafts', async () => {
  const { useAuthStore } = await import('./auth');
  const { createAuthCommands } = await import('src/commands/auth-commands');
  const { useCommandsStore } = await import('./command');
  const auth = useAuthStore();
  auth.user = { id: '1', nickName: 'test' };
  auth.token = 'test-token';
  mockApi.core.useAuth.mockReturnValue(auth);
  localStorage.setItem('draft', 'unsent');
  const commands = useCommandsStore();
  commands.add(...createAuthCommands(mockRouter as never));

  await commands.execute(DefaultCommands.LOGOUT);

  expect(auth.user).toBeNull();
  expect(auth.token).toBe('');
  expect(localStorage.getItem('draft')).toBe('unsent');
  expect(mockSdk.auth.authAccountDelete).not.toHaveBeenCalled();
});

test('logout immediately disconnects offline and ignores stale verification', async () => {
  const { useAuthStore } = await import('./auth');
  const auth = useAuthStore();
  auth.user = { id: '1', nickName: 'test' };
  auth.token = 'test-token';
  mockSdk.auth.authLogoutGet.mockRejectedValueOnce(new Error('offline'));

  const verification = auth.verifyUser();
  const logout = auth.logout();
  expect(auth.user).toBeNull();
  expect(auth.token).toBe('');
  await Promise.all([verification, logout]);

  expect(auth.user).toBeNull();
  expect(mockReportWarning).toHaveBeenCalledOnce();
  expect(mockRouter.push).toHaveBeenCalledWith({ name: 'Home' });
});

test('logout should navigate to Home route via api.vue.router', async () => {
  const { useAuthStore } = await import('./auth');
  const authStore = useAuthStore();

  authStore.token = 'test-token';
  authStore.user = { id: '1', nickName: 'test' };

  await authStore.logout();

  expect(mockSdk.auth.authLogoutGet).toHaveBeenCalled();
  expect(authStore.token).toBe('');
  expect(authStore.user).toBeNull();
  expect(mockRouter.push).toHaveBeenCalledWith({ name: 'Home' });
});

test('logout should work when called outside Vue component context', async () => {
  const { useAuthStore } = await import('./auth');
  const authStore = useAuthStore();

  authStore.token = 'test-token';

  await authStore.logout();

  expect(mockRouter.push).toHaveBeenCalledWith({ name: 'Home' });
});

test('removeUserAccount should delete account and reload page', async () => {
  const { useAuthStore } = await import('./auth');
  const authStore = useAuthStore();

  authStore.user = { id: '1', nickName: 'test' };

  const reloadMock = vi.fn();
  const originalReload = window.location.reload;
  window.location.reload = reloadMock;

  localStorage.setItem('draft', 'unsent');
  await authStore.removeUserAccount();

  expect(localStorage.getItem('draft')).toBe('unsent');
  expect(authStore.user).toBeNull();
  expect(mockSdk.auth.authAccountDelete).toHaveBeenCalled();
  expect(mockSyncReset).not.toHaveBeenCalled();
  expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' }));
  expect(mockRouter.push).toHaveBeenCalledWith({ name: 'Home' });
  expect(reloadMock).toHaveBeenCalled();

  window.location.reload = originalReload;
});

test('removeUserAccount keeps the session and asks to sign in again when the server requires it', async () => {
  const { useAuthStore } = await import('./auth');
  const authStore = useAuthStore();
  authStore.user = { id: '1', nickName: 'test' };
  authStore.token = 'kept';
  mockSdk.auth.authAccountDelete.mockRejectedValueOnce(
    Object.assign(new Error('Forbidden'), { response: { status: 403 } }),
  );

  await authStore.removeUserAccount();

  expect(authStore.token).toBe('kept');
  expect(mockSyncReset).not.toHaveBeenCalled();
  expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
});

test('removeUserAccount rethrows other failures without signing out', async () => {
  const { useAuthStore } = await import('./auth');
  const authStore = useAuthStore();
  authStore.user = { id: '1', nickName: 'test' };
  mockSdk.auth.authAccountDelete.mockRejectedValueOnce(new Error('network down'));

  await expect(authStore.removeUserAccount()).rejects.toThrow('network down');
  expect(authStore.user).not.toBeNull();
  expect(mockSyncReset).not.toHaveBeenCalled();
});

describe('architecture constraints', () => {
  test('should not use useRouter() - it fails outside Vue component context', () => {
    const authStorePath = resolve(__dirname, './auth.ts');
    const content = readFileSync(authStorePath, 'utf-8');

    expect(content).not.toMatch(/useRouter\s*\(/);
  });

  test('should use api.vue.router for navigation', () => {
    const authStorePath = resolve(__dirname, './auth.ts');
    const content = readFileSync(authStorePath, 'utf-8');

    expect(content).toMatch(/api\.vue\.router/);
  });
});
