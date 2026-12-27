import { isPresent, to } from 'orgnote-api/utils';

export const ORGNOTE_STORAGE_PREFIX = 'orgnote.';
export const LEGACY_PERSISTED_STORE_KEYS = [
  'auth',
  'client-update',
  'file-system',
  'file-system-manager',
  'notifications',
  'settings',
  'sync',
];

const hasItem = (key: string): boolean => {
  if (typeof localStorage === 'undefined') return false;
  const read = to(() => localStorage.getItem(key))();
  return read.isOk() && isPresent(read.value);
};

const ownedStoreKey = (storeId: string): string => `${ORGNOTE_STORAGE_PREFIX}store.${storeId}`;

const isLegacyStore = (storeId: string): boolean => LEGACY_PERSISTED_STORE_KEYS.includes(storeId);

export const storeKeyVariants = (storeId: string): string[] =>
  isLegacyStore(storeId) ? [storeId, ownedStoreKey(storeId)] : [ownedStoreKey(storeId)];

// Installs from before the owned namespace keep their unprefixed key, so nothing saved is lost.
export const persistedStoreKey = (storeId: string): string => {
  const owned = ownedStoreKey(storeId);
  return isLegacyStore(storeId) && hasItem(storeId) && !hasItem(owned) ? storeId : owned;
};
