export interface CreateNoteOptions {
  path?: string;
  title?: string;
  renderContent?: (path: string, title?: string) => Promise<string>;
}
