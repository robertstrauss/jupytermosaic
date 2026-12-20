/**
 * Pure layout model for Jupyter Mosaic.
 *
 * This module deliberately has no JupyterLab or DOM dependencies.  It owns the
 * versioned layout document, validation, reconciliation and structural
 * operations.  Notebook models and rendering remain outside this module.
 */

export type LayoutSplitAxis = 'horizontal' | 'vertical';

export interface ILayoutCell {
  kind: 'cell';
  cellId: string;
}

export interface ILayoutSplitChild {
  weight: number;
  node: LayoutNode;
}

export interface ILayoutSplit {
  kind: 'split';
  id: string;
  axis: LayoutSplitAxis;
  children: ILayoutSplitChild[];
}

export interface ILayoutTab {
  id: string;
  content: LayoutNode;
}

export interface ILayoutTabs {
  kind: 'tabs';
  id: string;
  tabs: ILayoutTab[];
  defaultTabId: string;
}

export type LayoutNode = ILayoutCell | ILayoutSplit | ILayoutTabs;

export interface IMosaicLayoutDocument {
  version: 1;
  root: LayoutNode | null;
}

export interface ILayoutViewState {
  selectedTabByGroup: Map<string, string>;
  projection?: { kind: 'maximize' | 'linear'; cellId: string };
}

export type LayoutValidation =
  | { ok: true; document: IMosaicLayoutDocument }
  | {
      ok: false;
      reason: 'unsupported-version' | 'malformed' | 'duplicate-id' | 'duplicate-cell';
      detail: string;
    };

export type LayoutSource =
  | { kind: 'cell'; cellId: string }
  | { kind: 'tab'; tabId: string }
  | { kind: 'group'; groupId: string };

export type LayoutDestination =
  | { kind: 'gap'; groupId: string; beforeTabId?: string }
  | { kind: 'center'; target: { kind: 'cell'; cellId: string } | { kind: 'group'; groupId: string } }
  | { kind: 'edge'; target: { kind: 'cell'; cellId: string } | { kind: 'group'; groupId: string }; side: 'left' | 'right' | 'top' | 'bottom' };

export type LayoutIntent =
  | { kind: 'move'; source: LayoutSource; destination: LayoutDestination }
  | { kind: 'resize'; splitId: string; adjacentRefs: [number, number]; fraction: number };

export type LayoutOperationResult =
  | { kind: 'changed'; layout: IMosaicLayoutDocument; reveal: LayoutSource }
  | { kind: 'unchanged'; layout: IMosaicLayoutDocument }
  | { kind: 'rejected'; layout: IMosaicLayoutDocument; reason: string };

export const MOSAIC_LAYOUT_KEY = 'mosaic_layout';

let generatedId = 0;
export function createLayoutId(prefix = 'layout'): string {
  generatedId++;
  return `${prefix}-${Date.now().toString(36)}-${generatedId.toString(36)}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function validateLayoutDocument(raw: unknown): LayoutValidation {
  if (!isObject(raw)) {
    return { ok: false, reason: 'malformed', detail: 'Layout metadata is not an object.' };
  }
  if (raw.version !== 1) {
    return {
      ok: false,
      reason: 'unsupported-version',
      detail: `Unsupported mosaic_layout version: ${String(raw.version)}.`
    };
  }
  if (raw.root !== null && !isObject(raw.root)) {
    return { ok: false, reason: 'malformed', detail: 'Layout root must be a node or null.' };
  }

  const layoutIds = new Set<string>();
  const cellIds = new Set<string>();
  let duplicateCell = false;
  let duplicateId = false;

  const visit = (node: unknown): boolean => {
    if (!isObject(node) || typeof node.kind !== 'string') {
      return false;
    }
    if (node.kind === 'cell') {
      if (typeof node.cellId !== 'string' || node.cellId.length === 0) {
        return false;
      }
      if (cellIds.has(node.cellId)) {
        duplicateCell = true;
        return false;
      }
      cellIds.add(node.cellId);
      return true;
    }
    if (node.kind === 'split') {
      if (
        typeof node.id !== 'string' ||
        (node.axis !== 'horizontal' && node.axis !== 'vertical') ||
        !Array.isArray(node.children) ||
        node.children.length < 2
      ) {
        return false;
      }
      if (layoutIds.has(node.id)) {
        duplicateId = true;
        return false;
      }
      layoutIds.add(node.id);
      for (const child of node.children) {
        if (
          !isObject(child) ||
          typeof child.weight !== 'number' ||
          !Number.isFinite(child.weight) ||
          child.weight <= 0 ||
          !visit(child.node)
        ) {
          return false;
        }
      }
      return true;
    }
    if (node.kind === 'tabs') {
      if (
        typeof node.id !== 'string' ||
        !Array.isArray(node.tabs) ||
        node.tabs.length === 0 ||
        typeof node.defaultTabId !== 'string'
      ) {
        return false;
      }
      if (layoutIds.has(node.id)) {
        return false;
      }
      layoutIds.add(node.id);
      let defaultExists = false;
      for (const tab of node.tabs) {
        if (!isObject(tab) || typeof tab.id !== 'string' || tab.id.length === 0) {
          return false;
        }
        if (layoutIds.has(tab.id)) {
          duplicateId = true;
          return false;
        }
        layoutIds.add(tab.id);
        if (tab.id === node.defaultTabId) {
          defaultExists = true;
        }
        if (!visit(tab.content)) {
          return false;
        }
      }
      return defaultExists;
    }
    return false;
  };

  if (raw.root !== null && !visit(raw.root)) {
    if (duplicateCell) {
      return { ok: false, reason: 'duplicate-cell', detail: 'A cell appears more than once.' };
    }
    if (duplicateId) {
      return { ok: false, reason: 'duplicate-id', detail: 'Layout IDs collide.' };
    }
    return { ok: false, reason: 'malformed', detail: 'Malformed layout tree.' };
  }

  return { ok: true, document: clone(raw as unknown as IMosaicLayoutDocument) };
}

export function collectLayoutCellIds(root: LayoutNode | null): string[] {
  if (!root) {
    return [];
  }
  if (root.kind === 'cell') {
    return [root.cellId];
  }
  if (root.kind === 'split') {
    const ids: string[] = [];
    for (const child of root.children) {
      ids.push(...collectLayoutCellIds(child.node));
    }
    return ids;
  }
  const ids: string[] = [];
  for (const tab of root.tabs) {
    ids.push(...collectLayoutCellIds(tab.content));
  }
  return ids;
}

export function findLayoutGroup(root: LayoutNode | null, groupId: string): ILayoutTabs | ILayoutSplit | null {
  if (!root) {
    return null;
  }
  if (root.kind === 'tabs' || root.kind === 'split') {
    if (root.id === groupId) {
      return root;
    }
  }
  if (root.kind === 'split') {
    for (const child of root.children) {
      const found = findLayoutGroup(child.node, groupId);
      if (found) {
        return found;
      }
    }
  } else if (root.kind === 'tabs') {
    for (const tab of root.tabs) {
      const found = findLayoutGroup(tab.content, groupId);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function pruneNode(node: LayoutNode): LayoutNode | null {
  if (node.kind === 'split') {
    const children: ILayoutSplitChild[] = [];
    for (const child of node.children) {
      const kept = pruneNode(child.node);
      if (kept) {
        children.push({ weight: child.weight, node: kept });
      }
    }
    if (children.length === 0) {
      return null;
    }
    if (children.length === 1) {
      return children[0].node;
    }
    return { ...node, children };
  }
  if (node.kind === 'tabs') {
    const tabs: ILayoutTab[] = [];
    for (const tab of node.tabs) {
      const kept = pruneNode(tab.content);
      if (kept) {
        tabs.push({ ...tab, content: kept });
      }
    }
    if (tabs.length === 0) {
      return null;
    }
    const defaultTabId = tabs.some(tab => tab.id === node.defaultTabId)
      ? node.defaultTabId
      : tabs[0].id;
    return { ...node, tabs, defaultTabId };
  }
  return node;
}

export function normalizeLayoutDocument(document: IMosaicLayoutDocument): IMosaicLayoutDocument {
  const root = document.root ? pruneNode(clone(document.root)) : null;
  return { version: 1, root };
}

export function reconcileLayout(
  document: IMosaicLayoutDocument,
  liveCellIds: readonly string[]
): IMosaicLayoutDocument {
  const live = new Set(liveCellIds);
  const seen = new Set<string>();

  const kept = (node: LayoutNode): LayoutNode | null => {
    if (node.kind === 'cell') {
      if (!live.has(node.cellId) || seen.has(node.cellId)) {
        return null;
      }
      seen.add(node.cellId);
      return node;
    }
    if (node.kind === 'split') {
      const children: ILayoutSplitChild[] = [];
      for (const child of node.children) {
        const nodeKept = kept(child.node);
        if (nodeKept) {
          children.push({ ...child, node: nodeKept });
        }
      }
      if (children.length === 0) {
        return null;
      }
      if (children.length === 1) {
        return children[0].node;
      }
      return { ...node, children };
    }
    const tabs: ILayoutTab[] = [];
    for (const tab of node.tabs) {
      const content = kept(tab.content);
      if (content) {
        tabs.push({ ...tab, content });
      }
    }
    if (tabs.length === 0) {
      return null;
    }
    return {
      ...node,
      defaultTabId: tabs.some(tab => tab.id === node.defaultTabId)
        ? node.defaultTabId
        : tabs[0].id,
      tabs
    };
  };

  let root = document.root ? kept(clone(document.root)) : null;
  const missing = liveCellIds.filter(cellId => !seen.has(cellId));
  if (missing.length > 0) {
    const missingNodes: LayoutNode[] = missing.map(cellId => ({ kind: 'cell', cellId }));
    if (!root) {
      root = missingNodes.length === 1
        ? missingNodes[0]
        : {
            kind: 'split',
            id: createLayoutId('split'),
            axis: 'vertical',
            children: missingNodes.map(node => ({ weight: 1, node }))
          };
    } else {
      root = {
        kind: 'split',
        id: createLayoutId('split'),
        axis: 'vertical',
        children: [{ weight: 1, node: root }, ...missingNodes.map(node => ({ weight: 1, node }))]
      };
    }
  }
  return normalizeLayoutDocument({ version: 1, root });
}

export function migrateLegacyLayout(
  cellIds: readonly string[],
  paths: readonly (readonly string[] | undefined)[],
  weights: readonly number[] = [],
  activeTabs: ReadonlyMap<string, number> = new Map()
): IMosaicLayoutDocument {
  if (cellIds.length === 0) {
    return { version: 1, root: null };
  }
  if (cellIds.length === 1) {
    return { version: 1, root: { kind: 'cell', cellId: cellIds[0] } };
  }

  const children: ILayoutSplitChild[] = cellIds.map((cellId, index) => ({
    weight: weights[index] || 1,
    node: { kind: 'cell', cellId }
  }));
  return normalizeLayoutDocument({
    version: 1,
    root: {
      kind: 'split',
      id: createLayoutId('split'),
      axis: 'vertical',
      children
    }
  });
}

function detachSource(root: LayoutNode, source: LayoutSource): { root: LayoutNode | null; content: LayoutNode } | null {
  let content: LayoutNode | null = null;

  const remove = (node: LayoutNode): LayoutNode | null => {
    if (source.kind === 'cell' && node.kind === 'cell' && node.cellId === source.cellId) {
      content = node;
      return null;
    }
    if (source.kind === 'tab' && node.kind === 'tabs') {
      const index = node.tabs.findIndex(tab => tab.id === source.tabId);
      if (index >= 0) {
        content = node.tabs[index].content;
        const remaining = node.tabs.filter((_, i) => i !== index);
        if (remaining.length === 0) {
          return null;
        }
        const defaultTabId = remaining.some(tab => tab.id === node.defaultTabId)
          ? node.defaultTabId
          : remaining[0].id;
        if (remaining.length === 1) {
          return remaining[0].content;
        }
        return { ...node, tabs: remaining, defaultTabId };
      }
    }
    if (source.kind === 'group' &&
      (node.kind === 'split' || node.kind === 'tabs') &&
      node.id === source.groupId) {
      content = node;
      return null;
    }
    if (node.kind === 'split') {
      const children: ILayoutSplitChild[] = [];
      for (const child of node.children) {
        const kept = remove(child.node);
        if (kept) {
          children.push({ ...child, node: kept });
        }
      }
      if (children.length === 0) {
        return null;
      }
      if (children.length === 1) {
        return children[0].node;
      }
      return { ...node, children };
    }
    if (node.kind === 'tabs') {
      const tabs: ILayoutTab[] = [];
      for (const tab of node.tabs) {
        const kept = remove(tab.content);
        if (kept) {
          tabs.push({ ...tab, content: kept });
        }
      }
      if (tabs.length === 0) {
        return null;
      }
      if (tabs.length === 1) {
        return tabs[0].content;
      }
      return {
        ...node,
        tabs,
        defaultTabId: tabs.some(tab => tab.id === node.defaultTabId)
          ? node.defaultTabId
          : tabs[0].id
      };
    }
    return node;
  };

  const rootAfter = remove(clone(root));
  return content ? { root: rootAfter, content } : null;
}

export function applyLayoutIntent(
  layout: IMosaicLayoutDocument,
  intent: LayoutIntent,
  freshIds: { create: (prefix?: string) => string } = { create: createLayoutId }
): LayoutOperationResult {
  if (intent.kind === 'resize') {
    if (!layout.root) {
      return { kind: 'rejected', layout, reason: 'Empty layout.' };
    }
    const result = clone(layout);
    const split = findLayoutGroup(result.root, intent.splitId);
    if (!split || split.kind !== 'split') {
      return { kind: 'rejected', layout, reason: 'Split is missing.' };
    }
    const [a, b] = intent.adjacentRefs;
    if (a < 0 || b !== a + 1 || b >= split.children.length) {
      return { kind: 'rejected', layout, reason: 'Resize refs are not adjacent.' };
    }
    const fraction = Math.max(0, Math.min(1, intent.fraction));
    const combined = split.children[a].weight + split.children[b].weight;
    split.children[a].weight = combined * fraction;
    split.children[b].weight = combined * (1 - fraction);
    return { kind: 'changed', layout: normalizeLayoutDocument(result), reveal: { kind: 'group', groupId: split.id } };
  }

  if (!layout.root) {
    return { kind: 'rejected', layout, reason: 'Cannot move into an empty layout.' };
  }

  const detached = detachSource(layout.root, intent.source);
  if (!detached) {
    return { kind: 'rejected', layout, reason: 'Move source is missing.' };
  }
  if (detached.root === null) {
    return { kind: 'rejected', layout, reason: 'Cannot remove the only layout content.' };
  }

  let working: LayoutNode = detached.root;
  const sourceContent = detached.content;
  const destination = intent.destination;

  if (destination.kind === 'gap') {
    let changed = false;
    const insert = (node: LayoutNode): LayoutNode => {
      if (node.kind === 'tabs' && node.id === destination.groupId) {
        changed = true;
        const tabs = [...node.tabs];
        const tabId = freshIds.create('tab');
        const tab: ILayoutTab = { id: tabId, content: sourceContent };
        const index = destination.beforeTabId
          ? tabs.findIndex(candidate => candidate.id === destination.beforeTabId)
          : -1;
        tabs.splice(index >= 0 ? index : tabs.length, 0, tab);
        return { ...node, tabs };
      }
      if (node.kind === 'split') {
        return { ...node, children: node.children.map(child => ({ ...child, node: insert(child.node) })) };
      }
      if (node.kind === 'tabs') {
        return { ...node, tabs: node.tabs.map(tab => ({ ...tab, content: insert(tab.content) })) };
      }
      return node;
    };
    working = insert(working);
    if (!changed) {
      return { kind: 'rejected', layout, reason: 'Destination tab gap is missing.' };
    }
  } else {
    const targetId =
      destination.target.kind === 'cell'
        ? destination.target.cellId
        : destination.target.groupId;
    let changed = false;
    const insert = (node: LayoutNode): LayoutNode => {
      const matches =
        destination.target.kind === 'cell'
          ? node.kind === 'cell' && node.cellId === targetId
          : (node.kind === 'split' || node.kind === 'tabs') &&
            node.id === targetId;
      if (!matches) {
        if (node.kind === 'split') {
          return { ...node, children: node.children.map(child => ({ ...child, node: insert(child.node) })) };
        }
        if (node.kind === 'tabs') {
          return { ...node, tabs: node.tabs.map(tab => ({ ...tab, content: insert(tab.content) })) };
        }
        return node;
      }
      changed = true;
      if (destination.kind === 'center') {
        if (node.kind === 'tabs') {
          const tabId = freshIds.create('tab');
          return {
            ...node,
            tabs: [...node.tabs, { id: tabId, content: sourceContent }],
            defaultTabId: node.defaultTabId
          };
        }
        return {
          kind: 'tabs',
          id: freshIds.create('tabs'),
          tabs: [
            { id: freshIds.create('tab'), content: node },
            { id: freshIds.create('tab'), content: sourceContent }
          ],
          defaultTabId: ''
        };
      }
      const axis = destination.side === 'left' || destination.side === 'right'
        ? 'horizontal'
        : 'vertical';
      const first = destination.side === 'left' || destination.side === 'top'
        ? sourceContent
        : node;
      const second = destination.side === 'left' || destination.side === 'top'
        ? node
        : sourceContent;
      return {
        kind: 'split',
        id: freshIds.create('split'),
        axis,
        children: [{ weight: 1, node: first }, { weight: 1, node: second }]
      };
    };
    working = insert(working);
    if (!changed) {
      return { kind: 'rejected', layout, reason: 'Destination is missing.' };
    }
  }

  const normalized = normalizeLayoutDocument({ version: 1, root: working });
  const validation = validateLayoutDocument(normalized);
  if (!validation.ok) {
    return { kind: 'rejected', layout, reason: validation.detail };
  }
  const reveal: LayoutSource =
    intent.source.kind === 'cell'
      ? { kind: 'cell', cellId: intent.source.cellId }
      : intent.source;
  return { kind: 'changed', layout: normalized, reveal };
}
