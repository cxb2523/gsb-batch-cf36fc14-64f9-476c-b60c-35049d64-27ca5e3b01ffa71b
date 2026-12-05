import * as THREE from 'three'

/**
 * Shared material colouring pipeline for every coloured GLB model in the app
 * (gift box and robot).
 *
 * The gift box and the robot used to each carry a near-identical copy of this
 * traversal/tint logic. They now call the SAME function and only differ by the
 * config object passed in — each model keeps its own palette order and its own
 * metalness / roughness / emissive tuning.
 *
 * Contract (acceptance A1):
 *  - Traverse the object graph with THREE's depth-first `traverse` order.
 *  - Every material slot (a mesh's single material or every entry of a
 *    material array) consumes the next swatch cyclically:
 *    palette[slotIndex % palette.length].
 *  - Every touched material is CLONED before being modified, so the original
 *    GLB material instances are never mutated and the GLB source stays intact.
 *  - The clone colour is interpolated towards the assigned swatch.
 *  - metalness / roughness / emissive / emissiveIntensity / flatShading are
 *    applied from the config.
 *
 * `applyMaterialPalette` returns a report with one entry per material slot so
 * that palette order and clone isolation can be asserted by verification
 * scripts and the in-browser debug bridge.
 */

// Exact tuning that the gift box's original `applyModernPalette` used.
export const GIFT_BOX_PALETTE_CONFIG = Object.freeze({
    id: 'gift-box',
    palette: ['#ffaec9', '#ffd3ba', '#baffd8', '#b4e7ff', '#dfc4ff'],
    // Interpolation factor between the GLB base colour and the swatch.
    colorMix: 0.75,
    metalness: {
        strategy: 'addClamped',
        fallback: 0.1,
        delta: 0.1,
        max: 0.24
    },
    roughness: {
        strategy: 'addClamped',
        fallback: 0.6,
        delta: 0.04,
        min: 0.42,
        max: 0.74
    },
    emissiveScale: 0.07,
    emissiveIntensity: 0.18,
    flatShading: true
})

// Exact tuning that the robot's original `applyModernPalette` used.
export const ROBOT_PALETTE_CONFIG = Object.freeze({
    id: 'robot',
    palette: ['#ffb3ba', '#bae1ff', '#ffffba', '#baffc9', '#ffd9ba', '#e0bbff'],
    colorMix: 0.75,
    metalness: {
        strategy: 'addClamped',
        fallback: 0.08,
        delta: 0.08,
        max: 0.25
    },
    roughness: {
        strategy: 'clamp',
        fallback: 0.62,
        min: 0.5,
        max: 0.72
    },
    emissiveScale: 0.1,
    emissiveIntensity: 0.2,
    flatShading: true
})

/**
 * Clone one source material and run the shared tinting rules on the clone.
 * The source material is never touched.
 *
 * @param {THREE.Material} sourceMaterial the GLB/original material
 * @param {THREE.Color} swatch the palette colour assigned to this slot
 * @param {object} config palette tuning config (see *_PALETTE_CONFIG)
 * @returns {THREE.Material} the cloned, tinted material (or the input when null)
 */
export function tintMaterialWithSwatch(sourceMaterial, swatch, config) {
    if (!sourceMaterial) {
        return sourceMaterial
    }

    // Clone first: all colour/property edits below happen on the clone only.
    const cloned = sourceMaterial.clone()

    if (cloned.color) {
        cloned.color.lerp(swatch, config.colorMix ?? 0.75)
    } else {
        cloned.color = swatch.clone()
    }

    const metalnessConfig = config.metalness ?? {}
    const metalBase = cloned.metalness ?? metalnessConfig.fallback ?? 0
    cloned.metalness = Math.min(
        metalnessConfig.max ?? Number.POSITIVE_INFINITY,
        metalBase + (metalnessConfig.delta ?? 0)
    )

    const roughnessConfig = config.roughness ?? {}
    const roughnessBase = cloned.roughness ?? roughnessConfig.fallback ?? 0.6
    if (roughnessConfig.strategy === 'addClamped') {
        cloned.roughness = THREE.MathUtils.clamp(
            roughnessBase + (roughnessConfig.delta ?? 0),
            roughnessConfig.min ?? 0,
            roughnessConfig.max ?? 1
        )
    } else {
        // 'clamp': keep the original roughness but force it into the range.
        cloned.roughness = THREE.MathUtils.clamp(
            roughnessBase,
            roughnessConfig.min ?? 0,
            roughnessConfig.max ?? 1
        )
    }

    // A faint self-illumination in the same hue as the assigned swatch.
    cloned.emissive = swatch.clone().multiplyScalar(config.emissiveScale ?? 0.1)
    cloned.emissiveIntensity = config.emissiveIntensity ?? 0.2
    cloned.flatShading = config.flatShading !== false

    // flatShading changes the shader defines; ask three to recompile if the
    // clone somehow inherited a different value.
    if (typeof cloned.needsUpdate !== 'undefined') {
        cloned.needsUpdate = true
    }

    return cloned
}

/**
 * Walk `root` in traversal order and replace every mesh material slot with a
 * cloned, palette-tinted material.
 *
 * @param {THREE.Object3D} root the loaded GLB scene root
 * @param {object} config a *_PALETTE_CONFIG object
 * @returns {{configId:string, count:number, assignments:Array, sourceMaterials:Array, clonedMaterials:Array}}
 */
export function applyMaterialPalette(root, config) {
    const report = {
        configId: config?.id ?? 'custom',
        count: 0,
        assignments: [],
        sourceMaterials: [],
        clonedMaterials: []
    }

    if (!root || !config || !Array.isArray(config.palette) || config.palette.length === 0) {
        return report
    }

    const palette = config.palette
    let slotIndex = 0

    root.traverse((child) => {
        if (!child.isMesh || !child.material) {
            return
        }

        const tintSlot = (sourceMaterial) => {
            if (!sourceMaterial) {
                return sourceMaterial
            }

            // Snapshot the ORIGINAL material's key values before cloning. The
            // pipeline only mutates the clone, so verification can re-read the
            // source afterwards and prove the GLB material was not modified.
            const sourceSnapshot = {
                uuid: sourceMaterial.uuid,
                colorHex: sourceMaterial.color?.getHexString?.() ?? null,
                metalness: sourceMaterial.metalness ?? null,
                roughness: sourceMaterial.roughness ?? null,
                emissiveHex: sourceMaterial.emissive?.getHexString?.() ?? null,
                emissiveIntensity: sourceMaterial.emissiveIntensity ?? null,
                flatShading: Boolean(sourceMaterial.flatShading)
            }

            // Cyclic palette assignment strictly in traversal/slot order.
            const swatchHex = palette[slotIndex % palette.length]
            const swatch = new THREE.Color(swatchHex)
            const clonedMaterial = tintMaterialWithSwatch(sourceMaterial, swatch, config)

            report.assignments.push({
                slotIndex,
                swatchHex: `#${swatch.getHexString().toLowerCase()}`,
                swatchRaw: swatchHex,
                meshName: child.name || child.uuid || 'mesh',
                sourceUuid: sourceMaterial.uuid,
                clonedUuid: clonedMaterial.uuid,
                sourceSnapshot
            })
            report.sourceMaterials.push(sourceMaterial)
            report.clonedMaterials.push(clonedMaterial)

            slotIndex += 1
            return clonedMaterial
        }

        if (Array.isArray(child.material)) {
            child.material = child.material.map((material) => tintSlot(material))
        } else {
            child.material = tintSlot(child.material)
        }
    })

    report.count = slotIndex
    return report
}

// Semantic alias used by callers that prefer the pipeline-style name.
export const applyPalette = applyMaterialPalette

export default applyMaterialPalette
