/**
 * Browser end-to-end verification for the Tamagotchi refactor (acceptance
 * checks A1–A5 + the A4 hatch race).
 *
 *   npm run verify:e2e
 *
 * The script:
 *   1. starts the Vite dev server as this script's own child process and tears
 *      its PID tree down afterwards,
 *   2. launches the installed system Chrome/Edge via playwright-core with
 *      SwiftShader WebGL (runs headless without a GPU),
 *   3. drives the real page through window.tamagotchiGame (the same code path
 *      the UI buttons use) and asserts the A1–A5 invariants,
 *   4. writes screenshots + verification-report/e2e-report.json.
 *
 * Override the browser with CHROME_PATH=/path/to/chrome.exe and the port with
 * VERIFY_PORT=5199.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, execSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const reportDir = path.join(repoRoot, 'verification-report')
const shotDir = path.join(reportDir, 'shots')
fs.mkdirSync(shotDir, { recursive: true })

const PORT = Number(process.env.VERIFY_PORT || 5199)
const BASE_URL = `http://127.0.0.1:${PORT}/`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const checks = []
function record(id, title, assertion) {
    try {
        const detail = assertion()
        checks.push({ id, title, status: 'PASS', detail: detail ?? null })
        console.log(`  ✓ ${id} ${title}`)
    } catch (error) {
        checks.push({ id, title, status: 'FAIL', error: error.message })
        console.error(`  ✗ ${id} ${title} — ${error.message}`)
    }
}

const EXPECTED_GIFT_ORDER = ['#ffaec9']
const EXPECTED_ROBOT_ORDER = [
    '#ffb3ba', '#bae1ff', '#ffffba', '#baffc9', '#ffd9ba', '#e0bbff',
    '#ffb3ba', '#bae1ff', '#ffffba', '#baffc9', '#ffd9ba', '#e0bbff',
    '#ffb3ba', '#bae1ff', '#ffffba', '#baffc9', '#ffd9ba', '#e0bbff',
    '#ffb3ba'
]

function findBrowserExecutable() {
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
        return process.env.CHROME_PATH
    }
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ]
    return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

function startDevServer() {
    const viteBin = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js')
    const logStream = fs.createWriteStream(path.join(reportDir, 'vite-dev.log'))
    const server = spawn(process.execPath, [
        viteBin, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'
    ], {
        cwd: repoRoot,
        env: { ...process.env, FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe']
    })
    server.stdout.on('data', (chunk) => logStream.write(chunk))
    server.stderr.on('data', (chunk) => logStream.write(chunk))
    server.on('exit', (code, signal) => {
        logStream.write(`\n[vite] process exited code=${code} signal=${signal}\n`)
    })
    return server
}

async function assertServedAppIsOurs() {
    // On a shared machine another workspace may hold the same port. Make sure
    // the server we are about to drive is THIS repository's index.html.
    const response = await fetch(BASE_URL)
    const html = await response.text()
    if (!html.includes('data-ui="deployButton"') || !html.includes('./script.js')) {
        throw new Error(`Server at ${BASE_URL} is not this repo's Tamagotchi app (port collision?). Set VERIFY_PORT to a free port.`)
    }
}

function stopDevServer(server) {
    if (!server) return
    if (process.platform === 'win32' && server.pid) {
        // Only terminate the PID tree we spawned ourselves (vite + workers).
        try {
            execSync(`taskkill /PID ${server.pid} /T /F`, { stdio: 'ignore' })
        } catch {
            /* already gone */
        }
    }
    try { server.kill('SIGTERM') } catch { /* noop */ }
}

async function waitForServer(timeoutMs = 45000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
        try {
            const response = await fetch(BASE_URL)
            if (response.ok) return
        } catch {
            /* not up yet */
        }
        await sleep(400)
    }
    throw new Error(`Vite dev server did not become ready at ${BASE_URL}`)
}

async function attachErrorCollectors(page, label, bag) {
    page.on('console', (message) => {
        if (message.type() === 'error') {
            bag.consoleErrors.push({ label, text: message.text(), location: message.location()?.url ?? '' })
        }
    })
    page.on('pageerror', (error) => {
        bag.pageErrors.push({ label, message: error.message })
    })
}

async function openPage(context, bag, label, initScript) {
    const page = await context.newPage()
    await attachErrorCollectors(page, label, bag)
    if (initScript) {
        await page.addInitScript(initScript)
    }
    await page.goto(BASE_URL, { waitUntil: 'load', timeout: 30000 })
    await page.waitForFunction(() => Boolean(window.tamagotchiGame), null, { timeout: 20000 })
    await page.waitForFunction(
        () => window.tamagotchiGame.getState().box.modelInScene === true,
        null,
        { timeout: 30000 }
    )
    return page
}

const getState = (page) => page.evaluate(() => window.tamagotchiGame.getState())
const shot = (page, name) => shotDir ? page.screenshot({ path: path.join(shotDir, name) }) : null

// Spawn `count` wastes at explicit spread positions (deterministic, no
// placement rejections and no dependence on the random placement loop).
async function spawnAtPositions(page, count, baseZ = 3) {
    return page.evaluate(({ count, baseZ }) => {
        const game = window.tamagotchiGame
        const T = game.THREE
        const uuids = []
        for (let i = 0; i < count; i += 1) {
            const position = new T.Vector3((i - (count - 1) / 2) * 1.7, 0.25, baseZ + (i % 2) * 0.9)
            uuids.push(...game.spawnWaste(1, { position }))
        }
        return uuids
    }, { count, baseZ })
}

const browserErrors = { consoleErrors: [], pageErrors: [] }
let browser
let server

try {
    const executablePath = findBrowserExecutable()
    if (!executablePath) {
        throw new Error('No Chrome/Edge executable found; set CHROME_PATH to a browser binary.')
    }
    console.log(`Using browser: ${executablePath}`)

    server = startDevServer()
    await waitForServer()
    await assertServedAppIsOurs()
    console.log(`Dev server ready at ${BASE_URL} (verified this repo's app)\n`)

    const { chromium } = await import('playwright-core')
    browser = await chromium.launch({
        executablePath,
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist',
            '--disable-dev-shm-usage'
        ]
    })

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    // Accelerate only the 8s hatch delay for verification pages. The waste
    // interval is configured per page below so manual assertions are exact.
    await context.addInitScript(() => {
        window.__PET_HATCH_DELAY_MS = 250
    })

    // ------------------------------------------------------------------
    // Page 1: gift box palette (A1 gift order + rendered gift frame)
    // ------------------------------------------------------------------
    console.log('--- Page 1: gift box palette ---')
    const giftPage = await openPage(context, browserErrors, 'gift')
    await sleep(800) // let the embedded texture + first frames render

    const giftState = await getState(giftPage)
    const giftIntegrity = await giftPage.evaluate(() => window.tamagotchiGame.checkPaletteIntegrity())
    await shot(giftPage, '00-gift-box-palette.png')

    record('E2E-A1-gift-order', 'Gift box shared pipeline: slot 0 = #ffaec9, clones intact, sources untouched', () => {
        if (JSON.stringify(giftState.box.paletteOrder) !== JSON.stringify(EXPECTED_GIFT_ORDER)) {
            throw new Error(`gift order ${JSON.stringify(giftState.box.paletteOrder)}`)
        }
        if (giftState.box.meshCount !== 1) throw new Error(`gift meshCount=${giftState.box.meshCount}`)
        if (!giftIntegrity.ok) throw new Error(`palette integrity: ${giftIntegrity.problems.join('; ')}`)
        return { order: giftState.box.paletteOrder }
    })

    // ------------------------------------------------------------------
    // Page 2: full hatch -> robot palette (A1) + waste lifecycle (A2/A5)
    // Waste interval disabled (10 min) so manual spawn counts are exact.
    // ------------------------------------------------------------------
    console.log('\n--- Page 2: hatch, robot palette, waste recycling ---')
    const petPage = await openPage(context, browserErrors, 'pet', () => {
        window.__PET_WASTE_INTERVAL_MS = 600000
    })

    const deployStarted = await petPage.evaluate(() => window.tamagotchiGame.deploy())
    if (deployStarted !== true) throw new Error('initial deploy() did not start the hatch')

    await petPage.waitForFunction(
        () => window.tamagotchiGame.getState().robot.modelInScene === true,
        null,
        { timeout: 45000 }
    )
    await sleep(1500) // let palette application, controller and rendered frames settle

    const petState = await getState(petPage)
    const petIntegrity = await petPage.evaluate(() => window.tamagotchiGame.checkPaletteIntegrity())
    const modelsAfterHatch = await petPage.evaluate(() => window.tamagotchiGame.countModelsInScene())
    const renderCalls = await petPage.evaluate(() =>
        window.tamagotchiGame.experience.renderer.instance.info.render.calls)
    await shot(petPage, '01-robot-palette.png')

    record('E2E-A1-robot-order', 'Robot shared pipeline: 6-colour palette cycles over 19 traversal slots', () => {
        if (JSON.stringify(petState.robot.paletteOrder) !== JSON.stringify(EXPECTED_ROBOT_ORDER)) {
            throw new Error(`robot order mismatch: ${JSON.stringify(petState.robot.paletteOrder)}`)
        }
        if (petState.robot.meshCount !== 19) throw new Error(`robot meshCount=${petState.robot.meshCount}`)
        if (!petIntegrity.ok) throw new Error(`palette integrity: ${petIntegrity.problems.join('; ')}`)
        if (renderCalls <= 0) throw new Error('renderer reported zero draw calls on last frame')
        return { slots: petState.robot.paletteOrder.length, renderCalls }
    })

    record('E2E-A4-hatch-cleanup', 'Completed hatch: box released, exactly one robot in scene', () => {
        if (modelsAfterHatch.robotRoots !== 1) throw new Error(`robotRoots=${modelsAfterHatch.robotRoots}`)
        if (modelsAfterHatch.boxRoots !== 0) throw new Error(`boxRoots=${modelsAfterHatch.boxRoots}`)
        if (petState.box.modelInScene !== false) throw new Error('box model still in scene')
        if (petState.box.hasHatched !== true) throw new Error('box.hasHatched not set')
        if ((petState.box.disposedResources?.materials ?? 0) < 1) {
            throw new Error(`box materials not disposed: ${JSON.stringify(petState.box.disposedResources)}`)
        }
        return modelsAfterHatch
    })

    // A2: 5 wastes -> shared geometry + 5 independent materials.
    const spawned5 = await spawnAtPositions(petPage, 5, 3)
    await petPage.waitForFunction(
        (expected) => window.tamagotchiGame.getState().pet.waste.wasteCount === expected,
        5,
        { timeout: 10000 }
    )
    const wasteState5 = await getState(petPage)
    await shot(petPage, '02-waste-spawned.png')

    record('E2E-A2-share-resources', '5 wastes share one geometry with 5 independent cloned materials', () => {
        if (spawned5.length !== 5) throw new Error(`only ${spawned5.length} wastes spawned`)
        const w = wasteState5.pet.waste
        if (w.wasteCount !== 5) throw new Error(`wasteCount=${w.wasteCount}`)
        if (w.allMeshesShareGeometry !== true) throw new Error('not all wastes share geometry')
        if (w.uniqueMaterialCount !== 5) throw new Error(`uniqueMaterialCount=${w.uniqueMaterialCount}`)
        return { geometryUuid: w.geometryUuid, uniqueMaterialCount: w.uniqueMaterialCount }
    })

    const cleanedCount = await petPage.evaluate(() => window.tamagotchiGame.cleanWaste())
    await petPage.waitForFunction(
        () => window.tamagotchiGame.getState().pet.waste.wasteCount === 0,
        null,
        { timeout: 10000 }
    )
    const afterClean = await getState(petPage)

    record('E2E-A2-clean-releases-materials', 'Clean removes wastes and disposes materials; shared geometry survives', () => {
        if (cleanedCount !== 5) throw new Error(`cleanWaste returned ${cleanedCount}`)
        const w = afterClean.pet.waste
        if (w.disposedMaterialCount < 5) throw new Error(`disposedMaterialCount=${w.disposedMaterialCount}`)
        if (w.geometryDisposeCount !== 0) throw new Error(`geometry disposed during clean: ${w.geometryDisposeCount}`)
        return { disposedMaterialCount: w.disposedMaterialCount, geometryDisposeCount: w.geometryDisposeCount }
    })

    await spawnAtPositions(petPage, 2, 4.5)
    await petPage.waitForFunction(
        () => window.tamagotchiGame.getState().pet.waste.wasteCount === 2,
        null,
        { timeout: 10000 }
    )
    const afterReuse = await getState(petPage)
    await shot(petPage, '03-waste-reused-geometry.png')
    await petPage.evaluate(() => window.tamagotchiGame.cleanWaste())

    record('E2E-A2-geometry-reuse', 'New waste after clean reuses the SAME shared geometry UUID', () => {
        if (afterReuse.pet.waste.geometryUuid !== afterClean.pet.waste.geometryUuid) {
            throw new Error('geometry UUID changed after clean')
        }
        if (afterReuse.pet.waste.allMeshesShareGeometry !== true) throw new Error('reused geometry not shared')
        return { geometryUuid: afterReuse.pet.waste.geometryUuid }
    })

    // A5: death cleans waste + materials but keeps geometry; destroy releases once.
    await spawnAtPositions(petPage, 4, 3.2)
    await petPage.waitForFunction(
        () => window.tamagotchiGame.getState().pet.waste.wasteCount === 4,
        null,
        { timeout: 10000 }
    )
    const beforeDeath = await getState(petPage)
    await petPage.evaluate(() => window.tamagotchiGame.killPet())
    await petPage.waitForFunction(() => window.tamagotchiGame.getState().pet.alive === false, null, { timeout: 5000 })
    await petPage.waitForFunction(
        () => window.tamagotchiGame.getState().pet.waste.wasteCount === 0,
        null,
        { timeout: 5000 }
    )
    const afterDeath = await getState(petPage)
    await shot(petPage, '05-after-death-cleanup.png')

    record('E2E-A5-death-cleanup', 'Death removes waste and disposes materials; shared geometry is retained', () => {
        const expectedDisposed = beforeDeath.pet.waste.disposedMaterialCount + 4
        if (afterDeath.pet.waste.disposedMaterialCount < expectedDisposed) {
            throw new Error(`disposedMaterialCount ${afterDeath.pet.waste.disposedMaterialCount} < ${expectedDisposed}`)
        }
        if (afterDeath.pet.waste.geometryDisposeCount !== 0) throw new Error('geometry disposed at death')
        return { disposedMaterialCount: afterDeath.pet.waste.disposedMaterialCount }
    })

    const postDeathWaste = await spawnAtPositions(petPage, 1, 3.6)
    record('E2E-A5-geometry-usable-after-death', 'Shared geometry still creates waste after death cleanup', () => {
        if (postDeathWaste.length !== 1) throw new Error('spawn after death failed')
        return { spawnedUuid: postDeathWaste[0] }
    })
    await petPage.evaluate(() => window.tamagotchiGame.cleanWaste())

    await petPage.evaluate(() => window.tamagotchiGame.destroyController())
    const destroyedState = await getState(petPage)
    await petPage.evaluate(() => window.tamagotchiGame.destroyController()) // must be idempotent
    const afterSecondDestroy = await getState(petPage)

    record('E2E-destroy-once', 'Controller destroy releases geometry/template exactly once; repeat destroy safe', () => {
        const w = destroyedState.pet.waste
        if (destroyedState.pet.destroyed !== true) throw new Error('controller not marked destroyed')
        if (w.geometryDisposeCount !== 1) throw new Error(`geometryDisposeCount=${w.geometryDisposeCount}`)
        if (w.templateDisposeCount !== 1) throw new Error(`templateDisposeCount=${w.templateDisposeCount}`)
        if (afterSecondDestroy.pet.waste.geometryDisposeCount !== 1) throw new Error('second destroy released geometry again')
        return { geometryDisposeCount: w.geometryDisposeCount, templateDisposeCount: w.templateDisposeCount }
    })

    // ------------------------------------------------------------------
    // Page 3: A3 — reset restarts the REAL accelerated spawn interval and
    // waste appears again automatically (not via the manual bridge).
    // ------------------------------------------------------------------
    console.log('\n--- Page 3: A3 reset -> real interval respawn ---')
    const respawnPage = await openPage(context, browserErrors, 'respawn', () => {
        window.__PET_WASTE_INTERVAL_MS = 700
    })
    await respawnPage.evaluate(() => window.tamagotchiGame.deploy())
    await respawnPage.waitForFunction(
        () => window.tamagotchiGame.getState().robot.modelInScene === true,
        null,
        { timeout: 45000 }
    )
    await sleep(1200) // let the first interval tick create background waste
    await respawnPage.evaluate(() => window.tamagotchiGame.cleanWaste())

    const resetResult = await respawnPage.evaluate(() => window.tamagotchiGame.resetPet())
    if (resetResult.phase !== 'pet') throw new Error(`unexpected reset phase ${JSON.stringify(resetResult)}`)

    await respawnPage.waitForFunction(
        () => window.tamagotchiGame.getState().pet.waste.wasteCount >= 1,
        null,
        { timeout: 9000 }
    )
    const afterReset = await getState(respawnPage)
    await shot(respawnPage, '04-waste-after-reset.png')

    record('E2E-A3-reset-respawn', 'After reset the real spawn interval creates visible waste on shared geometry', () => {
        if (afterReset.pet.alive !== true) throw new Error('pet not alive after reset')
        if (afterReset.pet.waste.wasteCount < 1) throw new Error('no waste spawned after reset')
        if (afterReset.pet.waste.geometryDisposeCount !== 0) throw new Error('geometry disposed across reset')
        return { wasteCount: afterReset.pet.waste.wasteCount, geometryUuid: afterReset.pet.waste.geometryUuid }
    })
    await respawnPage.evaluate(() => window.tamagotchiGame.cleanWaste())

    // ------------------------------------------------------------------
    // Page 4: A4 race — repeated deploy + reset before/during hatch
    // ------------------------------------------------------------------
    console.log('\n--- Page 4: A4 hatch race (duplicate deploy + reset) ---')
    const racePage = await openPage(context, browserErrors, 'race')

    const burst = await racePage.evaluate(() => {
        const game = window.tamagotchiGame
        const first = game.deploy()
        const repeated = game.triggerDeployRepeatedly(5)
        // Exercise the real DOM button listeners too. The deploy host is
        // disabled after the first trigger; host.click() still dispatches the
        // click our script listener handles (same surface automation uses).
        document.querySelector('[data-ui="deployButton"]').click()
        // Reset during the 250ms pre-animation delay.
        document.querySelector('[data-ui="resetButton"]').click()
        return { first, repeated }
    })

    await sleep(450) // Hatch clip (~1s) is playing: fire the race again mid-animation
    await racePage.evaluate(() => {
        const game = window.tamagotchiGame
        game.deploy()
        document.querySelector('[data-ui="resetButton"]').click()
        document.querySelector('[data-ui="deployButton"]').click()
    })

    await racePage.waitForFunction(
        () => window.tamagotchiGame.getState().robot.modelInScene === true,
        null,
        { timeout: 45000 }
    )
    await sleep(2500) // allow any stale finish/load callbacks to settle

    const raceState = await getState(racePage)
    const raceModels = await racePage.evaluate(() => window.tamagotchiGame.countModelsInScene())
    const raceIntegrity = await racePage.evaluate(() => window.tamagotchiGame.checkPaletteIntegrity())
    await shot(racePage, '06-race-single-robot.png')

    record('E2E-A4-race-single-robot', 'Repeated deploy + reset during hatch -> exactly one robot, box released', () => {
        if (burst.first !== true) throw new Error(`first deploy returned ${burst.first}`)
        if (!burst.repeated.every((value) => value === false)) {
            throw new Error(`repeat triggers were not all rejected: ${JSON.stringify(burst.repeated)}`)
        }
        if (raceModels.robotRoots !== 1) throw new Error(`robotRoots=${raceModels.robotRoots} (expected 1)`)
        if (raceModels.boxRoots !== 0) throw new Error(`boxRoots=${raceModels.boxRoots} (expected 0)`)
        if (raceState.box.modelInScene !== false) throw new Error('box model residual in scene')
        if (raceState.box.hasHatched !== true) throw new Error('hatch did not complete')
        if ((raceState.box.disposedResources?.materials ?? 0) < 1) {
            throw new Error(`box materials not released: ${JSON.stringify(raceState.box.disposedResources)}`)
        }
        if (!raceState.robot.modelInScene || !raceState.robot.hasController) {
            throw new Error('robot/controller missing after race')
        }
        if (!raceIntegrity.ok) throw new Error(`palette integrity: ${raceIntegrity.problems.join('; ')}`)
        return { burst, raceModels, disposedResources: raceState.box.disposedResources }
    })

    await sleep(1000)
    await context.close()
    await browser.close()
    browser = null
} catch (error) {
    console.error('\nE2E harness error:', error.stack?.split('\n').slice(0, 10).join('\n'))
    checks.push({ id: 'E2E-harness', title: 'harness', status: 'FAIL', error: error.message })
} finally {
    if (browser) await browser.close().catch(() => {})
    stopDevServer(server)
}

// Classify console/page errors: CDN asset failures (Shoelace from jsdelivr
// under a restricted network) are environmental; anything from our app fails.
const environmentalPattern = /cdn\.jsdelivr\.net|shoelace|fontawesome|favicon|net::ERR_|Failed to load resource/i
const appPageErrors = browserErrors.pageErrors
const appConsoleErrors = browserErrors.consoleErrors.filter(
    (entry) => !environmentalPattern.test(`${entry.text} ${entry.location}`)
)

if (appPageErrors.length > 0) {
    checks.push({
        id: 'E2E-console', title: 'No uncaught page errors', status: 'FAIL',
        error: appPageErrors.map((e) => `[${e.label}] ${e.message}`).join('\n')
    })
    console.error('\n  ✗ E2E-console uncaught page errors:')
    appPageErrors.forEach((e) => console.error(`    [${e.label}] ${e.message}`))
} else {
    checks.push({ id: 'E2E-console', title: 'No uncaught page errors', status: 'PASS' })
    console.log('  ✓ E2E-console No uncaught page errors')
}

if (appConsoleErrors.length > 0) {
    checks.push({
        id: 'E2E-console-log', title: 'No app console errors', status: 'FAIL',
        error: appConsoleErrors.map((e) => `[${e.label}] ${e.text} @ ${e.location}`).join('\n')
    })
    console.error('\n  ✗ E2E-console-log app console errors:')
    appConsoleErrors.forEach((e) => console.error(`    [${e.label}] ${e.text} @ ${e.location}`))
} else {
    checks.push({ id: 'E2E-console-log', title: 'No app console errors', status: 'PASS' })
    console.log('  ✓ E2E-console-log No app console errors')
}

const passed = checks.filter((c) => c.status === 'PASS').length
const failed = checks.length - passed
const report = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    browserExecutable: findBrowserExecutable(),
    total: checks.length,
    passed,
    failed,
    checks,
    browserErrors,
    screenshots: fs.existsSync(shotDir)
        ? fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')).map((f) => `verification-report/shots/${f}`)
        : []
}
fs.writeFileSync(path.join(reportDir, 'e2e-report.json'), JSON.stringify(report, null, 2))

console.log(`\n=== E2E Summary: ${passed}/${checks.length} checks passed ===`)
console.log(`Report: verification-report/e2e-report.json`)
console.log(`Screenshots: ${shotDir}`)
if (failed > 0) {
    console.error(`FAILED: ${checks.filter((c) => c.status === 'FAIL').map((c) => c.id).join(', ')}`)
    process.exit(1)
}
