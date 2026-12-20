# Layout flexibility: reference report

This report compares Dockview and FlexLayout for ideas that could inform future
Jupyter Mosaic layout work. It uses their source code and first-party
documentation as the evidence base; the observations below describe those
projects, not requirements to copy their designs.

## Summary

| Area | Dockview | FlexLayout | Potential lesson for Jupyter Mosaic |
|---|---|---|---|
| Layout state | Panel/group-oriented API with JSON save and restore | Explicit JSON tree, borders, and sublayouts | Keep persisted layout state explicit and validate it when restoring |
| Mutations | Panel/group move operations | Named actions for add, move, delete, select, weight adjustment, and more | Centralize layout changes behind operations rather than spreading metadata edits |
| Drag and drop | Edge drops, tab insertion, drag hooks, overlays, and cancellation | Model-level allow/deny drop hook | Separate target discovery from a policy decision about whether a drop is valid |
| Sizing | Group constraints; documented caveat that constraints are not serialized | Relative row/tabset weights and weight-adjustment action | Make resizing a first-class operation and define which constraints persist |
| Extension points | Framework-facing panel APIs, events, and drag/drop hooks | Render factories and model/action listeners | Keep layout logic independent from cell rendering and JupyterLab integration |

## Layout model and mutation patterns

FlexLayout describes layouts as a JSON model: a main row tree contains rows and
tabsets; tabsets contain tabs. Its schema also includes borders and sublayouts
for floating panels, popouts, and tabs. Row and tabset weights express relative
space. [FlexLayout README](../../FlexLayout/README.md#L88)

FlexLayout exposes named model actions for operations including adding, moving,
deleting, selecting, adjusting weights, maximizing, pinning, popping out, and
grouping/ungrouping. Actions can be grouped for a listener cycle and action-log
entry. [FlexLayout Actions.ts](../../FlexLayout/src/model/Actions.ts#L10)

Dockview's panel move operations target a group and tab-strip position. Its
documented move behavior preserves a tab group rather than inserting a panel
inside a group when the requested index would split that group.
[Dockview move documentation](../../dockview/packages/docs/docs/core/panels/move.mdx#L7)

**Implication for Mosaic:** expose layout changes as a small set of explicit
operations (for example, move cell, resize split, change group mode), and keep
the operation responsible for maintaining the layout invariants. Mosaic should
retain its notebook-cell model rather than adopting a window-manager panel
model.

## Persistence and restoration

Dockview documents JSON snapshots through `toJSON()` and restoration through
`fromJSON()`, along with layout-change notifications whose reasons distinguish
geometry, structure, active panel, title, and parameter changes.
[Dockview save documentation](../../dockview/packages/docs/docs/core/state/save.mdx#L14)
[Dockview load documentation](../../dockview/packages/docs/docs/core/state/load.mdx#L14)

FlexLayout's JSON model contains global attributes, borders, the main row tree,
and sublayouts. `Model.fromJson` rebuilds and tidies the tree; it can also adopt
matching tabs' view state from a previous model.
[FlexLayout IJsonModel.ts](../../FlexLayout/src/model/IJsonModel.ts#L6)
[FlexLayout Model.ts](../../FlexLayout/src/model/Model.ts#L843)

Dockview documents a useful persistence caveat: group size constraints apply
only to groups and are not serialized.
[Dockview constraints documentation](../../dockview/packages/docs/docs/core/groups/constraints.mdx#L5)

**Implication for Mosaic:** make durable geometry and ephemeral view state
distinct. Persist split proportions and user-selected group modes; keep
transient interaction state (such as an in-progress drag) out of the notebook.
Restoration should validate and normalize persisted values, rather than assume
they are well-formed.

## Drag and drop, sizing, and tabs

Dockview documents tab insertion/reordering, merging groups, and edge drops. It
also offers hooks for drag metadata, cancellation, and overlays; external drags
can be accepted through `onUnhandledDragOver`.
[Dockview drag-and-drop overview](../../dockview/packages/docs/docs/core/dnd/overview.mdx#L8)
[Dockview drag-and-drop hooks](../../dockview/packages/docs/docs/core/dnd/dragAndDrop.mdx#L10)

FlexLayout provides a model-level `setOnAllowDrop` hook to accept or reject a
drop, and its actions include relative weight adjustment.
[FlexLayout Model.ts](../../FlexLayout/src/model/Model.ts#L928)
[FlexLayout Actions.ts](../../FlexLayout/src/model/Actions.ts#L146)

Dockview supports custom tab components and tab groups. FlexLayout separates
tab, tabset, and content rendering through callbacks/factories.
[Dockview tabs documentation](../../dockview/packages/docs/docs/core/panels/tabs.mdx#L12)
[FlexLayout README](../../FlexLayout/README.md#L264)

**Implication for Mosaic:** preserve Mosaic's notebook-aware drop targets, but
make drop validation a separate, testable decision. Resizing should be
keyboard-accessible as well as draggable, and tab/group controls should be
rendered by the layout chrome without taking ownership of notebook cells.

## Extension seams

FlexLayout's model/action layer centralizes mutations and exposes
before/after-action listeners, while the view has separate render factories and
callbacks. [FlexLayout Model.ts](../../FlexLayout/src/model/Model.ts#L145)
[FlexLayout Layout.tsx](../../FlexLayout/src/view/Layout.tsx#L18)

Dockview exposes framework-facing panel APIs, layout events, and drag/drop
hooks. The documented constraint persistence caveat also shows that a flexible
layout needs a deliberate contract for which settings survive serialization.
[Dockview save documentation](../../dockview/packages/docs/docs/core/state/save.mdx#L14)
[Dockview constraints documentation](../../dockview/packages/docs/docs/core/groups/constraints.mdx#L5)

**Overall takeaway:** the most transferable patterns are an explicit layout
model, centralized mutation operations, a drop-acceptance seam, durable
serialization, and rendering extension points. The proposal in
[the design document](./layout-flexibility-design.md) adapts those patterns to
Mosaic's existing notebook-cell and metadata model.
