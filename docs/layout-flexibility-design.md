# Design: tabs and docking for Jupyter Mosaic

**Status: implemented in part in the current release.** The versioned
`mosaic_layout` model, migration seam, reconciliation, local tab state,
maximize/restore, and shared-metadata structural writes are integrated. The
initial implementation retains the existing Jupyter windowed renderer and does
not yet claim a released collaborative concurrency protocol. Cell stacks
remain deferred.

## Executive proposal

Make **tabbed cell groups and in-notebook docking** the central layout model,
not optional presentation modes added after split resizing. A cell is a
dockable tile: users can move it into a tab group, reorder tabs, or drop it on
an edge to create a horizontal or vertical split. Tab groups and split groups
can also be moved as units. Dropping a cell on a tab group's center adds a tab;
dropping a group or split subtree there adds it as one tab while preserving its
internal layout. Dropping on an edge creates a new split around the target.

For example, start with notebook order **Setup, Plot A, Analysis, Plot B**.
Drop Plot B on Plot A to compare them as tabs. Drag B to the right edge of
that group to see both. Run All still runs Analysis between A and B. Show
the notebook position in the tab tooltip and offer **Reveal in Notebook Order**
to inspect the linear view without rewriting the layout.

| Action                                      | What changes       | Who sees it                             |
| ------------------------------------------- | ------------------ | --------------------------------------- |
| Dock, reorder tabs, resize                  | Saved visual tree  | Mosaic readers of the notebook          |
| Switch tabs, maximize, inspect linear order | Current panel only | This viewer                             |
| Insert, delete, reorder notebook cells      | Notebook cell list | All readers, including standard Jupyter |

Defer [cell stacks](#optional-cell-stacks-as-dockable-units) to a later format
version. Version 1 must not emit nodes its renderer cannot display.

“Dockable” here means **dock and redock within the notebook canvas**. Detached
floating windows and cross-notebook docking are out of scope. The visual
arrangement must be independent of notebook cell order: notebook order remains
the execution order and the view seen by users without Mosaic.

This independence is the key design decision. Mosaic's existing cell-path tree
is derived from cell metadata and linear cell order, which works well for
tiling but cannot reliably represent arbitrary tab order and docking while
leaving execution order unchanged. Introduce a versioned visual layout tree in
notebook metadata, migrate existing path layouts into it, and keep notebook
cell models as the content source.

## What exists today

- Mosaic rebuilds an alternating row/column tree from each cell's `mosaic` path
  and notebook-level group metadata. [MosaicTree.ts](../src/MosaicTree.ts#L1)
  [MosaicNotebook.ts](../src/MosaicNotebook.ts#L425)
- Groups already have `flow`, `scroll`, and `tabs` modes. In tabs mode, the
  grid shows one child at a time; however, tab ordering is derived from notebook
  order and active-tab state is held in a grid-local map.
  [MosaicTree.ts](../src/MosaicTree.ts#L18)
  [MosaicGrid.ts](../src/MosaicGrid.ts#L751)
- Drag-and-drop currently updates cell paths and calls `Notebook.moveCell`.
  This couples visual movement to notebook order. [mosaicdrag.ts](../src/mosaicdrag.ts#L1)
- The notebook cells remain direct children of Jupyter's windowed viewport;
  Mosaic applies grid placement and renders chrome in an overlay. Preserve this
  integration invariant. [MosaicGrid.ts](../src/MosaicGrid.ts#L1)

The current tab mode is a useful starting point for rendering, but docking needs
a different source of truth for visual containment and ordering.

## Goals and non-goals

### Goals

1. Put individual cells into tab groups and reorder tabs without changing
   notebook execution order.
2. Dock a cell or tab group at a target group's center or edge; redock it later
   to any valid target in the same notebook.
3. Resize split groups with pointer and keyboard controls and persist preferred
   proportions.
4. Maximize one cell to the full Mosaic canvas for inspection, then restore its
   exact normal layout without changing the saved tree.
5. Persist the visual layout in the `.ipynb` file, while keeping the notebook
   usable in standard Jupyter without Mosaic.
6. Keep notebook cell models/widgets as the content source. Do not reparent
   cell widgets or change execution semantics.
7. Make layout mutations pure, validated operations that can be tested without
   JupyterLab or the DOM.
8. Leave room for an optional multi-cell visual unit, without making it a
   prerequisite for the first docking release.

### Non-goals

- Floating/popout windows, cross-notebook docking, or freeform positioning.
- Changing notebook cell order to match tab or spatial order.
- Closing a tab as a layout action. Deleting a cell remains a notebook action.
- Replacing Jupyter's cell model, execution engine, or notebook file format.

## User experience

### Tabs and dock targets

Borrow the [VS Code editor group's drop preview](./vscode-layout-reference.md#editor-groups-tabs-splits-and-drops),
not its document lifecycle. A move never copies, closes or deletes a cell.
Keep a lone cell compact: show its drag handle and menu without a permanent
tab strip. Show the strip for two or more tabs. Drag a tab to move its entire
content; use a separately labelled group handle to move the whole group.

| Drop target                 | Preview and result                                                      |
| --------------------------- | ----------------------------------------------------------------------- |
| Gap in a tab strip          | Insertion caret; move before the indicated tab or append at the end     |
| Center of a different group | Highlight the group; append one tab and select it locally               |
| Center of a standalone cell | Create a group with the original cell first and the incoming tab second |
| Left / right edge           | Split the target side by side, incoming item on the indicated side      |
| Top / bottom edge           | Split the target vertically, incoming item above / below                |
| Own group's center          | No change; use the strip to reorder                                     |

The strip wins over the body. Within the body, target the innermost visible
tile (a bare cell or its immediate tab group); use the group handle/menu to
target an enclosing layout explicitly. At corners choose the nearest edge as
a fraction of the corresponding dimension, left/right on ties. Highlight
the **entire target**, not just the active cell, when splitting a group.

```text
Move C onto [A B]              Move C to the right of [A B]
┌─────────────────────┐        ┌──────────┬──────────┐
│ [A] [B] [C]         │        │ [A] [B]  │ C       │
│                     │        │          │         │
│   C visible         │        │ A visible│ C shown │
└─────────────────────┘        └──────────┴──────────┘

The same four edge zones support top/bottom splits.
```

The drag overlay should show the exact result before commit: center highlight
means “add/reorder tabs”; an edge highlight means “create a split”; invalid
targets show a rejected state and leave the layout unchanged. Tab groups and
split subtrees have dedicated drag handles so selecting a cell does not
accidentally move its container.

Tab bars expose cell titles, active state, keyboard navigation, and a
“move-to-group” or docking affordance. Titles should be derived from cell type
and a short plain-text source preview, with a positional fallback such as
“Cell 8”. Label a composite tab by its first cell and remaining count.
Keep the selected tab in view; an overflow menu lists all tabs in visual order.

### Focus and notebook commands

- Give each strip one Tab stop. With focus on a tab, Left/Right and Home/End
  move focus within the strip; Enter/Space selects. Expose `tablist`, `tab`,
  `aria-selected` and an accessible association to the displayed content.
  Keep focus on the strip until Tab enters the visible cell. Hidden content
  must not receive focus. Never intercept editor keystrokes.
- Offer **Move Tab**, **Move Group** and **Split Left/Right/Up/Down** from
  menus and the command palette. List targets by title and notebook position;
  allow choosing an insertion gap. Use the same preview, rejection reasons
  and Escape cancellation as pointer moves. Announce the result.
- On selection, set Jupyter's active cell to the last focused visible member
  of the tab, or its first visible cell in visual order. In command mode,
  `h/j/k/l` navigate visible neighbors, not hidden siblings. Keep notebook
  range selection in notebook order; indicate how many selected cells are
  hidden before acting on a range.
- Explicit navigation (including search and Shift+Enter advancing to another
  cell) exits maximize if necessary, reveals the destination's ancestor tabs
  locally, then scrolls and focuses after layout. Background output and
  execution notifications must not switch tabs. Respect folded headings:
  offer to expand a folded destination rather than silently moving it.
- **Reveal in Notebook Order** uses the existing single-column projection,
  centered on the chosen cell. Restore returns to the docked view. Disable
  layout gestures in linear and narrow-collapse views; never infer a new
  layout from their geometry.

### Optional: cell stacks as dockable units

A **cell stack** groups a few cells that should be visible together and moved
as one tile—for example, a markdown explanation followed by its code cell and
plot output. Render the member cells vertically inside the stack's one layout
rectangle, in the stack's declared visual order. When first created, initialize
that order from notebook order. It is not a tab group: all stack members are
visible together. It is not a split: members do not receive independent
resizable regions.

```text
Three distinct structures

Tab group: alternatives             Cell stack: together
┌──────────────────────┐            ┌──────────────────────┐
│ [Explanation] [Code] │            │ Explanation          │
├──────────────────────┤            │ Code                 │
│ active tab content   │            │ Plot output          │
└──────────────────────┘            └──────────────────────┘
 one visible at a time               one dockable tile
```

If stacks ship, initially offer “Group selected cells” only for a contiguous
notebook-order range. That gives the stack a natural render and execution sequence,
while keeping the first interaction predictable. After creation, the stack's
member order is visual state: a later notebook reorder must not silently
reorder the stack. Execution always follows the notebook's linear cell order,
not the stack order. Later support for non-contiguous selection only if there
is a clear use case and a deliberate rule for ordering, execution, and cell
insertion. Users can ungroup a stack or drag an individual member out; these
actions change visual membership only.

The analogy to VS Code is useful but not exact: a VS Code editor group contains
multiple editor tabs and moves as a group, but normally displays one active
editor at a time. A Mosaic cell stack would display several cells
simultaneously, so it is a separate feature rather than a direct copy.
[VS Code editor-group patterns](./vscode-layout-reference.md#editor-groups-tabs-splits-and-drops)

**Complexity assessment:** this is feasible as a later increment, but it
touches more than the layout tree. The solver currently places each cell and
the Jupyter windowed notebook expects its direct children to remain ordered;
the renderer would need to treat a cell stack as a shared outer placement while
measuring and vertically arranging its member cell widgets. Selection,
windowing, focus, hidden tabs, delete/insert reconciliation, and group-level
drag handles must continue to refer to the individual notebook models. Keep
cell stacks skippable: if this work makes the initial docking migration too
risky, ship tabs, split docking, and maximize first without weakening the
layout model's ability to add stacks later.

Maximizing a single cell within a stack shows only that cell; a separate
“Maximize Stack” action can show all members together. Restoring either returns
the prior view without changing stack membership or the persisted docked tree.

### Splits and resizing

An edge drop creates a split with an initial 50/50 preferred ratio. A visible
splitter adjusts the ratio; arrow keys provide an accessible alternative.
Minima constrain the rendered result, but panel width is never written into
saved layout state. When the panel is too narrow, keep the saved arrangement
and apply Mosaic's collapse/overflow policy.

```text
Layout tree                       Rendered notebook

             Split(H, 0.4/0.6)    ┌──────────┬──────────────┐
             /           \       │ Tabset A │ Tabset B     │
         Tabset A      Tabset B   │          │              │
          [c1,c2]       [c3]      └──────────┴──────────────┘
                                        ↑
                                  resizable splitter
```

“H” means the children are side-by-side; “V” means stacked top-to-bottom. The
same tree shape can nest either direction. A resize changes only the two
adjacent shares: for combined weight `s` and requested fraction `r`, assign
`s*r` and `s*(1-r)` after clamping to feasible minima. For example, resizing
`[2, 3, 5]` at the first divider to 60% gives `[3, 2, 5]`. Preserve the
existing content-driven height of ordinary notebook rows; for a vertical
resize, divide the pair's measured combined height, scrolling overflow
inside the allocated regions. Recompute that budget on content changes.
If minima cannot fit, disable that resize rather than saving zero weights.
Preview during drag and commit once on release. Focused separators announce
orientation and position; arrows move by 5 percentage points, Escape cancels
an in-progress drag.

### Maximize and restore a cell

Provide a **Maximize Cell** action on the cell toolbar/context menu and a
notebook command; while maximized, show a persistent **Restore Layout** control
in the cell's overlay. VS Code's maximize-editor-group behavior hides the other
groups and fills the editor area rather than merely shrinking neighboring
groups. Adapt that focus behavior to Mosaic by showing the chosen cell alone in
the notebook's Mosaic canvas, then restoring the prior arrangement with one
action. The scope is the notebook panel, not the entire JupyterLab workbench.
See the [VS Code layout reference](./vscode-layout-reference.md#maximize-and-restore).

```text
Normal docked layout                    Maximized cell
┌───────────────────┬──────────────┐   ┌──────────────────────────────┐
│ [Plot] [Table]    │ [Notes]      │   │ [Restore layout]             │
│                   │              │   │                              │
│   active plot     │              │   │          active plot         │
│                   │              │   │                              │
└───────────────────┴──────────────┘   └──────────────────────────────┘
       splitter / tabs                      same cell widget
```

Maximizing a cell is a **view-state override**, not a tree mutation:

- If the target cell is in an inactive tab, activate the containing tab path
  in the temporary render projection, then show that cell alone. Do not change
  the local selections or saved defaults.
- Give the cell the full available Mosaic content rectangle; hide other cell
  widgets visually without removing them from the notebook model.
- Preserve the tree, split ratios, tab membership/order, active selections,
  notebook cell order, and execution behavior.
- Restore the current tree when the user chooses Restore Layout or toggles the
  command again. The original weights remain the source of restored sizing;
  no pixel-size snapshot is written. Changes to the browser/panel size while
  maximized do not change saved geometry.
- If the maximized cell is deleted, clear the override and return to normal
  layout. While maximized, disable docking/resizing gestures that would target
  hidden cells; keep the explicit restore action available.

The override is panel-local, transient UI state: it is not written to
`mosaic_layout` and is not broadcast as a collaborative layout edit. It
survives ordinary layout rebuilds and viewport resizing in the open notebook
panel, but a panel reload returns to the persisted docked layout. This avoids
confusing “how I am viewing the notebook now” with the shared layout every
collaborator sees.

VS Code's primary/secondary sidebars, Activity Bar, Panel, and Status Bar are
workbench-level regions. Mosaic should borrow the editor area's tab, split,
drop-target, and maximize/restore interactions, but should not imitate or
reconfigure those global regions. See the [VS Code layout reference](./vscode-layout-reference.md)
for the source-backed pattern comparison.

## Persisted layout model

Add a versioned notebook metadata key, `mosaic_layout`, holding the visual tree.
The tree contains stable cell-model IDs, not cell array indices, so inserting or
reordering notebook cells does not silently change which cell a tab refers to.

```ts
type LayoutNode =
  | {
      kind: 'split';
      id: string;
      axis: 'horizontal' | 'vertical';
      children: Array<{ weight: number; node: LayoutNode }>;
    }
  | {
      kind: 'tabs';
      id: string;
      tabs: Array<{ id: string; content: LayoutNode }>;
      defaultTabId: string;
    }
  | {
      kind: 'cell';
      cellId: string;
    };

interface MosaicLayoutDocument {
  version: 1;
  root: LayoutNode | null;
}
```

Use `null` only for an empty notebook. A bare cell needs no synthetic tab ID.
Retain a one-tab group as a stable move target, rendering it compactly.
A tab may hold another group or split, so a group move preserves its internal
layout. The document stores no source, outputs, pixel bounds or DOM state.
`defaultTabId` is the opening selection, not a live cursor. Initialize it
to the first tab on creation; preserve it across reorders and additions.

```mermaid
flowchart TD
  L["mosaic_layout · version 1"] --> S["Vertical split"]
  S --> C["Setup"]
  S --> T["Tabs · default A"]
  T -->|A| P["Plot A"]
  T -->|B| H["Horizontal split"]
  H --> X["Analysis"]
  H --> Y["Plot B"]
```

The layout document has these invariants:

- Every current cell ID appears exactly once in the tree.
- A tab group has at least one tab; its default ID is one of its tab IDs.
- A split has at least two children; each child has a finite positive weight.
- Split, tab-group, and individual tab IDs are unique within the document.
  Distinguish cell references from layout IDs by kind, not string comparison.
- No cycles or unreachable nodes are possible in the serialized tree.
- Keep nested same-axis splits: their handles, identities and resize scopes
  are observable.

Transient state is separate from this document:

```ts
interface MosaicViewState {
  selectedTabByGroup: Map<string, string>;
  projection?: { kind: 'maximize' | 'linear'; cellId: string };
}
```

`MosaicViewState` belongs to the open notebook panel/controller, not notebook
metadata. Resolve selection from the local map, then the saved default.
Maximize temporarily overrides both without changing either. On restore,
return focus to the previously focused cell if still visible, otherwise to
the first visible cell. Discard stale group entries. When a selected or
default tab leaves, prefer its next surviving sibling, then the previous
one. Apply this rule separately to local selection and the saved default.
Opening a second panel or reloading starts from saved defaults.

### Reconciliation and recovery

Keep the loaded snapshot separate from the reconciled working tree.
Reconcile after a complete notebook transaction, not halfway through a
delete/insert pair. The result must be deterministic and idempotent.

1. Check version and shape before interpreting nodes. If the version is
   unknown, the structure is malformed, group/tab IDs collide or weights are
   invalid, preserve the raw metadata, show the linear notebook and explain
   why docking is disabled. Never overwrite it on open, save or cell edits.
   Offer an explicit, confirmed **Reset Layout** to discard layout metadata
   and start a new vertical layout, not to delete cells.
2. For a supported tree, walk children and tabs in stored order. Keep the
   first occurrence of each live cell ID, report duplicates, remove missing
   references and prune empty containers. Promote a split's only child into
   its parent's slot without changing that slot's weight. Repair invalid
   defaults to the first tab if no prior position is known.
3. Insert each missing run of notebook cells as vertical siblings immediately
   after its nearest represented notebook predecessor, or before the first
   successor for a leading run. Wrap the anchor leaf and run in a vertical
   split, retaining the enclosing tab and parent share. With no anchor use
   a vertical root, bare cell or `null` according to count. Never infer a
   move for an already represented ID. Derive repair IDs deterministically
   from the anchor, inserted IDs and node kind, resolving collisions in
   traversal order.
4. Do not persist incidental repairs. Undoing a deletion before another
   layout edit restores the old slot from the snapshot. After a layout
   commit has pruned that slot, treat a returning ID as an insertion.

If notebook cell IDs are absent, ambiguous or not retained across save/reopen,
do not invent index-based identities. Keep the existing notebook usable and
explain that docking requires stable, unique, persisted IDs.

## Migration and compatibility

On load, prefer a valid `mosaic_layout` document. If it is absent, translate
the existing per-cell paths and group state into a layout tree in memory:

- use the existing tree builder and in-memory collapse rules; `row` means
  horizontal and `col` vertical. Promote singleton splits;
- cell and group weights become split weights where they have defined meaning;
- a group with `mode: 'tabs'` becomes a tab group, with each old child subtree
  becoming one tab's content;
- cells in a legacy tile remain individual cells by default; do not infer
  cell stacks just because cells share a legacy path;
- notebook cell order supplies the initial child and tab order;
- use a valid legacy active index as the opening default, otherwise the first
  tab. If the tree needs `scroll` mode or explicit managed extents that v1
  cannot represent, keep the legacy renderer and explain why conversion is
  unavailable. Never silently turn a scroll group into a split.

Do not dirty a notebook merely because it was opened and migrated in memory.
Choose the layout reader **before** [path inference and repair write-back](../src/MosaicNotebook.ts#L425).
Use read-only inference for migration. Write `mosaic_layout` on the first
accepted structural edit, not on selection, cancellation or resize of the
browser. Once it exists, it is
the visual source of truth; old `mosaic` paths are not incrementally patched in
parallel.

Standard Jupyter ignores the new metadata and continues to show and execute the
linear notebook. Older Mosaic versions do not understand `mosaic_layout`; they
will fall back to their legacy path metadata if it remains, which may represent
the last pre-migration arrangement rather than the newest docked layout. This
limitation should be documented; do not claim full layout round-tripping with
older Mosaic versions.

### Inserting versus moving

Preserve [directional insertion](../src/MosaicNotebook.ts#L231): `a/s`
insert before the active notebook cell, `b/f` after. Place the new cell
above/left/below/right respectively by splitting the active tile, then focus
it. Use the ID returned by the notebook edit, not the old visual index.
Apply this placement instead of generic insertion reconciliation, in the
same undo step as creation. Paste, duplicate and external insertions use
the missing-run rule. A notebook reorder alone changes no visual slots.
Keep notebook reorder commands separate and clearly labelled; visual moves
must never call `Notebook.moveCell` or patch legacy paths.

## Dock and tab operations

Use one pure layout module for pointer, menu and keyboard actions. Following
the [layout reference](./layout-flexibility-reference.md#layout-model-and-mutation-patterns),
keep target discovery separate from validation. Preview and commit call the
same interface with the same proposed IDs; neither mutates its inputs.

```text
apply(layout, intent, freshIds) -> changed(layout, reveal) | unchanged | rejected(reason)

intent      = move(source, destination) | resize(splitId, adjacentRefs, fraction)
source      = cell(cellId) | tab(tabId) | group(groupId)
destination = gap(groupId, beforeTabId | end) | center(target) | edge(target, side)
target      = cell(cellId) | group(groupId)
```

1. Resolve IDs against the current tree. Reject missing anchors, nonadjacent
   resize pairs, self/descendant targets and moving the only tab to its own
   group's edge. A gap before the moving tab or immediately after it is a
   no-op. An unchanged operation writes nothing and creates no undo entry.
2. Detach once in a working copy. A tab carries its content and keeps its
   ID between strips. A group carries its entire subtree, never just its
   selected child. Remove any vacated tab wrapper. Resolve the destination
   by ID again before pruning; reject if the target cannot survive removal.
3. Insert before the anchor or append. For a center drop on a split, wrap
   the split and incoming content as two tabs; never flatten either. An
   edge drop uses the content without its old tab wrapper and replaces the
   target slot with a 1:1 split, keeping the slot's parent weight. Splitting
   one tab out of its own multi-tab group leaves the others together.
4. Prune, repair defaults and validate exact cell coverage. Return the
   moved content to reveal locally; preserve its internal selections.
   Reject the entire intent on failure. If the tree changes during a drag,
   invalidate the preview and require a fresh target before committing.

For example, moving B before D in `[A B C D]` produces `[A C B D]`, not
`[A C D B]`. Moving the group `[A B]` onto `[C D]` produces
`[C D [A B]]`, not `[C D A B]`. Selecting the third tab exposes the inner
strip; dragging its group back to an edge restores a side-by-side layout.

```mermaid
flowchart LR
  G["Pointer / keyboard gesture"] --> HIT["Drop-target resolver<br/>center, edge, tab index"]
  HIT --> OP["Pure layout operation<br/>validate + transform tree"]
  OP -->|accepted document| TX["Notebook shared-metadata adapter<br/>one transaction"]
  OP -->|rejected + reason| UI["Reject preview / no change"]
  TX --> MODEL["Versioned layout tree"]
  MODEL --> SOLVE["Pure layout solver"]
  SOLVE --> GRID["MosaicGrid renderer"]
  GRID --> CELLS["Existing Jupyter cell widgets"]
  ORDER["Notebook cell list<br/>execution order"] -. unchanged by docking .-> CELLS
```

### Persistence and collaboration

Persist one accepted edit as one shared-model transaction and one undo step.
Undo/redo restores structure, not panel focus or a history of tab clicks.
Reconcile against live cell IDs after undo. Verify metadata undo support
before enabling edits; a transaction alone does not prove undo coverage.

**Release gate:** a JSON snapshot is sufficient for a single writer. Two
panels sharing one model must recheck the base snapshot and cell IDs at
commit. A stale preview is cancelled with an explanation. This check cannot
prevent two disconnected peers from replacing the same metadata key. The
format version is not a concurrency token.

For real-time collaboration, require a tested shared operation or coordinated
write mechanism before enabling structural writes. Prove with two clients
that independent edits survive reconnection and conflicting moves converge
or notify the losing writer. Until then, where exclusive writing cannot be
established, render the shared layout read-only with an explanation. Keep
local navigation, maximize and ordinary notebook editing available. Route
insertions through ordinary notebook actions and reconcile in memory when
layout writes are unavailable. Never let another viewer's selection steal
focus or dismiss a local projection.

## Rendering and module responsibilities

Keep the current widget ownership invariant: all notebook cell widgets stay
direct children of the notebook viewport. The solver produces rectangles and
active/hidden states; `MosaicGrid` applies placements, tab bars, splitters,
drop overlays, and keyboard focus. Hidden tabs remain notebook cells and remain
in execution order; tab activation changes visibility, not model membership.

The [windowing override](../src/MosaicNotebook.ts#L533) requests one contiguous
index range. If cells 0 and 999 are neighbors on screen, the range can cover
all 1,000 cells. Resolve IDs to current notebook indices at render time,
exclude inactive branches from measurements and hit testing, and measure
the actual mounted range, scroll latency and memory before enabling docking
by default. Hiding DOM nodes is not virtualization. Exercise the
[scroll reroute](../src/MosaicNotebook.ts#L575) after revealing a hidden tab,
including when its output height changes while offscreen.

| Module                               | Responsibility                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `MosaicTree` or successor pure model | Validate/normalize the versioned tree and solve split geometry and tab visibility                                              |
| Layout operations                    | Apply moves and resizes, prune and validate; return structured results                                                         |
| `MosaicNotebook`                     | Load/migrate the document, reconcile cell IDs after notebook edits, persist accepted operations, and schedule rebuilds         |
| `MosaicGrid`                         | Render the solution, tab bars, splitters, focus behavior, drop previews and transient projections without owning layout policy |
| `mosaicdrag`                         | Resolve pointer geometry and ask the operation seam to validate/apply a semantic drop                                          |

This is a larger change than adding more modes to the existing path tree, but it
keeps visual topology in one authoritative model and leaves Jupyter's notebook
cell list authoritative for execution.

## Implementation status and known gaps

Fixed in this branch, and covered by the pure model tests in
`src/__tests__/layout-model.spec.ts`: self-drops and adjacent tab-gap drops are
no-ops that write nothing; a resize that changes nothing is `unchanged`; and a
duplicate group id is reported as `duplicate-id`. Also fixed, but not covered by
an automated test because it lives in the Jupyter integration: the stale-edit
check compares the shared metadata with the snapshot last read or written, so
ordinary inserts and deletes no longer block later layout edits.

Still open against the requirements above:

- **Commands and menus.** Reveal in Notebook Order, Move Tab, Move Group, and
  the Split commands are not registered. Only Maximize and Restore exist.
- **Drag sources.** Tab groups and split subtrees have no drag handles, and a
  gap in a tab strip has no insertion caret.
- **Resize.** Pointer drags write metadata on every move, so each move is an
  undo entry. The spec asks for a preview during the drag, one commit on
  release, and Escape to cancel. A pointer drag also starts from 50/50 rather
  than the split's current ratio. Arrow keys set a fixed 45/55 share instead of
  a 5-point step.
- **Maximize.** No toolbar or context-menu entry. Drag and resize are not
  disabled while a cell is maximized. On a legacy notebook the projection only
  applies once `mosaic_layout` exists.
- **Reconciliation.** Missing cells are appended as siblings of the whole root,
  not placed after their nearest notebook predecessor. Legacy `scroll` groups
  are converted to plain splits, which the spec forbids. Path inference runs
  before the layout reader is chosen, although the spec orders them the other
  way.
- **Unsupported state.** `_layoutUnsupported` is set but never shown to the
  user, and there is no explanation or reset control.
- **Tests.** Coverage is limited to the pure model. The Jupyter integration,
  no-dirty-on-open, undo, Run All order, and the UI accessibility checks have
  no automated tests. `ui-tests/tests/docking.spec.ts` has one test.
- **Scope beyond the spec.** Execution-prompt tab labels and the drag-indicator
  badge are not in the spec's scope. Demo notebook churn should be reviewed
  before merging.

Phase 6 (collaborative writes) remains disabled.

## Delivery sequence

| Phase                       | Deliverable                                                                       | Completion criteria                                                                            |
| --------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 0. Feasibility and contract | Test stable IDs, windowing, undo and shared writes; define v1 and pure operations | Every cell appears once; unsupported writes gated; sparse layouts profiled                     |
| 1. Migration                | Translate existing path layouts and preserve legacy rendering defaults            | Existing notebooks open unchanged; opening alone does not dirty the file                       |
| 2. Tabs                     | Render groups, reorder tabs, reveal hidden cells                                  | Order and defaults survive reopen; local selections survive rebuilds without dirtying the file |
| 3. Maximize/restore         | Add cell action, canvas projection, restore control, and panel-local view state   | Maximize/restore preserves the exact persisted tree and works across rebuild/resize            |
| 4. Docking                  | Center/edge targets for cells and whole subtrees with preview                     | Dock, merge, split, undock/redock work for nested layouts; invalid drops are no-ops            |
| 5. Resizing                 | Splitter drag and keyboard resizing with persisted relative weights               | Ratios round-trip; narrow panels do not rewrite preferred ratios                               |
| 6. Collaborative writes     | Enable only after concurrent-operation and reconnection tests                     | No silent loss of concurrent changes                                                           |
| Later: optional cell stacks | Extend the format and renderer together                                           | Members move together and execute in notebook order                                            |

```mermaid
flowchart LR
  P0["0 · model + solver"] --> P1["1 · legacy migration"]
  P1 --> P2["2 · tabs"]
  P2 --> P3["3 · maximize / restore"]
  P3 --> P4["4 · dock / redock"]
  P4 --> P5["5 · resize"]
  P5 -. optional .-> P6["Later · cell stacks"]
  P5 --> P7["6 · collaborative writes"]
```

## Verification plan

### Pure model and operation tests

- Valid trees contain every cell exactly once; invalid IDs, cycles, duplicate
  cells, empty tabs, and invalid weights are detected.
- Cover the two worked move examples, including backward moves, adjacent
  no-ops, and moving a nested group back out without losing its children.
- Edge drops create the expected horizontal/vertical split and preserve
  unaffected subtree weights.
- Moving a cell/group prunes empty tab groups and collapses one-child splits.
- Self/descendant drops and stale targets are rejected without a partial tree.
- Deleting the default while a different tab is locally selected preserves
  the local choice. Deleting the last cell produces `null`; undo restores it.
- Repeated normalize/serialize/parse operations are stable.
- Maximizing a cell changes only `MosaicViewState`; restoring returns the exact
  pre-maximize tree, weights, and active tab selections.
- Optional cell-stack grouping accepts only the supported contiguous range,
  preserves member order, and normalizes singleton stacks back to cells.

### Jupyter model integration

- Compare supported legacy layouts before and after migration. Open, switch
  tabs and close with zero metadata writes. Test legacy scroll groups, future
  versions and malformed snapshots for preservation without silent conversion.
- A cell insertion, deletion, duplication, or notebook reorder reconciles by
  stable cell ID and never loses or duplicates a visible cell.
- One accepted user operation persists atomically and causes one coalesced
  layout rebuild.
- Docking, tab reordering, and resizing leave notebook execution order intact.
- In the four-cell example, compare cell IDs and Run All order before and
  after both moves, save/reopen, and open in standard Notebook. Undo/redo
  each move and directional insertion; verify both placement and cell list.
- A cell hidden by maximize remains in the notebook model and is restored
  correctly after maximize is cleared or the target cell is deleted.
- If cell stacks are implemented, grouping, ungrouping, moving a member out,
  deleting a member, and dock/redocking a whole stack leave cell identity and
  notebook execution order intact.
- Shared layout edits propagate to collaborators; concurrent independent edits
  converge or reject explicitly.

### UI and accessibility

- Center and four edge targets show an accurate preview before commit.
- Tab reorder and group docking work by pointer and keyboard.
- Splitters support keyboard resizing, focus visibility, and announced
  orientation/position.
- Maximize is available from the cell toolbar/context menu and a command;
  Restore Layout remains visible and keyboard-accessible while maximized.
- Maximize/restore fills only the notebook's Mosaic canvas, preserves cell
  editing/output state, and never changes the docked layout for collaborators.
- Drag cancellation, Escape, pointer cancellation, and invalid drops leave the
  last committed layout unchanged.
- Inactive tab labels are reachable with arrows; their hidden content is
  not focusable. Run-and-advance into a nested tab reveals the right cell;
  output arriving in an inactive tab does not move focus.
- Compare adjacent and widely separated indices in a 1,000-cell notebook
  with identical outputs. Record mounted cells and latency for the same
  scroll and activation sequence; block default rollout if the sparse case
  mounts the entire notebook or makes navigation unresponsive.
- If cell stacks are implemented, all member cells render together in their
  declared visual order inside one dockable unit, while retaining individual
  cell selection, editing, execution, and output controls. Execution still
  follows notebook order.
- Narrow viewport collapse and nested docking do not strand cells or introduce
  horizontal-scroll traps.

## Main trade-off

Keeping per-cell paths as the only layout source would minimize migration and
preserve the current tree builder, but docking/tab order would remain tied to
linear notebook order or require several parallel metadata conventions. A
versioned visual tree is the clean seam for tabs and dock operations; its cost
is migration, cell-ID reconciliation, and deliberate collaborative persistence.
Given the stated requirement for tabs and dock/redock, that cost is justified.
Cell stacks are a separate optional increment: they improve reuse of related
explanations, code, and results as one portable UI unit, but add cell-level
measurement, selection, and reconciliation work. The initial implementation
excludes them so a v1 reader can render every supported node.
