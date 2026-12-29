import { defineBoot } from '@quasar/app-vite/wrappers';
import type { FileSystemChange } from 'orgnote-api';
import { leaveDeletedFileTabs } from 'src/utils/leave-deleted-file-tabs';
import { api } from './api';
import { reporter } from './report';

const reportWatcherStartError = (error: unknown): void => {
  reporter.reportError(error instanceof Error ? error : new Error('file watcher start failed'));
};

const handleFileChange = (change: FileSystemChange): void => {
  void leaveDeletedFileTabs(api, change).catch(reporter.reportError);
};

export default defineBoot(() => {
  const fileWatcher = api.core.useFileWatcher();
  fileWatcher.watch('/', handleFileChange, { recursive: true });
  void fileWatcher.start().catch(reportWatcherStartError);
});
