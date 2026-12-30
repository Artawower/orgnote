import type { ExtensionManifest } from 'orgnote-api';

export const titleFileSyncManifest: ExtensionManifest = {
  name: 'Title File Sync',
  version: '0.0.1',
  category: 'extension',
  description: 'Rename the note file to match its title when you leave the title',
  source: { type: 'builtin' },
  keywords: ['notes', 'title', 'rename', 'file name'],
};
