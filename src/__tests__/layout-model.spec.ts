import {
  applyLayoutIntent,
  createLayoutId,
  migrateLegacyLayout,
  normalizeLayoutDocument,
  reconcileLayout,
  validateLayoutDocument,
  type IMosaicLayoutDocument,
  type LayoutNode
} from '../LayoutModel';

const cell = (cellId: string): LayoutNode => ({ kind: 'cell', cellId });

describe('versioned layout model', () => {
  it('validates complete cell coverage and rejects duplicate cells', () => {
    const valid: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 1, node: cell('a') },
          { weight: 1, node: cell('b') }
        ]
      }
    };
    expect(validateLayoutDocument(valid)).toMatchObject({ ok: true });

    const duplicate = normalizeLayoutDocument({
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 1, node: cell('a') },
          { weight: 1, node: cell('a') }
        ]
      }
    });
    expect(validateLayoutDocument(duplicate)).toMatchObject({
      ok: false,
      reason: 'duplicate-cell'
    });
  });

  it('rejects unsupported versions and malformed weights', () => {
    expect(validateLayoutDocument({ version: 2, root: null })).toMatchObject({
      ok: false,
      reason: 'unsupported-version'
    });
    expect(validateLayoutDocument({
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 0, node: cell('a') },
          { weight: 1, node: cell('b') }
        ]
      }
    })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('reconciles deletions and inserts missing cells once', () => {
    const original: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'tabs',
        id: 'tabs-a',
        defaultTabId: 'tab-a',
        tabs: [
          { id: 'tab-a', content: cell('a') },
          { id: 'tab-b', content: cell('b') }
        ]
      }
    };
    const reconciled = reconcileLayout(original, ['b', 'c']);
    expect(validateLayoutDocument(reconciled).ok).toBe(true);
    expect(reconciled.root?.kind).toBe('split');
  });

  it('migrates a legacy notebook to a stable-id v1 document', () => {
    const migrated = migrateLegacyLayout(['a', 'b', 'c'], [
      [],
      [],
      []
    ]);
    expect(migrated.version).toBe(1);
    expect(validateLayoutDocument(migrated).ok).toBe(true);
  });

  it('moves a cell into a center tab and reorders tabs backward', () => {
    const layout: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'tabs',
        id: 'tabs-a',
        defaultTabId: 'tab-a',
        tabs: [
          { id: 'tab-a', content: cell('a') },
          { id: 'tab-b', content: cell('b') },
          { id: 'tab-c', content: cell('c') },
          { id: 'tab-d', content: cell('d') }
        ]
      }
    };
    const reordered = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'tab', tabId: 'tab-b' },
      destination: { kind: 'gap', groupId: 'tabs-a', beforeTabId: 'tab-d' }
    }, { create: prefix => createLayoutId(prefix) });
    expect(reordered.kind).toBe('changed');
  });

  it('creates edge splits and rejects missing targets', () => {
    const layout: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 1, node: cell('a') },
          { weight: 1, node: cell('b') }
        ]
      }
    };
    const changed = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'cell', cellId: 'b' },
      destination: {
        kind: 'edge',
        target: { kind: 'cell', cellId: 'a' },
        side: 'right'
      }
    });
    expect(changed.kind).toBe('changed');

    const rejected = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'cell', cellId: 'missing' },
      destination: {
        kind: 'edge',
        target: { kind: 'cell', cellId: 'a' },
        side: 'left'
      }
    });
    expect(rejected.kind).toBe('rejected');
  });
});
