import { I18N, type OrgNoteApi } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { logger } from 'src/boot/logger';
import { shallowReactive } from 'vue';
import { extensionI18nKeys } from 'src/constants/extension-i18n-keys';
import TagCompletionItem from 'src/containers/TagCompletionItem.vue';

type TranslateFn = (key: string, params?: Record<string, string>) => string;

const collectKnownTags = async (api: OrgNoteApi): Promise<string[]> => {
  const stats = await to(api.core.useFileMeta().getTagsStats)();
  if (stats.isOk()) return stats.value.map(({ tag }) => tag).sort();
  logger.error('Failed to load tag suggestions', { error: stats.error });
  return [];
};

const validTag = /^[\p{L}\p{N}_@#%]+$/u;

const tagCandidates = (tags: Set<string>, query: string, t: TranslateFn) => {
  const name = query.trim();
  const filter = name.toLowerCase();
  const matches = [...tags].filter((tag) => tag.toLowerCase().includes(filter));
  const result = matches.map((tag) => ({ data: tag, title: () => tag }));
  if (validTag.test(name) && !tags.has(name)) {
    const title = () => (tags.has(name) ? name : t(I18N.CREATE_TAG, { tag: name }));
    result.push({ data: name, title });
  }
  return { result };
};

export const openTagPicker = async (
  api: OrgNoteApi,
  target: { tags: string[]; placeholder: I18N; t: TranslateFn },
  onChange: (tags: string[]) => void,
): Promise<string[]> => {
  const tags = shallowReactive(new Set(target.tags));
  const loaded = collectKnownTags(api).then((known) => {
    known.filter((tag) => validTag.test(tag)).forEach((tag) => tags.add(tag));
  });
  return api.core.useCompletion().openMultiple<string>({
    placeholder: target.t(target.placeholder),
    initialSelection: target.tags,
    getKey: (tag) => tag,
    onChange: (selected) => {
      selected.forEach((tag) => tags.add(tag));
      onChange(selected);
    },
    itemsGetter: async (query) => {
      await loaded;
      return tagCandidates(tags, query, target.t);
    },
  });
};

export const openOrgTagCompletion = async (
  api: OrgNoteApi,
  t: TranslateFn,
  currentTag?: string,
): Promise<string | null> => {
  const completion = api.core.useCompletion();
  const tags = await collectKnownTags(api);

  const candidates = tags.map((tag) => ({
    icon: 'sym_o_label' as const,
    title: tag,
    data: tag,
    commandHandler: (val: string) => completion.close(val),
  }));

  return completion.open<string, string>({
    type: 'choice',
    placeholder: t(extensionI18nKeys.orgAgendaQuickAddTagTooltip),
    itemRenderer: TagCompletionItem,
    searchText: currentTag,
    itemsGetter: async (filter) => ({
      total: candidates.length,
      result: filter
        ? candidates.filter((c) => c.title.toLowerCase().includes(filter.toLowerCase()))
        : candidates,
    }),
  });
};
