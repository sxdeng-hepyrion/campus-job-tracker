const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir } = require('node:fs/promises');
const { chromium } = require('playwright');

const origin = process.env.REVIEW_ORIGIN || 'http://127.0.0.1:3000';

async function run() {
  const out = 'test-results/browser';
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await page.goto(origin);
    const pet = page.getByRole('complementary', { name: '站内桌宠' });
    const petButton = pet.getByRole('button', { name: '桌宠小团' });
    await petButton.click();
    await pet.getByText('登录并记录投递后，小团会根据进度给你留言。').waitFor();
    await pet.getByRole('button', { name: '收起' }).click();
    assert.equal(await petButton.evaluate(element => element === document.activeElement), true);
    const card = page.locator('.job-card').first();
    await card.waitFor();
    const firstPage = await card.innerText();
    await page.getByRole('button', { name: '下一页' }).click();
    const jump = page.getByRole('combobox', { name: '跳转到职位页' });
    await jump.waitFor();
    assert.equal(await jump.inputValue(), '2');
    assert.notEqual(await card.innerText(), firstPage);
    await jump.selectOption('1');
    assert.notEqual(await card.innerText(), firstPage);
    await page.getByRole('button', { name: '跳转', exact: true }).click();
    await card.waitFor();
    assert.equal(await card.innerText(), firstPage);
    if (!await page.locator('.filter-details').evaluate(element => element.open)) await page.locator('.filter-details summary').click();
    const moreCities = page.getByRole('button', { name: '更多城市', exact: true });
    const lastCity = page.getByRole('button', { name: '青岛', exact: true });
    await moreCities.click();
    await lastCity.click();
    await page.getByRole('button', { name: '收起城市', exact: true }).click();
    await lastCity.focus();
    await page.keyboard.press('Space');
    assert.equal(await moreCities.evaluate(element => element === document.activeElement), true);
    if (!await page.getByRole('button', { name: '北京', exact: true }).isVisible()) {
      await page.getByRole('button', { name: '更多城市' }).click();
    }
    await page.getByRole('button', { name: '上海', exact: true }).click();
    await page.getByRole('button', { name: '北京', exact: true }).click();
    await page.getByRole('button', { name: '互联网', exact: true }).click();
    await page.getByLabel('搜索公司或职位').fill('  星庭  ');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByText('2 个结果').waitFor();
    assert.equal(await page.locator('.job-card').count(), 2);
    await page.getByRole('button', { name: /前端开发工程师/ }).click();
    const source = page.getByRole('link', { name: '前往招聘原站' });
    assert.match(await source.getAttribute('href'), /^https?:\/\//);
    assert.equal(await source.getAttribute('target'), '_blank');
    await page.context().route('https://example.org/**', route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<title>示例</title><p>演示招聘原站</p>',
    }));
    const [external] = await Promise.all([page.waitForEvent('popup'), source.click()]);
    await external.getByText('演示招聘原站').waitFor();
    await external.close();
    await page.keyboard.press('Escape');
    await page.getByText('2 个结果').waitFor();
    await page.getByLabel('搜索公司或职位').fill('验收中不存在的职位');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByText('没有符合条件的职位。').waitFor();
    assert.match(await page.locator('.filter-details summary').innerText(), /已选 3 项/);
    await page.getByRole('button', { name: '重置筛选', exact: true }).first().click();
    await card.waitFor();
    console.log('AC02 combined filtering, empty state and reset pass');
    await card.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await card.evaluate(element => element === document.activeElement), true);
    await page.keyboard.press('Enter');
    await dialog.getByRole('button', { name: '记录已投递', exact: true }).click();
    await dialog.getByRole('button', { name: '创建账号' }).click();
    await dialog.getByLabel('邮箱').fill('browser' + randomUUID() + '@example.test');
    await dialog.getByLabel('密码').fill('Review-password-517');
    await dialog.getByRole('button', { name: '注册并登录' }).click();
    await dialog.getByRole('button', { name: '记录已投递', exact: true }).waitFor();
    const before = await page.request.get(origin + '/api/v1/applications');
    assert.equal((await before.json()).appliedCount, 0);
    await dialog.getByRole('button', { name: '记录已投递', exact: true }).click();
    const confirm = dialog.getByRole('button', { name: '确认已投递', exact: true });
    await confirm.focus();
    await page.keyboard.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    await pet.getByRole('status').getByText(/这次投递已经记下了/).waitFor();
    await page.screenshot({ path: out + '/companion.png', fullPage: false });
    await page.getByRole('link', { name: '我的进度' }).first().click();
    const overview = page.getByRole('region', { name: /投递阶段分布/ });
    await overview.getByRole('button', { name: /已投递 1/ }).click();
    await page.locator('.applications button').first().click();
    await dialog.getByRole('heading', { name: '进度时间线' }).waitFor();
    await dialog.getByRole('button', { name: '更新进度' }).click();
    assert.equal(await dialog.getByRole('heading', { name: '更新投递记录' }).evaluate(element => element === document.activeElement), true);
    await dialog.getByLabel('阶段').selectOption('interview');
    await dialog.getByLabel('轮次（可选）', { exact: true }).fill('2');
    await dialog.getByRole('button', { name: '保存记录' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await overview.getByRole('button', { name: /面试 1/ }).click();
    await page.locator('.applications button').first().click();
    const timeline = dialog.getByRole('region', { name: '进度时间线' });
    await timeline.getByText('由已投递更新为面试第2轮').waitFor();
    assert.equal(await timeline.locator('article').count(), 2);
    assert.equal(await timeline.locator('li').first().evaluate(column => {
      const cards = column.querySelector('.calendar-entry-stack').getBoundingClientRect();
      return column.querySelector('header').getBoundingClientRect().top >= cards.bottom;
    }), true);
    await page.screenshot({ path: out + '/timeline.png', fullPage: false });
    await page.keyboard.press('Escape');
    const calendar = page.getByRole('region', { name: '求职时间线' });
    for (const [kind, day, title] of [['action', '2099-11-19', '参加面试'], ['status', '2020-11-17', '等待 HR 回复']]) {
      await calendar.getByRole('button', { name: '添加状态或动作' }).click();
      await calendar.getByLabel('类型').selectOption(kind);
      await calendar.getByLabel('日期', { exact: true }).fill(day);
      await calendar.getByLabel('名称').fill(title);
      await calendar.getByRole('button', { name: '保存到时间线' }).click();
      await calendar.getByText(title, { exact: true }).waitFor();
    }
    const dates = await calendar.locator('header time').evaluateAll(nodes => nodes.map(node => node.dateTime));
    assert.deepEqual(dates, [...dates].sort());
    await page.reload();
    await calendar.getByText('参加面试', { exact: true }).waitFor();
    const axis = calendar.getByRole('region', { name: '按日期横向浏览' });
    assert.equal(await axis.evaluate(element => {
      const current = element.querySelector('.calendar-today');
      return Math.abs(current.getBoundingClientRect().left - element.getBoundingClientRect().left) < 4;
    }), true);
    assert.equal(await calendar.getByText('阶段变化', { exact: true }).count(), 0);
    await calendar.getByRole('button', { name: '回到今天' }).click();
    await page.getByRole('button', { name: '手动添加或修改' }).click();
    await dialog.getByLabel('公司').fill('补录验收公司');
    await dialog.getByLabel('职位').fill('补录验收职位');
    await dialog.getByLabel('阶段').selectOption('offer');
    await dialog.getByLabel('状态日期', { exact: true }).fill('2099-11-20');
    await dialog.getByRole('button', { name: '保存记录' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '手动添加或修改' }).click();
    const existing = dialog.getByLabel('修改已有投递');
    const option = existing.locator('option').filter({ hasText: '补录验收公司' });
    await existing.selectOption(await option.getAttribute('value'));
    await dialog.getByRole('button', { name: '打开已有记录' }).click();
    assert.equal(await dialog.getByLabel('阶段').inputValue(), 'offer');
    assert.equal(await dialog.getByLabel('状态日期', { exact: true }).inputValue(), '2099-11-20');
    await dialog.getByLabel('阶段').selectOption('interview');
    await dialog.getByRole('button', { name: '保存记录' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await calendar.getByText('补录验收公司 · 补录验收职位').waitFor();
    const settings = page.getByRole('button', { name: '设置', exact: true });
    await settings.click();
    await dialog.getByRole('radio', { name: '静音' }).click();
    await dialog.getByRole('radio', { name: '静音', checked: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).click();
    await petButton.click();
    await pet.getByText('你好。你可以按自己的安排查看和更新进度。').waitFor();
    await settings.click();
    await dialog.getByRole('radio', { name: '隐藏' }).click();
    await dialog.getByRole('radio', { name: '隐藏', checked: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).click();
    await pet.waitFor({ state: 'hidden' });
    await page.reload();
    await settings.waitFor();
    assert.equal(await pet.count(), 0);
    await settings.click();
    await dialog.getByRole('radio', { name: '隐藏', checked: true }).waitFor();
    await dialog.getByRole('radio', { name: '开启' }).click();
    await dialog.getByRole('radio', { name: '开启', checked: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭' }).click();
    await pet.waitFor();
    console.log('AC10 browser controls and preference persistence pass');
    assert.equal(await pet.evaluate(panel => getComputedStyle(panel).transitionDuration), '0s');
    for (const [width, columns] of [[1440, 4], [768, 2], [390, 1], [320, 1]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(origin + '/#jobs');
      await card.waitFor();
      const actual = await page.locator('.cards').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length);
      assert.equal(actual, columns, 'job card columns at ' + width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'job board horizontal overflow at ' + width);
      if ([1440, 390].includes(width)) await page.screenshot({ path: out + '/jobs-' + width + '.png', fullPage: true });
      await page.getByRole('link', { name: '我的进度' }).click();
      await page.locator('.applications').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'progress horizontal overflow at ' + width);
      if ([1440, 390].includes(width)) await page.screenshot({ path: out + '/progress-' + width + '.png', fullPage: true });
    }
    console.log('AC04 browser flow and AC13 layout/keyboard pass');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
