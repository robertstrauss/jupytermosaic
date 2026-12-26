/**
 * Pure layout model for Jupyter Mosaic.
 *
 * This module deliberately has no JupyterLab or DOM dependencies.  It owns the
 * versioned layout document, validation, reconciliation and structural
 * operations.  Notebook models and rendering remain outside this module.
 */

import {
  IGroupNode,
  IGroupState,
  MosaicNode,
  buildTree,
  collapse
} from './MosaicTree';

export type LayoutSplitAxis = 'horizontal' | 'vertical';

/** Smallest share a split child may be resized down to. Keeps every weight positive. */
const MIN_RESIZE_SHARE = 0.05;

/** Compute a split's first-child share from the pointer's movement. */
export function resizeShareAtPointer(
  firstShare: number,
  pairShare: number,
  delta: number,
  extent: number
): number {
  const pairExtent = Math.max(1, extent * pairShare);
  const share = firstShare + delta / pairExtent;
  return Math.max(MIN_RESIZE_SHARE, Math.min(1 - MIN_RESIZE_SHARE, share));
}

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
  projection?: { kind: 'maximize'; cellId: string };
}

export type LayoutValidation =
  | { ok: true; document: IMosaicLayoutDocument }
  | {
      ok: false;
      reason:
        | 'unsupported-version'
        | 'malformed'
        | 'duplicate-id'
        | 'duplicate-cell';
      detail: string;
    };

export type LayoutSource =
  | { kind: 'cell'; cellId: string }
  | { kind: 'tab'; tabId: string }
  | { kind: 'group'; groupId: string };

export type LayoutDestination =
  | { kind: 'gap'; groupId: string; beforeTabId?: string }
  | {
      kind: 'center';
      target:
        | { kind: 'cell'; cellId: string }
        | { kind: 'group'; groupId: string };
    }
  | {
      kind: 'edge';
      target:
        | { kind: 'cell'; cellId: string }
        | { kind: 'group'; groupId: string };
      side: 'left' | 'right' | 'top' | 'bottom';
    };

export type LayoutIntent =
  | { kind: 'move'; source: LayoutSource; destination: LayoutDestination }
  | {
      kind: 'resize';
      splitId: string;
      adjacentRefs: [number, number];
      fraction: number;
    };

export type LayoutOperationResult =
  | {
      kind: 'changed';
      layout: IMosaicLayoutDocument;
      /** Tab the view should show, when the move created one (e.g. a centre drop). */
      select?: { groupId: string; tabId: string };
    }
  | { kind: 'unchanged'; layout: IMosaicLayoutDocument }
  | { kind: 'rejected'; layout: IMosaicLayoutDocument; reason: string };

export const MOSAIC_LAYOUT_KEY = 'mosaic_layout';

let generatedId = 0;
export function createLayoutId(prefix = 'layout'): string {
  generatedId++;
  return `${prefix}-${Date.now().toString(36)}-${generatedId.toString(36)}`;
}

/**
 * IDs for groups the repair or legacy migration creates. They derive from a
 * stable key (a cell id or a legacy path) so re-reconciling the same metadata
 * yields the same IDs, keeping tab selection and group state attached.
 */
function stableLayoutId(prefix: string, key: string): string {
  return `${prefix}-${key}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate and copy a layout read from JSON notebook metadata. */
export function validateLayoutDocument(raw: unknown): LayoutValidation {
  if (!isObject(raw)) {
    return {
      ok: false,
      reason: 'malformed',
      detail: 'Layout metadata is not an object.'
    };
  }
  if (raw.version !== 1) {
    return {
      ok: false,
      reason: 'unsupported-version',
      detail: `Unsupported mosaic_layout version: ${String(raw.version)}.`
    };
  }
  if (raw.root !== null && !isObject(raw.root)) {
    return {
      ok: false,
      reason: 'malformed',
      detail: 'Layout root must be a node or null.'
    };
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
        duplicateId = true;
        return false;
      }
      layoutIds.add(node.id);
      let defaultExists = false;
      for (const tab of node.tabs) {
        if (
          !isObject(tab) ||
          typeof tab.id !== 'string' ||
          tab.id.length === 0
        ) {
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
      return {
        ok: false,
        reason: 'duplicate-cell',
        detail: 'A cell appears more than once.'
      };
    }
    if (duplicateId) {
      return {
        ok: false,
        reason: 'duplicate-id',
        detail: 'Layout IDs collide.'
      };
    }
    return { ok: false, reason: 'malformed', detail: 'Malformed layout tree.' };
  }

  return {
    ok: true,
    document: structuredClone(raw as unknown as IMosaicLayoutDocument)
  };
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

export function findLayoutGroup(
  root: LayoutNode | null,
  groupId: string
): ILayoutTabs | ILayoutSplit | null {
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

/**
 * Rebuild a split or tabs node from the children `keep` returns, dropping the
 * ones it rejects. A container left empty becomes null, and a tabs group whose
 * default tab was dropped falls back to its first tab. Leaves are returned as-is.
 */
function keepChildren(
  node: LayoutNode,
  keep: (child: LayoutNode) => LayoutNode | null
): LayoutNode | null {
  if (node.kind === 'split') {
    const children: ILayoutSplitChild[] = [];
    for (const child of node.children) {
      const kept = keep(child.node);
      if (kept) {
        children.push({ ...child, node: kept });
      }
    }
    return children.length > 0 ? { ...node, children } : null;
  }
  if (node.kind === 'tabs') {
    const tabs: ILayoutTab[] = [];
    for (const tab of node.tabs) {
      const kept = keep(tab.content);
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

/**
 * Drop the cells `keepCell` rejects and tidy what they leave behind; a split
 * left with a single child collapses into that child.
 */
function pruneNode(
  node: LayoutNode,
  keepCell: (cellId: string) => boolean = () => true
): LayoutNode | null {
  if (node.kind === 'cell') {
    return keepCell(node.cellId) ? node : null;
  }
  const kept = keepChildren(node, child => pruneNode(child, keepCell));
  if (kept?.kind === 'split' && kept.children.length === 1) {
    return kept.children[0].node;
  }
  return kept;
}

function insertNextToCell(
  root: LayoutNode,
  cellId: string,
  additions: readonly LayoutNode[],
  after: boolean
): { root: LayoutNode; inserted: boolean } {
  if (root.kind === 'split') {
    const anchorIndex = root.children.findIndex(
      child => child.node.kind === 'cell' && child.node.cellId === cellId
    );
    if (anchorIndex >= 0) {
      const weight = root.children[anchorIndex].weight;
      const children = [...root.children];
      children.splice(
        anchorIndex + (after ? 1 : 0),
        0,
        ...additions.map(node => ({ weight, node }))
      );
      return { root: { ...root, children }, inserted: true };
    }
    for (let i = 0; i < root.children.length; i++) {
      const result = insertNextToCell(
        root.children[i].node,
        cellId,
        additions,
        after
      );
      if (result.inserted) {
        const children = [...root.children];
        children[i] = { ...children[i], node: result.root };
        return { root: { ...root, children }, inserted: true };
      }
    }
  } else if (root.kind === 'tabs') {
    const anchorIndex = root.tabs.findIndex(
      tab => tab.content.kind === 'cell' && tab.content.cellId === cellId
    );
    if (anchorIndex >= 0) {
      const tabs = [...root.tabs];
      tabs.splice(
        anchorIndex + (after ? 1 : 0),
        0,
        ...additions.map(content => ({
          id: stableLayoutId(
            'tab',
            content.kind === 'cell' ? content.cellId : createLayoutId()
          ),
          content
        }))
      );
      return { root: { ...root, tabs }, inserted: true };
    }
    for (let i = 0; i < root.tabs.length; i++) {
      const result = insertNextToCell(
        root.tabs[i].content,
        cellId,
        additions,
        after
      );
      if (result.inserted) {
        const tabs = [...root.tabs];
        tabs[i] = { ...tabs[i], content: result.root };
        return { root: { ...root, tabs }, inserted: true };
      }
    }
  }
  return { root, inserted: false };
}

function insertMissingRun(
  root: LayoutNode | null,
  anchorCellId: string | undefined,
  additions: readonly LayoutNode[],
  after: boolean
): LayoutNode {
  // Additions are always cells, and each run starts at a cell that is new to the tree.
  const runKey = additions
    .map(node => (node.kind === 'cell' ? node.cellId : ''))
    .join('+');
  if (!root) {
    return additions.length === 1
      ? additions[0]
      : {
          kind: 'split',
          id: stableLayoutId('split', runKey),
          axis: 'vertical',
          children: additions.map(node => ({ weight: 1, node }))
        };
  }
  if (anchorCellId !== undefined) {
    const result = insertNextToCell(root, anchorCellId, additions, after);
    if (result.inserted) {
      return result.root;
    }
  }
  const children = additions.map(node => ({ weight: 1, node }));
  return {
    kind: 'split',
    id: stableLayoutId('split', runKey),
    axis: 'vertical',
    children: after
      ? [{ weight: 1, node: root }, ...children]
      : [...children, { weight: 1, node: root }]
  };
}

/** Apply `visit` to the child nodes of a split or tabs group; other nodes are returned as-is. */
function mapChildNodes(
  node: LayoutNode,
  visit: (child: LayoutNode) => LayoutNode
): LayoutNode {
  if (node.kind === 'split') {
    return {
      ...node,
      children: node.children.map(child => ({
        ...child,
        node: visit(child.node)
      }))
    };
  }
  if (node.kind === 'tabs') {
    return {
      ...node,
      tabs: node.tabs.map(tab => ({ ...tab, content: visit(tab.content) }))
    };
  }
  return node;
}

export function normalizeLayoutDocument(
  document: IMosaicLayoutDocument
): IMosaicLayoutDocument {
  const root = document.root ? pruneNode(document.root) : null;
  return { version: 1, root };
}

export function reconcileLayout(
  document: IMosaicLayoutDocument,
  liveCellIds: readonly string[]
): IMosaicLayoutDocument {
  const live = new Set(liveCellIds);
  const seen = new Set<string>();
  // Keep each live cell once, in document order; drop duplicates and dead cells.
  let root = document.root
    ? pruneNode(document.root, cellId => {
        if (!live.has(cellId) || seen.has(cellId)) {
          return false;
        }
        seen.add(cellId);
        return true;
      })
    : null;
  let index = 0;
  while (index < liveCellIds.length) {
    if (seen.has(liveCellIds[index])) {
      index++;
      continue;
    }
    const start = index;
    while (index < liveCellIds.length && !seen.has(liveCellIds[index])) {
      index++;
    }
    const additions = liveCellIds
      .slice(start, index)
      .map(cellId => ({ kind: 'cell' as const, cellId }));
    const predecessor = start > 0 ? liveCellIds[start - 1] : undefined;
    const successor =
      index < liveCellIds.length ? liveCellIds[index] : undefined;
    const anchor = predecessor ?? successor;
    root = insertMissingRun(root, anchor, additions, predecessor !== undefined);
    for (const addition of additions) {
      seen.add(addition.cellId);
    }
  }
  return normalizeLayoutDocument({ version: 1, root });
}

/**
 * Convert a legacy path-derived tree into a v1 layout.
 *
 * The arrangement is kept, not flattened: a 'col' group becomes a vertical
 * split, a 'row' group a horizontal one, and a 'tabs' group a tab strip whose
 * default is the group's saved active tab. A 'scroll' group has no v1
 * equivalent, so the whole migration is refused (returns null) and the notebook
 * stays on the legacy renderer.
 */
export function migrateLegacyTree(
  root: IGroupNode,
  cellIds: readonly string[],
  activeTabOf: (path: string[]) => number | undefined = () => undefined
): IMosaicLayoutDocument | null {
  const hasScrollGroup = (node: MosaicNode): boolean =>
    node.kind === 'group' &&
    (node.mode === 'scroll' || node.children.some(hasScrollGroup));
  if (hasScrollGroup(root)) {
    return null;
  }

  // Keyed by legacy path so that recomputing the migration yields the same IDs.
  const pathKey = (path: readonly string[]) => JSON.stringify(path);
  const convert = (node: MosaicNode): LayoutNode | null => {
    if (node.kind === 'cell') {
      const cellId = cellIds[node.index];
      return cellId === undefined ? null : { kind: 'cell', cellId };
    }
    const converted: ILayoutSplitChild[] = [];
    for (const child of node.children) {
      const layout = convert(child);
      if (layout) {
        converted.push({ weight: child.weight || 1, node: layout });
      }
    }
    if (converted.length === 0) {
      return null;
    }
    if (converted.length === 1) {
      return converted[0].node;
    }
    if (node.mode === 'tabs') {
      const tabs: ILayoutTab[] = converted.map((entry, i) => ({
        id: stableLayoutId('tab', pathKey([...node.path, String(i)])),
        content: entry.node
      }));
      const active = activeTabOf(node.path);
      const index =
        active !== undefined && active >= 0 && active < tabs.length
          ? active
          : 0;
      return {
        kind: 'tabs',
        id: stableLayoutId('tabs', pathKey(node.path)),
        tabs,
        defaultTabId: tabs[index].id
      };
    }
    return {
      kind: 'split',
      id: stableLayoutId('split', pathKey(node.path)),
      axis: node.axis === 'row' ? 'horizontal' : 'vertical',
      children: converted
    };
  };

  return normalizeLayoutDocument({ version: 1, root: convert(root) });
}

/**
 * Migrate a notebook that has only per-cell `mosaic` paths and no layout document.
 *
 * The tree is built exactly as the legacy renderer builds it, so the first edit
 * after migration keeps the arrangement the user already sees. Legacy scroll
 * groups have no v1 equivalent, so those notebooks stay on the legacy renderer.
 */
export function migrateLegacyLayout(
  cellIds: readonly string[],
  paths: readonly (readonly string[] | undefined)[],
  weights: readonly number[] = [],
  groupState: (path: string[]) => IGroupState = () => ({})
): IMosaicLayoutDocument | null {
  const tree = buildTree(
    paths.map(path => (path ? [...path] : undefined)),
    index => weights[index] || 1,
    groupState
  );
  collapse(tree);
  return migrateLegacyTree(tree, cellIds, path => groupState(path).activeTab);
}

/** The id of the tabs group that directly holds a tab, if any. */
function parentTabsId(root: LayoutNode | null, tabId: string): string | null {
  if (!root) {
    return null;
  }
  if (root.kind === 'tabs') {
    if (root.tabs.some(tab => tab.id === tabId)) {
      return root.id;
    }
    for (const tab of root.tabs) {
      const found = parentTabsId(tab.content, tabId);
      if (found) {
        return found;
      }
    }
  } else if (root.kind === 'split') {
    for (const child of root.children) {
      const found = parentTabsId(child.node, tabId);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

/**
 * A tab dropped into a gap of its own strip.  The gap is measured against the
 * strip as it is now: a gap before the tab itself, or immediately after it,
 * would leave the order unchanged.
 */
function isSelfGapDrop(
  root: LayoutNode,
  source: LayoutSource,
  destination: { groupId: string; beforeTabId?: string }
): boolean {
  if (source.kind !== 'tab') {
    return false;
  }
  if (parentTabsId(root, source.tabId) !== destination.groupId) {
    return false;
  }
  const group = findLayoutGroup(root, destination.groupId);
  if (!group || group.kind !== 'tabs') {
    return false;
  }
  const from = group.tabs.findIndex(tab => tab.id === source.tabId);
  const to =
    destination.beforeTabId === undefined
      ? group.tabs.length
      : group.tabs.findIndex(tab => tab.id === destination.beforeTabId);
  return from >= 0 && (to === from || to === from + 1);
}

/** A move that would leave the layout exactly as it is. */
function isSelfDrop(
  root: LayoutNode,
  source: LayoutSource,
  destination: LayoutDestination
): boolean {
  if (destination.kind === 'gap') {
    return isSelfGapDrop(root, source, destination);
  }
  const target = destination.target;
  if (target.kind === 'cell') {
    return source.kind === 'cell' && source.cellId === target.cellId;
  }
  if (source.kind === 'group') {
    return source.groupId === target.groupId;
  }
  if (source.kind === 'tab' && destination.kind === 'center') {
    return parentTabsId(root, source.tabId) === target.groupId;
  }
  return false;
}

function detachSource(
  root: LayoutNode,
  source: LayoutSource
): { root: LayoutNode | null; content: LayoutNode; tabId?: string } | null {
  let content: LayoutNode | null = null;
  let tabId: string | undefined;

  // Detaching only removes what the source occupied. Groups left with one child
  // are kept here, so the destination can still be found by id; normalisation
  // collapses them once the move has been applied.
  const remove = (node: LayoutNode): LayoutNode | null => {
    if (
      source.kind === 'cell' &&
      node.kind === 'cell' &&
      node.cellId === source.cellId
    ) {
      content = node;
      return null;
    }
    if (source.kind === 'tab' && node.kind === 'tabs') {
      const index = node.tabs.findIndex(tab => tab.id === source.tabId);
      if (index >= 0) {
        content = node.tabs[index].content;
        tabId = node.tabs[index].id;
        const remaining = node.tabs.filter((_, i) => i !== index);
        if (remaining.length === 0) {
          return null;
        }
        const defaultTabId = remaining.some(tab => tab.id === node.defaultTabId)
          ? node.defaultTabId
          : remaining[0].id;
        return { ...node, tabs: remaining, defaultTabId };
      }
    }
    if (
      source.kind === 'group' &&
      (node.kind === 'split' || node.kind === 'tabs') &&
      node.id === source.groupId
    ) {
      content = node;
      return null;
    }
    return keepChildren(node, remove);
  };

  const rootAfter = remove(root);
  return content ? { root: rootAfter, content, tabId } : null;
}

export function applyLayoutIntent(
  layout: IMosaicLayoutDocument,
  intent: LayoutIntent
): LayoutOperationResult {
  if (intent.kind === 'resize') {
    if (!layout.root) {
      return { kind: 'rejected', layout, reason: 'Empty layout.' };
    }
    const result = structuredClone(layout);
    const split = findLayoutGroup(result.root, intent.splitId);
    if (!split || split.kind !== 'split') {
      return { kind: 'rejected', layout, reason: 'Split is missing.' };
    }
    const [a, b] = intent.adjacentRefs;
    if (a < 0 || b !== a + 1 || b >= split.children.length) {
      return {
        kind: 'rejected',
        layout,
        reason: 'Resize refs are not adjacent.'
      };
    }
    const fraction = Math.max(
      MIN_RESIZE_SHARE,
      Math.min(1 - MIN_RESIZE_SHARE, intent.fraction)
    );
    const combined = split.children[a].weight + split.children[b].weight;
    const unchanged =
      Math.abs(split.children[a].weight - combined * fraction) < 1e-9;
    if (unchanged) {
      return { kind: 'unchanged', layout };
    }
    split.children[a].weight = combined * fraction;
    split.children[b].weight = combined * (1 - fraction);
    const resized = normalizeLayoutDocument(result);
    const resizeCheck = validateLayoutDocument(resized);
    if (!resizeCheck.ok) {
      return { kind: 'rejected', layout, reason: resizeCheck.detail };
    }
    return {
      kind: 'changed',
      layout: resized
    };
  }

  if (!layout.root) {
    return {
      kind: 'rejected',
      layout,
      reason: 'Cannot move into an empty layout.'
    };
  }

  if (isSelfDrop(layout.root, intent.source, intent.destination)) {
    return { kind: 'unchanged', layout };
  }

  const detached = detachSource(layout.root, intent.source);
  if (!detached) {
    return { kind: 'rejected', layout, reason: 'Move source is missing.' };
  }
  if (detached.root === null) {
    return {
      kind: 'rejected',
      layout,
      reason: 'Cannot remove the only layout content.'
    };
  }

  let working: LayoutNode = detached.root;
  const sourceContent = detached.content;
  // A tab keeps its ID wherever it goes; only a cell or group gets a new tab.
  const sourceTabId = detached.tabId;
  let select: { groupId: string; tabId: string } | undefined;
  const destination = intent.destination;

  if (destination.kind === 'gap') {
    let changed = false;
    let missingBeforeTab = false;
    const insert = (node: LayoutNode): LayoutNode => {
      if (node.kind === 'tabs' && node.id === destination.groupId) {
        changed = true;
        const tabs = [...node.tabs];
        const index =
          destination.beforeTabId === undefined
            ? tabs.length
            : tabs.findIndex(
                candidate => candidate.id === destination.beforeTabId
              );
        if (index < 0) {
          missingBeforeTab = true;
          return node;
        }
        const tab: ILayoutTab = {
          id: sourceTabId ?? createLayoutId('tab'),
          content: sourceContent
        };
        tabs.splice(index, 0, tab);
        return { ...node, tabs };
      }
      return mapChildNodes(node, insert);
    };
    working = insert(working);
    if (missingBeforeTab) {
      return {
        kind: 'rejected',
        layout,
        reason: 'Destination tab is missing.'
      };
    }
    if (!changed) {
      return {
        kind: 'rejected',
        layout,
        reason: 'Destination tab gap is missing.'
      };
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
        return mapChildNodes(node, insert);
      }
      changed = true;
      if (destination.kind === 'center') {
        if (node.kind === 'tabs') {
          const tabId = sourceTabId ?? createLayoutId('tab');
          select = { groupId: node.id, tabId };
          return {
            ...node,
            tabs: [...node.tabs, { id: tabId, content: sourceContent }]
          };
        }
        // Wrapping a plain cell or group: the target keeps its tab, and the
        // incoming content opens as the selected second tab.
        const groupId = createLayoutId('tabs');
        const existingTab = createLayoutId('tab');
        const tabId = sourceTabId ?? createLayoutId('tab');
        select = { groupId, tabId };
        return {
          kind: 'tabs',
          id: groupId,
          tabs: [
            { id: existingTab, content: node },
            { id: tabId, content: sourceContent }
          ],
          defaultTabId: existingTab
        };
      }
      const axis =
        destination.side === 'left' || destination.side === 'right'
          ? 'horizontal'
          : 'vertical';
      const first =
        destination.side === 'left' || destination.side === 'top'
          ? sourceContent
          : node;
      const second =
        destination.side === 'left' || destination.side === 'top'
          ? node
          : sourceContent;
      return {
        kind: 'split',
        id: createLayoutId('split'),
        axis,
        children: [
          { weight: 1, node: first },
          { weight: 1, node: second }
        ]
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
  return { kind: 'changed', layout: normalized, select };
}
