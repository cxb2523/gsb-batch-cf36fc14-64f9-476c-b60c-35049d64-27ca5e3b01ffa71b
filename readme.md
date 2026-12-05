# Tamagotchi

A 3D virtual pet game built with Three.js.

## Setup
```bash
npm install
npm run dev
```

## How to Play
1. Click **Deploy Egg** to hatch your pet
2. Choose a mode: **Feed**, **Play**, or **Clean**
3. Click **Do Action** to interact
4. Watch the battery level—keep it charged!
5. Click **Reset Pet** if your pet powers down

## Verification
The gift box and robot share one config-driven material palette pipeline
(`src/Experience/Utils/MaterialPalette.js`), and waste uses one shared geometry
with per-waste cloned materials recycled uniformly on clean / reset / death
(`src/Experience/World/WasteManager.js`).

```bash
npm run verify      # Node logic + real-GLB resource assertions (A1/A2/A3/A5 + hatch race guard)
npm run verify:e2e  # Headless Chrome end-to-end checks with screenshots and JSON report
```

See [VERIFICATION.md](./VERIFICATION.md) for the full reproducible walkthrough,
the exact traversal-order palette sequence, dispose counters, and expected
frames after clean / reset / death / race.

## Credits
- Robot model by [Tomás Laulhé](https://www.patreon.com/quaternius), modified by [Don McCurdy](https://donmccurdy.com/). CC0.
- Built with [three.js](https://threejs.org).