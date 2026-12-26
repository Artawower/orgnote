import { expect, test } from 'vitest';
import {
  FULL_VERIFICATION_INTERVAL_MS,
  needsFullVerification,
  verifiedHash,
} from '../verified-hash';
import type { SyncedFile } from '../types';

const now = 1_700_000_000_000;
const mtime = now - 60_000;
const file = { path: '/a.org', size: 3, mtime };
const synced: SyncedFile = {
  mtime,
  size: 3,
  contentHash: 'abc',
  version: 2,
  status: 'synced',
};

test('verifiedHash reuses a confirmed hash when size and mtime are unchanged', () => {
  expect(verifiedHash(file, synced, now)).toBe('abc');
});

test('verifiedHash rereads changed, recent or unconfirmed files', () => {
  expect(verifiedHash({ ...file, size: 4 }, synced, now)).toBeUndefined();
  expect(verifiedHash({ ...file, mtime: mtime + 1 }, synced, now)).toBeUndefined();
  const recent = { ...file, mtime: now - 1_000 };
  expect(verifiedHash(recent, { ...synced, mtime: recent.mtime }, now)).toBeUndefined();
  expect(verifiedHash(file, { ...synced, status: 'pending' }, now)).toBeUndefined();
  expect(verifiedHash(file, { ...synced, attemptedHash: 'def' }, now)).toBeUndefined();
  expect(verifiedHash(file, { ...synced, deleted: true }, now)).toBeUndefined();
  expect(verifiedHash(file, { ...synced, contentHash: undefined }, now)).toBeUndefined();
  expect(verifiedHash(file, undefined, now)).toBeUndefined();
});

test('verifiedHash distrusts adapters that report no mtime', () => {
  const unknown = { ...file, mtime: 0 };
  expect(verifiedHash(unknown, { ...synced, mtime: 0 }, now)).toBeUndefined();
});

test('needsFullVerification distrusts future and non-finite times', () => {
  expect(needsFullVerification(now + 1, now)).toBe(true);
  expect(needsFullVerification(Number.NaN, now)).toBe(true);
  expect(needsFullVerification(-1, now)).toBe(true);
});

test('needsFullVerification runs at startup and after the interval', () => {
  expect(needsFullVerification(undefined, now)).toBe(true);
  expect(needsFullVerification(now - 1, now)).toBe(false);
  expect(needsFullVerification(now - FULL_VERIFICATION_INTERVAL_MS, now)).toBe(true);
});
