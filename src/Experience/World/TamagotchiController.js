import * as THREE from 'three'
import WasteManager from './WasteManager.js'

// The waste spawn cadence is 15s in the real game. Tests / the browser
// verification bridge can accelerate it through window.__PET_WASTE_INTERVAL_MS.
const DEFAULT_WASTE_INTERVAL_MS = 15000

function getGlobalWindow() {
    return typeof globalThis !== 'undefined' ? globalThis.window : undefined
}

export default class TamagotchiController {
    constructor({ robot, experience }) {
        this.robot = robot
        this.experience = experience ?? robot.experience
        this.scene = this.experience.scene

        this.batteryLevel = 100
        this.batteryDrainRate = 100 / 300 // Drains in ~5 minutes
        this.isAlive = true
        this.currentMode = 'feed'
        this.ui = getGlobalWindow()?.tamagotchiUI ?? null
        this.lowPowerNotified = false
        this._destroyed = false

        this.mixer = new THREE.AnimationMixer(this.robot.model)
        this.actions = {}
        this.activeAction = null
        this.previousAction = null

        // Shared waste geometry + per-waste cloned materials, with a single
        // recycling entry point (clean / reset / death) and a one-shot dispose.
        this.wasteManager = new WasteManager({ scene: this.scene })
        // Backwards-compatible live view of the waste mesh list.
        this.wasteObjects = this.wasteManager.wasteObjects

        const configuredInterval = Number(getGlobalWindow()?.__PET_WASTE_INTERVAL_MS)
        this.wasteSpawnIntervalMs = Number.isFinite(configuredInterval) && configuredInterval > 0
            ? configuredInterval
            : DEFAULT_WASTE_INTERVAL_MS
        this.wasteCreationInterval = null

        this.initAnimations()
        this.logMorphTargets()
        this.startWasteCreation()

        this.syncUI({ withMode: true })
    }

    initAnimations() {
        const animations = this.robot.model.animations

        for (const clip of animations) {
            const action = this.mixer.clipAction(clip)
            this.actions[clip.name] = action

            if (['Death', 'Dance', 'ThumbsUp', 'Jump'].includes(clip.name)) {
                action.loop = THREE.LoopOnce
                action.clampWhenFinished = true
            }
        }

        this.fadeToAction('Walking', 0.4)
    }

    fadeToAction(clipName, duration) {
        if (!this.isAlive && clipName !== 'Death') {
            return
        }

        this.previousAction = this.activeAction
        this.activeAction = this.actions[clipName]

        // Fade out of the old action
        if (this.previousAction && this.previousAction !== this.activeAction) {
            this.previousAction.fadeOut(duration)
        }

        // Fade into the new action
        this.activeAction
            .reset()
            .setEffectiveTimeScale(1)
            .setEffectiveWeight(1)
            .fadeIn(duration)
            .play()
    }

    setMode(mode) {
        this.currentMode = mode
        this.syncUI({ withMode: true })
    }

    performAction() {
        if (!this.isAlive) return

        switch (this.currentMode) {
            case 'feed':
                this.feedBattery()
                this.playJumpAnimation()
                this.ui?.setStatusMessage?.('Battery topped up!')
                break
            case 'play':
                this.playDanceAnimation()
                this.ui?.setStatusMessage?.('Playtime! Mini dance unlocked')
                break
            case 'clean':
                this.cleanWaste()
                this.playThumbsUpAnimation()
                this.ui?.setStatusMessage?.('All tidy again')
                break
        }
    }


    playJumpAnimation() {
        this.fadeToAction('Jump', 0.5)
        const listener = () => {
            this.mixer.removeEventListener('finished', listener)
            this.restoreWalking()
        }
        this.mixer.addEventListener('finished', listener)
    }

    playDanceAnimation() {
        this.fadeToAction('Dance', 0.5)
        const listener = () => {
            this.mixer.removeEventListener('finished', listener)
            this.restoreWalking()
        }
        this.mixer.addEventListener('finished', listener)
    }

    playThumbsUpAnimation() {
        this.fadeToAction('ThumbsUp', 0.5)
        const listener = () => {
            this.mixer.removeEventListener('finished', listener)
            this.restoreWalking()
        }
        this.mixer.addEventListener('finished', listener)
    }

    feedBattery() {
        if (this.isAlive) {
            this.batteryLevel = 100
            this.updateExpression()
            this.syncUI()
        }
    }

    restoreWalking() {
        if (this.isAlive) {
            this.fadeToAction('Walking', 0.4)
        }
    }

    update(deltaTime) {
        if (this._destroyed) {
            return
        }

        if (this.isAlive) {
            this.batteryLevel -= this.batteryDrainRate * deltaTime
            this.syncUI()
            this.updateExpression()
            this.updateLightIntensity()
            if (this.batteryLevel <= 0) {
                this.batteryLevel = 0
                this.die()
            }
        }

        if (this.mixer) {
            this.mixer.update(deltaTime)
        }
    }

    updateLightIntensity() {
        const intensity = this.batteryLevel / 100
        this.experience.world?.lights?.updateLightIntensity(intensity)
    }

    logMorphTargets() {
        const face = this.robot.model.getObjectByName('Head_4')
        if (face && face.morphTargetDictionary) {
            console.log('Available morph targets:', face.morphTargetDictionary)
        } else {
            console.warn('No morph targets found for the face.')
        }
    }

    updateExpression() {
        const face = this.robot.model.getObjectByName('Head_4')
        if (face && face.morphTargetDictionary) {
            const sadIndex = face.morphTargetDictionary['Sad']

            if (sadIndex !== undefined) {
                const sadness = 1 - (this.batteryLevel / 100)
                face.morphTargetInfluences[sadIndex] = sadness
            }
        }

        if (this.batteryLevel <= 30 && this.isAlive && !this.lowPowerNotified) {
            this.lowPowerNotified = true
            this.ui?.setStatusMessage?.('Battery getting low – snack time?')
        } else if (this.batteryLevel > 35 && this.lowPowerNotified) {
            this.lowPowerNotified = false
        }
    }

    die() {
        if (!this.isAlive && this._deathCleaned) {
            return
        }

        this.isAlive = false
        this.lowPowerNotified = false

        // A5: death is a unified waste-recycling event — remove every waste
        // mesh and release its independent material. The shared geometry stays
        // alive until destroy().
        const removed = this.clearWasteObjects()
        if (removed > 0) {
            console.log(`[Waste] Pet powered down: removed and released ${removed} waste material(s). Shared geometry retained.`)
        }
        this._deathCleaned = true

        this.fadeToAction('Death', 0.5)
        this.ui?.setStatusMessage?.('Oh no! Your buddy powered down. Reset to revive')
        this.ui?.enableReset?.(true)
    }

    reset() {
        this.clearWasteCreation()
        // A2/A3: reset recycles all waste materials but keeps the shared
        // geometry, so the next generation is still visible.
        this.clearWasteObjects()

        this.batteryLevel = 100
        this.isAlive = true
        this._deathCleaned = false
        this.currentMode = 'feed'
        this.lowPowerNotified = false
        this.updateExpression()
        this.updateLightIntensity()
        this.fadeToAction('Walking', 0.4)
        this.syncUI({ withMode: true })

        this.ui?.enableReset?.(false)
        this.ui?.setStatusMessage?.('All better! Choose a mode to keep playing')

        this.startWasteCreation()
    }

    syncUI(options = {}) {
        const { withMode = false } = options
        this.ui?.updateBattery?.(this.batteryLevel)
        if (withMode) {
            this.ui?.onModeChange?.(this.currentMode)
        }
    }

    // Waste management methods -------------------------------------------

    //  Clears any running waste creation interval safely
    clearWasteCreation() {
        if (this.wasteCreationInterval) {
            clearInterval(this.wasteCreationInterval)
            this.wasteCreationInterval = null
        }
    }

    //  Starts the waste creation process with clear debug logs
    startWasteCreation() {
        this.clearWasteCreation()
        this.wasteCreationInterval = setInterval(() => {
            if (this.isAlive && !this._destroyed) {
                this.createWaste()
            }
        }, this.wasteSpawnIntervalMs)
        // Do not keep the Node test process alive solely for this interval.
        if (typeof this.wasteCreationInterval.unref === 'function') {
            this.wasteCreationInterval.unref()
        }
    }

    // Creates a waste object through the shared manager (shared geometry,
    // per-waste cloned material).
    createWaste(options = {}) {
        if (!this.robot.model) {
            return null
        }
        return this.wasteManager.createWaste({ anchorModel: this.robot.model, ...options })
    }

    // Unified recycling: remove all waste from the scene and dispose each
    // waste's independent material. The shared geometry is NOT released here.
    clearWasteObjects() {
        return this.wasteManager.clear()
    }

    // Cleans all waste from the scene via the same unified recycling path
    // used by reset and death.
    cleanWaste() {
        const removed = this.clearWasteObjects()
        if (removed > 0) {
            console.log(`[Waste] Cleaned ${removed} waste object(s); materials disposed, shared geometry kept.`)
        }
        return removed
    }

    /**
     * Tear the controller down exactly once. Releases the shared waste
     * geometry and the template material (each a single dispose), after
     * recycling every live waste material, and stops the spawn interval.
     */
    destroy() {
        if (this._destroyed) {
            return
        }
        this._destroyed = true

        this.clearWasteCreation()

        if (this.mixer && typeof this.mixer.stopAllAction === 'function') {
            this.mixer.stopAllAction()
        }

        this.wasteManager.dispose()
        this.activeAction = null
        this.previousAction = null

        console.log('[Waste] Pet controller destroyed; shared waste geometry and template material released once.')
    }

    /** Snapshot used by the in-browser debug bridge and verification. */
    getResourceReport() {
        return {
            alive: this.isAlive,
            batteryLevel: this.batteryLevel,
            destroyed: this._destroyed,
            spawnIntervalMs: this.wasteSpawnIntervalMs,
            intervalRunning: Boolean(this.wasteCreationInterval),
            waste: this.wasteManager.getReport()
        }
    }
}
