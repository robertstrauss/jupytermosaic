# Jupyter Mosaic

A Jupyter Lab extension to make notebooks more visual and usable.

[Installation](#installation)

[New Features](#new-features---v20)

[Please Cite](#please-cite)

<!-- [Demo Videos]() -->

# About

Jupyter Mosaic is now on PyPI as `jupyter-mosaic`!
Install on the machine running the jupyter server with

```sh
pip install jupyter-mosaic
```

Jupyter Mosaic is an extension for Jupyter Lab that gives Jupyter Notebooks two-dimensional subdividable tiling grid layouts.

Drag-and-drop cells or use `a`, `s`, `f`, and `b` in command mode to subdivide, inserting a cell above, left, right, or below the selected cell, respectively.

[Backwards Compatable](#backwards-compatable-still-just-a-notebook)! Notebooks still use the same file type and are completely usable without Mosaic; opened with vanilla Jupyter, the layout will be linear but execution will still flow the same way.

# Uses of the Interface

## Parallel experiments in two columns.

Align your similarly structured experiment sequences and see the corresponding steps in line with each other.

![Two-column experiment layout](https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/experiment_2_columns.png)

## Structured, intuitive notebooks.

A really good notebook uses markdown documentation and latex to give an exact breakdown of what the code does, rather than leaving it up to a reader to decipher your esoteric functions. Plus,

<img alt="Example LaTeX+Code Layout" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/tiled_markdown_corner.png"/>

## Easy visual plot comparison.

Drag and drop plots together rather than use `plt.subplots`. Faster, more intuitive, easily rearrangable, and self-documenting by showinge exactly what commands make which mosaic 'subplot'.

![Mosaic row of plots](https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/plot_row.png)

## Create self-documenting research or tutorial notebooks.

Tile theoretical explanations in line with code, walking through concepts while implementing them right there.

<img alt="Monte Carlo Theory+Code Example" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/markdown_col_plots.png"/>

## Dashboard interface

Use notebooks as interactive tools rather than scripts, now with a real layout instead of a long linear document.

<img alt="Example Layout" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/example-front.png"/>

## Present your results compactly in video confrences.

Show relevant tables and plots together alongside generating code, without fussing with graphics tools or losing your audience by scrolling back and forth.

<img alt="Example Table+Plot Layout" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/tiled_dataframes.png"/>

## Output beside code

Mosaic also adds a button to move cell output to the right of code, a popular format for interactive development.

<img alt="Plot below code" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/output_below_plot.png" width="45%"/>
 --> <img alt="Plot beside code" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/output_beside_plot.png" width="45%"/>

---

<img alt="Table below code" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/output_below_table.png" width="45%"/>
 --> <img alt="Table beside code" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/output_besides_table.png" width="45%"/>

<!-- <img alt="Two plots beside code cells" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/two_output_beside_plot.png"/> -->

# No Whitespace, No Waste.

Most lines of code barely reach halfway across the screen. All that blank space on the right half of the page is why you're always scrolling back and forth between related parts of your code that end up separated by an inconvenient vertical distance.

# Backwards-Compatable (Still Just a Notebook!)

On the disk, your mosaic notebook still is just a normal linear Jupyter Notebook. It's exactly the same file type, so someone without the extension can still open and use your notebook and everything will execute correctly, just in a flattened one-dimensional layout. This does not change any of the core functionality of jupyter, just the UI.

You can even synchronously collaborate with non-Mosaic users and edit the same notebook; they see it linearly while you see a grid layout, but changes are shared instantly.

You can double-check how non-Mosaic users will see your notebook by right-clicing the file and selecting `Open With` > `Notebook`

<img alt="Open With context menu" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/open_with_notebook.png"/>
<img alt="Side-by-side mosaic and normal notebooks" src="https://raw.githubusercontent.com/robertstrauss/jupytermosaic/main/gallery/mosaic_vs_normal_together.png"/>

## Grid Structure and Execution Order (how is it linearized?)

The mosaic notebook is divided into rows, each of which may contain multiple cells and columns, which may be again divided into rows recursively, and so on and so on.

Each row is executed left-to-right. Each column is executed top-to-bottom.
When a column is inside a row, the column is executed entirely before continuing to the right, and vice versa for rows inside columns.

This execution order is also how the cells are linearized when the notebook is opened without the Jupyter Mosaic extension.

### Dockable tabs and splits

Mosaic layouts can now combine tab groups with nested horizontal and vertical
splits. This visual layout is separate from notebook cell order: moving a cell
in the layout does not change its execution order.

- Drag a cell onto the center of a group to add or reorder a tab. Drag it to a
  group's edge to create a left, right, top, or bottom split. The drop preview
  indicates whether the cell will become a tab or create a split.
- Drag cells between groups to dock them, or onto an existing tab to group
  them. Code-cell tabs show their execution prompt (`[ ]` before running); other
  tabs identify Markdown or Raw cells.
- Navigate tab strips with Left/Right, Home/End, and Enter/Space. Resize splits
  with the separator by pointer or keyboard. Each arrow-key press changes the
  current size by five percentage points, relative to the split's current
  position rather than a fixed ratio. Right/Down grows the first (left or top)
  pane and shrinks the second; Left/Up does the reverse.
- Run **Maximize Cell** to focus on the active cell; use **Restore Layout** to
  return to the docked view. Maximizing is temporary and local to the open
  notebook panel.

![A selected cell tab in a Mosaic notebook](gallery/dockable-tab-selection.png)

_Select a tab to switch the visible cell or layout group._

The docked arrangement is stored in versioned `mosaic_layout` notebook
metadata. Existing notebooks without this metadata continue to use their
current Mosaic layout; the new metadata is written when you first make an
accepted layout change. Standard Jupyter ignores Mosaic layout metadata and
continues to show cells in notebook order.

If `mosaic_layout` is malformed or uses an unsupported version, Mosaic
preserves the metadata and displays the notebook linearly until it is corrected
or removed. Simultaneous collaborative layout edits are not supported yet.

# New Features - v2.0

- Side-by-side output

A button moves cell output to the right of code, or puts it back below.

- Synchronous mosaic/normal-notebook editing works

- Markdown exand/collapse sections

Built-in jupyter expand/collapse functionality showing/hiding cells under markdown headers now works.

- Collapse grid to normal column if too small

- Grid navigation and division keybinds.

In command mode:

`h` - move left one cell

`j` - move down one cell

`k` - move up one cell

`l` - move right one cell

To create new cells in the grid layout:

`a` - create cell <u>a</u>bove (divide horizontally)

`b` - create cell <u>b</u>elow (divide horizontally)

`s` - create cell to the left (divide vertically)

`f` - create cell to the right (divide vertically)

# Installation

Jupyter Mosaic is now on PyPI as `jupyter-mosaic`!
Install on the machine running the jupyter server with

```sh
pip install jupyter-mosaic
```

And you're done! Restart jupyterlab, and check its enabled in the extensions menu (left sidebar puzzle piece).

## Manual/Development Install

Or, you can manually clone and install it.
Clone it (or download and unpack the archive from the repository's Code
button), then install in editable mode from inside the directory:

```sh
git clone https://github.com/robertstrauss/jupytermosaic.git
cd jupytermosaic
pip install -e .
```

## Launch a local server to test Jupyter Mosaic manually

From the repository root, create and activate a virtual environment, install
JupyterLab, then install the JavaScript dependencies and editable Python package:

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install 'jupyterlab>=4.0,<5'
jlpm install
python -m pip install -e .
jupyter labextension list
jupyter lab --no-browser
```

The extension should appear in the list as `mosaic` (the Python distribution is
named `jupyter-mosaic`). Open the local URL printed by JupyterLab in your browser
and create or open a notebook to try the Mosaic interface. Keep the virtual
environment activated whenever you start JupyterLab. To rebuild the extension
automatically while making source changes, run `jlpm watch` from the repository
root in a second terminal.

<!--
The equivalent without git:

```sh
wget https://github.com/robertstrauss/jupytermosaic/archive/refs/heads/main.zip
unzip main.zip
cd jupytermosaic-main
pip install -e .
```

Restart the Jupyter server if it was already running. You should see a Mosaic
entry in the launcher alongside the usual Notebook one.

Installing straight from the repository, without a local copy, also works:

```sh
pip install git+https://github.com/robertstrauss/jupytermosaic.git
``` -->

## Uninstall

```bash
pip uninstall jupyter-mosaic
```

## NbClassic (Jupyter Notebook Version < 7)

DEPRECATED

# Please Cite

Robert Strauss, "Jupyter Mosaic" 2020, https://github.com/robertstrauss/jupytermosaic
