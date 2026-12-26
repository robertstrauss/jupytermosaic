import { expect, test } from '@playwright/test';

test('tabbed and docked cells remain visible', async ({ page }) => {
  await page.goto(process.env.MOSAIC_TEST_URL ?? 'http://localhost:8888/lab');
  await page
    .getByRole('button', { name: /Python.*Python/ })
    .first()
    .click();

  const cells = page.locator('.mosaic-Notebook .jp-Cell:visible');
  const editor = page.locator('.jp-Notebook:visible .cm-content').first();
  await editor.fill("print('above')");
  for (const label of ['first', 'second', 'third', 'fourth']) {
    await page.keyboard.press('Escape');
    await page.keyboard.press('b');
    await page.keyboard.press('Enter');
    await page
      .locator('.jp-Notebook:visible .cm-content')
      .last()
      .fill(`print('${label}')`);
  }
  await page.keyboard.press('Control+s');
  const rename = page
    .getByRole('dialog')
    .getByRole('button', { name: 'Rename and Save' });
  if (await rename.isVisible()) {
    await rename.click();
  }

  await page
    .getByRole('listitem', { name: /Name: Untitled\.ipynb/ })
    .click({ button: 'right' });
  await page.getByText('Open With', { exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Mosaic Notebook' }).click();
  await expect(cells).toHaveCount(5);

  const dragged = cells.nth(2);
  const destination = cells.nth(1);
  const dragStart = await dragged.locator('.jp-InputPrompt').boundingBox();
  const dropBox = await destination.boundingBox();
  expect(dragStart).not.toBeNull();
  expect(dropBox).not.toBeNull();
  await page.mouse.move(
    dragStart!.x + dragStart!.width / 2,
    dragStart!.y + dragStart!.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    dragStart!.x + dragStart!.width / 2 + 15,
    dragStart!.y + dragStart!.height / 2,
    { steps: 10 }
  );
  await expect(page.locator('.mosaic-drag-indicator')).toHaveCount(0);
  await expect(dragged).not.toHaveClass(/jp-mod-dropTarget/);
  for (const [side, x, y] of [
    ['left', 0.05, 0.5],
    ['top', 0.5, 0.05],
    ['right', 0.95, 0.5],
    ['bottom', 0.5, 0.95],
    ['center', 0.5, 0.5]
  ] as const) {
    await page.mouse.move(
      dropBox!.x + dropBox!.width * x,
      dropBox!.y + dropBox!.height * y,
      { steps: 10 }
    );
    await expect(destination).toHaveAttribute('data-mosaic-drop-side', side);
    await expect(page.locator('.mosaic-drag-indicator')).toHaveAttribute(
      'data-mosaic-drop-side',
      side
    );
  }
  await page.mouse.up();
  const tabs = page.getByRole('tablist', { name: 'Cell tabs' });
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(tabs.getByRole('tab')).toHaveText(['[ ]', '[ ]']);
  await expect(cells).toHaveCount(4);

  const activeCell = cells.filter({ hasText: "print('second')" });
  await expect(activeCell).toBeVisible();
  await expect
    .poll(async () => activeCell.evaluate(el => getComputedStyle(el).opacity))
    .toBe('1');
  await expect
    .poll(async () => activeCell.evaluate(el => getComputedStyle(el).clipPath))
    .toBe('none');
  const tabBar = await tabs.boundingBox();
  const input = await activeCell.locator('.jp-InputArea').boundingBox();
  expect(tabBar).not.toBeNull();
  expect(input).not.toBeNull();
  expect(input!.y).toBeGreaterThanOrEqual(tabBar!.y + tabBar!.height - 1);
  const above = await cells.filter({ hasText: "print('above')" }).boundingBox();
  expect(above).not.toBeNull();
  expect(tabBar!.y).toBeGreaterThanOrEqual(above!.y + above!.height - 1);

  await tabs.getByRole('tab').nth(0).click();
  await expect(cells.filter({ hasText: "print('first')" })).toBeVisible();
  await tabs.getByRole('tab').nth(1).click();
  await expect(activeCell).toBeVisible();

  await activeCell.click();
  await page.keyboard.press('Control+Enter');
  await expect(tabs.getByRole('tab').nth(1)).toHaveText('[1]', {
    timeout: 60000
  });

  const third = cells.filter({ hasText: "print('third')" });
  const source = await third.locator('.jp-InputPrompt').boundingBox();
  const target = await activeCell.boundingBox();
  expect(source).not.toBeNull();
  expect(target).not.toBeNull();
  await page.mouse.move(
    source!.x + source!.width / 2,
    source!.y + source!.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    target!.x + target!.width - 10,
    target!.y + target!.height / 2,
    {
      steps: 20
    }
  );
  await page.mouse.up();

  await expect(tabs.getByRole('tab', { name: '2 items' })).toBeVisible();
  await expect
    .poll(async () => third.evaluate(el => getComputedStyle(el).clipPath))
    .toBe('none');
  await expect
    .poll(async () => activeCell.evaluate(el => getComputedStyle(el).clipPath))
    .toBe('none');
  const firstDocked = await activeCell.boundingBox();
  const secondDocked = await third.boundingBox();
  expect(firstDocked).not.toBeNull();
  expect(secondDocked).not.toBeNull();
  expect(secondDocked!.x).toBeGreaterThanOrEqual(
    firstDocked!.x + firstDocked!.width - 1
  );

  const fourth = cells.filter({ hasText: "print('fourth')" });
  await fourth.locator('.jp-InputPrompt').dragTo(third);
  await expect(page.getByRole('tablist', { name: 'Cell tabs' })).toHaveCount(2);
  const nestedTabs = page
    .getByRole('tablist', { name: 'Cell tabs' })
    .filter({ has: page.getByRole('tab', { name: '[ ]' }) })
    .last();
  await expect(nestedTabs.getByRole('tab')).toHaveText(['[ ]', '[ ]']);
  await expect(fourth).toBeVisible();
  await expect
    .poll(async () => fourth.evaluate(el => getComputedStyle(el).clipPath))
    .toBe('none');
  const nestedBar = await nestedTabs.boundingBox();
  const nestedInput = await fourth.locator('.jp-InputArea').boundingBox();
  expect(nestedBar).not.toBeNull();
  expect(nestedInput).not.toBeNull();
  expect(nestedInput!.y).toBeGreaterThanOrEqual(
    nestedBar!.y + nestedBar!.height - 1
  );
  await nestedTabs.getByRole('tab').nth(0).click();
  await expect(third).toBeVisible();
  await expect(activeCell).toBeVisible();

  await nestedTabs.getByRole('tab').nth(1).click();
  await fourth.click();
  await page.getByRole('combobox', { name: 'Cell type' }).selectOption({
    label: 'Markdown'
  });
  await expect(nestedTabs.getByRole('tab')).toHaveText(['[ ]', 'Markdown']);
});
