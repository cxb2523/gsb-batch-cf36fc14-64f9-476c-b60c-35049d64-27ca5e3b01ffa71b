import * as THREE from 'three'

/**
 * Waste resource manager.
 *
 * Resource ownership model (acceptance A2 / A3 / A5):
 *
 *  - ONE shared geometry (`this.geometry`) is created for the whole pet
 *    controller and reused by every waste mesh. It is disposed exactly once,
 *    in `dispose()`, when the pet controller is destroyed. Cleaning / resetting
 *    / dying never disposes it, otherwise every later waste would reference a
 *    dead geometry and disappear or error.
 *  - A single template material (`this.templateMaterial`) is only used as a
 *    clone source. Each waste mesh gets its OWN cloned material with a small
 *    HSL variation, so materials can be released per waste without affecting
 *    any other waste or the template.
 *  - `clear()` is the single recycling entry point used by Clean action,
 *    Reset and pet death: every waste is removed from the scene and its
 *    independent material is disposed.
 *  - `dispose()` tears the manager down once (controller destroy): clear all
 *    waste materials, then release the shared geometry and template material
 *    a single time each.
 */

const DEFAULT_WASTE_COLOR = '#b89682'
const WASTE_RADIUS = 0.35
const WASTE_Y = 0.25
const OVERLAP_DISTANCE = 0.8
const MAX_PLACEMENT_ATTEMPTS = 8

export default class WasteManager {
    /**
     * @param {object} options
     * @param {THREE.Scene} options.scene scene to add/remove waste meshes from
     * @param {THREE.BufferGeometry} [options.geometry] inject a shared geometry
     *        (tests / pooling); defaults to the shared icosahedron
     * @param {THREE.Material} [options.templateMaterial] inject a clone source
     * @param {() => number} [options.random] injectable RNG for deterministic tests
     */
    constructor({ scene, geometry = null, templateMaterial = null, random = Math.random } = {}) {
        this.scene = scene
        this.random = typeof random === 'function' ? random : Math.random

        // The live list of waste meshes. Kept as a plain array that callers may
        // read through the controller's `wasteObjects` getter.
        this.wasteObjects = []

        // Shared by ALL waste meshes for the lifetime of the controller.
        this.geometry = geometry ?? new THREE.IcosahedronGeometry(WASTE_RADIUS, 0)

        // Clone source only — never assigned directly to a mesh.
        this.templateMaterial = templateMaterial ?? new THREE.MeshStandardMaterial({
            color: new THREE.Color(DEFAULT_WASTE_COLOR),
            roughness: 0.68,
            metalness: 0.08,
            flatShading: true
        })

        // Lifecycle counters used by verification / the debug bridge.
        this.disposedMaterialCount = 0
        this.geometryDisposeCount = 0
        this.templateDisposeCount = 0
        this.createdCount = 0
        this.failedPlacementCount = 0
        this._disposed = false
    }

    get count() {
        return this.wasteObjects.length
    }

    /**
     * Create one waste mesh.
     *
     * @param {object} [options]
     * @param {THREE.Object3D} [options.anchorModel] robot model used to place
     *        waste behind the robot's facing direction
     * @param {THREE.Vector3} [options.position] explicit position (tests)
     * @returns {THREE.Mesh|null} the created mesh, or null when placement failed
     */
    createWaste({ anchorModel = null, position = null } = {}) {
        if (this._disposed || !this.scene) {
            return null
        }

        const rng = this.random

        // Resolve a non-overlapping position BEFORE allocating a material so a
        // rejected placement cannot leak a cloned material.
        let finalPosition = position ? position.clone() : null
        let overlap = false
        let attemptCount = 0

        if (!finalPosition) {
            if (!anchorModel) {
                return null
            }

            const robotPosition = anchorModel.position
            const robotDirection = new THREE.Vector3()
            anchorModel.getWorldDirection(robotDirection)

            do {
                attemptCount += 1
                const offsetX = (rng() - 0.5) * 2
                const offsetZ = (rng() - 0.5) * 2

                finalPosition = new THREE.Vector3(
                    robotPosition.x - robotDirection.x * 2 + offsetX,
                    WASTE_Y,
                    robotPosition.z - robotDirection.z * 2 + offsetZ
                )

                overlap = this.wasteObjects.some(
                    (wasteObj) => wasteObj.position.distanceTo(finalPosition) < OVERLAP_DISTANCE
                )
            } while (overlap && attemptCount < MAX_PLACEMENT_ATTEMPTS)

            if (overlap) {
                this.failedPlacementCount += 1
                return null
            }
        }

        // Every waste gets an independent cloned material.
        const wasteMaterial = this.templateMaterial.clone()
        const baseHSL = { h: 0, s: 0, l: 0 }
        wasteMaterial.color.getHSL(baseHSL)
        const hOffset = (rng() - 0.5) * 0.06
        const sOffset = (rng() - 0.5) * 0.1
        const lOffset = (rng() - 0.5) * 0.08
        wasteMaterial.color.setHSL(
            THREE.MathUtils.clamp(baseHSL.h + hOffset, 0, 1),
            THREE.MathUtils.clamp(baseHSL.s + sOffset, 0, 1),
            THREE.MathUtils.clamp(baseHSL.l + lOffset, 0, 1)
        )

        const waste = new THREE.Mesh(this.geometry, wasteMaterial)
        waste.castShadow = true
        waste.receiveShadow = true
        waste.position.copy(finalPosition)
        waste.rotation.y = rng() * Math.PI * 2

        this.scene.add(waste)
        this.wasteObjects.push(waste)
        this.createdCount += 1

        return waste
    }

    /**
     * Remove a single waste mesh from the scene and release ITS material only.
     * The shared geometry is intentionally untouched here.
     */
    releaseWaste(waste) {
        if (!waste) {
            return
        }

        if (this.scene) {
            this.scene.remove(waste)
        }

        const material = waste.material
        if (Array.isArray(material)) {
            material.forEach((entry) => {
                if (entry && typeof entry.dispose === 'function') {
                    entry.dispose()
                    this.disposedMaterialCount += 1
                }
            })
        } else if (material && typeof material.dispose === 'function') {
            material.dispose()
            this.disposedMaterialCount += 1
        }
    }

    /**
     * Unified recycling entry point: remove every waste and dispose every
     * independent material. Safe to call from Clean, Reset and Death. The
     * shared geometry remains valid and reusable afterwards.
     */
    clear() {
        if (this.wasteObjects.length === 0) {
            return 0
        }

        const removed = this.wasteObjects.length
        // Iterate a snapshot because releaseWaste does not mutate the array;
        // we reset it afterwards.
        for (const waste of this.wasteObjects) {
            this.releaseWaste(waste)
        }
        this.wasteObjects.length = 0
        return removed
    }

    /**
     * Full teardown. Must be called exactly once when the pet controller is
     * destroyed. Clears waste materials first, then releases the shared
     * geometry and the template material exactly once.
     */
    dispose() {
        if (this._disposed) {
            return
        }
        this._disposed = true

        this.clear()

        if (this.geometry && typeof this.geometry.dispose === 'function') {
            this.geometry.dispose()
            this.geometryDisposeCount += 1
        }

        if (this.templateMaterial && typeof this.templateMaterial.dispose === 'function') {
            this.templateMaterial.dispose()
            this.templateDisposeCount += 1
        }
    }

    /** Lightweight serialisable state for the debug bridge / verification. */
    getReport() {
        return {
            wasteCount: this.wasteObjects.length,
            createdCount: this.createdCount,
            failedPlacementCount: this.failedPlacementCount,
            disposedMaterialCount: this.disposedMaterialCount,
            geometryUuid: this.geometry?.uuid ?? null,
            geometryDisposeCount: this.geometryDisposeCount,
            templateMaterialUuid: this.templateMaterial?.uuid ?? null,
            templateDisposeCount: this.templateDisposeCount,
            disposed: this._disposed,
            allMeshesShareGeometry: this.wasteObjects.every((waste) => waste.geometry === this.geometry),
            materialUuids: this.wasteObjects.map((waste) => waste.material?.uuid ?? null),
            uniqueMaterialCount: new Set(
                this.wasteObjects.map((waste) => waste.material?.uuid ?? null)
            ).size
        }
    }
}
