import {
  applyLayoutIntent,
  collectLayoutCellIds,
  findLayoutGroup,
  migrateLegacyLayout,
  normalizeLayoutDocument,
  reconcileLayout,
  resizeShareAtPointer,
  validateLayoutDocument,
  type IMosaicLayoutDocument,
  type LayoutNode
} from '../LayoutModel';

const cell = (cellId: string): LayoutNode => ({ kind: 'cell', cellId });

describe('versioned layout model', () => {
  it('resizes from the current share across just the adjacent pair', () => {
    expect(resizeShareAtPointer(0.7, 0.5, 0, 200)).toBeCloseTo(0.7);
    expect(resizeShareAtPointer(0.7, 0.5, 20, 200)).toBeCloseTo(0.9);
    expect(resizeShareAtPointer(0.9, 1, 100, 100)).toBe(0.95);
    expect(resizeShareAtPointer(0.45, 1, 0.05, 1)).toBeCloseTo(0.5);
    expect(resizeShareAtPointer(0.5, 1, 0.05, 1)).toBeCloseTo(0.55);
  });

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
    expect(
      validateLayoutDocument({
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
      })
    ).toMatchObject({ ok: false, reason: 'malformed' });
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
    expect(reconciled.root?.kind).toBe('tabs');
    if (reconciled.root?.kind !== 'tabs') {
      throw new Error('expected the new cell to join its tab group');
    }
    expect(collectLayoutCellIds(reconciled.root)).toEqual(['b', 'c']);
  });

  it('keeps generated reconciliation IDs stable when reconciling its previous result', () => {
    const original: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'tabs',
        id: 'tabs-a',
        defaultTabId: 'tab-a',
        tabs: [{ id: 'tab-a', content: cell('a') }]
      }
    };
    const reconciled = reconcileLayout(original, ['a', 'b']);
    const repeated = reconcileLayout(reconciled, ['a', 'b']);

    expect(repeated).toEqual(reconciled);
  });

  it('gives independent reconciliations of the same metadata the same IDs', () => {
    const original: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [{ weight: 1, node: cell('a') }]
      }
    };
    expect(reconcileLayout(original, ['a', 'b', 'c'])).toEqual(
      reconcileLayout(original, ['a', 'b', 'c'])
    );
  });

  it('restores a deleted cell into its saved slot when reconciled from the shared document', () => {
    const shared: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 1, node: cell('a') },
          { weight: 1, node: cell('b') },
          { weight: 1, node: cell('c') }
        ]
      }
    };
    reconcileLayout(shared, ['a', 'c']);
    const restored = reconcileLayout(shared, ['a', 'b', 'c']);
    expect(collectLayoutCellIds(restored.root!)).toEqual(['a', 'b', 'c']);
  });

  it('inserts missing cell runs by notebook order beside represented cells', () => {
    const original: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          { weight: 3, node: cell('a') },
          { weight: 1, node: cell('c') }
        ]
      }
    };

    const between = reconcileLayout(original, ['a', 'b', 'b2', 'c']);
    if (between.root?.kind !== 'split') {
      throw new Error('expected missing cells to stay in the split');
    }
    expect(
      between.root.children.map(child =>
        child.node.kind === 'cell' ? child.node.cellId : ''
      )
    ).toEqual(['a', 'b', 'b2', 'c']);
    expect(between.root.children.map(child => child.weight)).toEqual([
      3, 3, 3, 1
    ]);

    const before = reconcileLayout(original, ['new', 'a', 'c']);
    if (before.root?.kind !== 'split') {
      throw new Error('expected the new first cell to stay in the split');
    }
    expect(
      before.root.children.map(child =>
        child.node.kind === 'cell' ? child.node.cellId : ''
      )
    ).toEqual(['new', 'a', 'c']);
    expect(before.root.children.map(child => child.weight)).toEqual([3, 3, 1]);
  });

  it('migrates a legacy notebook to a stable-id v1 document', () => {
    const migrated = migrateLegacyLayout(['a', 'b', 'c'], [[], [], []]);
    if (!migrated) throw new Error('expected a migratable layout');
    expect(migrated.version).toBe(1);
    expect(validateLayoutDocument(migrated).ok).toBe(true);
  });

  it('leaves legacy scroll groups on the legacy renderer', () => {
    const migrated = migrateLegacyLayout(
      ['a', 'b'],
      [['scroll'], ['scroll']],
      [],
      path => (path.join('/') === 'scroll' ? { mode: 'scroll', size: 240 } : {})
    );
    expect(migrated).toBeNull();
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
    });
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

  it('keeps the legacy arrangement when migrating, instead of flattening it', () => {
    // a sits at the root column; b and c share a row group beneath it.
    const migrated = migrateLegacyLayout(
      ['a', 'b', 'c'],
      [[], ['row1'], ['row1']]
    );
    if (!migrated) throw new Error('expected a migratable layout');
    expect(validateLayoutDocument(migrated).ok).toBe(true);
    const root = migrated.root;
    if (root?.kind !== 'split') throw new Error('expected a split root');
    expect(root.axis).toBe('vertical');
    const row = root.children[1].node;
    if (row.kind !== 'split') throw new Error('expected the row to survive');
    expect(row.axis).toBe('horizontal');
    expect(row.children.map(child => child.node)).toEqual([
      cell('b'),
      cell('c')
    ]);
  });

  it('migrates a legacy tab group with its saved active tab', () => {
    const migrated = migrateLegacyLayout(
      ['a', 'b'],
      [['tabs1'], ['tabs1']],
      [],
      path => (path.join('/') === 'tabs1' ? { mode: 'tabs', activeTab: 1 } : {})
    );
    if (!migrated) throw new Error('expected a migratable layout');
    expect(validateLayoutDocument(migrated).ok).toBe(true);
    const root = migrated.root;
    if (root?.kind !== 'tabs') throw new Error('expected a tab strip');
    expect(root.tabs.map(tab => tab.content)).toEqual([cell('a'), cell('b')]);
    expect(root.defaultTabId).toBe(root.tabs[1].id);
  });

  it('moves a cell onto a cell centre by wrapping it in a tab strip', () => {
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
    const result = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'cell', cellId: 'b' },
      destination: { kind: 'center', target: { kind: 'cell', cellId: 'a' } }
    });
    if (result.kind !== 'changed') throw new Error(result.kind);
    expect(validateLayoutDocument(result.layout).ok).toBe(true);
    if (result.layout.root?.kind !== 'tabs')
      throw new Error('expected a tab strip');
    expect(result.select?.groupId).toBe(result.layout.root.id);
  });

  it('keeps a moved tab its ID when it lands in another group', () => {
    const layout: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          {
            weight: 1,
            node: {
              kind: 'tabs',
              id: 'tabs-x',
              defaultTabId: 'tab-x1',
              tabs: [
                { id: 'tab-x1', content: cell('a') },
                { id: 'tab-x2', content: cell('b') }
              ]
            }
          },
          {
            weight: 1,
            node: {
              kind: 'tabs',
              id: 'tabs-y',
              defaultTabId: 'tab-y1',
              tabs: [
                { id: 'tab-y1', content: cell('c') },
                { id: 'tab-y2', content: cell('d') }
              ]
            }
          }
        ]
      }
    };
    const result = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'tab', tabId: 'tab-x2' },
      destination: { kind: 'gap', groupId: 'tabs-y', beforeTabId: 'tab-y1' }
    });
    if (result.kind !== 'changed') throw new Error(result.kind);
    const target = findLayoutGroup(result.layout.root, 'tabs-y');
    if (target?.kind !== 'tabs') throw new Error('tabs-y missing');
    expect(target.tabs.map(tab => tab.id)).toEqual([
      'tab-x2',
      'tab-y1',
      'tab-y2'
    ]);
  });

  it('treats a centre drop into the tab group that already holds the tab as no change', () => {
    const layout: IMosaicLayoutDocument = {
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
    const result = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'tab', tabId: 'tab-b' },
      destination: {
        kind: 'center',
        target: { kind: 'group', groupId: 'tabs-a' }
      }
    });
    expect(result.kind).toBe('unchanged');
  });

  it('keeps a one-tab group in place when its last sibling tab leaves', () => {
    const layout: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'split',
        id: 'split-a',
        axis: 'horizontal',
        children: [
          {
            weight: 1,
            node: {
              kind: 'tabs',
              id: 'tabs-a',
              defaultTabId: 'tab-a',
              tabs: [
                { id: 'tab-a', content: cell('a') },
                { id: 'tab-b', content: cell('b') }
              ]
            }
          },
          { weight: 1, node: cell('c') }
        ]
      }
    };
    const result = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'tab', tabId: 'tab-b' },
      destination: {
        kind: 'edge',
        target: { kind: 'cell', cellId: 'c' },
        side: 'right'
      }
    });
    if (result.kind !== 'changed') throw new Error(result.kind);
    expect(validateLayoutDocument(result.layout).ok).toBe(true);
    const kept = findLayoutGroup(result.layout.root, 'tabs-a');
    if (kept?.kind !== 'tabs')
      throw new Error('tabs-a should survive as a one-tab group');
    expect(kept.tabs.map(tab => tab.id)).toEqual(['tab-a']);
  });

  it('clamps a resize so no child weight reaches zero', () => {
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
    const result = applyLayoutIntent(layout, {
      kind: 'resize',
      splitId: 'split-a',
      adjacentRefs: [0, 1],
      fraction: 0
    });
    if (result.kind !== 'changed') throw new Error(result.kind);
    expect(validateLayoutDocument(result.layout).ok).toBe(true);
  });

  it('treats a tab gap before or after the moving tab as a no-op', () => {
    const layout: IMosaicLayoutDocument = {
      version: 1,
      root: {
        kind: 'tabs',
        id: 'tabs-a',
        defaultTabId: 'tab-a',
        tabs: [
          { id: 'tab-a', content: cell('a') },
          { id: 'tab-b', content: cell('b') },
          { id: 'tab-c', content: cell('c') }
        ]
      }
    };
    const drop = (beforeTabId?: string) =>
      applyLayoutIntent(layout, {
        kind: 'move',
        source: { kind: 'tab', tabId: 'tab-b' },
        destination: { kind: 'gap', groupId: 'tabs-a', beforeTabId }
      });
    // Before itself, and immediately after itself (= before tab-c).
    expect(drop('tab-b').kind).toBe('unchanged');
    expect(drop('tab-c').kind).toBe('unchanged');
    expect(drop('missing-tab').kind).toBe('rejected');
    // Appending the last tab to the end is also a no-op.
    const last = applyLayoutIntent(layout, {
      kind: 'move',
      source: { kind: 'tab', tabId: 'tab-c' },
      destination: { kind: 'gap', groupId: 'tabs-a' }
    });
    expect(last.kind).toBe('unchanged');
    // A gap two places away is a real move.
    expect(drop('tab-a').kind).toBe('changed');
  });

  it('reports a resize that changes nothing as unchanged', () => {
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
    expect(
      applyLayoutIntent(layout, {
        kind: 'resize',
        splitId: 'split-a',
        adjacentRefs: [0, 1],
        fraction: 0.5
      }).kind
    ).toBe('unchanged');
  });

  it('reports a duplicate group id as duplicate-id, not malformed', () => {
    const raw = {
      version: 1,
      root: {
        kind: 'split',
        id: 'shared-id',
        axis: 'horizontal',
        children: [
          { weight: 1, node: cell('a') },
          {
            weight: 1,
            node: {
              kind: 'tabs',
              id: 'shared-id',
              defaultTabId: 'tab-b',
              tabs: [{ id: 'tab-b', content: cell('b') }]
            }
          }
        ]
      }
    };
    expect(validateLayoutDocument(raw)).toMatchObject({
      ok: false,
      reason: 'duplicate-id'
    });
  });
});
