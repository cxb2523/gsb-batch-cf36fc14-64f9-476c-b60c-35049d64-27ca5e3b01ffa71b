import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import EventEmitter from '../Utils/EventEmitter.js'
import {
    applyMaterialPalette,
    GIFT_BOX_PALETTE_CONFIG
} from '../Utils/MaterialPalette.js'

function getGlobalWindow() {
    return typeof globalThis !== 'undefined' ? globalThis.window : undefined
}

export default class Box extends EventEmitter {
    constructor({ world }) {
        super()

        this.world = world
        this.experience = world.experience
        this.scene = this.experience.scene
        this.ui = getGlobalWindow()?.tamagotchiUI ?? null

        this.loader = new GLTFLoader()
        // Kept as an instance alias of the shared config so existing code and
        // tooling can still read `box.palette`.
        this.palette = GIFT_BOX_PALETTE_CONFIG.palette
        this.paletteConfig = GIFT_BOX_PALETTE_CONFIG
        this.paletteReport = null
        // Production cadence is 8s of "egg wobbling" before the Hatch clip.
        // Verification pages may accelerate it via window.__PET_HATCH_DELAY_MS.
        const configuredHatchDelay = Number(getGlobalWindow()?.__PET_HATCH_DELAY_MS)
        this.hatchDelay = Number.isFinite(configuredHatchDelay) && configuredHatchDelay >= 0
            ? configuredHatchDelay
            : 8000
        this.state = {
            isHatching: false,
            hasHatched: false
        }

        // Monotonic generation token for the hatch session. Pending timers and
        // mixer 'finished' callbacks capture the token they were scheduled
        // with; cancelHatch()/dispose() invalidates older generations so a
        // stale callback can never start a second hatch or emit boxHatched.
        this.hatchToken = 0
        this._hatchFinishedListener = null
        this._disposed = false

        // Resource release counters for verification / debug bridge.
        this.disposedResources = { geometries: 0, materials: 0, textures: 0 }

        this.loadModel()

        // Audio is unavailable in plain Node verification contexts.
        if (typeof Audio !== 'undefined') {
            this.hatchSound = new Audio('sounds/pop.wav')
        } else {
            this.hatchSound = null
        }
    }

    loadModel() {
        this.loader.load(
            'models/GiftBox/gift_loot_box_thing_wip.glb',
            (gltf) => {
                if (this._disposed) {
                    // Box was torn down while the GLB was in flight: release it.
                    this.disposeGltfScene(gltf.scene)
                    return
                }

                this.model = gltf.scene
                this.model.scale.set(0.52, 0.52, 0.52)
                this.model.position.set(0, 0, 0)

                // Shared palette pipeline (same function as Robot) with the
                // gift box's own palette/tuning config.
                this.paletteReport = this.applyModernPalette(this.model)
                console.log(
                    '[Palette] Gift box shared pipeline order:',
                    this.paletteReport.assignments
                        .map((entry) => `${entry.slotIndex}:${entry.swatchHex}`)
                        .join(' → ')
                )

                this.model.traverse((child) => {
                    if (!child.isMesh) return
                    child.castShadow = true
                    child.receiveShadow = true
                })
                this.scene.add(this.model)

                gltf.animations.forEach((clip) => {
                    if (clip.name === 'Take 001') {
                        clip.name = 'Hatch'
                    }
                })

                this.animations = gltf.animations
                this.mixer = new THREE.AnimationMixer(this.model)

                if (this.experience.gui) {
                    this.debugFolder = this.experience.gui.addFolder('Gift Box')
                    this.hatchButton = this.debugFolder
                        .add({ hatch: () => this.triggerAnimation() }, 'hatch')
                        .name('Hatch')
                }
            },
            undefined,
            (error) => {
                console.error('Failed to load gift box model', error)
            }
        )
    }

    /**
     * Shared colouring entry point. Kept as a method so the Box's palette
     * usage is discoverable; the actual traversal/tint logic lives in
     * Utils/MaterialPalette and is shared with Robot.
     */
    applyModernPalette(object3d) {
        return applyMaterialPalette(object3d, this.paletteConfig)
    }

    canTrigger() {
        return Boolean(this.model && this.animations && this.mixer)
            && !this.state.isHatching
            && !this.state.hasHatched
            && !this._disposed
    }

    triggerAnimation() {
        if (!this.canTrigger()) {
            // Duplicate / late deploy clicks during an active hatch (or after
            // hatch / teardown) are ignored: never a second incubation flow.
            return false
        }

        const token = ++this.hatchToken
        this.state.isHatching = true
        this.ui?.showHatchingOverlay?.(true)
        this.ui?.setStatusMessage?.('Egg wobbling… almost ready!')
        this.ui?.logEvent?.('Incubation sequence started')
        this.trigger('boxHatching')

        if (this.hatchButton && this.hatchButton.disable) {
            this.hatchButton.disable()
        }

        if (this.hatchTimer) {
            clearTimeout(this.hatchTimer)
        }

        this.hatchTimer = window.setTimeout(() => {
            this.hatchTimer = null
            // A reset/cancel/superseding trigger invalidated this session.
            if (token !== this.hatchToken || this.state.hasHatched || this._disposed) {
                return
            }
            const started = this.playAnimation('Hatch', token)
            if (!started && token === this.hatchToken) {
                this.state.isHatching = false
                this.ui?.showHatchingOverlay?.(false)
            }
        }, this.hatchDelay)

        return true
    }

    playAnimation(name, token = this.hatchToken) {
        if (!this.animations || !this.mixer) {
            return false
        }

        const clip = THREE.AnimationClip.findByName(this.animations, name)
        if (!clip) {
            console.warn(`Animation ${name} not found`)
            return false
        }

        this.mixer.stopAllAction()
        const action = this.mixer.clipAction(clip)
        action.reset()
        action.loop = THREE.LoopOnce
        action.clampWhenFinished = true
        action.play()

        if (this.hatchSoundTimer) {
            clearTimeout(this.hatchSoundTimer)
        }
        this.hatchSoundTimer = window.setTimeout(() => {
            this.hatchSoundTimer = null
            if (token === this.hatchToken) {
                this.playHatchSound()
            }
        }, 420)

        // Replace any previous finished listener with the session-scoped one.
        if (this._hatchFinishedListener) {
            this.mixer.removeEventListener('finished', this._hatchFinishedListener)
        }
        this._hatchFinishedListener = (event) => {
            this.mixer?.removeEventListener('finished', this._hatchFinishedListener)
            this._hatchFinishedListener = null
            // Stale session (e.g. cancelled by a race / teardown): do not run
            // the hatch completion path and never emit boxHatched twice.
            if (token !== this.hatchToken || this._disposed) {
                return
            }
            this.onAnimationFinished(event)
        }
        this.mixer.addEventListener('finished', this._hatchFinishedListener)
        return true
    }

    playHatchSound() {
        if (!this.hatchSound) return
        this.hatchSound.currentTime = 0
        this.hatchSound.play().catch(() => {})
    }

    onAnimationFinished() {
        this.state.isHatching = false
        this.state.hasHatched = true

        if (this.hatchTimer) {
            clearTimeout(this.hatchTimer)
            this.hatchTimer = null
        }

        if (this.hatchSoundTimer) {
            clearTimeout(this.hatchSoundTimer)
            this.hatchSoundTimer = null
        }

        // Release the box (scene removal + geometry/material/texture dispose)
        // BEFORE signalling the world so the robot loads into a box-free scene.
        this.disposeModel()

        if (this.hatchButton && typeof this.hatchButton.destroy === 'function') {
            this.hatchButton.destroy()
            this.hatchButton = null
        }

        if (this.debugFolder && typeof this.debugFolder.destroy === 'function') {
            this.debugFolder.destroy()
            this.debugFolder = null
        }

        this.ui?.showHatchingOverlay?.(false)
        this.ui?.setStatusMessage?.('Your buddy just hatched! Give them something to do')

        this.trigger('boxHatched')
    }

    /**
     * Cancel an in-flight hatch session without completing it. Invalidates the
     * generation token, clears pending timers/listeners and stops the mixer.
     * The loaded box model is left in the scene and its state is reset so a
     * later deploy can start a fresh session (used by teardown/verification).
     */
    cancelHatch() {
        this.hatchToken += 1

        if (this.hatchTimer) {
            clearTimeout(this.hatchTimer)
            this.hatchTimer = null
        }
        if (this.hatchSoundTimer) {
            clearTimeout(this.hatchSoundTimer)
            this.hatchSoundTimer = null
        }

        if (this.mixer && this._hatchFinishedListener) {
            this.mixer.removeEventListener('finished', this._hatchFinishedListener)
            this._hatchFinishedListener = null
        }
        this.mixer?.stopAllAction?.()

        this.state.isHatching = false
        this.ui?.showHatchingOverlay?.(false)
    }

    /**
     * Full teardown of the box: cancel any hatch, remove the model and release
     * its geometries/materials/textures. Safe to call once.
     */
    dispose() {
        if (this._disposed) return
        this._disposed = true
        this.cancelHatch()
        this.disposeModel()

        if (this.debugFolder && typeof this.debugFolder.destroy === 'function') {
            this.debugFolder.destroy()
            this.debugFolder = null
        }
        this.hatchButton = null
    }

    /**
     * Release every GPU resource owned by a GLB scene root: geometries,
     * materials (including arrays) and any textures referenced by those
     * materials. Dispose calls are de-duplicated because GLB resources can be
     * shared across slots.
     */
    disposeGltfScene(root) {
        if (!root) return

        if (this.scene && root.parent === this.scene) {
            this.scene.remove(root)
        }

        const geometries = new Set()
        const materials = new Set()
        const textures = new Set()

        const collectTexture = (value) => {
            if (value && typeof value.dispose === 'function' && value.isTexture) {
                textures.add(value)
            }
        }

        root.traverse((child) => {
            if (!child.isMesh) return

            if (child.geometry) {
                geometries.add(child.geometry)
            }

            const collectMaterial = (material) => {
                if (!material) return
                materials.add(material)
                // Dispose all standard texture slots that exist on the material.
                for (const key of Object.keys(material)) {
                    const value = material[key]
                    if (value && value.isTexture) {
                        collectTexture(value)
                    }
                }
            }

            if (Array.isArray(child.material)) {
                child.material.forEach(collectMaterial)
            } else {
                collectMaterial(child.material)
            }
        })

        geometries.forEach((geometry) => geometry.dispose?.())
        textures.forEach((texture) => texture.dispose?.())
        materials.forEach((material) => material.dispose?.())

        this.disposedResources.geometries += geometries.size
        this.disposedResources.textures += textures.size
        this.disposedResources.materials += materials.size
    }

    disposeModel() {
        if (!this.model) return
        this.disposeGltfScene(this.model)
        this.model = null
        this.mixer = null
        this.animations = null
        this.paletteReport = null
    }

    update(deltaTime) {
        if (this.mixer) {
            this.mixer.update(deltaTime)
        }
    }
}
