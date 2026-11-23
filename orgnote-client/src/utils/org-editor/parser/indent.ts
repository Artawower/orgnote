import { indentNodeProp } from '@codemirror/language';
import { NodeType } from 'orgnote-api/parser';

export const orgIndentProps = indentNodeProp.add({
  [NodeType.Section]: (context) => {
    if (context.node.parent?.name === NodeType.ListItem) {
      return 2;
    }
    return 0;
  },
});
