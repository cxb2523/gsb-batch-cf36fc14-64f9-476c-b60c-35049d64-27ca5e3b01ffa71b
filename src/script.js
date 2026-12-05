import * as THREE from 'three'
import Experience from './Experience/Experience.js'

const canvas = document.querySelector('canvas.webgl')

const ui = {
    modeLabel: document.querySelector('[data-ui="modeLabel"]'),
    batteryFill: document.querySelector('[data-ui="batteryFill"]'),
    batteryValue: document.querySelector('[data-ui="batteryValue"]'),
    statusMessage: document.querySelector('[data-ui="statusMessage"]'),
    modeButtons: document.querySelectorAll('[data-ui="modeButton"]'),
    actionButton: document.querySelector('[data-ui="actionButton"]'),
    deployButton: document.querySelector('[data-ui="deployButton"]'),
    resetButton: document.querySelector('[data-ui="resetButton"]'),
    log: document.querySelector('[data-ui="eventLog"]'),
    hatching: document.querySelector('[data-ui="hatchingMessage"]')
}

const formatMode = (mode) => mode.charAt(0).toUpperCase() + mode.slice(1)

const logEvent = (message) => {
    if (!ui.log || !message) return
    const item = document.createElement('li')
    item.textContent = `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — ${message}`
    ui.log.prepend(item)
    const entries = ui.log.querySelectorAll('li')
    if (entries.length > 5) {
        entries[entries.length - 1].remove()
    }
}

const setActiveModeButton = (mode) => {
    ui.modeButtons.forEach((button) => {
        button.classList.toggle('is-active', button.dataset.mode === mode)
    })
    if (ui.modeLabel) {
        ui.modeLabel.textContent = formatMode(mode)
    }
}

const onModeChange = (mode) => {
    setActiveModeButton(mode)
    logEvent(`${formatMode(mode)} mode armed`)
}

const updateBattery = (level) => {
    const clamped = Math.max(0, Math.min(100, level))
    if (ui.batteryFill) {
        ui.batteryFill.style.transform = `scaleX(${clamped / 100})`
        ui.batteryFill.style.background = clamped < 30
            ? 'linear-gradient(120deg, #ff9fa6, #ffc199)'
            : 'linear-gradient(120deg, #7ed957, #ffd966)'
    }
    if (ui.batteryValue) {
        ui.batteryValue.textContent = `${Math.round(clamped)}%`
    }
}

const setStatusMessage = (message, { log = true } = {}) => {
    if (ui.statusMessage) ui.statusMessage.textContent = message
    if (log) logEvent(message)
}

const showHatchingOverlay = (isVisible) => {
    if (!ui.hatching) return
    ui.hatching.hidden = !isVisible
}

const setResetAvailability = (isEnabled) => {
    if (!ui.resetButton) return
    ui.resetButton.disabled = !isEnabled
}

window.tamagotchiUI = {
    onModeChange,
    updateBattery,
    setStatusMessage,
    showHatchingOverlay,
    logEvent,
    enableReset: setResetAvailability
}

const experience = new Experience(canvas)
const ensureController = () => experience.world.robot?.tamagotchiController
const box = experience.world?.box

ui.modeButtons.forEach((button) => {
    button.addEventListener('click', () => {
        const mode = button.dataset.mode
        setActiveModeButton(mode)
        ensureController()?.setMode(mode)
    })
})

ui.actionButton?.addEventListener('click', () => {
    ensureController()?.performAction()
    logEvent('Action sent to your buddy')
})

ui.deployButton?.addEventListener('click', () => {
    const triggered = experience.world.box?.triggerAnimation()
    if (triggered && ui.deployButton) {
        ui.deployButton.disabled = true
    }
})

ui.resetButton?.addEventListener('click', () => {
    // Single coordinated reset path: post-hatch resets the pet (and recycles
    // waste); pre-hatch it is a safe no-op for the guarded hatch pipeline so a
    // mid-animation reset cannot spawn a second robot or leave box resources.
    const result = experience.world.resetPet()
    if (result?.phase === 'pet') {
        setStatusMessage('Quick reboot complete. Keep caring!')
    } else {
        setStatusMessage('Egg is still incubating — the hatch will finish once.', { log: false })
    }
})

if (box) {
    box.on('boxHatching', () => {
        if (ui.deployButton) ui.deployButton.disabled = true
    })
    box.on('boxHatched', () => {
        if (ui.deployButton) ui.deployButton.disabled = true
    })
}

setActiveModeButton('feed')
updateBattery(100)
setResetAvailability(false)
setStatusMessage('Tap deploy to wake your bot.', { log: false })

/**
 * Read-only + control bridge used by scripts/verify-logic.mjs is Node-side;
 * this bridge powers scripts/verify-e2e.mjs and manual DevTools reproduction
 * of the A1–A5 acceptance checks. It does not change gameplay behaviour.
 */
window.tamagotchiGame = {
    THREE,
    experience,
    world: experience.world,
    ui: window.tamagotchiUI,

    // ---- controls (mirror the UI buttons / lifecycle events) ----
    deploy: () => Boolean(experience.world.box?.triggerAnimation()),
    triggerDeployRepeatedly: (times = 5) => {
        const results = []
        for (let i = 0; i < times; i += 1) {
            results.push(Boolean(experience.world.box?.triggerAnimation()))
        }
        return results
    },
    resetPet: () => experience.world.resetPet(),
    cleanWaste: () => ensureController()?.cleanWaste() ?? 0,
    spawnWaste: (count = 1, options = {}) => {
        const controller = ensureController()
        if (!controller) return []
        const uuids = []
        for (let i = 0; i < count; i += 1) {
            const waste = controller.createWaste(options)
            if (waste) uuids.push(waste.uuid)
        }
        return uuids
    },
    killPet: () => ensureController()?.die(),
    destroyController: () => ensureController()?.destroy(),
    setMode: (mode) => ensureController()?.setMode(mode),
    performAction: () => ensureController()?.performAction(),

    // ---- inspection ----
    getState: () => experience.world.getVerificationState(),

    /**
     * Verify A1 integrity for the models currently present in the scene:
     * every live mesh material is a cloned palette material and every recorded
     * GLB source material still matches its pre-tint snapshot (proves the
     * original GLB materials were not modified). Models not present in the
     * current phase (robot pre-hatch / box after hatch disposal) are skipped.
     */
    checkPaletteIntegrity() {
        const problems = []
        const checked = []
        const checkModel = (label, model, report) => {
            if (!model || !report) {
                return // phase-dependent absence is expected, not an error
            }
            checked.push(label)

            const clonedUuidSet = new Set(report.clonedMaterials.map((material) => material.uuid))
            const sourceRefs = new Set(report.sourceMaterials)

            model.traverse((child) => {
                if (!child.isMesh || !child.material) return
                const materials = Array.isArray(child.material) ? child.material : [child.material]
                materials.forEach((material) => {
                    if (!clonedUuidSet.has(material.uuid)) {
                        problems.push(`${label}: live material ${material.uuid} is not a palette clone`)
                    }
                    if (sourceRefs.has(material)) {
                        problems.push(`${label}: a GLB source material is still assigned to a live mesh`)
                    }
                })
            })

            report.assignments.forEach((entry) => {
                const sourceMaterial = report.sourceMaterials.find((m) => m.uuid === entry.sourceUuid)
                const snapshot = entry.sourceSnapshot
                if (!sourceMaterial || !snapshot) return
                if (sourceMaterial.color?.getHexString?.() !== snapshot.colorHex) {
                    problems.push(`${label} slot ${entry.slotIndex}: source color changed`)
                }
                if ((sourceMaterial.metalness ?? null) !== snapshot.metalness) {
                    problems.push(`${label} slot ${entry.slotIndex}: source metalness changed`)
                }
                if ((sourceMaterial.roughness ?? null) !== snapshot.roughness) {
                    problems.push(`${label} slot ${entry.slotIndex}: source roughness changed`)
                }
                if (Boolean(sourceMaterial.flatShading) !== snapshot.flatShading) {
                    problems.push(`${label} slot ${entry.slotIndex}: source flatShading changed`)
                }
            })
        }

        checkModel('gift-box', experience.world.box?.model, experience.world.box?.paletteReport)
        checkModel('robot', experience.world.robot?.model, experience.world.robot?.paletteReport)

        return { ok: problems.length === 0, problems, checked }
    },

    /** Count scene roots that are robot/box models (A4 duplicate check). */
    countModelsInScene() {
        const scene = experience.scene
        let robotRoots = 0
        let boxRoots = 0
        scene.children.forEach((child) => {
            if (child === experience.world.robot?.model) robotRoots += 1
            if (child === experience.world.box?.model) boxRoots += 1
        })
        return { robotRoots, boxRoots, sceneChildren: scene.children.length }
    }
}

// Signal to automated verification that the bridge is ready.
console.log('[Tamagotchi] window.tamagotchiGame verification bridge ready')
