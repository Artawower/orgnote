import type { Input, PartialParse } from '@lezer/common';
import { NodeSet, NodeType, Parser, Tree } from '@lezer/common';

export const FAKE_CODE_NODE = 'FakeCode';

const FAKE_CODE_TYPES = new NodeSet([NodeType.define({ id: 0, name: FAKE_CODE_NODE, top: true })]);

const fakeCodeTree = (input: Input): Tree => new Tree(FAKE_CODE_TYPES.types[0]!, [], [], input.length);

export class FakeCodeParser extends Parser {
  readonly inputs: string[] = [];

  createParse(input: Input): PartialParse {
    this.inputs.push(input.read(0, input.length));
    const tree = fakeCodeTree(input);
    return { advance: () => tree, parsedPos: input.length, stopAt: () => undefined, stoppedAt: null };
  }
}

export class SteppedFakeParser extends Parser {
  advanceCalls = 0;

  constructor(private readonly advances: number) {
    super();
  }

  createParse(input: Input): PartialParse {
    const tree = fakeCodeTree(input);
    let remaining = this.advances;
    return {
      advance: () => {
        this.advanceCalls += 1;
        remaining -= 1;
        return remaining > 0 ? null : tree;
      },
      parsedPos: 0,
      stopAt: () => undefined,
      stoppedAt: null,
    };
  }
}
