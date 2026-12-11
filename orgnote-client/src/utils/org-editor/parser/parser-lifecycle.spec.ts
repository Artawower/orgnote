import { afterEach, expect, test, vi } from 'vitest';
import type { PartialParse, Tree } from '@lezer/common';
import type { Extension } from '@codemirror/state';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import * as orgParser from 'orgnote-api/parser';
import type { OrgModeParserConfig } from './config';
import type { ParseTimings } from './parse-timings';
import { orgMode, STALE_PARSE_MS } from './parser';

vi.mock('orgnote-api/parser', async (importOriginal) => {
  const original = await importOriginal<typeof orgParser>();
  const createParseSession = vi.fn((text: string) => {
    const session = original.createParseSession(text);
    vi.spyOn(session, 'dispose');
    return session;
  });
  return { ...original, createParseSession };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(orgParser.createParseSession).mockClear();
});

interface Span {
  name: string;
  from: number;
  to: number;
}

const LONG_DOCUMENT = Array.from(
  { length: 3000 },
  (_, index) => `* Heading ${index}\n- item *bold* /it/ [[https://example.com][link]]\n`,
).join('');

const BARELY_ANY_TIME_MS = 1;
const ENOUGH_TIME_MS = 10_000;

const spans = (tree: Tree | null): Span[] => {
  const result: Span[] = [];
  tree?.iterate({ enter: (node) => void result.push({ name: node.name, from: node.from, to: node.to }) });
  return result;
};

const freshTree = (doc: string): Tree => orgMode().language.parser.parse(doc);

const createState = (doc: string, extensions: Extension[] = []): EditorState =>
  EditorState.create({ doc, extensions: [orgMode(), extensions] });

const startPartialParse = (state: EditorState): void => {
  const tree = ensureSyntaxTree(state, state.doc.length, BARELY_ANY_TIME_MS);
  expect(tree).toBe(null);
};

const completeParse = (state: EditorState): Tree | null =>
  ensureSyntaxTree(state, state.doc.length, ENOUGH_TIME_MS);

const insertAt = (state: EditorState, from: number, insert: string): EditorState =>
  state.update({ changes: { from, insert } }).state;

const recordPublishedTexts = (): { texts: string[]; config: OrgModeParserConfig } => {
  const texts: string[] = [];
  return { texts, config: { orgAstChanged: (root) => void texts.push(root.rawValue) } };
};

test('orgMode parser builds the edited text when an edit arrives during a partial parse', () => {
  const state = createState(LONG_DOCUMENT);
  startPartialParse(state);

  const edited = insertAt(state, LONG_DOCUMENT.length, '* Added at the end\n');
  const tree = completeParse(edited);

  expect(spans(tree)).toEqual(spans(freshTree(edited.doc.toString())));
});

test('orgMode parser builds the edited text when an edit lands inside the parsed part', () => {
  const state = createState(LONG_DOCUMENT);
  startPartialParse(state);

  const edited = insertAt(state, 0, '#+begin_quote\nopened before the parsed part\n');
  const tree = completeParse(edited);

  expect(spans(tree)).toEqual(spans(freshTree(edited.doc.toString())));
});

test('orgMode parser publishes the edited text last after an edit during a partial parse', () => {
  const { texts, config } = recordPublishedTexts();
  const state = EditorState.create({ doc: LONG_DOCUMENT, extensions: [orgMode(config)] });
  startPartialParse(state);

  const edited = insertAt(state, 0, '* Added first\n');
  completeParse(edited);

  expect(texts.at(-1)).toBe(edited.doc.toString());
  expect(texts.filter((text) => text === edited.doc.toString())).toHaveLength(1);
});

test('orgMode parser extends a parse stopped at the viewport when more of the note is needed', () => {
  const { texts, config } = recordPublishedTexts();
  const state = EditorState.create({ doc: LONG_DOCUMENT, extensions: [orgMode(config)] });
  const initialLength = syntaxTree(state).length;
  expect(initialLength).toBeLessThan(LONG_DOCUMENT.length);

  const middle = Math.floor(LONG_DOCUMENT.length / 2);
  const extended = ensureSyntaxTree(state, middle, ENOUGH_TIME_MS);

  expect(extended?.length).toBeGreaterThanOrEqual(middle);
  expect(texts.at(-1)?.length).toBeGreaterThanOrEqual(middle);
  expect(spans(completeParse(state))).toEqual(spans(freshTree(LONG_DOCUMENT)));
  expect(texts.at(-1)).toBe(LONG_DOCUMENT);
});

const createdSessions = (): orgParser.OrgParseSession[] =>
  vi.mocked(orgParser.createParseSession).mock.results.map((result) => result.value);

const isReleased = (session: orgParser.OrgParseSession): boolean =>
  vi.mocked(session.dispose).mock.calls.length > 0 || session.advance();

const unreleasedSessions = (): orgParser.OrgParseSession[] =>
  createdSessions().filter((session) => !isReleased(session));

const fakeClock = (): { pass: (ms: number) => void } => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  return { pass: (ms) => void (now += ms) };
};

const runToTree = (parse: PartialParse): Tree => {
  let tree = parse.advance();
  while (!tree) tree = parse.advance();
  return tree;
};

test('orgMode parser releases every parse session across repeated edits', () => {
  const clock = fakeClock();
  let state = createState(LONG_DOCUMENT);

  Array.from({ length: 20 }).forEach((_, index) => {
    startPartialParse(state);
    clock.pass(STALE_PARSE_MS);
    state = insertAt(state, index * 7, `* Edit ${index}\n`);
  });
  completeParse(state);

  expect(createdSessions().length).toBeGreaterThan(20);
  expect(unreleasedSessions()).toEqual([]);
});

test('orgMode parser releases every parse session across whole-document replacements', () => {
  const clock = fakeClock();
  let state = createState(LONG_DOCUMENT);

  Array.from({ length: 15 }).forEach((_, index) => {
    ensureSyntaxTree(state, state.doc.length, BARELY_ANY_TIME_MS);
    clock.pass(STALE_PARSE_MS);
    const replacement = `* Replacement ${index}\n${LONG_DOCUMENT}`;
    state = state.update({ changes: { from: 0, to: state.doc.length, insert: replacement } }).state;
  });
  completeParse(state);

  expect(createdSessions().length).toBeGreaterThan(15);
  expect(unreleasedSessions()).toEqual([]);
});

test('orgMode parser releases the unfinished session when the editor closes', () => {
  const view = new EditorView({ state: createState(LONG_DOCUMENT) });
  startPartialParse(view.state);

  view.destroy();

  expect(unreleasedSessions()).toEqual([]);
});

test('orgMode parser releases a parse that stopped advancing while another parse advances', () => {
  const clock = fakeClock();
  const parser = orgMode().language.parser;
  parser.startParse(LONG_DOCUMENT).advance();
  const active = parser.startParse(LONG_DOCUMENT);
  active.advance();

  clock.pass(STALE_PARSE_MS);
  active.advance();

  const [idle, advancing] = createdSessions();
  expect(idle && isReleased(idle)).toBe(true);
  expect(advancing && vi.mocked(advancing.dispose).mock.calls).toEqual([]);
});

test('orgMode parser finishes independent parses advanced in turns', () => {
  const parser = orgMode().language.parser;
  const first = parser.startParse(LONG_DOCUMENT);
  const second = parser.startParse(LONG_DOCUMENT);
  const trees: (Tree | null)[] = [null, null];

  while (!trees[0] || !trees[1]) {
    trees[0] = first.advance();
    trees[1] = second.advance();
  }

  expect(createdSessions()).toHaveLength(2);
  expect(spans(trees[1])).toEqual(spans(trees[0]));
});

const finishInTurns = (states: EditorState[]): boolean => {
  const done = (state: EditorState): boolean => !!ensureSyntaxTree(state, state.doc.length, 20);
  return Array.from({ length: 100 }).some(() => states.map(done).every(Boolean));
};

test('orgMode parser finishes editor states that share one language and parse in turns', () => {
  const support = orgMode();
  const states = [0, 1].map(() => EditorState.create({ doc: LONG_DOCUMENT, extensions: [support] }));

  expect(finishInTurns(states)).toBe(true);
});

test('orgMode parser finishes editor states branched from one state and parsing in turns', () => {
  const initial = createState(LONG_DOCUMENT);
  const branches = ['* First branch\n', '* Second branch\n'].map(
    (heading) => insertAt(initial, initial.doc.length, heading),
  );

  expect(finishInTurns(branches)).toBe(true);
});

test('orgMode parser restarts a released parse with its stop when it is advanced again', () => {
  const clock = fakeClock();
  const parser = orgMode().language.parser;
  const older = parser.startParse(LONG_DOCUMENT);
  older.stopAt(200);
  older.advance();
  clock.pass(STALE_PARSE_MS);
  parser.startParse(LONG_DOCUMENT).advance();

  const tree = runToTree(older);
  const lineEnd = LONG_DOCUMENT.indexOf('\n', 200) + 1;

  expect(createdSessions()).toHaveLength(3);
  expect(older.stoppedAt).toBe(lineEnd);
  expect(spans(tree)).toEqual(spans(freshTree(LONG_DOCUMENT.slice(0, lineEnd))));
});

const advanceOneStepOnly = (state: EditorState): void => {
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  ensureSyntaxTree(state, state.doc.length, BARELY_ANY_TIME_MS);
  clock.mockRestore();
};

test('orgMode parser reports a superseded parse as abandoned once when the editor closes', () => {
  const reports: ParseTimings[] = [];
  const view = new EditorView({
    state: EditorState.create({
      doc: LONG_DOCUMENT,
      extensions: [orgMode({ onParseTimings: (timings) => void reports.push(timings) })],
    }),
  });
  advanceOneStepOnly(view.state);
  view.dispatch({ changes: { from: LONG_DOCUMENT.length, insert: '* Fake edit\n' } });
  completeParse(view.state);
  const abandonedBeforeClose = reports.filter(({ outcome }) => outcome === 'abandoned');

  view.destroy();
  view.destroy();
  const abandoned = reports.filter(({ outcome }) => outcome === 'abandoned');

  expect(abandonedBeforeClose).toEqual([]);
  expect(abandoned).toHaveLength(1);
  expect(abandoned[0]?.steps).toBe(1);
  expect(abandoned[0]?.coveredLength).toBeLessThan(LONG_DOCUMENT.length);
});
