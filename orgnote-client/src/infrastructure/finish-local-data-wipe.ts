import { to } from 'orgnote-api/utils';
import { getAndroidSaf } from 'src/plugins/saf.plugin';
import { androidOnly, clientOnly } from 'src/utils/platform-specific';
import {
  clearStalePreparation,
  completeLocalDataWipe,
  isLocalDataWipePending,
  reloadOnLocalDataWipe,
} from 'src/utils/local-data-wipe';

const releaseFolderAccess = androidOnly(async () => (await getAndroidSaf()).releasePermissions());

const showWipeFailure = (error: Error): void => {
  document.body.textContent = `OrgNote could not finish clearing local data. ${error.message}`;
};

export const finishPendingLocalDataWipe = clientOnly(async (): Promise<void> => {
  reloadOnLocalDataWipe(() => window.location.reload());
  if (!isLocalDataWipePending()) return clearStalePreparation();
  const result = await to(() => completeLocalDataWipe({ releaseFolderAccess }))();
  if (result.isOk()) return;
  showWipeFailure(result.error);
  throw result.error;
});
