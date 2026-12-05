# 验证说明：共享调色链路与废料资源统一回收

本文件对应本次重构的 5 条验收检查（A1–A5），给出**可复现的本地验证方式**、
实测调色顺序、废料回收计数与重置/竞速后的画面结果。

- 运行环境：Node.js 18+（本次在 Node v24.19.0 / npm 11.17.0、Windows 11、
  系统 Chrome 158 下验证）；依赖已通过 `npm install` 安装。
- 两套自动化验证：
  - `npm run verify`（等价 `npm test`）：纯 Node 逻辑/资源断言，直接解析仓库内
    真实 GLB，无需浏览器/GPU，**11/11 通过**。
  - `npm run verify:e2e`：自动启动 Vite 并调用系统 Chrome（playwright-core +
    SwiftShader 软渲染）驱动真实页面，**13/13 通过**，产出截图与 JSON 报告。

---

## 1. 改动结构

| 文件 | 变化 |
| --- | --- |
| `src/Experience/Utils/MaterialPalette.js` | **新增**。共享着色链路 `applyMaterialPalette(root, config)` 与两份配置 `GIFT_BOX_PALETTE_CONFIG` / `ROBOT_PALETTE_CONFIG`；负责遍历顺序循环取色、克隆材质、颜色插值、金属度/粗糙度/自发光/平面着色，并返回每槽位报告（含原材质快照）。 |
| `src/Experience/World/Box.js` | 删除私有调色实现，改为调用共享函数并传入礼盒配置（保留 `box.palette` 别名）。孵化状态机引入单调 `hatchToken`，重复触发被 `canTrigger()` 拒绝；过期定时器/`finished` 回调按 token 失效；完成时先去重释放礼盒几何/材质/贴图再 `boxHatched`；新增 `cancelHatch()` / `dispose()` 与释放计数。 |
| `src/Experience/World/Robot.js` | 同样改为调用共享函数并传入机器人配置；`loadModel()` 幂等（`loading/model/_disposed` 三重守卫，迟到 GLB 场景会被释放，绝不产生第二个机器人）；新增 `disposeGltfScene()`。 |
| `src/Experience/World/WasteManager.js` | **新增**。废料资源 owner：一份共享 `IcosahedronGeometry(0.35,0)` + 一个仅作克隆源的模板材质；每个废料独立克隆材质并做 HSL 微差。`clear()` 是清理/重置/死亡的统一回收入口（移除场景 + 释放每个材质，**不碰共享几何**）；`dispose()` 仅在控制器销毁时把共享几何与模板材质各释放一次（幂等、带计数）。 |
| `src/Experience/World/TamagotchiController.js` | 持有 `WasteManager`；`cleanWaste()` / `reset()` / `die()` 全部走 `clearWasteObjects() → WasteManager.clear()`；`die()` 新增废料回收；新增 `destroy()`（清间隔、停 mixer、`wasteManager.dispose()` 一次）；`wasteObjects` 仍指向管理器的实时数组，旧调用方兼容。 |
| `src/Experience/World/World.js` | 新增统一入口 `resetPet()`：宠物已加载则 `controller.reset()`；孵化前调用则对在途孵化安全空转（不取消，保证恰好孵出一个机器人）。新增 `getVerificationState()` 资源快照。 |
| `src/script.js` | Reset 按钮改走 `world.resetPet()`；暴露 `window.tamagotchiGame` 验证桥（`deploy / triggerDeployRepeatedly / resetPet / cleanWaste / spawnWaste / killPet / destroyController / getState / checkPaletteIntegrity / countModelsInScene`）。 |
| `scripts/verify-logic.mjs`、`scripts/verify-e2e.mjs` | **新增**可复现验证脚本；`package.json` 增加 `test / verify / verify:e2e` 脚本与 `playwright-core` 开发依赖。 |

礼盒与机器人的**原有调色板与参数差异原样保留**，只是从两份复制代码变成
“同一函数 + 不同配置”：

| 参数 | 礼盒 `GIFT_BOX_PALETTE_CONFIG` | 机器人 `ROBOT_PALETTE_CONFIG` |
| --- | --- | --- |
| 调色板 | `#ffaec9 #ffd3ba #baffd8 #b4e7ff #dfc4ff`（5 色） | `#ffb3ba #bae1ff #ffffba #baffc9 #ffd9ba #e0bbff`（6 色） |
| 颜色插值 | `color.lerp(swatch, 0.75)` | 同左（0.75） |
| 金属度 | `min(0.24, (m.metalness ?? 0.1) + 0.1)` | `min(0.25, (m.metalness ?? 0.08) + 0.08)` |
| 粗糙度 | `clamp((m.roughness ?? 0.6) + 0.04, 0.42, 0.74)` | `clamp(m.roughness ?? 0.62, 0.5, 0.72)` |
| 自发光 | `swatch × 0.07`，`emissiveIntensity 0.18` | `swatch × 0.1`，`emissiveIntensity 0.2` |
| 平面着色 | `flatShading = true` | `flatShading = true` |

---

## 2. 自动化验证（推荐，可直接复现）

```bash
npm install          # 若尚未安装依赖
npm run verify       # Node 逻辑/资源断言：11/11 通过
npm run build        # 生产构建通过（Vite）
npm run verify:e2e   # 真实 Chrome 端到端：13/13 通过
```

`verify:e2e` 会自己启动 `vite`（127.0.0.1:5199，`--strictPort`），结束时按
**本次启动的 PID 树**用 `taskkill /PID <pid> /T /F` 清理；浏览器自动查找
`C:\Program Files\Google\Chrome\Application\chrome.exe`，也可用
`CHROME_PATH=/path/to/browser.exe` 指定 Edge 或其他 Chromium，用
`VERIFY_PORT=xxxx` 改端口。

产物：

- `verification-report/logic-report.json` — 11 项逻辑断言明细；
- `verification-report/e2e-report.json` — 13 项浏览器断言、控制台错误分类、截图清单；
- `verification-report/shots/00..06-*.png` — 各阶段实测画面；
- `verification-report/shots/07-ui-reset-button-flow.png` 与
  `verification-report/ui-smoke.mjs` — 额外的**真实 DOM 按钮**冒烟：
  Playwright 直接点击 Clean 模式按钮 → 点击 Do Action（3 个废料被清）→
  `killPet()` 后真实 Reset 按钮变为可用 → 点击该 `<sl-button>` →
  生命/电池恢复（截图 07，日志含完整 ACTION → DEATH → RESET 链路），应用侧 0 错误；
- `verification-report/vite-dev.log` — 验证服务器日志。

> 说明：E2E 通过 `window.__PET_HATCH_DELAY_MS=250` 与
> `window.__PET_WASTE_INTERVAL_MS`（按页面分别设为 600000 或 700）加速时序，
> 仅影响验证页面；生产代码默认仍是孵化延迟 8000ms、废料间隔 15000ms。

---

## 3. 手动复现（`npm run dev`）

```bash
npm run dev
# 打开终端打印的地址（Vite 默认 http://localhost:5173/）
```

打开 DevTools Console，模型加载时可直接看到共享链路的取色顺序日志：

```text
[Palette] Gift box shared pipeline order: 0:#ffaec9
[Palette] Robot shared pipeline order: 0:#ffb3ba → 1:#bae1ff → ... → 18:#ffb3ba
[Tamagotchi] window.tamagotchiGame verification bridge ready
```

然后按下面的脚本逐项核对（也可以直接点 UI：Deploy egg / 选 Clean / Do action /
Reset pet）：

```js
// A1：调色完整性（当前在场模型；孵化前只检查礼盒，孵化后只检查机器人）
tamagotchiGame.checkPaletteIntegrity()
// => { ok: true, problems: [], checked: ['gift-box'] 或 ['robot'] }
tamagotchiGame.getState().robot.paletteOrder   // 见第 4 节顺序
tamagotchiGame.getState().box.paletteOrder     // ['#ffaec9']

// A2：生成 5 个废料 -> 共享几何、独立材质
tamagotchiGame.spawnWaste(5)
tamagotchiGame.getState().pet.waste
// => { wasteCount:5, allMeshesShareGeometry:true, uniqueMaterialCount:5,
//      geometryDisposeCount:0, disposedMaterialCount:0, ... }

// Clean（等价 UI：Clean 模式 + Do action）
tamagotchiGame.cleanWaste()
tamagotchiGame.getState().pet.waste
// => { wasteCount:0, disposedMaterialCount:5, geometryDisposeCount:0 }

// 清理后再生：几何 UUID 不变、仍然可见
tamagotchiGame.spawnWaste(2)
tamagotchiGame.getState().pet.waste.geometryUuid // 与清理前相同
tamagotchiGame.cleanWaste()

// A5：死亡 -> 废料立即回收、材质释放、几何保留
tamagotchiGame.spawnWaste(4)
tamagotchiGame.killPet()
tamagotchiGame.getState().pet
// => { alive:false, waste:{ wasteCount:0, disposedMaterialCount:<累计+4>,
//      geometryDisposeCount:0 } }
tamagotchiGame.spawnWaste(1) // 死亡后共享几何仍可生成废料
tamagotchiGame.cleanWaste()

// 控制器销毁：共享几何/模板各释放一次，重复调用幂等
tamagotchiGame.destroyController()
tamagotchiGame.getState().pet.waste
// => { geometryDisposeCount:1, templateDisposeCount:1, disposed:true }
tamagotchiGame.destroyController() // 不抛错，计数仍为 1

// A3：重置 -> 电池/生命恢复，15s 间隔重启并自动再生成废料
tamagotchiGame.resetPet()
tamagotchiGame.getState().pet // alive:true, batteryLevel:100, intervalRunning:true
// 等待约 15s（或用 E2E 的 700ms 加速页）后 getState().pet.waste.wasteCount >= 1

// A4：孵化竞速（在点击 Deploy 后、礼盒动画结束前连续操作）
tamagotchiGame.deploy()
tamagotchiGame.triggerDeployRepeatedly(5)        // 首次 true，其余全 false
document.querySelector('[data-ui="resetButton"]').click() // 孵化中重置（宿主监听）
// 动画播放期间再来一轮：
setTimeout(() => {
  tamagotchiGame.deploy()
  document.querySelector('[data-ui="resetButton"]').click()
  document.querySelector('[data-ui="deployButton"]').click()
}, 450)
// 等机器人出现后：
tamagotchiGame.countModelsInScene()
// => { robotRoots:1, boxRoots:0, sceneChildren:... }
tamagotchiGame.getState().box
// => { modelInScene:false, hasHatched:true, disposedResources:{geometries:1, materials:1, textures:1} }
```

> 真实 UI 中 Reset 按钮在宠物死亡前为 `disabled`（设计上死亡后才启用）；
> 自动化/Console 场景可直接调用 `tamagotchiGame.resetPet()`，或对
> `[data-ui="resetButton"]` 宿主执行 `.click()`——脚本的监听挂在宿主元素上。
> 孵化前的 reset 不会取消在途孵化：带 token 的状态机保证这一次孵化恰好完成一次，
> 于是结果仍是“一个机器人 + 礼盒资源已释放”，与 A4 期望一致。

---

## 4. 实测调色顺序（按 `traverse` 深度优先、每材质槽递增）

**礼盒**（GLB 仅 1 个 mesh、1 个材质槽 `blinn1`，带 1 张内嵌底色贴图）：

```text
槽 0 -> #ffaec9
```

礼盒材质本身有手绘贴图（深蓝盒身 + 红丝带），调色是在 `material.color` 上向
`#ffaec9` 插值 0.75 后与贴图相乘，因此画面仍以贴图的深蓝/红为主、叠加统一的
暖粉染色——这与重构前两份代码使用的公式完全相同（Node 断言逐参数比对）。
见截图 `00-gift-box-palette.png`。

**机器人**（14 个 mesh；`Torso`/`Head`/`Hand.L`/`Hand.R` 为多材质，共 19 个
材质槽；无贴图，颜色完全来自材质因子，调色效果直观）：

```text
槽 0  #ffb3ba   槽 1  #bae1ff   槽 2  #ffffba   槽 3  #baffc9
槽 4  #ffd9ba   槽 5  #e0bbff   槽 6  #ffb3ba   槽 7  #bae1ff
槽 8  #ffffba   槽 9  #baffc9   槽 10 #ffd9ba   槽 11 #e0bbff
槽 12 #ffb3ba   槽 13 #bae1ff   槽 14 #ffffba   槽 15 #baffc9
槽 16 #ffd9ba   槽 17 #e0bbff   槽 18 #ffb3ba
```

截图 `01-robot-palette.png` 中可对应看到：桃橙色头部/顶盖、绿色头环与左臂
（`#baffc9` 系）、紫色双眼（`#bae1ff` 与 `#e0bbff` 系）、黄色躯干
（`#ffffba`）、粉色右臂/脚（`#ffd9ba`/`#e0bbff` 系），全部 `flatShading`
低多边形质感并带自发光微光。

**“不改动 GLB 原始材质”的证据**：`applyMaterialPalette` 对每个槽位先
`sourceMaterial.clone()` 再改克隆；Node 套件对两个真实 GLB 应用前后的
原始材质做了 `color/metalness/roughness/emissive/flatShading` 快照深比较
（`A1-gift`、`A1-robot` 通过）；浏览器桥 `checkPaletteIntegrity()` 进一步确认
当前挂载的材质 UUID 全部属于克隆报告、没有任何源材质仍挂在 mesh 上、源材质
快照值未变。

---

## 5. 废料回收与重置后的画面结果

- **共享几何**：`WasteManager.geometry` 是控制器级单例，所有废料
  `mesh.geometry === manager.geometry`（E2E `allMeshesShareGeometry:true`）。
- **独立材质**：每个废料 `new Mesh(sharedGeometry, templateMaterial.clone())`，
  5 个废料得到 5 个不同材质 UUID，并在模板 `#b89682` 基础上做
  ±0.03 H / ±0.05 S / ±0.04 L 的随机微差（与原视觉一致）。
- **清理（Clean）**：`02-waste-spawned.png` 中机器人脚边有 5 个棕色平面
  着色二十面体并带阴影；执行 Clean 后画面中废料全部消失，5 个材质各自
  `dispose()`（计数 `disposedMaterialCount=5`），而 `geometryDisposeCount=0`。
- **清理后再生**：`03-waste-reused-geometry.png`，新废料与清理前同一
  `geometryUuid`，正常渲染——证明没有误释放共享几何。
- **重置（Reset）**：`04-waste-after-reset.png` 显示电池回到 100%、状态条
  “All better! Choose a mode to keep playing”，加速间隔（700ms）下重置后
  自动生成的新废料出现在机器人脚边且材质有效；Node 套件还连续跑了 4 轮
  “生成 3 个 → clear → 再生成”，几何 dispose 计数始终为 0。
- **死亡（Death）**：`05-after-death-cleanup.png`；电量归零（或桥 `killPet()`）
  触发 `die()`，废料从场景移除、材质释放，`geometryDisposeCount` 仍为 0；
  死亡后仍能用同一几何生成废料。
- **控制器销毁**：`destroy()` 才把共享几何与模板材质各 `dispose()` 一次
  （计数均为 1），重复 `destroy()` 幂等；这满足“共享几何体只能在宠物控制器
  销毁时释放一次”。

---

## 6. A4 孵化竞速的实测结果

E2E Page 4 在礼盒已加载后：

1. `game.deploy()` 返回 `true`（唯一一次成功触发，token=1）；
2. 紧接着 `triggerDeployRepeatedly(5)` 的 5 次调用全部返回 `false`
   （`canTrigger()` 因 `isHatching` 拒绝）；
3. 对 Deploy / Reset 宿主派发真实 DOM click；
4. 450ms 后（Hatch 动画播放中）再执行一轮 `deploy()` + Reset + Deploy；
5. 等待机器人加载完成并静置 2.5s 让所有过期回调 settling。

最终断言（截图 `06-race-single-robot.png`）：

```text
countModelsInScene() = { robotRoots: 1, boxRoots: 0 }
box.state            = { modelInScene: false, hasHatched: true,
                        disposedResources: { geometries: 1, materials: 1, textures: 1 } }
robot                = { modelInScene: true, hasController: true }
checkPaletteIntegrity() = { ok: true }
pageErrors = 0，应用侧 console errors = 0
```

原理：重复部署在状态守卫处被挡；即使旧的 8s 定时器或 mixer `finished`
回调迟到，也会因捕获的 `hatchToken` 与当前世代不一致而直接返回，不会二次
`onAnimationFinished()` / 二次 `boxHatched`；`Robot.loadModel()` 自身还有
`loading/model/_disposed` 幂等守卫。礼盒完成时先从场景移除并释放其
几何/材质/贴图（集合去重），再通知 World 加载机器人，因此不存在两个机器人
或残留礼盒材质。

---

## 7. 验收检查对照

| 检查 | 要求 | 自动化对应 | 结果 |
| --- | --- | --- | --- |
| A1 | 共享着色函数、克隆材质、遍历顺序循环取色、不改 GLB 原材质、两模型保留各自配置 | `verify-logic` 的 `A1-static/A1-config/A1-gift/A1-robot`；E2E `E2E-A1-gift-order`、`E2E-A1-robot-order` | ✅ 11/11 + 13/13 |
| A2 | 清理移除网格并释放独立材质，共享几何不释放且可复用 | `A2-share`；E2E `E2E-A2-share-resources / clean-releases-materials / geometry-reuse` | ✅ |
| A3 | 重置后再次生成废料仍可见、资源有效 | `A3-reset-cycles / A3-controller-reset`；E2E `E2E-A3-reset-respawn`（真实间隔） | ✅ |
| A4 | 动画结束前重复部署/重置：仅一个机器人、礼盒资源释放 | `A4-duplicate-trigger / A4-stale-finished`；E2E `E2E-A4-race-single-robot` + 截图 06 | ✅ |
| A5 | 死亡清理废料与材质，几何保留到控制器销毁 | `A5-death-cleanup / destroy-once`；E2E `E2E-A5-death-cleanup / geometry-usable-after-death / destroy-once` | ✅ |

环境噪声说明：无头验证中浏览器报告的 8 条 console error 全部来自
`fonts.googleapis.com / fonts.gstatic.com` 连接被关闭（沙箱网络）与
`/favicon.ico` 404（仓库本就没有 favicon），与本次改动无关；E2E 已按来源
过滤，应用自身无未捕获异常、无应用侧 console 错误。
