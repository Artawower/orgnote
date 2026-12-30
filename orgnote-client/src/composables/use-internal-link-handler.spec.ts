import { test, expect, vi, beforeEach } from 'vitest';
import { parseOrg, type OrgNode } from 'orgnote-api/parser';
import { ErrorFileAlreadyExists } from 'orgnote-api';

const MOCK_SCROLL_Y_MARGIN = 42;

const {
  mockGetById,
  mockCreateFile,
  mockWriteFile,
  mockFileInfo,
  mockSave,
  mockOpen,
  mockOpenInNewTab,
  mockOpenInAdjacentPane,
  mockReportError,
  mockNavigateToPosition,
} = vi.hoisted(() => ({
  mockGetById: vi.fn(),
  mockCreateFile: vi.fn(),
  mockWriteFile: vi.fn(),
  mockFileInfo: vi.fn(),
  mockSave: vi.fn(),
  mockOpen: vi.fn(),
  mockOpenInNewTab: vi.fn(),
  mockOpenInAdjacentPane: vi.fn(),
  mockReportError: vi.fn(),
  mockNavigateToPosition: vi.fn(),
}));

let mockActiveContext: {
  filePath?: string;
  orgNode?: OrgNode;
  editorViewGetter?: () => unknown;
} | null = null;
let mockEditorConfig: { autoCreateMissingNotes?: boolean } = { autoCreateMissingNotes: true };
let mockCurrentRouteName = 'File';
const mockFileSystemManager: { currentSession?: { id: number } } = { currentSession: { id: 1 } };

vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useFileMeta: () => ({
        getById: mockGetById,
        save: mockSave,
      }),
      useFileSystemManager: () => mockFileSystemManager,
      useFileContent: () => ({
        create: (path: string, bytes: Uint8Array) =>
          mockCreateFile(path, new TextDecoder().decode(bytes)),
      }),
      useFileSystem: () => ({
        writeFile: mockWriteFile,
        fileInfo: mockFileInfo,
      }),
      useBufferViewer: () => ({
        open: mockOpen,
        openInNewTab: mockOpenInNewTab,
        openInAdjacentPane: mockOpenInAdjacentPane,
      }),
      usePane: () => ({
        activeRoute: {
          name: mockCurrentRouteName,
        },
      }),
      useEditor: () => ({
        get activeContext() {
          return mockActiveContext;
        },
      }),
      useConfig: () => ({
        get config() {
          return { editor: mockEditorConfig };
        },
      }),
    },
  },
}));

vi.mock('src/boot/report', () => ({
  reporter: {
    reportError: mockReportError,
  },
}));

vi.mock('src/utils/editor-navigation', () => ({
  navigateToPosition: mockNavigateToPosition,
  getEditorScrollYMargin: () => MOCK_SCROLL_Y_MARGIN,
}));

import { useInternalLinkHandler } from './use-internal-link-handler';

beforeEach(() => {
  vi.clearAllMocks();
  mockActiveContext = { filePath: 'notes/current.org' };
  mockEditorConfig = { autoCreateMissingNotes: true };
  mockCurrentRouteName = 'File';
  mockFileSystemManager.currentSession = { id: 1 };
  mockGetById.mockResolvedValue({ filePath: ['notes', 'existing.org'] });
  mockCreateFile.mockResolvedValue(undefined);
  mockWriteFile.mockResolvedValue(undefined);
  mockFileInfo.mockResolvedValue(undefined);
  mockSave.mockResolvedValue(undefined);
});

test('useInternalLinkHandler handleClick opens existing note when found', async () => {
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc-123', 'My Note');
  expect(mockOpen).toHaveBeenCalledWith('file://notes/existing.org');
  expect(mockCreateFile).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick opens existing note in a new tab', async () => {
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc-123', 'My Note', 'new-tab');

  expect(mockOpenInNewTab).toHaveBeenCalledWith('file://notes/existing.org');
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick opens existing note in an adjacent pane', async () => {
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc-123', 'My Note', 'adjacent-pane');

  expect(mockOpenInAdjacentPane).toHaveBeenCalledWith('file://notes/existing.org');
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick creates and opens note when not found', async () => {
  mockGetById.mockResolvedValue(undefined);
  const { handleClick } = useInternalLinkHandler();
  await handleClick('new-id', 'New Note');
  expect(mockCreateFile).toHaveBeenCalledOnce();
  expect(mockSave).toHaveBeenCalledOnce();
  expect(mockOpen).toHaveBeenCalledOnce();
});

test('useInternalLinkHandler handleClick writes correct content when creating note', async () => {
  mockGetById.mockResolvedValue(undefined);
  const { handleClick } = useInternalLinkHandler();
  await handleClick('test-id', 'Test Title');
  const content = mockCreateFile.mock.calls[0]?.[1] as string;
  expect(content).toContain(':ID: test-id');
  expect(content).toContain('#+TITLE: Test Title');
});

test('useInternalLinkHandler handleClick saves meta with correct data when creating note', async () => {
  mockGetById.mockResolvedValue(undefined);
  const { handleClick } = useInternalLinkHandler();
  await handleClick('my-id', 'My Title');
  expect(mockSave).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'my-id', title: 'My Title' }),
  );
  const meta = mockSave.mock.calls[0]?.[0] as { filePath: string[] };
  expect(meta.filePath).toEqual(expect.arrayContaining(['notes']));
});

test('useInternalLinkHandler handleClick reports error when resolve fails', async () => {
  mockGetById.mockRejectedValue(new Error('DB error'));
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick reports error when no current file path', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockActiveContext = { filePath: undefined };
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick reports error when activeContext is null', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockActiveContext = null;
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockCreateFile).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick reports error when note creation fails', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockCreateFile.mockRejectedValue(new Error('Disk full'));
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick keeps an existing file with the same name', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockCreateFile.mockRejectedValue(new ErrorFileAlreadyExists('/notes/Title.org'));
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick does not save note metadata after a vault switch', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockCreateFile.mockImplementation(async () => {
    mockFileSystemManager.currentSession = { id: 2 };
  });
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockReportError).toHaveBeenCalledOnce();
});

test('useInternalLinkHandler handleClick does not create when existing note found', async () => {
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick opens created note buffer URI', async () => {
  mockGetById.mockResolvedValue(undefined);
  const { handleClick } = useInternalLinkHandler();
  await handleClick('new-id', 'Created Note');
  const uri = mockOpen.mock.calls[0]?.[0] as string;
  expect(uri).toContain('file://');
  expect(uri).toMatch(/Created Note/);
});

test('useInternalLinkHandler handleClick skips creation when autoCreateMissingNotes is false', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockEditorConfig = { autoCreateMissingNotes: false };
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleClick skips creation when autoCreateMissingNotes is undefined', async () => {
  mockGetById.mockResolvedValue(undefined);
  mockEditorConfig = {};
  const { handleClick } = useInternalLinkHandler();
  await handleClick('abc', 'Title');
  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleFileLink opens resolved file in current scheme', async () => {
  mockActiveContext = { filePath: '/docs/info.org' };
  mockCurrentRouteName = 'Remote';
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./installation.org');

  expect(mockOpen).toHaveBeenCalledWith('remote:///docs/installation.org');
});

test('useInternalLinkHandler handleFileLink auto-creates missing local file', async () => {
  mockActiveContext = { filePath: '/notes/current.org' };
  mockCurrentRouteName = 'File';
  mockFileInfo.mockResolvedValue(undefined);
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./simple-note.org');

  expect(mockCreateFile).toHaveBeenCalledOnce();
  expect(mockCreateFile).toHaveBeenCalledWith(
    '/notes/simple-note.org',
    expect.stringContaining('#+TITLE: simple-note'),
  );
  expect(mockSave).toHaveBeenCalledOnce();
  expect(mockOpen).toHaveBeenCalledWith('file:///notes/simple-note.org');
});

test('useInternalLinkHandler handleFileLink creates missing non-org files without Org content', async () => {
  mockActiveContext = { filePath: '/notes/current.org' };
  mockCurrentRouteName = 'File';
  mockFileInfo.mockResolvedValue(undefined);
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./drawing.excalidraw');

  expect(mockWriteFile).toHaveBeenCalledWith('/notes/drawing.excalidraw', '');
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).toHaveBeenCalledWith('file:///notes/drawing.excalidraw');
});

test('useInternalLinkHandler handleFileLink does not auto-create when disabled', async () => {
  mockActiveContext = { filePath: '/notes/current.org' };
  mockCurrentRouteName = 'File';
  mockEditorConfig = { autoCreateMissingNotes: false };
  mockFileInfo.mockResolvedValue(undefined);
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./simple-note.org');

  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).toHaveBeenCalledWith('file:///notes/simple-note.org');
});

test('useInternalLinkHandler handleFileLink does not auto-create for remote scheme', async () => {
  mockActiveContext = { filePath: '/docs/info.org' };
  mockCurrentRouteName = 'Remote';
  mockFileInfo.mockResolvedValue(undefined);
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./simple-note.org');

  expect(mockCreateFile).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockOpen).toHaveBeenCalledWith('remote:///docs/simple-note.org');
});

test('useInternalLinkHandler handleFileLink reports error when current file path is missing', async () => {
  mockActiveContext = { filePath: undefined };
  const { handleFileLink } = useInternalLinkHandler();

  await handleFileLink('./installation.org');

  expect(mockReportError).toHaveBeenCalledOnce();
  expect(mockOpen).not.toHaveBeenCalled();
});

const HEADING_DOC = `* Intro\ntext\n* Target heading\nbody`;
const fakeEditorView = { state: { doc: { length: HEADING_DOC.length } } };

const setHeadingContext = (): void => {
  mockActiveContext = {
    filePath: 'notes/current.org',
    orgNode: parseOrg(HEADING_DOC),
    editorViewGetter: () => fakeEditorView,
  };
};

test('useInternalLinkHandler handleHeadingLink scrolls to matching headline', () => {
  setHeadingContext();
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading');

  expect(mockNavigateToPosition).toHaveBeenCalledWith(
    fakeEditorView,
    HEADING_DOC.indexOf('* Target heading'),
    { yMargin: MOCK_SCROLL_Y_MARGIN },
  );
  expect(mockReportError).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleHeadingLink does not open any buffer', () => {
  setHeadingContext();
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading');

  expect(mockOpen).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleHeadingLink reports error when headline is missing', () => {
  setHeadingContext();
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Missing heading');

  expect(mockNavigateToPosition).not.toHaveBeenCalled();
  expect(mockReportError).toHaveBeenCalledWith(new Error('Heading not found: Missing heading'));
});

test('useInternalLinkHandler handleHeadingLink reports error when no editor is active', () => {
  mockActiveContext = null;
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading');

  expect(mockNavigateToPosition).not.toHaveBeenCalled();
  expect(mockReportError).toHaveBeenCalledWith(
    new Error('Cannot open heading link: no active editor'),
  );
});

test('useInternalLinkHandler handleHeadingLink reports error when org tree is missing', () => {
  mockActiveContext = { editorViewGetter: () => fakeEditorView };
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading');

  expect(mockNavigateToPosition).not.toHaveBeenCalled();
  expect(mockReportError).toHaveBeenCalledWith(new Error('Heading not found: Target heading'));
});

test('useInternalLinkHandler handleHeadingLink uses widget source over active editor', () => {
  setHeadingContext();
  const widgetDoc = `* Other pane heading`;
  const widgetView = { state: { doc: { length: widgetDoc.length } } };
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Other pane heading', {
    editorView: widgetView as never,
    rootNode: parseOrg(widgetDoc),
  });

  expect(mockNavigateToPosition).toHaveBeenCalledWith(widgetView, 0, {
    yMargin: MOCK_SCROLL_Y_MARGIN,
  });
  expect(mockReportError).not.toHaveBeenCalled();
});

test('useInternalLinkHandler handleHeadingLink does not search active document for widget link', () => {
  setHeadingContext();
  const widgetView = { state: { doc: { length: 0 } } };
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading', {
    editorView: widgetView as never,
    rootNode: parseOrg('* Unrelated'),
  });

  expect(mockNavigateToPosition).not.toHaveBeenCalled();
  expect(mockReportError).toHaveBeenCalledWith(new Error('Heading not found: Target heading'));
});

test('useInternalLinkHandler handleHeadingLink falls back to active editor without widget view', () => {
  setHeadingContext();
  const { handleHeadingLink } = useInternalLinkHandler();

  handleHeadingLink('*Target heading', { rootNode: parseOrg('* Unrelated') });

  expect(mockNavigateToPosition).toHaveBeenCalledWith(
    fakeEditorView,
    HEADING_DOC.indexOf('* Target heading'),
    { yMargin: MOCK_SCROLL_Y_MARGIN },
  );
});
