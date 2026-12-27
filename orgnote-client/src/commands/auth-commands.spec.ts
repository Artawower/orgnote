import { expect, test, vi } from 'vitest';
import { DefaultCommands, type CommandHandlerParams, type OrgNoteApi } from 'orgnote-api';
import type { Router } from 'vue-router';
import { createAuthCommands } from './auth-commands';

const removeAccount = async (confirmed: boolean, switchTo?: string) => {
  const auth = { user: { id: 'shown' }, removeUserAccount: vi.fn(async () => undefined) };
  const confirm = vi.fn(async () => {
    if (switchTo) auth.user = { id: switchTo };
    return confirmed;
  });
  const api = {
    core: { useAuth: () => auth },
    ui: { useConfirmationModal: () => ({ confirm }) },
  } as unknown as OrgNoteApi;
  const command = createAuthCommands({} as Router).find(
    (c) => c.command === DefaultCommands.REMOVE_ACCOUNT,
  );
  await command?.handler(api, {} as CommandHandlerParams);
  return { removeUserAccount: auth.removeUserAccount, confirm };
};

test('createAuthCommands removes the account only after confirmation', async () => {
  const declined = await removeAccount(false);
  expect(declined.confirm).toHaveBeenCalledOnce();
  expect(declined.removeUserAccount).not.toHaveBeenCalled();

  const approved = await removeAccount(true);
  expect(approved.removeUserAccount).toHaveBeenCalledOnce();
});

test('createAuthCommands ignores an approval when the account changed while the dialog was open', async () => {
  const { removeUserAccount } = await removeAccount(true, 'someone-else');
  expect(removeUserAccount).not.toHaveBeenCalled();
});
