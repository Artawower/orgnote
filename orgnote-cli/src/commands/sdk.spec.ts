import axios from 'axios';
import { expect, test, vi } from 'vitest';
import type { OrgNotePublishedConfig } from '../config.js';
import { getApi } from './sdk.js';

const log = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({
  getLogger: () => ({ debug: log, info: log, error: log }),
}));

test('getApi sends current credentials without logging headers, paths or errors', async () => {
  const adapter = vi.fn().mockRejectedValue(new Error('fake-private-error'));
  const create = axios.create.bind(axios);
  const spy = vi
    .spyOn(axios, 'create')
    .mockImplementation((options) => create({ ...options, adapter }));
  const config = {
    name: 'fake',
    remoteAddress: 'http://localhost',
  } as OrgNotePublishedConfig;
  vi.stubEnv('ORGNOTE_SOCKET_ID', 'fake-socket');
  for (const token of ['fake-token', 'rotated']) {
    const api = getApi({ ...config, token });
    await expect(api.sync.deleteFile('/private.org', 0)).rejects.toThrow(
      'confirmed version'
    );
    await expect(api.sync.downloadFile('/private.org')).rejects.toThrow(
      'fake-private-error'
    );
    expect(adapter.mock.lastCall?.[0].headers['X-Socket-ID']).toBe('fake-socket');
    expect(adapter.mock.lastCall?.[0].headers.Authorization).toBe(
      `Bearer ${token}`
    );
  }
  expect(adapter).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  spy.mockRestore();
});
