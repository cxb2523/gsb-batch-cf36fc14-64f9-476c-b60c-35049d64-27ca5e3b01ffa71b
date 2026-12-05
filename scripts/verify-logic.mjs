/**
 * Local logic / resource verification for the Tamagotchi palette + waste
 * lifecycle refactor (acceptance checks A1, A2, A3, A5 plus the A4 guard
 * state machine).
 *
 * Runs entirely in Node against the REAL GLB files and the real three.js
 * modules — no browser / GPU required:
 *
 *   npm run verify
 *   node scripts/verify-logic.mjs
 *
 * The browser-level A4 race and rendered visuals are covered by
 * scripts/verify-e2e.mjs (npm run verify:e2e) using the installed system
 * Chrome via playwright-core.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import {
    applyMaterialPalette,
    GIFT_BOX_PALETTE_CONFIG,
    ROBOT_PALETTE_CONFIG
} from '../src/Experience/Utils/MaterialPalette.js'
import WasteManager from '../src/Experience/World/WasteManager.js'
import TamagotchiController from '../src/Experience/World/TamagotchiController.js'
import Box from '../src/Experience/World/Box.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const results = []

async function check(id, title, fn) {
    try {
        await fn()
        results.push({ id, title, status: 'PASS' })
        console.log(`  ✓ ${id} ${title}`)
    } catch (error) {
        results.push({ id, title, status: 'FAIL', error: error.message })
        console.error(`  ✗ ${id} ${title}\n    ${error?.stack?.split('\n').slice(0, 4).join('\n    ')}`)
    }
}

// Parse a GLB in Node. The gift box embeds a texture image which the browser
// GLTFLoader decodes via <img>/createImageBitmap; Node has no DOM image
// decoder. The palette/lifecycle assertions only need the real geometry and
// material factors, so we rewrite an in-memory GLB with image/texture
// references removed (the on-disk GLB and the browser E2E are untouched).
function readGlbChunks(buffer) {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    if (buffer.toString('ascii', 0, 4) !== 'glTF') throw new Error('not a GLB')
    let offset = 12
    const chunks = []
    while (offset < buffer.length) {
        const length = view.getUint32(offset, true)
        const type = buffer.toString('ascii', offset + 4, offset + 8)
        const data = buffer.subarray(offset + 8, offset + 8 + length)
        chunks.push({ type, data: Buffer.from(data) })
        offset += 8 + length
    }
    return chunks
}

function buildGlb(jsonObject, binChunk) {
    const jsonBytes = Buffer.from(JSON.stringify(jsonObject), 'utf8')
    const jsonPaddedLength = Math.ceil(jsonBytes.length / 4) * 4
    const jsonPadded = Buffer.concat([jsonBytes, Buffer.alloc(jsonPaddedLength - jsonBytes.length, 0x20)])

    const binPaddedLength = binChunk ? Math.ceil(binChunk.length / 4) * 4 : 0
    const binPadded = binChunk
        ? Buffer.concat([binChunk, Buffer.alloc(binPaddedLength - binChunk.length, 0x00)])
        : null

    const totalLength = 12 + 8 + jsonPadded.length + (binPadded ? 8 + binPadded.length : 0)
    const out = Buffer.alloc(totalLength)
    out.write('glTF', 0, 'ascii')
    out.writeUInt32LE(2, 4)
    out.writeUInt32LE(totalLength, 8)

    let offset = 12
    out.writeUInt32LE(jsonPadded.length, offset)
    out.write('JSON', offset + 4, 'ascii')
    jsonPadded.copy(out, offset + 8)
    offset += 8 + jsonPadded.length

    if (binPadded) {
        out.writeUInt32LE(binPadded.length, offset)
        out.write('BIN\0', offset + 4, 'ascii')
        binPadded.copy(out, offset + 8)
    }

    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)
}

function stripTextureReferences(gltfJson) {
    delete gltfJson.images
    delete gltfJson.textures
    for (const material of gltfJson.materials ?? []) {
        const pbr = material.pbrMetallicRoughness
        if (pbr) {
            delete pbr.baseColorTexture
            delete pbr.metallicRoughnessTexture
        }
        delete material.normalTexture
        delete material.occlusionTexture
        delete material.emissiveTexture
    }
}

async function loadGlb(relativePath, { stripTextures = false } = {}) {
    const fileBuffer = fs.readFileSync(path.join(repoRoot, relativePath))
    let arrayBuffer
    if (stripTextures) {
        const chunks = readGlbChunks(fileBuffer)
        const jsonChunk = chunks.find((chunk) => chunk.type === 'JSON')
        const binChunk = chunks.find((chunk) => chunk.type === 'BIN\0')
        const json = JSON.parse(jsonChunk.data.toString('utf8'))
        stripTextureReferences(json)
        arrayBuffer = buildGlb(json, binChunk?.data ?? null)
    } else {
        arrayBuffer = fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength)
    }
    const gltf = await new Promise((resolve, reject) => {
        new GLTFLoader().parse(arrayBuffer, '', resolve, reject)
    })
    return gltf
}

const hex = (color) => `#${color.getHexString().toLowerCase()}`
const lerpColor = (sourceHex, swatchHex, mix) => {
    const c = new THREE.Color(sourceHex).lerp(new THREE.Color(swatchHex), mix)
    return hex(c)
}

console.log('\n=== A1: shared palette pipeline (real GLB materials) ===')

const giftGltf = await loadGlb('static/models/GiftBox/gift_loot_box_thing_wip.glb', { stripTextures: true })
const robotGltf = await loadGlb('static/models/RobotExpressive/RobotExpressive.glb')

// Static guarantee: Box and Robot both import and call the SAME function.
await check('A1-static', 'Box.js and Robot.js both use the shared MaterialPalette pipeline', () => {
    const boxSrc = fs.readFileSync(path.join(repoRoot, 'src/Experience/World/Box.js'), 'utf8')
    const robotSrc = fs.readFileSync(path.join(repoRoot, 'src/Experience/World/Robot.js'), 'utf8')
    assert.match(boxSrc, /import\s*\{[^}]*applyMaterialPalette[^}]*\}\s*from\s*['"]\.\.\/Utils\/MaterialPalette\.js['"]/)
    assert.match(robotSrc, /import\s*\{[^}]*applyMaterialPalette[^}]*\}\s*from\s*['"]\.\.\/Utils\/MaterialPalette\.js['"]/)
    assert.match(boxSrc, /applyMaterialPalette\(object3d,\s*this\.paletteConfig\)/)
    assert.match(robotSrc, /applyMaterialPalette\(object3d,\s*this\.paletteConfig\)/)
    // The old duplicated colour bodies must be gone from the world modules.
    assert.doesNotMatch(boxSrc, /this\.palette\[index % this\.palette\.length\]/)
    assert.doesNotMatch(robotSrc, /this\.palette\[index % this\.palette\.length\]/)
})

await check('A1-config', 'Each model keeps its original palette and parameter differences', () => {
    assert.deepEqual(GIFT_BOX_PALETTE_CONFIG.palette, [
        '#ffaec9', '#ffd3ba', '#baffd8', '#b4e7ff', '#dfc4ff'
    ])
    assert.deepEqual(ROBOT_PALETTE_CONFIG.palette, [
        '#ffb3ba', '#bae1ff', '#ffffba', '#baffc9', '#ffd9ba', '#e0bbff'
    ])
    assert.equal(GIFT_BOX_PALETTE_CONFIG.colorMix, 0.75)
    assert.equal(ROBOT_PALETTE_CONFIG.colorMix, 0.75)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.metalness.max, 0.24)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.metalness.delta, 0.1)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.roughness.strategy, 'addClamped')
    assert.equal(GIFT_BOX_PALETTE_CONFIG.roughness.min, 0.42)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.roughness.max, 0.74)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.emissiveScale, 0.07)
    assert.equal(GIFT_BOX_PALETTE_CONFIG.emissiveIntensity, 0.18)
    assert.equal(ROBOT_PALETTE_CONFIG.metalness.max, 0.25)
    assert.equal(ROBOT_PALETTE_CONFIG.metalness.delta, 0.08)
    assert.equal(ROBOT_PALETTE_CONFIG.roughness.strategy, 'clamp')
    assert.equal(ROBOT_PALETTE_CONFIG.roughness.min, 0.5)
    assert.equal(ROBOT_PALETTE_CONFIG.roughness.max, 0.72)
    assert.equal(ROBOT_PALETTE_CONFIG.emissiveScale, 0.1)
    assert.equal(ROBOT_PALETTE_CONFIG.emissiveIntensity, 0.2)
})

function snapshotMaterial(material) {
    return {
        uuid: material.uuid,
        colorHex: material.color ? hex(material.color) : null,
        metalness: material.metalness,
        roughness: material.roughness,
        emissiveHex: material.emissive ? hex(material.emissive) : null,
        emissiveIntensity: material.emissiveIntensity,
        flatShading: Boolean(material.flatShading)
    }
}

async function verifyModelPalette(id, label, gltf, config, expectedSlotCount) {
    let report = null
    await check(id, `${label}: clones materials, cyclic traversal order, exact tuning, sources untouched`, () => {
        const root = gltf.scene
        const sourceRefs = new Set()
        root.traverse((child) => {
            if (!child.isMesh || !child.material) return
            const mats = Array.isArray(child.material) ? child.material : [child.material]
            mats.forEach((m) => sourceRefs.add(m))
        })
        const before = [...sourceRefs].map(snapshotMaterial)

        report = applyMaterialPalette(root, config)

        assert.equal(report.count, expectedSlotCount, `${label} slot count`)
        assert.equal(report.assignments.length, expectedSlotCount)

        // Cyclic palette order strictly by traversal slot index.
        report.assignments.forEach((entry, slotIndex) => {
            assert.equal(entry.slotIndex, slotIndex)
            assert.equal(entry.swatchHex, `#${new THREE.Color(config.palette[slotIndex % config.palette.length]).getHexString()}`)
        })

        // Every live material is a distinct clone from its source and carries
        // the interpolated colour + the config's metal/rough/emissive/flat.
        root.traverse((child) => {
            if (!child.isMesh || !child.material) return
            const mats = Array.isArray(child.material) ? child.material : [child.material]
            mats.forEach((material) => {
                assert.ok(!sourceRefs.has(material), `${label}: original material still assigned`)
                assert.ok(report.clonedMaterials.includes(material), `${label}: live material not in clone report`)
                assert.equal(material.flatShading, true)
            })
        })

        report.assignments.forEach((entry) => {
            const cloned = report.clonedMaterials.find((m) => m.uuid === entry.clonedUuid)
            const source = report.sourceMaterials.find((m) => m.uuid === entry.sourceUuid)
            const slot = entry.slotIndex
            const swatch = new THREE.Color(config.palette[slot % config.palette.length])

            const expectedColor = source.color
                ? hex(source.color.clone().lerp(swatch, config.colorMix))
                : hex(swatch)
            assert.equal(hex(cloned.color), expectedColor, `${label} slot ${slot} color interpolation`)

            const metalCfg = config.metalness
            const expectedMetal = Math.min(metalCfg.max, (source.metalness ?? metalCfg.fallback) + metalCfg.delta)
            assert.ok(Math.abs(cloned.metalness - expectedMetal) < 1e-9, `${label} slot ${slot} metalness`)

            const roughCfg = config.roughness
            const roughBase = source.roughness ?? roughCfg.fallback
            const expectedRough = roughCfg.strategy === 'addClamped'
                ? THREE.MathUtils.clamp(roughBase + roughCfg.delta, roughCfg.min, roughCfg.max)
                : THREE.MathUtils.clamp(roughBase, roughCfg.min, roughCfg.max)
            assert.ok(Math.abs(cloned.roughness - expectedRough) < 1e-9, `${label} slot ${slot} roughness`)

            const expectedEmissive = hex(swatch.clone().multiplyScalar(config.emissiveScale))
            assert.equal(hex(cloned.emissive), expectedEmissive, `${label} slot ${slot} emissive`)
            assert.equal(cloned.emissiveIntensity, config.emissiveIntensity, `${label} slot ${slot} emissiveIntensity`)
        })

        // Original GLB materials must be byte-for-byte equivalent to before.
        const after = [...sourceRefs].map(snapshotMaterial)
        assert.deepEqual(after, before, `${label}: original GLB materials were mutated`)
    })

    return report
}

const giftReport = await verifyModelPalette(
    'A1-gift', 'Gift box', giftGltf, GIFT_BOX_PALETTE_CONFIG, 1
)
const robotReport = await verifyModelPalette(
    'A1-robot', 'Robot', robotGltf, ROBOT_PALETTE_CONFIG, 19
)

console.log('  Gift box order :', (giftReport?.assignments ?? []).map((a) => `${a.slotIndex}=${a.swatchHex}`).join(' '))
console.log('  Robot order    :', (robotReport?.assignments ?? []).map((a) => `${a.slotIndex}=${a.swatchHex}`).join(' '))

console.log('\n=== A2/A3: shared geometry + per-waste materials + recycling ===')

function makeScene() {
    return new THREE.Scene()
}

await check('A2-share', 'All waste meshes share one geometry; each has a unique cloned material', () => {
    const scene = makeScene()
    let seed = 1234567
    const rng = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0
        return seed / 4294967296
    }
    const manager = new WasteManager({ scene, random: rng })
    const position = new THREE.Vector3(1, 0.25, 2)
    const wastes = []
    for (let i = 0; i < 5; i += 1) {
        // Spread explicit positions so overlap logic never rejects.
        const w = manager.createWaste({ position: new THREE.Vector3(i * 1.5, 0.25, 0) })
        assert.ok(w, 'waste created')
        wastes.push(w)
    }
    assert.equal(manager.count, 5)
    assert.ok(wastes.every((w) => w.geometry === manager.geometry), 'geometry shared')
    const materialUuids = new Set(wastes.map((w) => w.material.uuid))
    assert.equal(materialUuids.size, 5, 'independent materials')
    assert.ok(wastes.every((w) => w.material !== manager.templateMaterial), 'materials are clones of template')

    // Spy the underlying THREE dispose calls.
    const geometryDisposeEvents = []
    manager.geometry.addEventListener('dispose', () => geometryDisposeEvents.push(1))
    const materialDisposeEvents = []
    wastes.forEach((w) => w.material.addEventListener('dispose', () => materialDisposeEvents.push(w.uuid)))

    const removed = manager.clear()
    assert.equal(removed, 5)
    assert.equal(manager.count, 0)
    assert.equal(scene.children.length, 0, 'waste meshes removed from scene')
    assert.equal(materialDisposeEvents.length, 5, 'each independent material disposed')
    assert.equal(geometryDisposeEvents.length, 0, 'shared geometry NOT disposed on clean')
    assert.equal(manager.disposedMaterialCount, 5)
    assert.equal(manager.geometryDisposeCount, 0)

    // A2: geometry still reusable after cleaning.
    const next = manager.createWaste({ position })
    assert.ok(next, 'waste created after clean')
    assert.equal(next.geometry, manager.geometry, 'same shared geometry reused')
    assert.ok(scene.children.includes(next))
    manager.dispose()
})

await check('A3-reset-cycles', 'Repeated clear/reset cycles keep spawning visible waste with valid materials/geometry', () => {
    const scene = makeScene()
    const manager = new WasteManager({ scene, random: () => 0.42 })
    const geometryDisposeSpy = { calls: 0 }
    const originalGeoDispose = manager.geometry.dispose.bind(manager.geometry)
    manager.geometry.dispose = () => {
        geometryDisposeSpy.calls += 1
        originalGeoDispose()
    }

    for (let cycle = 0; cycle < 4; cycle += 1) {
        for (let i = 0; i < 3; i += 1) {
            const w = manager.createWaste({ position: new THREE.Vector3(i * 2 + cycle * 0.01, 0.25, cycle) })
            assert.ok(w, `cycle ${cycle} waste ${i} created`)
            assert.equal(w.geometry, manager.geometry)
        }
        assert.equal(manager.count, 3)
        manager.clear()
        assert.equal(manager.count, 0)
        // Simulate reset spawning again through the same manager.
        const afterReset = manager.createWaste({ position: new THREE.Vector3(0, 0.25, 9) })
        assert.ok(afterReset, 'post-reset waste visible/created')
        assert.equal(afterReset.geometry, manager.geometry, 'post-reset geometry valid')
        assert.ok(afterReset.material.color, 'post-reset material valid')
        manager.clear()
    }

    assert.equal(geometryDisposeSpy.calls, 0, 'geometry never disposed across reset cycles')
    manager.dispose()
    assert.equal(geometryDisposeSpy.calls, 1, 'geometry released exactly once on manager dispose')
    // Double dispose is idempotent.
    manager.dispose()
    assert.equal(geometryDisposeSpy.calls, 1, 'second dispose() does not release geometry again')
})

console.log('\n=== A5 + destroy: TamagotchiController death / reset / teardown ===')

// Give the controller a real robot scene (with animation clips) like Robot does.
const controllerScene = makeScene()
robotGltf.scene.position.set(0, -0.05, 0)
robotGltf.scene.animations = robotGltf.animations
const fakeExperience = {
    scene: controllerScene,
    world: { lights: { updateLightIntensity: () => {} } }
}
const controller = new TamagotchiController({
    robot: { model: robotGltf.scene },
    experience: fakeExperience
})

await check('A5-death-cleanup', 'Pet death removes waste and disposes materials while keeping shared geometry', () => {
    // Spawn several wastes through the real controller path.
    let spawned = 0
    for (let i = 0; i < 6; i += 1) {
        const w = controller.createWaste()
        if (w) spawned += 1
    }
    assert.ok(spawned >= 1, 'controller spawned at least one waste')
    const before = controller.getResourceReport()
    assert.ok(before.waste.wasteCount > 0)
    const geometry = controller.wasteManager.geometry
    const geoDisposeEvents = []
    geometry.addEventListener('dispose', () => geoDisposeEvents.push(1))
    const materialUuidsBefore = controller.wasteObjects.map((w) => w.material.uuid)

    controller.die()

    assert.equal(controller.isAlive, false)
    assert.equal(controller.wasteObjects.length, 0, 'waste list empty after death')
    assert.equal(controllerScene.children.filter((c) => c.isMesh && c.geometry === geometry).length, 0,
        'no waste meshes remain in scene after death')
    assert.equal(geoDisposeEvents.length, 0, 'shared geometry not disposed at death')
    assert.equal(
        controller.wasteManager.disposedMaterialCount,
        materialUuidsBefore.length,
        'all death-time waste materials disposed'
    )
    // Geometry still usable after death cleanup.
    const stillUsable = controller.wasteManager.createWaste({
        position: new THREE.Vector3(0, 0.25, 0)
    })
    assert.ok(stillUsable, 'shared geometry still usable after death cleanup')
    assert.equal(stillUsable.geometry, geometry)
    controller.clearWasteObjects()
})

await check('A3-controller-reset', 'Controller reset restores life and newly generated waste is visible', () => {
    controller.reset()
    assert.equal(controller.isAlive, true)
    assert.equal(controller.batteryLevel, 100)
    assert.ok(controller.wasteCreationInterval, 'spawn interval restarted after reset')

    const w = controller.createWaste()
    assert.ok(w, 'waste generated after reset')
    assert.ok(controllerScene.children.includes(w), 'post-reset waste added to scene (visible)')
    assert.equal(w.geometry, controller.wasteManager.geometry, 'uses shared geometry')
    assert.ok(w.material && typeof w.material.dispose === 'function')

    // Run a few frames of the update loop to ensure mixer/expression paths do not throw.
    for (let i = 0; i < 3; i += 1) {
        controller.update(0.016)
    }
    controller.cleanWaste()
    assert.equal(controller.wasteObjects.length, 0)
})

await check('destroy-once', 'Controller destroy releases shared geometry/template exactly once and stops interval', () => {
    const geometry = controller.wasteManager.geometry
    const template = controller.wasteManager.templateMaterial
    const geoSpy = (() => {
        let calls = 0
        const original = geometry.dispose.bind(geometry)
        geometry.dispose = () => { calls += 1; original() }
        return () => calls
    })()
    const tplSpy = (() => {
        let calls = 0
        const original = template.dispose.bind(template)
        template.dispose = () => { calls += 1; original() }
        return () => calls
    })()

    controller.destroy()
    assert.equal(controller.wasteCreationInterval, null, 'interval cleared')
    assert.equal(geoSpy(), 1, 'shared geometry disposed exactly once')
    assert.equal(tplSpy(), 1, 'template material disposed exactly once')
    controller.destroy()
    assert.equal(geoSpy(), 1, 'repeated destroy does not dispose geometry again')
    assert.equal(tplSpy(), 1, 'repeated destroy does not dispose template again')
    controller.update(0.016) // must be a safe no-op after destroy
})

console.log('\n=== A4: hatch trigger / finish race guards (state machine) ===')

// Node has no global window; the Box timer path references window.setTimeout.
globalThis.window = globalThis

function makeBareBox() {
    const box = Object.create(Box.prototype)
    box.callbacks = { base: {} }
    // Simulate a finished GLB load so canTrigger() passes.
    box.model = { name: 'gift-box-root' }
    box.animations = [{ name: 'Hatch' }]
    box.mixer = { update() {} }
    box.state = { isHatching: false, hasHatched: false }
    box.hatchToken = 0
    box.hatchDelay = 25
    box._disposed = false
    box.hatchTimer = null
    box.hatchSoundTimer = null
    box._hatchFinishedListener = null
    box.hatchButton = null
    box.debugFolder = null
    box.ui = {
        showHatchingOverlay: () => {},
        setStatusMessage: () => {},
        logEvent: () => {}
    }
    box.disposedResources = { geometries: 0, materials: 0, textures: 0 }
    return box
}

await check('A4-duplicate-trigger', 'Repeated deploy triggers during hatching are rejected (single session)', () => {
    const box = makeBareBox()
    let playCalls = 0
    box.playAnimation = () => { playCalls += 1; return true }
    const first = box.triggerAnimation()
    const second = box.triggerAnimation()
    const third = box.triggerAnimation()
    assert.equal(first, true)
    assert.equal(second, false)
    assert.equal(third, false)
    assert.equal(box.state.isHatching, true)
    assert.equal(box.hatchToken, 1)
    // Let the (stubbed) timer fire; playAnimation is the stub and records calls.
    return new Promise((resolve, reject) => {
        setTimeout(() => {
            try {
                assert.equal(playCalls, 1, 'hatch animation started exactly once')
                box.cancelHatch()
                resolve()
            } catch (error) {
                reject(error)
            }
        }, 90)
    })
})

await check('A4-stale-finished', 'A stale mixer finished event from a superseded session cannot complete the hatch', () => {
    const box = makeBareBox()
    box.animations = [{ name: 'Hatch' }]
    const listeners = new Map()
    const fakeAction = {
        reset() { return this },
        setEffectiveTimeScale() { return this },
        setEffectiveWeight() { return this },
        fadeIn() { return this },
        play() { return this }
    }
    box.mixer = {
        stopAllAction() {},
        clipAction: () => fakeAction,
        addEventListener: (type, fn) => listeners.set(type, fn),
        removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) }
    }
    let finishedCalls = 0
    box.onAnimationFinished = () => { finishedCalls += 1 }

    // Session token 1 starts the Hatch action and registers its listener.
    assert.equal(box.playAnimation('Hatch', 1), true)
    const listener = listeners.get('finished')
    assert.ok(listener, 'finished listener registered')

    // A reset/cancel supersedes the session (token advances) before the clip ends.
    box.hatchToken = 2
    listener({ type: 'finished' })
    assert.equal(finishedCalls, 0, 'stale finished event ignored')

    // A fresh valid session completes exactly once.
    box.hatchToken = 2
    assert.equal(box.playAnimation('Hatch', 2), true)
    const freshListener = listeners.get('finished')
    freshListener({ type: 'finished' })
    assert.equal(finishedCalls, 1, 'valid finished event completes hatch once')
    // The wrapper removed itself; a second dispatch must not re-run completion.
    assert.equal(listeners.has('finished'), false, 'listener removed after finish')
})

// Allow the async A4-duplicate-trigger check's timer to settle before summary.
await new Promise((resolve) => setTimeout(resolve, 120))

const failed = results.filter((r) => r.status === 'FAIL')
const report = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    results
}
const reportDir = path.join(repoRoot, 'verification-report')
fs.mkdirSync(reportDir, { recursive: true })
fs.writeFileSync(path.join(reportDir, 'logic-report.json'), JSON.stringify(report, null, 2))

console.log('\n=== Summary ===')
console.log(`  ${report.passed}/${report.total} checks passed`)
if (failed.length) {
    console.error(`  FAILED: ${failed.map((f) => f.id).join(', ')}`)
    process.exit(1)
}
console.log('  All logic checks passed. Report: verification-report/logic-report.json\n')
