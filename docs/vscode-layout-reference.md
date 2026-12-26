# VS Code UI layout patterns relevant to Mosaic

This note uses VS Code's official documentation and Microsoft-owned source
code. It records interaction patterns to adapt to a notebook canvas; the
workbench itself is not a proposed dependency or design to reproduce wholesale.

## Editor groups, tabs, splits, and drops

VS Code organizes editors into groups. Groups contain ordered editor tabs and
can be arranged in horizontal, vertical, and grid layouts. The user can move an
editor by dragging its tab, create a group by dropping at an edge, and resize
groups with the sash between them. The editor-tab context menu also offers
directional split commands. [VS Code custom layout documentation](https://code.visualstudio.com/docs/configure/custom-layout)

In the implementation, the editor drop target determines a split direction from
the pointer's location and displays a drop overlay before applying the move.
The transfer code distinguishes dropping on the group center from dropping at
its edges. [VS Code `editorDropTarget.ts`](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/browser/parts/editor/editorDropTarget.ts#L101-L180)
[Drop transfer handling](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/browser/parts/editor/editorDropTarget.ts#L469-L590)

The tab control handles tab dragging and drop ordering, including moves between
groups. [VS Code `multiEditorTabsControl.ts`](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/browser/parts/editor/multiEditorTabsControl.ts#L2867-L2945)

**Mosaic implication:** use familiar center/edge drop zones and a visible
preview: center adds or reorders a tab; edge creates a directional split.
Support moving one cell separately from moving its containing tab group or split
subtree. Keep notebook execution order independent from this visual order.

## Maximize and restore

VS Code's “Toggle Maximize Editor Group” expands the active group to fill the
editor area and hides other groups; toggling back restores the previous
arrangement. The custom-layout documentation describes the same behavior and
also distinguishes maximizing from merely expanding a group.
[VS Code maximize documentation](https://code.visualstudio.com/docs/configure/custom-layout#_maximize-and-expand-an-editor-group)

The grid implementation exposes `maximizeView` and `exitMaximizedView`; it
retains the grid state needed to restore the prior arrangement.
[VS Code `gridview.ts`](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/base/browser/ui/grid/gridview.ts#L1648-L1723)

**Mosaic implication:** maximize the selected *cell* to the notebook's Mosaic
canvas, hiding other cells without removing them from the notebook model.
Represent this as a temporary view projection over the persisted layout tree;
on restore, remove the projection and reveal the exact prior tree, proportions,
and active-tab selections. Do not copy VS Code's group-level target literally:
cell maximize is a notebook-specific extension.

## Persistence and scope

VS Code serializes editor-grid state and active-group information, then restores
the grid from that state. Its editor-part code also has fallback behavior when
grid restoration fails. [VS Code `editorPart.ts` state creation](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/browser/parts/editor/editorPart.ts#L1462-L1505)
[VS Code `editorPart.ts` state saving](https://github.com/microsoft/vscode/blob/281d13b6dbb0010824c5a15b782d9f71639e9008/src/vs/workbench/browser/parts/editor/editorPart.ts#L1662-L1695)

VS Code also has workbench-level regions such as the Primary and Secondary
Side Bars and Panel. Those, window-level layout controls, and moving groups to
other windows are outside the scope of an embedded notebook canvas.
[VS Code custom layout documentation](https://code.visualstudio.com/docs/configure/custom-layout)

**Mosaic implication:** persist the docked tabs/split tree in notebook
metadata, but keep the maximize toggle local to the open notebook panel. A
collaborator should see the shared docked layout, not another user's temporary
focus mode.

## Pattern mapping

| VS Code editor-area pattern | Mosaic adaptation |
|---|---|
| Editor tabs and groups | Cell tabs and nested tab groups |
| Center drop | Add/reorder a cell tab or dock a subtree as one tab |
| Edge drop | Create a horizontal or vertical split |
| Group sash | Resizable split handle |
| Maximize editor group | Maximize one cell to the Mosaic canvas |
| Restore group grid | Remove the temporary cell-maximize projection |
| Workbench sidebars/panel/windows | Not modeled inside Mosaic |
