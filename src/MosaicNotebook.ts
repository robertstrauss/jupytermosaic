/**
 * Wires the mosaic layout engine into a JupyterLab `Notebook`.
 *
 * The notebook keeps its own single `NotebookWindowedLayout` and its own view
 * model; we only override three *public* model methods and drive the grid from
 * cell metadata. Nothing ever reparents a cell widget, which is what made the
 * previous tree-of-WindowedLists approach lose cells on drag.
 */

import {
  Notebook,
  NotebookPanel,
  NotebookViewModel
} from '@jupyterlab/notebook';
import { Cell, CodeCell, ICellModel, MarkdownCell } from '@jupyterlab/cells';
import { MessageLoop } from '@lumino/messaging';
import { Widget } from '@lumino/widgets';
import { WindowedList } from '@jupyterlab/ui-components';

import { NotebookActions } from '@jupyterlab/notebook';

import { IGridHost, MosaicGrid } from './MosaicGrid';
import {
  IGroupNode,
  IGroupState,
  ISolution,
  MosaicNode,
  Direction,
  buildTree,
  cellPaths,
  collapse,
  collectCells,
  groupKey,
  linearSolution,
  nearestInDirection,
  newGroupId,
  projectRootToCell,
  solve,
  subdividePath
} from './MosaicTree';
import { installMosaicDrag } from './mosaicdrag';
import { TRANSPOSE_KEY, applyTranspose } from './transpose';
import {
  IMosaicLayoutDocument,
  ILayoutViewState,
  LayoutNode,
  LayoutIntent,
  LayoutOperationResult,
  MOSAIC_LAYOUT_KEY,
  applyLayoutIntent,
  collectLayoutCellIds,
  findLayoutGroup,
  migrateLegacyLayout,
  reconcileLayout,
  validateLayoutDocument
} from './LayoutModel';

export type { Direction };

/**
 * Settings that apply to every mosaic notebook at once, mirrored here from the
 * setting registry by the plugin. Read at layout time, so a change takes effect
 * on the next rebuild.
 */
export const mosaicOptions = {
  /**
   * Fall back to a plain single column when the panel is narrower than the
   * layout's columns need, instead of overflowing into a horizontal scroll.
   */
  collapseWhenNarrow: true
};

/** Cell metadata key holding the group path. */
export const PATH_KEY = 'mosaic';
/** Cell metadata key holding the cell's share of its parent's extent. */
export const WEIGHT_KEY = 'mosaic_weight';

export namespace MosaicNotebookPanel {
  export class ContentFactory extends NotebookPanel.ContentFactory {
    createNotebook(options: Notebook.IOptions): Notebook {
      const notebook = super.createNotebook(options);
      notebook.addClass('mosaic-Notebook');
      const controller = new MosaicNotebook(notebook);
      (notebook as any)._mosaic = controller;
      return notebook;
    }
  }
}

/** Retrieve the controller attached to a notebook, if it is a mosaic one. */
export function mosaicOf(notebook: Notebook): MosaicNotebook | null {
  return ((notebook as any)._mosaic as MosaicNotebook) ?? null;
}

/** Convert the v1 tree to the existing renderer's in-memory legacy tree. */
function layoutToLegacyRoot(
  root: LayoutNode | null,
  indexById: ReadonlyMap<string, number>
): IGroupNode {
  const toNode = (node: LayoutNode, parentPath: string[]): MosaicNode => {
    if (node.kind === 'cell') {
      return {
        kind: 'cell',
        index: indexById.get(node.cellId) ?? -1,
        weight: 1
      };
    }
    if (node.kind === 'split') {
      const path = [...parentPath, node.id];
      return {
        kind: 'group',
        id: node.id,
        path,
        axis: node.axis === 'horizontal' ? 'row' : 'col',
        weight: 1,
        mode: 'flow',
        size: 0,
        children: node.children
          .filter(
            child =>
              indexById.size === 0 ||
              collectLayoutCellIds(child.node).every(id => indexById.has(id))
          )
          .map(child => ({
            ...toNode(child.node, path),
            weight: child.weight
          }))
      };
    }
    const path = [...parentPath, node.id];
    return {
      kind: 'group',
      id: node.id,
      path,
      axis: 'col',
      weight: 1,
      mode: 'tabs',
      size: 0,
      children: node.tabs.map(tab => toNode(tab.content, path))
    };
  };

  const content = root ? toNode(root, ['layout']) : null;
  return {
    kind: 'group',
    id: '',
    path: [],
    axis: 'col',
    weight: 1,
    mode: 'flow',
    size: 0,
    children: content ? [content] : []
  };
}

export class MosaicNotebook implements IGridHost {
  constructor(protected notebook: Notebook) {
    const anyNb = notebook as any;
    this.grid = new MosaicGrid(
      notebook.viewportNode,
      anyNb._innerElement as HTMLElement,
      notebook.outerNode,
      this
    );

    this._installViewModelOverrides();
    this._installScrollReroute();
    this._installFooter();
    installMosaicDrag(notebook);

    notebook.modelChanged.connect(this._onModelChanged, this);
    if (notebook.model) {
      this._onModelChanged(notebook);
    }

    notebook.disposed.connect(() => this.dispose());
  }

  readonly grid: MosaicGrid;
  private _frame: number | null = null;
  private _solution: ISolution | null = null;
  private _watched = new WeakSet<ICellModel>();
  private _disposed = false;
  private _layoutDocument: IMosaicLayoutDocument | null = null;
  /**
   * The shared `mosaic_layout` metadata exactly as last read or written, as
   * JSON. Stale-edit checks compare against this, not `_layoutDocument`, which
   * is reconciled against the live cells and so drifts after any insert/delete.
   */
  private _sharedSnapshot: string | null = null;
  private _layoutUnsupported: string | null = null;
  private _resizePreview: {
    splitId: string;
    adjacentRefs: [number, number];
    fraction: number;
  } | null = null;
  private _viewState: ILayoutViewState = {
    selectedTabByGroup: new Map()
  };

  get solution(): ISolution | null {
    return this._solution;
  }

  get layoutDocument(): IMosaicLayoutDocument | null {
    return this._layoutDocument;
  }

  get layoutUnsupported(): string | null {
    return this._layoutUnsupported;
  }

  /** Apply one pure layout intent as one shared-model transaction. */
  applyLayoutIntent(intent: LayoutIntent): LayoutOperationResult {
    if (this._layoutUnsupported) {
      return {
        kind: 'rejected',
        layout: this._layoutDocument ?? { version: 1, root: null },
        reason: this._layoutUnsupported
      };
    }
    if (!this._layoutDocument) {
      return {
        kind: 'rejected',
        layout: { version: 1, root: null },
        reason: 'Layout is not initialized.'
      };
    }
    const sharedLayout = this.notebook.model?.getMetadata(MOSAIC_LAYOUT_KEY);
    if (this.notebook.model?.collaborative) {
      // Layout writes are whole-document replacements; two writers would
      // silently overwrite each other. Keep collaborative notebooks read-only.
      return {
        kind: 'rejected',
        layout: this._layoutDocument,
        reason: 'Layout editing is disabled in collaborative notebooks.'
      };
    }
    if (sharedLayout !== undefined) {
      let current: string;
      try {
        current = JSON.stringify(sharedLayout);
      } catch {
        return {
          kind: 'rejected',
          layout: this._layoutDocument,
          reason: 'Could not verify the shared layout snapshot.'
        };
      }
      if (current !== this._sharedSnapshot) {
        return {
          kind: 'rejected',
          layout: this._layoutDocument,
          reason: 'Layout changed in another panel; stale preview cancelled.'
        };
      }
    }
    const live = this.liveCellIds();
    // Base the edit on the shared document, not the local copy, which may have
    // already dropped cells deleted in this session.
    const sharedValidation =
      sharedLayout !== undefined ? validateLayoutDocument(sharedLayout) : null;
    const base = reconcileLayout(
      sharedValidation?.ok ? sharedValidation.document : this._layoutDocument,
      live
    );
    const result = applyLayoutIntent(base, intent);
    if (result.kind !== 'changed' || !this.notebook.model) {
      return result;
    }

    this.notebook.model.sharedModel.transact(() => {
      this.notebook.model!.setMetadata(MOSAIC_LAYOUT_KEY, result.layout);
    });
    this._sharedSnapshot = JSON.stringify(result.layout);
    this._layoutDocument = result.layout;
    if (result.select) {
      this._viewState.selectedTabByGroup.set(
        result.select.groupId,
        result.select.tabId
      );
    }
    this.requestUpdate();
    return result;
  }

  maximizeCell(cellId: string): boolean {
    if (!this.cellCount()) {
      return false;
    }
    if (!this.liveCellIds().includes(cellId)) {
      return false;
    }
    this._viewState.projection = { kind: 'maximize', cellId };
    this.requestUpdate();
    return true;
  }

  /** Ids of the notebook's live cells, in notebook order. */
  private liveCellIds(): string[] {
    const model = this.notebook.model;
    if (!model) {
      return [];
    }
    return Array.from(
      { length: model.cells.length },
      (_, i) => model.cells.get(i).id
    );
  }

  restoreLayout(): void {
    if (this._viewState.projection?.kind === 'maximize') {
      delete this._viewState.projection;
      this.requestUpdate();
    }
  }

  isMaximized(): boolean {
    return this._viewState.projection?.kind === 'maximize';
  }

  resizeSplit(
    splitId: string,
    adjacentRefs: [number, number],
    fraction: number
  ): void {
    this._resizePreview = null;
    this.applyLayoutIntent({
      kind: 'resize',
      splitId,
      adjacentRefs,
      fraction
    });
  }

  splitResizeMetrics(
    splitId: string,
    adjacentRefs: [number, number]
  ): { firstShare: number; pairShare: number } | null {
    const root = this._layoutDocument?.root;
    if (!root) {
      return null;
    }
    const split = findLayoutGroup(root, splitId);
    const [a, b] = adjacentRefs;
    if (
      !split ||
      split.kind !== 'split' ||
      a < 0 ||
      b !== a + 1 ||
      b >= split.children.length
    ) {
      return null;
    }
    const total = split.children.reduce((sum, child) => sum + child.weight, 0);
    const pair = split.children[a].weight + split.children[b].weight;
    return {
      firstShare: split.children[a].weight / pair,
      pairShare: pair / total
    };
  }

  previewSplitResize(
    splitId: string,
    adjacentRefs: [number, number],
    fraction: number | null
  ): void {
    this._resizePreview =
      fraction === null ? null : { splitId, adjacentRefs, fraction };
    this.requestUpdate();
  }

  // -- IGridHost ------------------------------------------------------------

  cellNode(index: number): HTMLElement | null {
    return this.notebook.widgets[index]?.node ?? null;
  }

  cellCount(): number {
    return this.notebook.widgets.length;
  }

  cellTabLabel(index: number): string {
    const cell = this.notebook.widgets[index];
    if (cell instanceof CodeCell) {
      const prompt =
        cell.model.executionState === 'running'
          ? '*'
          : (cell.model.executionCount ?? ' ');
      return `[${prompt}]`;
    }
    return cell instanceof MarkdownCell ? 'Markdown' : 'Raw';
  }

  estimateHeight(index: number): number {
    const viewModel = (this.notebook as any).viewModel as NotebookViewModel;
    try {
      // The base heuristic sizes a cell from its source and output line counts.
      return NotebookViewModel.prototype.estimateWidgetSize.call(
        viewModel,
        index
      );
    } catch {
      return 90;
    }
  }

  requestUpdate(): void {
    if (this._frame !== null || this._disposed) {
      return;
    }
    this._frame = requestAnimationFrame(() => {
      this._frame = null;
      this.rebuild();
    });
  }

  runGroup(node: IGroupNode): void {
    const panel = this.notebook.parent as NotebookPanel | null;
    const context = panel?.sessionContext;
    for (const index of collectCells(node).sort((a, b) => a - b)) {
      const cell = this.notebook.widgets[index];
      if (cell instanceof CodeCell && context) {
        void CodeCell.execute(cell, context);
      } else if (cell instanceof MarkdownCell) {
        cell.rendered = true;
      }
    }
  }

  saveGroupState(node: IGroupNode, state: Record<string, unknown>): void {
    this.setGroupState(node.path, state as IGroupState);
  }

  setTabSelection(path: string[], index: number): void {
    const groupId = path[path.length - 1];
    if (!this._layoutDocument?.root) {
      return;
    }
    const group = findLayoutGroup(this._layoutDocument.root, groupId);
    if (group?.kind !== 'tabs') {
      return;
    }
    const tab = group.tabs[index];
    if (tab) {
      this._viewState.selectedTabByGroup.set(groupId, tab.id);
    }
  }

  // -- navigation -----------------------------------------------------------

  /**
   * Move the active cell one step in a direction, spatially.
   *
   * Navigation is geometric rather than structural, which gives every case the
   * user expects from one rule: in a column, up/down are the siblings above and
   * below, while left/right cross into the neighbouring tile of the enclosing
   * row at the nearest height; in a row those roles simply swap.
   *
   * @param extend Extend the selection instead of moving. The selection stays a
   *   contiguous run in notebook order, so stepping sideways into another tile
   *   selects everything linearly between the two cells.
   */
  navigate(direction: Direction, extend = false): boolean {
    const notebook = this.notebook;
    const target = this.neighbour(notebook.activeCellIndex, direction);
    if (target === null) {
      return false;
    }

    // Focus has to travel with the active cell. `Notebook._evtFocusIn` derives
    // activeCellIndex from whichever cell holds DOM focus, so moving the index
    // alone is undone by the next focus event -- leaving the selection repaint
    // as the only visible effect and making every step take two presses. This
    // mirrors what NotebookActions.selectBelow does around the same move.
    const wasFocused = notebook.node.contains(document.activeElement);

    notebook.mode = 'command';
    if (extend) {
      notebook.extendContiguousSelectionTo(target);
    } else {
      notebook.activeCellIndex = target;
      notebook.deselectAll();
    }
    if (wasFocused) {
      notebook.activate();
    }
    void notebook.scrollToItem(notebook.activeCellIndex);
    return true;
  }

  /** Nearest cell beyond `index` in a direction, or null at the edge. */
  neighbour(index: number, direction: Direction): number | null {
    const from = this.grid.cellRect(index);
    if (!from) {
      return null;
    }
    const candidates = [];
    for (let i = 0; i < this.cellCount(); i++) {
      if (i === index) {
        continue;
      }
      const rect = this.grid.cellRect(i);
      if (rect) {
        candidates.push({ index: i, rect });
      }
    }
    return nearestInDirection(from, candidates, direction);
  }

  // -- insertion ------------------------------------------------------------

  /**
   * Insert a new cell beside the active one, subdividing when the direction is
   * across the containing group's axis. Adding to the left of a cell in a
   * column turns that cell into a row of two; adding below a cell in a row
   * turns it into a column of two.
   */
  insertBeside(direction: Direction): void {
    const notebook = this.notebook;
    if (!notebook.model) {
      return;
    }
    const index = notebook.activeCellIndex;
    const reference = notebook.widgets[index];
    if (!reference) {
      return;
    }

    const path = this.pathOf(reference.model) ?? [];
    const wantAxis =
      direction === 'left' || direction === 'right' ? 'row' : 'col';
    const destination = subdividePath(path, wantAxis, newGroupId());
    if (destination !== path) {
      // The containing group runs the wrong way, so the reference cell moves
      // into the new subdivision alongside the cell we are about to add.
      this.setPath(reference.model, destination);
    }

    const before = direction === 'left' || direction === 'up';
    if (before) {
      NotebookActions.insertAbove(notebook);
    } else {
      NotebookActions.insertBelow(notebook);
    }

    // Claim the new cell explicitly, ahead of the inference in `rebuild`.
    const inserted = notebook.widgets[before ? index : index + 1];
    if (inserted) {
      this.setPath(inserted.model, destination);
    }
    this.persistRepair();

    // Lay the new cell out and attach it *now* rather than on the next frame.
    // Until its node is in the document, focusing it does nothing, which leaves
    // `activeCellIndex` naming a cell that DOM focus is not on -- and the
    // notebook then spends the next keypress reconciling the two instead of
    // acting on it. See `settle` below for why that costs the press.
    this.rebuild();
    MessageLoop.sendMessage(this.notebook, Widget.Msg.UpdateRequest);

    // Keep focus on the cell we just made, for the same reason navigation does:
    // the notebook reads the active cell back off whatever holds DOM focus.
    // This has to happen *after* the layout pass -- windowing detaches and
    // reattaches cells as the tracks move, which drops focus on the floor, and
    // the next press then spends itself putting focus back instead of
    // inserting again.
    const target = before ? index : index + 1;
    const settle = (): void => {
      const cell = notebook.widgets[target];
      if (this._disposed || !cell) {
        return;
      }
      notebook.activeCellIndex = target;
      notebook.mode = 'command';
      // The *cell's* node, not the notebook's. `Notebook.activate` focuses the
      // notebook node, which looks right but is not what the shortcuts are
      // bound to.
      //
      // Getting this exactly right is what fixes the double tap. While the
      // index and DOM focus disagree, the notebook's own keydown handler
      // reconciles them -- and it sits between the cell and `document`, so it
      // runs *during* the press, before Lumino's. `:focus` is live, so the
      // event's target stops matching the binding's selector halfway through
      // its own propagation: Lumino then finds no binding, and the press is
      // spent moving focus rather than inserting.
      cell.node.focus({ preventScroll: true });
      void notebook.scrollToItem(target);
    };
    // Straight away -- the cell is attached by now, so this lands -- and again
    // after the frame settles, in case anything later disturbs it. The repeat
    // stands down if the cursor has since moved on, so it can never drag it
    // back.
    settle();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (notebook.activeCellIndex === target) {
          settle();
        }
      })
    );
  }

  /**
   * Note that the next cell to appear at the end belongs at the notebook root.
   *
   * Running the last cell advances into a cell the notebook creates for us.
   * Inheriting the neighbour's path would bury it in whatever tile happens to
   * be last, whereas an insert the user asked for -- a toolbar button, or a/b
   * and s/f -- should join that tile.
   */
  expectRootInsert(): void {
    this._rootInsertPending = true;
  }

  private _rootInsertPending = false;

  /**
   * Give any cell that arrived without a path one, based on its neighbour.
   *
   * Cells inserted by the notebook itself -- insert above/below, paste, split --
   * carry no mosaic metadata, and would otherwise land at the notebook root and
   * tear their neighbour's group in half. A cell landing next to a neighbour
   * that sits in a row subdivides it into a column, which is what stacking a
   * new cell above or below a tile looks like.
   */
  /**
   * Note that the next rebuild should persist its repairs.
   *
   * Called for changes the user made to the layout, and once on load. A
   * deletion deliberately does not: see the comment in {@link rebuild}.
   */
  persistRepair(): void {
    this._repairPending = true;
  }

  private _repairPending = true;

  /**
   * Persist repaired paths, so a corrupted notebook is fixed on disk and not
   * merely on screen. Writing nothing when nothing moved keeps a clean notebook
   * clean, so loading a sound one does not dirty it.
   *
   * The writes are one non-undoable transaction: normalising the metadata is
   * housekeeping, and letting it onto the undo stack would put an undo step
   * between the user and the edit they actually want back.
   */
  private _writeBackPaths(repaired: Map<number, string[]>): boolean {
    const model = this.notebook.model;
    const cells = this.notebook.widgets;
    if (!model) {
      return false;
    }

    const pending: [ICellModel, string[]][] = [];
    for (const [index, path] of repaired) {
      const cell = cells[index];
      if (!cell) {
        continue;
      }
      const current = this.pathOf(cell.model);
      if (!current || current.join('/') !== path.join('/')) {
        pending.push([cell.model, path]);
      }
    }
    if (pending.length === 0) {
      return false;
    }

    model.sharedModel.transact(() => {
      for (const [cell, path] of pending) {
        this.setPath(cell, path);
      }
    }, false);
    return true;
  }

  private _inferMissingPaths(): boolean {
    const cells = this.notebook.widgets;
    let changed = false;

    for (let i = 0; i < cells.length; i++) {
      if (this.pathOf(cells[i].model) !== undefined) {
        continue;
      }
      if (this._rootInsertPending && i === cells.length - 1) {
        this._rootInsertPending = false;
        this.setPath(cells[i].model, []);
        changed = true;
        continue;
      }
      const reference = cells[i - 1] ?? cells[i + 1];
      if (!reference) {
        this.setPath(cells[i].model, []);
        changed = true;
        continue;
      }
      const referencePath = this.pathOf(reference.model) ?? [];
      // Stacking onto a cell that lives in a row means a new column.
      const destination = subdividePath(referencePath, 'col', newGroupId());
      if (destination !== referencePath) {
        this.setPath(reference.model, destination);
      }
      this.setPath(cells[i].model, destination);
      changed = true;
    }
    return changed;
  }

  // -- layout ---------------------------------------------------------------

  /** Rebuild the tree from metadata and re-apply the grid. Idempotent. */
  rebuild(): void {
    const model = this.notebook.model;
    if (!model || this._disposed) {
      return;
    }
    this._inferMissingPaths();

    const cells = this.notebook.widgets;
    const indexById = new Map<string, number>();
    for (let i = 0; i < cells.length; i++) {
      indexById.set(cells[i].model.id, i);
    }

    // Prefer and validate the versioned visual document.  Unsupported or
    // malformed metadata is preserved and renders linearly rather than being
    // silently overwritten.
    const rawLayout = model.getMetadata(MOSAIC_LAYOUT_KEY);
    const snapshot = rawLayout === undefined ? null : JSON.stringify(rawLayout);
    this._sharedSnapshot = snapshot;
    if (
      this._viewState.projection?.kind === 'maximize' &&
      !indexById.has(this._viewState.projection.cellId)
    ) {
      delete this._viewState.projection;
    }
    if (rawLayout !== undefined) {
      const validation = validateLayoutDocument(rawLayout);
      if (!validation.ok) {
        this._layoutUnsupported = validation.detail;
        this.grid.measure();
        const linear = linearSolution(cells.length);
        this._solution = linear;
        this.grid.update(linear);
        this.notebook.update();
        return;
      }
      this._layoutUnsupported = null;
      // Always reconcile from the shared document, never from the last
      // reconciled copy: that copy has already lost cells deleted in this
      // session, so undoing a deletion would drop the cell's saved slot.
      this._layoutDocument = reconcileLayout(
        validation.document,
        Array.from(indexById.keys())
      );
    } else {
      if (this._layoutUnsupported) {
        this._layoutUnsupported = null;
        this._layoutDocument = null;
      }
      // Legacy migration is read-only until the first accepted structural edit.
      // It follows the saved paths and group state, so the arrangement the user
      // sees is the one the first edit starts from. It is recomputed on every
      // pass, which is cheap and keeps it in step with the legacy metadata.
      this._layoutDocument = migrateLegacyLayout(
        Array.from(indexById.keys()),
        cells.map(c => this.pathOf(c.model)),
        cells.map(
          (_, i) => Number(cells[i]?.model.getMetadata(WEIGHT_KEY)) || 1
        ),
        path => this.groupState(path)
      );
    }

    // Windowing rebuilds a cell's contents whenever it comes back into view,
    // so the button and the transposed state are reapplied every pass rather
    // than installed once.
    for (const cell of cells) {
      applyTranspose(cell);
    }

    const weight = (index: number) =>
      Number(cells[index]?.model.getMetadata(WEIGHT_KEY)) || 1;
    const state = (path: string[]) => this.groupState(path);

    // Repair the layout before drawing it. Redundant groups come from ordinary
    // editing as well as from metadata that has drifted, and left alone they
    // show up as tiles wrapped around a plain run of cells.
    let root: IGroupNode;
    if (rawLayout !== undefined) {
      let renderLayout = this._layoutDocument;
      if (this._resizePreview && renderLayout) {
        const preview = applyLayoutIntent(renderLayout, {
          kind: 'resize',
          ...this._resizePreview
        });
        if (preview.kind === 'changed' || preview.kind === 'unchanged') {
          renderLayout = preview.layout;
        }
      }
      root = layoutToLegacyRoot(renderLayout?.root ?? null, indexById);
    } else {
      root = buildTree(
        cells.map(c => this.pathOf(c.model)),
        weight,
        state
      );
      collapse(root);
    }
    if (rawLayout !== undefined && this._layoutDocument?.root) {
      const seedTabs = (node: LayoutNode, parentPath: string[]): void => {
        if (node.kind === 'cell') {
          return;
        }
        const path = [...parentPath, node.id];
        if (node.kind === 'tabs') {
          const selected =
            this._viewState.selectedTabByGroup.get(node.id) ??
            node.defaultTabId;
          const index = node.tabs.findIndex(tab => tab.id === selected);
          this.grid.setInitialTab(path, index >= 0 ? index : 0);
          for (const tab of node.tabs) {
            seedTabs(tab.content, path);
          }
        } else if (node.kind === 'split') {
          for (const child of node.children) {
            seedTabs(child.node, path);
          }
        }
      };
      seedTabs(this._layoutDocument.root, ['layout']);
    }

    // The repair only reaches metadata on load or after a layout change the
    // user asked for. Persisting it after a deletion would rewrite the
    // surviving sibling's path, so undoing that deletion would bring the cell
    // back into a group its neighbour had already left, and the row would come
    // back flattened. Collapsing in memory keeps the display right meanwhile.
    const persist = this._repairPending;
    this._repairPending = false;
    if (
      rawLayout === undefined &&
      persist &&
      this._writeBackPaths(cellPaths(root))
    ) {
      // Paths moved, so group state now hangs off different keys: rebuild from
      // the repaired metadata rather than patching the tree's own paths.
      root = buildTree(
        cells.map(c => this.pathOf(c.model)),
        weight,
        state
      );
    }

    // Maximize is a view projection, so it is applied only after the repair
    // has been written back from the unprojected tree.
    if (this._viewState.projection?.kind === 'maximize') {
      const index = indexById.get(this._viewState.projection.cellId);
      if (index !== undefined) {
        root = projectRootToCell(root, index);
      }
    }

    // A panel too narrow for the layout's own minimum widths would otherwise
    // spill off the right and be reached only by scrolling sideways. Falling
    // back to one column is purely a rendering choice: no metadata is touched,
    // so the mosaic comes back intact as soon as there is room for it.
    // Measure first: the solve places its row cuts from these heights, so a
    // pass that measured afterwards would lay the notebook out from whatever
    // the cells were before this one changed them.
    this.grid.measure();
    if (rawLayout !== undefined) {
      this.grid.sizeAutomaticTabs(root);
    }
    const solution = solve(
      root,
      index => this.grid.cellHeight(index),
      rawLayout !== undefined
    );
    this._solution =
      mosaicOptions.collapseWhenNarrow && this.grid.overflowsWidth(solution)
        ? linearSolution(cells.length)
        : solution;
    this.grid.update(this._solution);
    this.notebook.update();
  }

  pathOf(model: ICellModel): string[] | undefined {
    const raw = model.getMetadata(PATH_KEY);
    return Array.isArray(raw) ? (raw as string[]) : undefined;
  }

  setPath(model: ICellModel, path: string[]): void {
    model.setMetadata(PATH_KEY, path);
  }

  groupState(path: string[]): IGroupState {
    return (
      (this.notebook.model?.getMetadata(groupKey(path)) as IGroupState) ?? {}
    );
  }

  setGroupState(path: string[], state: IGroupState): void {
    const model = this.notebook.model;
    if (!model) {
      return;
    }
    model.setMetadata(groupKey(path), { ...this.groupState(path), ...state });
    this.requestUpdate();
  }

  // -- JupyterLab integration ----------------------------------------------

  /**
   * Override the three public view-model methods that drive windowing.
   *
   * Patching the instance (rather than swapping `_viewModel`, as the previous
   * implementation did) keeps the base class's `stateChanged` wiring intact.
   */
  private _installViewModelOverrides(): void {
    const viewModel = (this.notebook as any).viewModel as NotebookViewModel;
    const grid = this.grid;
    let lastWindow: WindowedList.WindowIndex | null = null;
    let lastVersion = -1;

    // The grid spans the whole document, so the viewport is never translated.
    viewModel.getSpan = () => [0, grid.totalHeight];

    viewModel.getEstimatedTotalSize = () =>
      grid.totalHeight || this.cellCount() * 90;

    viewModel.getRangeToRender = (): WindowedList.WindowIndex | null => {
      const count = this.cellCount();
      if (count === 0) {
        return [-1, -1, -1, -1];
      }

      const overscan = Math.max(1, viewModel.overscanCount) * 200;
      const top = viewModel.scrollOffset - overscan;
      const bottom = viewModel.scrollOffset + viewModel.height + overscan;
      const hull = grid.hullForBand(top, bottom);

      const next: WindowedList.WindowIndex = hull
        ? [hull[0], hull[1], hull[0], hull[1]]
        : [0, count - 1, 0, count - 1];

      const moved =
        !lastWindow || lastWindow[0] !== next[0] || lastWindow[1] !== next[1];
      if (!moved && lastVersion === grid.version) {
        return null;
      }
      lastWindow = next;
      lastVersion = grid.version;

      if (moved) {
        // Cells are about to be built or emptied, and nothing else will notice
        // what they end up being worth. A cell stretches to its grid track, so
        // its own box does not change as its content appears, and its children
        // did not exist when the last pass subscribed to them -- so the resize
        // observer stays silent. The row then keeps the height *estimated* for
        // a cell no one has measured: too tall, with every cell in the band
        // stretched to it, until some unrelated edit forces a pass. Ask for one
        // here instead, so a scroll re-measures what it just rendered.
        this.requestUpdate();
      }
      return next;
    };
  }

  /**
   * Route every scroll-into-view through the grid, so that scrolling a cell
   * into view also scrolls the managed groups it lives inside. `scrollToItem`
   * is the single funnel for all of the notebook's scroll-to-cell paths.
   */
  private _installScrollReroute(): void {
    const notebook = this.notebook as any;
    // The most recently run cell, so the scroll that follows a run-and-advance
    // knows what it is advancing from. Run-and-advance schedules the cell, then
    // moves the active cell on and scrolls to it.
    NotebookActions.executionScheduled.connect(
      this._onExecutionScheduled,
      this
    );
    notebook.scrollToItem = async (index: number): Promise<void> => {
      // Wait for the layout to catch up first. Running a cell grows its output
      // and so its row, and scrolling against the pre-execution geometry aimed
      // at where the next cell used to be -- carrying the executed cell off the
      // top of the viewport.
      this.requestUpdate();
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (this._disposed) {
        return;
      }

      const outer = this.notebook.outerNode;
      let target = this.grid.revealCell(
        index,
        outer.scrollTop,
        outer.clientHeight
      );
      if (target === null) {
        return;
      }

      // Moving on from a cell that was just run: show its output from the top
      // rather than scroll the output off the page to reach the next cell.
      // Kept until the next run, not consumed here: changing the active cell
      // and the run itself each ask for a scroll, and both must agree.
      const ran = this._lastRun;
      const previous = this.notebook.widgets[index - 1];
      if (ran && previous === ran && target > outer.scrollTop) {
        const output = ran.node.querySelector('.jp-Cell-outputWrapper');
        if (output && ran.node.isConnected) {
          const outputTop =
            outer.scrollTop +
            output.getBoundingClientRect().top -
            outer.getBoundingClientRect().top;
          // Unless the reader has already scrolled past it.
          if (outputTop >= outer.scrollTop) {
            target = Math.min(target, outputTop);
          }
        }
      }

      const furthest = Math.max(0, outer.scrollHeight - outer.clientHeight);
      outer.scrollTo({
        top: Math.min(Math.max(0, target), furthest),
        behavior: 'smooth'
      });
    };
  }

  /**
   * Make the footer's "click to add a cell" append a cell at the notebook root.
   *
   * Its stock behaviour is an insert below the last cell, and the new cell then
   * inherits that cell's path -- so in a mosaic it joins whichever tile happens
   * to be last, and there is no way to start a fresh row at the bottom.
   */
  private _installFooter(): void {
    const footer = (this.notebook.layout as any)?.footer;
    if (!footer) {
      return;
    }
    footer.onClick = () => {
      const notebook = this.notebook;
      if (!notebook.model) {
        return;
      }
      if (notebook.widgets.length > 0) {
        notebook.activeCellIndex = notebook.widgets.length - 1;
      }
      NotebookActions.insertBelow(notebook);
      const inserted = notebook.widgets[notebook.widgets.length - 1];
      if (inserted) {
        this.setPath(inserted.model, []);
      }
      this.requestUpdate();
      void NotebookActions.focusActiveCell(notebook);
    };
  }

  private _onModelChanged(notebook: Notebook): void {
    const model = notebook.model;
    if (!model) {
      return;
    }
    this._repairPending = true; // repair whatever we just loaded
    model.cells.changed.connect(this._onCellsChanged, this);
    model.metadataChanged.connect(this._onMetadataChanged, this);
    for (let i = 0; i < model.cells.length; i++) {
      this._watch(model.cells.get(i));
    }
    this.requestUpdate();
  }

  private _onCellsChanged(): void {
    const model = this.notebook.model;
    if (model) {
      for (let i = 0; i < model.cells.length; i++) {
        this._watch(model.cells.get(i));
      }
    }
    this.requestUpdate();
  }

  private _onMetadataChanged(_: unknown, args: { key: string }): void {
    if (args.key.startsWith('mosaic')) {
      this.requestUpdate();
    }
  }

  private _watch(cell: ICellModel): void {
    if (this._watched.has(cell)) {
      return;
    }
    this._watched.add(cell);
    cell.metadataChanged.connect(this._onCellMetadataChanged, this);
    cell.stateChanged.connect(this._onCellStateChanged, this);
  }

  private _onCellStateChanged(_: unknown, args: { name: string }): void {
    if (args.name === 'executionCount' || args.name === 'executionState') {
      this.requestUpdate();
    }
  }

  private _onCellMetadataChanged(_: unknown, args: { key: string }): void {
    if (
      args.key === PATH_KEY ||
      args.key === WEIGHT_KEY ||
      args.key === TRANSPOSE_KEY
    ) {
      this.requestUpdate();
    }
  }

  private _lastRun: Cell | null = null;

  private _onExecutionScheduled(
    _: unknown,
    args: { notebook: Notebook; cell: Cell }
  ): void {
    if (args.notebook === this.notebook) {
      this._lastRun = args.cell;
    }
  }

  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    NotebookActions.executionScheduled.disconnect(
      this._onExecutionScheduled,
      this
    );
    if (this._frame !== null) {
      cancelAnimationFrame(this._frame);
    }
    this.grid.dispose();
  }
}

/** Every cell widget beneath a group, for drag and execution. */
export function cellsOf(notebook: Notebook, node: IGroupNode): Cell[] {
  return collectCells(node)
    .map(index => notebook.widgets[index])
    .filter((c): c is Cell => !!c);
}
