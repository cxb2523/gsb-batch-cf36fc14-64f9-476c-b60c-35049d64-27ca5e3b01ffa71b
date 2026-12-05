import Lights from './Lights.js'
import Floor from './Floor.js'
import Box from './Box.js'
import Robot from './Robot.js'

export default class World {
    constructor({ experience }) {
        this.experience = experience
        this.scene = experience.scene
        this.ui = window.tamagotchiUI

        // Allow experience consumers to grab the world reference later on
        this.experience.world = this

        this.setup()
        this.registerEvents()
    }

    setup() {
        this.lights = new Lights({ experience: this.experience })
        this.floor = new Floor({ experience: this.experience })
        this.box = new Box({ world: this })
        this.robot = new Robot({ world: this })
    }

    registerEvents() {
        if (!this.box) return

        // The box's hatch completion is the single trigger that loads the
        // robot. Robot.loadModel itself is idempotent (loading/model guards),
        // so a duplicated event can never create a second robot.
        this.box.on('boxHatched', () => {
            this.robot.loadModel()
        })
    }

    /**
     * Unified Reset-pet entry point used by the Reset button and the
     * verification/debug bridge.
     *
     *  - Post-hatch: delegates to the pet controller reset, which recycles all
     *    waste materials (shared geometry retained), restores stats and
     *    restarts waste spawning.
     *  - Pre-hatch (box animation still in flight): the hatch state machine is
     *    tokenised and guarded, so reset does NOT cancel the incubation — the
     *    single in-flight hatch still completes once, producing exactly one
     *    robot and releasing the box. This keeps the A4 race invariant.
     */
    resetPet() {
        const controller = this.robot?.tamagotchiController

        if (controller) {
            controller.reset()
            return {
                phase: 'pet',
                controllerReset: true,
                alive: controller.isAlive,
                wasteCount: controller.wasteObjects.length
            }
        }

        return {
            phase: 'hatch-pending',
            controllerReset: false,
            hatching: Boolean(this.box?.state?.isHatching),
            hasHatched: Boolean(this.box?.state?.hasHatched)
        }
    }

    /** Read-only scene/resource snapshot for the debug bridge and tests. */
    getVerificationState() {
        const scene = this.scene
        const boxModel = this.box?.model ?? null
        const robotModel = this.robot?.model ?? null

        const countMeshes = (root) => {
            if (!root) return 0
            let count = 0
            root.traverse((child) => {
                if (child.isMesh) count += 1
            })
            return count
        }

        return {
            sceneMeshCount: (() => {
                let count = 0
                scene.traverse((child) => {
                    if (child.isMesh) count += 1
                })
                return count
            })(),
            box: {
                modelInScene: Boolean(boxModel && boxModel.parent === scene),
                isHatching: Boolean(this.box?.state?.isHatching),
                hasHatched: Boolean(this.box?.state?.hasHatched),
                hatchToken: this.box?.hatchToken ?? 0,
                meshCount: countMeshes(boxModel),
                paletteConfigId: this.box?.paletteConfig?.id ?? null,
                paletteOrder: this.box?.paletteReport?.assignments?.map((entry) => entry.swatchHex) ?? null,
                disposedResources: this.box?.disposedResources ?? null
            },
            robot: {
                modelInScene: Boolean(robotModel && robotModel.parent === scene),
                loading: Boolean(this.robot?.loading),
                hasController: Boolean(this.robot?.tamagotchiController),
                meshCount: countMeshes(robotModel),
                paletteConfigId: this.robot?.paletteConfig?.id ?? null,
                paletteOrder: this.robot?.paletteReport?.assignments?.map((entry) => entry.swatchHex) ?? null
            },
            pet: this.robot?.tamagotchiController?.getResourceReport?.() ?? null
        }
    }

    update(deltaTime) {
        this.box?.update(deltaTime)
        this.robot?.update(deltaTime)
    }
}
