import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import TamagotchiController from './TamagotchiController.js'
import {
    applyMaterialPalette,
    ROBOT_PALETTE_CONFIG
} from '../Utils/MaterialPalette.js'

export default class Robot {
    constructor({ world }) {
        this.world = world
        this.experience = world.experience
        this.scene = this.experience.scene
        this.loader = new GLTFLoader()

        this.tamagotchiController = null
        // Instance alias of the shared config palette (robot's own colours).
        this.palette = ROBOT_PALETTE_CONFIG.palette
        this.paletteConfig = ROBOT_PALETTE_CONFIG
        this.paletteReport = null
        this.loading = false
        this._disposed = false
    }

    hasSpawned() {
        return Boolean(this.model)
    }

    loadModel() {
        if (this.loading || this.model || this._disposed) {
            return
        }

        this.loading = true
        this.loader.load(
            'models/RobotExpressive/RobotExpressive.glb',
            (gltf) => {
                this.loading = false
                if (this.model || this._disposed) {
                    // A duplicate hatch event / teardown won't produce a second
                    // robot: release the late-loaded scene and stop.
                    this.disposeGltfScene(gltf.scene)
                    return
                }

                this.model = gltf.scene
                this.model.animations = gltf.animations
                this.model.scale.set(1.05, 1.05, 1.05)
                this.model.position.set(0, -0.05, 0)

                // Same shared palette pipeline as the gift box, with the
                // robot's own palette and parameter differences via config.
                this.paletteReport = this.applyModernPalette(this.model)
                console.log(
                    '[Palette] Robot shared pipeline order:',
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

                this.tamagotchiController = new TamagotchiController({ robot: this, experience: this.experience })
                window.tamagotchiUI?.setStatusMessage?.("Hi! I'm awake and ready to play.")
                window.tamagotchiUI?.logEvent?.('Your robot friend just said hello')
            },
            undefined,
            (error) => {
                this.loading = false
                console.error('Failed to load robot model', error)
            }
        )
    }

    /**
     * Shared colouring entry point — delegates to the same material pipeline
     * the Box uses, parameterised by the robot palette config.
     */
    applyModernPalette(object3d) {
        return applyMaterialPalette(object3d, this.paletteConfig)
    }

    /**
     * Release the robot and its controller. Not part of the normal reset
     * (reset reuses the same robot/controller); used by teardown/verification.
     */
    dispose() {
        if (this._disposed) return
        this._disposed = true

        this.tamagotchiController?.destroy?.()
        this.tamagotchiController = null

        if (this.model) {
            this.disposeGltfScene(this.model)
            this.model = null
        }
    }

    disposeGltfScene(root) {
        if (!root) return
        if (this.scene && root.parent === this.scene) {
            this.scene.remove(root)
        }

        const geometries = new Set()
        const materials = new Set()
        const textures = new Set()

        root.traverse((child) => {
            if (!child.isMesh) return
            if (child.geometry) geometries.add(child.geometry)

            const collectMaterial = (material) => {
                if (!material) return
                materials.add(material)
                for (const key of Object.keys(material)) {
                    const value = material[key]
                    if (value && value.isTexture) textures.add(value)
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
    }

    update(deltaTime) {
        this.tamagotchiController?.update(deltaTime)
    }
}
