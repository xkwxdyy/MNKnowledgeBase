// MNKB_PLAYWRIGHT_MODULE and MNKB_BROWSER_EXECUTABLE select the local Playwright and Chromium builds.
import { resolveRuntimePath } from './support/runtime-paths.js';
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(process.env.MNKB_PLAYWRIGHT_MODULE || 'playwright-core')
const browser = await chromium.launch({ executablePath: process.env.MNKB_BROWSER_EXECUTABLE || undefined,
  headless: true, chromiumSandbox: true, args: ['--use-mock-keychain', '--password-store=basic'] })
const first = { bookKey: 'a', bookTitle: '拓扑学', sections: [
  { sectionId: 'intro', title: '第一章 邻域', pinCount: 2, status: '' },
  { sectionId: 'old', title: '旧章节', pinCount: 1, removed: true, status: 'legacy' }] }
const longTitle = '第三章 连续映射在紧集上的性质与应用'.repeat(4)
const second = { bookKey: 'b', bookTitle: '实分析', sections: [{ sectionId: 'compact', title: longTitle, pinCount: 3,
  status: 'complete', targetLabel: '精读', imported: 1, verifiedExisting: 2 }] }
const fixture = [first, second]
const errors = []
try {
  for (const [width, height, theme, touch] of [[780, 565, 'light', false], [375, 600, 'dark', true], [280, 300, 'light', true]]) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: touch })
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    const cdp = await context.newCDPSession(page)
    await cdp.send('Page.enable')
    const commands = []
    cdp.on('Page.frameRequestedNavigation', event => {
      if (event.url.startsWith('mnknowledgebase-comment:')) commands.push(new URL(event.url))
    })
    const file = pathToFileURL(resolveRuntimePath('book-reading-library.html'))
    file.searchParams.set('session', 'current')
    await page.goto(file.href, { waitUntil: 'commit' })
    const el = id => page.locator('#' + id)
    let seq = 0
    async function model(overrides = {}) {
      return page.evaluate(data => window.renderBookLibrary(data), { session: 'current', sequence: ++seq,
        request: '', books: fixture, revision: 'one', busy: false, archiveUnavailable: false, error: '', ...overrides })
    }
    async function lastCommand(action) {
      await page.waitForFunction(() => Boolean(window.renderBookLibrary))
      assert.equal(commands.at(-1)?.hostname, 'bookreading' + action)
      assert.equal(commands.at(-1).searchParams.get('session'), 'current')
      return commands.at(-1).searchParams.get('request')
    }
    await el('refresh').waitFor()
    await page.waitForFunction(() => document.getElementById('refresh').disabled)
    assert.match(await el('empty').textContent(), /正在读取/)
    await model({ request: await lastCommand('refresh') })
    await page.locator('#books button').nth(1).click()
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '实分析')
    assert.match(await el('rows').textContent(), /已导入 · 精读 · 新增 1 条 · 已存在 2 条/)
    const dimensions = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      return { content: document.documentElement.scrollWidth, viewport: innerWidth, text: rect('.row-title').width,
        buttonWidth: rect('.send').width, buttonHeight: rect('.send').height, right: rect('.row-actions').right }
    })
    assert.ok(dimensions.content <= dimensions.viewport && dimensions.right <= width && dimensions.text > 140)
    if (touch) assert.ok(dimensions.buttonHeight >= 44 && dimensions.buttonWidth >= 44)
    await el('filter').fill('邻域')
    assert.equal(await el('title').textContent(), '拓扑学')
    await el('filter').fill('')
    assert.equal(await el('title').textContent(), '实分析')
    await el('removed').click()
    assert.equal(await page.locator('.send').count(), 0)
    assert.match(await el('rows').textContent(), /旧章节/)
    await page.locator('.row-actions button').click()
    await model({ request: await lastCommand('restore'), books: [ { ...first, sections: [first.sections[0], { ...first.sections[1], removed: false }] }, second ] })
    assert.match(await el('empty').textContent(), /暂无已移除/)
    await el('removed').click()
    await page.locator('#book-actions button').click()
    await el('rename').click()
    await el('edit-name').fill('  ')
    await el('edit-save').click()
    assert.match(await el('edit-error').textContent(), /请输入名称/)
    await el('edit-name').fill('新版 & 精读')
    await el('edit-save').click()
    const request = await lastCommand('rename')
    assert.equal(commands.at(-1).searchParams.get('title'), '新版 & 精读')
    assert.ok(await el('edit-name').evaluate(input => input.readOnly))
    await model()
    assert.ok(await el('editor').evaluate(d => d.open))
    assert.ok(await el('edit-save').isDisabled())
    await page.keyboard.press('Escape')
    assert.ok(await el('editor').evaluate(d => d.open))
    await model({ request, error: '写入失败' })
    assert.equal(await el('edit-error').textContent(), '写入失败')
    assert.equal(await el('edit-name').inputValue(), '新版 & 精读')
    await el('edit-save').click()
    const retry = await lastCommand('rename')
    const renamed = [first, { ...second, bookTitle: '新版 & 精读' }]
    await model({ books: renamed, revision: 'two' })
    await model({ request: retry, sequence: seq - 1 })
    assert.ok(!await el('editor').evaluate(d => d.open))
    assert.equal(await el('title').textContent(), '新版 & 精读')
    assert.equal(await model({ session: 'former', books: [], revision: 'obsolete' }), false)
    await page.locator('.row .more').click()
    await el('remove').click()
    assert.match(await el('edit-text').textContent(), /可在「已移除」中恢复/)
    await el('edit-cancel').click()
    assert.ok(!commands.some(url => url.hostname === 'bookreadingremove'))
    await page.clock.install()
    await page.locator('.send').click()
    const timedPicker = await lastCommand('preview')
    assert.equal(commands.at(-1).searchParams.get('revision'), 'two')
    await page.clock.fastForward(8100)
    assert.ok(await el('refresh').isEnabled())
    assert.ok(await page.locator('.send').isDisabled())
    await el('refresh').click()
    await model({ request: await lastCommand('refresh'), busy: true })
    assert.ok(await el('refresh').isEnabled())
    assert.ok(await page.locator('.send').isDisabled())
    await model()
    assert.ok(await page.locator('.send').isEnabled())
    await page.locator('#book-actions button').click()
    await el('rename').click()
    await el('edit-name').fill('断回执后的书名')
    await model({ request: timedPicker, error: '上一章的延迟失败' })
    assert.equal(await el('notice').textContent(), '', 'An old reply must not show its error over a different edit')
    assert.equal(await el('edit-name').inputValue(), '断回执后的书名')
    await el('edit-save').click()
    await page.clock.fastForward(8100)
    assert.equal(await el('edit-name').inputValue(), '断回执后的书名')
    assert.ok(await el('edit-save').isDisabled())
    await el('edit-refresh').click()
    await model({ request: await lastCommand('refresh'), revision: 'three',
      books: [first, { ...second, bookTitle: '断回执后的书名' }] })
    assert.ok(!await el('editor').evaluate(d => d.open))
    assert.equal(await el('title').textContent(), '断回执后的书名')
    await model({ books: [], error: '归档读取失败', archiveUnavailable: true })
    assert.equal(await el('notice').textContent(), '归档读取失败')
    assert.equal(await el('empty').textContent(), '')
    await model({ books: [] })
    assert.match(await el('empty').textContent(), /导入章节预备包后/)

    const sections = Array.from({length: 180}, (_, i) => ({ sectionId: 's' + i, title: '第' + i + '节 正文标题', pinCount: 1, status: '' }))
    const shelf = [{ bookKey: 'long', bookTitle: '长篇教材', sections }]
    await model({ books: shelf, revision: 'list-1' })
    const selectedRow = page.locator('.row').nth(90)
    await selectedRow.scrollIntoViewIfNeeded()
    await selectedRow.locator('.send').focus()
    await page.keyboard.press('Enter')
    await model({ request: await lastCommand('preview'), books: shelf, revision: 'list-1' })
    assert.ok(await selectedRow.locator('.send').evaluate(button => button === document.activeElement),
      'After the picker returns, the keyboard stays on the chapter that opened it')
    await page.keyboard.press('Enter')
    await el('filter').focus()
    await model({ request: await lastCommand('preview'), books: shelf, revision: 'list-1' })
    assert.ok(await el('filter').evaluate(input => input === document.activeElement))
    const readingPosition = await selectedRow.evaluate(row => {
      const range = document.createRange()
      range.selectNodeContents(row.querySelector('.row-title'))
      const selection = getSelection()
      selection.removeAllRanges(); selection.addRange(range)
      return row.getBoundingClientRect().top
    })
    sections[0].status = 'received'
    sections[90].status = 'received'
    await model({ books: shelf, revision: 'list-2' })
    assert.equal(await page.evaluate(() => getSelection().toString()), sections[90].title)
    assert.ok(Math.abs(await selectedRow.evaluate(row => row.getBoundingClientRect().top) - readingPosition) < 2)
    await page.locator('#book-actions button').click()
    await el('rename').click()
    await el('edit-name').fill('本地草稿')
    sections[0].status = 'complete'
    await model({ books: shelf, revision: 'list-3' })
    assert.ok(await el('edit-save').isEnabled(), 'An unrelated receipt preserves a usable draft')
    shelf[0].bookTitle = '他处修改的书名'
    await model({ books: shelf, revision: 'list-4' })
    assert.ok(await el('edit-save').isDisabled())
    await el('edit-refresh').click()
    await model({ request: await lastCommand('refresh'), books: shelf, revision: 'list-4' })
    assert.match(await el('edit-text').textContent(), /他处修改的书名/)
    assert.equal(await el('edit-name').inputValue(), '本地草稿')
    await el('edit-save').click()
    assert.equal(commands.at(-1).searchParams.get('revision'), 'list-4')
    shelf[0].bookTitle = '本地草稿'
    await model({ request: await lastCommand('rename'), books: shelf, revision: 'list-5' })
    sections[90].title = longTitle.repeat(5)
    await model({ books: shelf, revision: 'list-6' })
    await selectedRow.locator('.more').click()
    await el('remove').click()
    const controlsFit = await el('editor').evaluate(dialog => {
      const bounds = dialog.getBoundingClientRect(), save = document.getElementById('edit-save').getBoundingClientRect()
      return save.top >= bounds.top && save.bottom <= bounds.bottom
    })
    assert.ok(controlsFit, 'A long chapter name leaves the confirmation controls visible')
    await el('edit-save').click()
    const longError = '归档读取失败，请核对当前位置。'.repeat(150)
    await model({ request: await lastCommand('remove'), books: shelf, revision: 'list-6', error: longError })
    assert.ok(await el('edit-save').evaluate(button => {
      const r = button.getBoundingClientRect()
      return r.top >= 0 && r.bottom <= innerHeight && document.getElementById('edit-error').scrollHeight >
        document.getElementById('edit-error').clientHeight
    }), 'A long native error remains readable without pushing the dialog actions offscreen')
    await el('edit-cancel').click()
    await model({ books: shelf, error: longError })
    assert.ok(await el('notice').evaluate(node => node.scrollHeight > node.clientHeight &&
      document.querySelector('.sections').getBoundingClientRect().top < innerHeight))
    await model({ books: [{ ...first, sections: [{ ...first.sections[0], pinCount: null }] }] })
    assert.ok(await page.locator('.send').isDisabled())
    assert.ok(await page.locator('.row .more').isEnabled())
    assert.match(await el('rows').textContent(), /清单不完整/)
    const catalog = Array.from({length: 36}, (_, i) => ({ bookKey: 'key' + i, bookTitle: '书目 ' + i, sections: [] }))
    await model({ books: catalog, revision: 'catalog' })
    await page.locator('#books button').last().click()
    await el('filter').fill('书目 0')
    await el('filter').fill('')
    assert.equal(await el('title').textContent(), '书目 35')
    assert.ok(await page.locator('#books [aria-current="true"]').evaluate(node => {
      const outer = node.parentElement.getBoundingClientRect(), r = node.getBoundingClientRect()
      return r.left >= outer.left - 1 && r.right <= outer.right + 1 && r.top >= outer.top - 1 && r.bottom <= outer.bottom + 1
    }), 'The restored book is visible in the scrollable catalog')
    await context.close()
    console.log('PASS', width, height, theme, touch ? 'touch' : 'mouse')
  }
  assert.deepEqual(errors, [])
} finally { await browser.close() }
