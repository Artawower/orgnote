import type { ExtensionManifest } from 'orgnote-api';

export const noteAutocreateManifest: ExtensionManifest = {
  name: 'Note Autocreate',
  version: '0.0.1',
  category: 'extension',
  description: 'Create untitled notes in the current folder without asking for a file name',
  source: { type: 'builtin' },
  keywords: ['notes', 'create', 'untitled'],
};
