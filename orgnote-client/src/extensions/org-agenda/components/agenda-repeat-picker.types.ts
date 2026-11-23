import type { OrgRepeater } from 'orgnote-api/parser';
import type { extensionI18nKeys } from 'src/constants/extension-i18n-keys';

export interface RepeatPreset {
  key: string;
  labelKey: keyof typeof extensionI18nKeys;
  repeater?: OrgRepeater;
}
