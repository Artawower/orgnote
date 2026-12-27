import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { I18N } from 'orgnote-api';
import SyncDeletionReview from './SyncDeletionReview.vue';

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const render = (resolver = vi.fn()) =>
  mount(SyncDeletionReview, {
    props: {
      held: [
        { path: '/local.org', version: 1, localHash: 'hash' },
        { path: '/remote\u202e.org', version: 2 },
      ],
      resolver,
    },
    global: {
      stubs: {
        ConfirmationModal: {
          props: ['resolver', 'message'],
          template: '<button @click="resolver(true)">{{ message }}</button>',
        },
      },
    },
  });

test('SyncDeletionReview labels each held deletion and escapes invisible path characters', () => {
  const rows = render().findAll('p');
  expect(rows.map((row) => row.text())).toEqual([
    `${I18N.DELETE_SYNC_LOCAL} "/local.org"`,
    `${I18N.DELETE_SYNC_REMOTE} "/remote\\u{202e}.org"`,
  ]);
});

test('SyncDeletionReview passes the confirmation result to the resolver', async () => {
  const resolver = vi.fn();
  const wrapper = render(resolver);
  expect(wrapper.find('button').text()).toBe(I18N.SYNC_FILES_DESCRIPTION);
  await wrapper.find('button').trigger('click');
  expect(resolver).toHaveBeenCalledWith(true);
});
