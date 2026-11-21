import type { OrgNode } from '../../../parser';

export const detachNode = (node: OrgNode): void => {
  node.detach();
};
