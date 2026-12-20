import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, setTestUsername } from './lib/profile-browser.mjs'
import { createServer as createViteServer } from 'vite'
import { createRoomServer } from './room-server.mjs'
import { CHARACTER_IDS } from '../src/game/types.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'artifacts/multiplayer-ui-browser')
mkdirSync(out, { recursive: true })

const rooms = createRoomServer()
const roomAddress = await rooms.listen(0)
const vite = await createViteServer({
  root,
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: `http://127.0.0.1:${roomAddress.port}` }, '/ws': { target: `http://127.0.0.1:${roomAddress.port}`, ws: true } } },
})
await vite.listen()
const address = vite.httpServer?.address()
if (!address || typeof address === 'string') throw new Error('vite did not report a port')
const origin = `http://127.0.0.1:${address.port}`
const browser = await chromium.launch({ headless: true })

async function openExpedition(page, name, character, campaignProgress) {
  await page.goto(origin, { waitUntil: 'networkidle' })
  await setTestUsername(page, name)
  if (campaignProgress) {
    await page.evaluate((progress) => localStorage.setItem('sts-physical-campaign', JSON.stringify(progress)), campaignProgress)
    await page.reload({ waitUntil: 'networkidle' })
  }
  await page.getByRole('button', { name: 'Play online', exact: true }).click()
  const entry = page.locator('.online-entry')
  await entry.waitFor()
  assert.equal(await entry.getByLabel('Your name').count(), 0)
  await entry.locator('.online-character-roster').getByRole('button', { name: character, exact: true }).click()
  return entry
}

/** The parchment's torn edge sits about 4% inside its box; content must stay clear of it. */
async function assertBoardInset(page, board, contents, label) {
  const gaps = await page.locator(board).evaluate((panel, selectors) => {
    const box = panel.getBoundingClientRect()
    return selectors.map((selector) => {
      const content = panel.querySelector(selector).getBoundingClientRect()
      return { selector, left: (content.left - box.left) / box.width, right: (box.right - content.right) / box.width }
    })
  }, contents)
  for (const gap of gaps) assert(gap.left >= 0.04 && gap.right >= 0.04, `${label}: ${gap.selector} runs onto the torn parchment edge: ${JSON.stringify(gap)}`)
}

try {
  for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'landscape-phone', width: 844, height: 390 }]) {
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()
    const browserErrors = []
    page.on('pageerror', (error) => browserErrors.push(String(error)))
    page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(message.text()) })

    const entry = await openExpedition(page, `UI ${viewport.name}`, 'Silent')
    await page.screenshot({ path: join(out, `${viewport.name}-entry.png`) })
    const entryChrome = await entry.evaluate((screen) => {
      const ribbon = screen.querySelector('.ribbon-back')
      const selected = screen.querySelector('.online-character-roster__portrait[aria-pressed="true"]')
      const unselected = screen.querySelector('.online-character-roster__portrait[aria-pressed="false"]')
      const ribbonBox = ribbon?.getBoundingClientRect()
      return {
        ribbonClip: ribbon ? getComputedStyle(ribbon).clipPath : 'none',
        ribbonRed: ribbon ? getComputedStyle(ribbon).backgroundImage.includes('235, 37, 19') : false,
        ribbonVisible: Boolean(ribbonBox && ribbonBox.left >= 0 && ribbonBox.top >= 0 && ribbonBox.right <= innerWidth && ribbonBox.bottom <= innerHeight),
        selected: selected?.getAttribute('aria-label'),
        unselectedBorder: unselected ? getComputedStyle(unselected).borderColor : '',
        selectedBorder: selected ? getComputedStyle(selected).borderColor : '',
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      }
    })
    assert.notEqual(entryChrome.ribbonClip, 'none', `${viewport.name}: back ribbon lost its silhouette`)
    assert(entryChrome.ribbonRed, `${viewport.name}: back ribbon lost its red treatment`)
    assert(entryChrome.ribbonVisible, `${viewport.name}: entry back ribbon leaves the viewport`)
    const entryBack = entry.getByRole('button', { name: 'Back to solo table', exact: true })
    await entryBack.hover()
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(out, `${viewport.name}-entry-back-hover.png`) })
    const entryBackHover = await entryBack.evaluate((button) => ({
      filter: getComputedStyle(button).filter,
      outline: getComputedStyle(button).outlineStyle,
    }))
    assert(entryBackHover.filter.includes('brightness(1.2)') && entryBackHover.filter.includes('drop-shadow'), `${viewport.name}: back hover lost its clean glow: ${JSON.stringify(entryBackHover)}`)
    assert.equal(entryBackHover.outline, 'none', `${viewport.name}: back hover retains the clipped outline`)
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+Tab')
    await page.waitForTimeout(250)
    const entryBackFocus = await entryBack.evaluate((button) => ({
      focusVisible: button.matches(':focus-visible'),
      outline: getComputedStyle(button).outlineStyle,
    }))
    assert(entryBackFocus.focusVisible, `${viewport.name}: keyboard navigation did not focus Back`)
    assert.equal(entryBackFocus.outline, 'none', `${viewport.name}: back focus restores the clipped outline`)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.mouse.move(1, 1)
    await page.keyboard.press('Tab')
    const entryBackReducedRest = await entryBack.evaluate((button) => getComputedStyle(button).boxShadow)
    await page.keyboard.press('Shift+Tab')
    const entryBackReducedFocus = await entryBack.evaluate((button) => ({
      boxShadow: getComputedStyle(button).boxShadow,
      focusVisible: button.matches(':focus-visible'),
    }))
    assert(entryBackReducedFocus.focusVisible && entryBackReducedFocus.boxShadow !== entryBackReducedRest,
      `${viewport.name}: reduced-motion Back loses its keyboard-focus cue`)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.emulateMedia({ forcedColors: 'active' })
    const entryBackForcedFocus = await entryBack.evaluate((button) => ({
      focusVisible: button.matches(':focus-visible'),
      outline: getComputedStyle(button).outlineStyle,
    }))
    assert(entryBackForcedFocus.focusVisible && entryBackForcedFocus.outline !== 'none',
      `${viewport.name}: forced-colors Back loses its keyboard-focus cue`)
    await page.emulateMedia({ forcedColors: 'none' })
    assert.equal(entryChrome.selected, 'Silent', `${viewport.name}: hero strip did not select Silent`)
    assert.notEqual(entryChrome.unselectedBorder, entryChrome.selectedBorder, `${viewport.name}: all entry heroes look selected`)
    assert(!entryChrome.overflow, `${viewport.name}: entry overflows horizontally`)
    await assertBoardInset(page, '.online-entry__panel', ['.online-character-roster', '.online-entry__actions'], `${viewport.name} entry`)
    const boardNotices = await page.locator('.online-entry__panel').evaluate((panel) => {
      const error = panel.appendChild(Object.assign(document.createElement('p'), { className: 'online-error', textContent: 'Room not found' }))
      const chip = panel.appendChild(Object.assign(document.createElement('span'), { className: 'connection connection--reconnecting', textContent: 'Link: reconnecting' }))
      const result = { error: getComputedStyle(error).color, chip: getComputedStyle(chip).backgroundColor }
      error.remove(); chip.remove()
      return result
    })
    assert.equal(boardNotices.error, 'rgb(255, 194, 176)', `${viewport.name}: room errors lost their parchment-readable colour`)
    assert.equal(boardNotices.chip, 'rgba(20, 14, 10, 0.72)', `${viewport.name}: connection chip lost its dark backing on the board`)

    await entry.getByRole('button', { name: 'Back to solo table', exact: true }).click()
    await page.getByRole('button', { name: 'Single Player', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Single Player', exact: true }).click()
    await page.getByRole('button', { name: 'Custom', exact: true }).click()
    const customBack = await page.locator('.start-menu__run-options .ribbon-back').evaluate((button) => ({
      clip: getComputedStyle(button).clipPath,
      red: getComputedStyle(button).backgroundImage.includes('235, 37, 19'),
    }))
    assert.notEqual(customBack.clip, 'none', `${viewport.name}: Custom Back lost its ribbon silhouette`)
    assert(customBack.red, `${viewport.name}: Custom Back retained its old brown treatment`)

    const entryAgain = await openExpedition(page, `Room ${viewport.name}`, 'Ironclad', {
      version: 1,
      characters: { ironclad: 8, silent: 8, defect: 8, watcher: 8, slime_boss: 8, guardian: 8, hexaghost: 8, hermit: 8 },
      colorless: 3, actIV: 5, unspentMarks: 0, highestAscension: 9, nextRunNumber: 0, finishedRunIds: [],
    })
    await entryAgain.getByRole('button', { name: 'Create room', exact: true }).click()
    const lobby = page.locator('.online-lobby')
    await lobby.waitFor()
    await page.waitForFunction(() => document.querySelector('.online-lobby__start')?.disabled === false)
    await page.screenshot({ path: join(out, `${viewport.name}-lobby.png`) })
    const lobbyChrome = await lobby.evaluate((screen) => {
      const panel = screen.querySelector('.online-lobby__table')
      const roster = screen.querySelector('.online-character-roster')
      const ribbon = screen.querySelector('.ribbon-back')
      const panelBox = panel?.getBoundingClientRect()
      const ascension = screen.querySelector('.online-lobby__ascension').getBoundingClientRect()
      const portraits = [...roster.querySelectorAll('button')].map((button) => button.getBoundingClientRect())
      const ribbonBox = ribbon?.getBoundingClientRect()
      const clearOfPanel = (selector) => {
        const box = screen.querySelector(selector)?.getBoundingClientRect()
        return Boolean(box && panelBox && (box.top >= panelBox.bottom || box.bottom <= panelBox.top || box.left >= panelBox.right || box.right <= panelBox.left))
      }
      return {
        seats: screen.querySelectorAll('.online-seat').length,
        roster: roster?.querySelectorAll('button').length,
        selected: roster?.querySelector('[aria-pressed="true"]')?.getAttribute('aria-label'),
        ribbonClip: ribbon ? getComputedStyle(ribbon).clipPath : 'none',
        ribbonVisible: Boolean(ribbonBox && ribbonBox.left >= 0 && ribbonBox.top >= 0 && ribbonBox.right <= innerWidth && ribbonBox.bottom <= innerHeight),
        ascensionAboveRoster: panelBox.bottom <= ascension.top &&
          portraits.every((portrait) => portrait.top >= ascension.bottom && portrait.bottom <= innerHeight),
        ribbonClear: clearOfPanel('.ribbon-back'),
        controlsClear: ['.online-lobby__ascension', '.online-character-roster', '.online-lobby__start', '.online-lobby__toolbar'].filter((selector) => !clearOfPanel(selector)),
        fits: screen.scrollHeight <= screen.clientHeight + 1,
        withinViewport: Boolean(panelBox && panelBox.left >= -1 && panelBox.right <= innerWidth + 1),
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
        scrollTop: screen.scrollTop,
      }
    })
    assert.equal(lobbyChrome.seats, 4, `${viewport.name}: party staging lost seats`)
    await assertBoardInset(page, '.online-lobby__table', ['.online-lobby__code', '.online-lobby__seats'], `${viewport.name} lobby`)
    await lobby.getByRole('button', { name: 'Settings', exact: true }).click()
    const settingsDialog = page.locator('dialog.settings-dialog[open]')
    await settingsDialog.waitFor()
    const settingsChrome = await settingsDialog.evaluate((dialog) => ({
      title: getComputedStyle(dialog.querySelector('h2')).color,
      keys: [...dialog.querySelectorAll('nav button, .settings-action button')].map((button) => getComputedStyle(button).clipPath),
      rows: [...dialog.querySelectorAll('.settings-toggle, .settings-action')].map((row) => ({ color: getComputedStyle(row).color, width: row.getBoundingClientRect().width / row.parentElement.getBoundingClientRect().width })),
    }))
    assert(settingsChrome.rows.length > 0 && settingsChrome.rows.every((row) => row.color === 'rgb(255, 248, 234)' && row.width > 0.95), `${viewport.name}: lobby rules leak into Settings rows: ${JSON.stringify(settingsChrome.rows)}`)
    assert.equal(settingsChrome.title, 'rgb(255, 220, 96)', `${viewport.name}: lobby Settings title lost the board gold`)
    assert(settingsChrome.keys.length > 0 && settingsChrome.keys.every((clip) => clip === 'none'), `${viewport.name}: lobby Settings keys picked up the stone-key skin: ${settingsChrome.keys}`)
    await settingsDialog.getByRole('button', { name: 'Back', exact: true }).click()
    await settingsDialog.waitFor({ state: 'detached' })
    assert.equal(lobbyChrome.roster, CHARACTER_IDS.length, `${viewport.name}: party character strip lost heroes`)
    assert.equal(lobbyChrome.selected, 'Ironclad', `${viewport.name}: lobby selection diverged from the room`)
    assert.notEqual(lobbyChrome.ribbonClip, 'none', `${viewport.name}: lobby leave ribbon lost its silhouette`)
    assert(lobbyChrome.ribbonVisible, `${viewport.name}: lobby leave ribbon leaves the viewport`)
    assert(lobbyChrome.ascensionAboveRoster, `${viewport.name}: Ascension must sit between the party board and the portraits`)
    assert(lobbyChrome.ribbonClear, `${viewport.name}: lobby leave ribbon overlaps the party table`)
    assert(lobbyChrome.withinViewport && !lobbyChrome.overflow, `${viewport.name}: lobby does not fit its viewport`)
    assert.equal(lobbyChrome.scrollTop, 0, `${viewport.name}: lobby retained stale form scroll`)
    assert(lobbyChrome.fits, `${viewport.name}: the party lobby has to be scrolled`)
    assert.deepEqual(lobbyChrome.controlsClear, [], `${viewport.name}: lobby controls overlap the party board`)

    const errorClear = await lobby.evaluate((screen) => {
      const alerts = screen.appendChild(Object.assign(document.createElement('div'), { className: 'online-lobby__alerts' }))
      for (const text of ['The room server rejected that change. Try again in a moment.', 'Microphone access was denied.'])
        alerts.appendChild(Object.assign(document.createElement('p'), { className: 'online-error', textContent: text }))
      const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
      const [room, voice] = [...alerts.children].map((error) => error.getBoundingClientRect())
      const overlaps = ['.online-lobby__toolbar', '.online-lobby__copy', '.online-lobby__ascension', '.online-character-roster', '.online-lobby__start', '.ribbon-back']
        .filter((selector) => intersects(alerts.getBoundingClientRect(), screen.querySelector(selector).getBoundingClientRect()))
      if (intersects(room, voice)) overlaps.push('errors stack on each other')
      alerts.remove()
      return overlaps
    })
    assert.deepEqual(errorClear, [], `${viewport.name}: lobby errors cover the lobby controls`)
    const captionOverlaps = await lobby.evaluate((screen) => {
      const caption = screen.appendChild(Object.assign(document.createElement('p'), { className: 'online-lobby__status', textContent: 'Maximilian_Hexaghost starts the run' }))
      const box = caption.getBoundingClientRect()
      const overlaps = ['.online-lobby__ascension', '.online-character-roster', '.online-lobby__start'].filter((selector) => {
        const other = screen.querySelector(selector).getBoundingClientRect()
        return box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top
      })
      if (caption.scrollWidth > caption.clientWidth + 1) overlaps.push('caption text overflows')
      caption.remove()
      return overlaps
    })
    assert.deepEqual(captionOverlaps, [], `${viewport.name}: the start status caption covers the lobby controls`)
    const runSettings = lobby.locator('.online-lobby__settings')
    await runSettings.locator(':scope > summary').click()
    await page.keyboard.press('Escape')
    assert.equal(await runSettings.evaluate((details) => details.open), false, `${viewport.name}: Escape leaves run settings open`)
    await runSettings.locator(':scope > summary').click()
    await page.mouse.click(5, Math.round(viewport.height / 2))
    assert.equal(await runSettings.evaluate((details) => details.open), false, `${viewport.name}: an outside click leaves run settings open`)
    await lobby.locator('.online-lobby__settings > summary').click()
    const createdRoom = [...rooms.store.rooms.values()].find((candidate) => candidate.seats.some((seat) => seat.name === `Room ${viewport.name}`))
    assert.equal(await lobby.getByLabel('Ascension', { exact: true }).locator('option').count(), 10,
      `${viewport.name}: solo Ascension unlock was not shared with the room: ${JSON.stringify(createdRoom?.seats[0]?.campaignUnlocks)}`)
    const ascensionSelect = lobby.getByLabel('Ascension', { exact: true })
    const startButton = lobby.getByRole('button', { name: 'Enter the Spire', exact: true })
    assert.equal(await startButton.isEnabled(), true, `${viewport.name}: Start was not ready before lobby edits`)
    const startFilter = await startButton.evaluate((button) => getComputedStyle(button).filter)
    assert.equal(await lobby.locator('.online-lobby__ascension-step[aria-label="Decrease Ascension"]').isDisabled(), true, `${viewport.name}: Ascension could step below 0`)
    let releaseAscension
    const ascensionGate = new Promise((resolve) => { releaseAscension = resolve })
    await page.route('**/api/rooms/*/ascension', async (route) => { await ascensionGate; await route.continue() })
    const increase = lobby.getByRole('button', { name: 'Increase Ascension' })
    await increase.click()
    await page.waitForFunction(() => document.querySelector('.online-lobby__start')?.getAttribute('aria-busy') === 'true')
    assert.equal(await startButton.isDisabled(), true, `${viewport.name}: pending Ascension change permits starting the run`)
    assert.equal(await startButton.evaluate((button) => getComputedStyle(button).filter), startFilter,
      `${viewport.name}: pending Ascension change flashes the Start button`)
    await page.screenshot({ path: join(out, `${viewport.name}-lobby-pending-ascension.png`) })
    await increase.click()
    releaseAscension()
    await page.waitForFunction(() => document.querySelector('.online-lobby__ascension select')?.value === '2')
    await page.unroute('**/api/rooms/*/ascension')
    await lobby.getByRole('button', { name: 'Decrease Ascension' }).click()
    await lobby.getByRole('button', { name: 'Decrease Ascension' }).click()
    await page.waitForFunction(() => document.querySelector('.online-lobby__ascension select')?.value === '0')
    assert.equal(await ascensionSelect.inputValue(), '0')
    let releaseCharacter
    const characterGate = new Promise((resolve) => { releaseCharacter = resolve })
    await page.route('**/api/rooms/*/character', async (route) => { await characterGate; await route.continue() })
    await lobby.locator('.online-character-roster').getByRole('button', { name: 'Silent', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.online-lobby__start')?.getAttribute('aria-busy') === 'true')
    assert.equal(await startButton.isDisabled(), true, `${viewport.name}: pending character change permits starting the run`)
    assert.equal(await startButton.evaluate((button) => getComputedStyle(button).filter), startFilter,
      `${viewport.name}: pending character change flashes the Start button`)
    await page.screenshot({ path: join(out, `${viewport.name}-lobby-pending-character.png`) })
    releaseCharacter()
    await page.waitForFunction(() => document.querySelector('.online-character-roster__portrait[aria-pressed="true"]')?.getAttribute('aria-label') === 'Silent')
    await page.unroute('**/api/rooms/*/character')
    await lobby.locator('.online-lobby__settings > summary').click()
    await lobby.getByText('Run mode · Standard', { exact: true }).click()
    assert.equal(await lobby.getByLabel('Starting Act').locator('option[value="4"]').isDisabled(), false, `${viewport.name}: Act IV stayed locked in multiplayer`)

    await lobby.getByRole('button', { name: 'Enter the Spire', exact: true }).click()
    await page.getByRole('button', { name: 'Start standard campaign', exact: true }).click()
    await page.getByRole('heading', { name: 'Neow’s Blessing', exact: true }).waitFor()
    assert(createdRoom.run.itemDecks.colorless.length > 0, `${viewport.name}: unlocked colorless cards stayed absent from multiplayer`)
    await context.close()
    assert.deepEqual(browserErrors, [], `${viewport.name}: browser errors\n${browserErrors.join('\n')}`)
    console.log(`✓ multiplayer ${viewport.name}`)
  }
} finally {
  await browser.close()
  await vite.close()
  await rooms.close()
}
