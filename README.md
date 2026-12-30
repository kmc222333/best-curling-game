# PEBBLE & GRANITE（《砾冰壶艺》）

[![make.fun · best-curling-game-20261228-2125](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/kmc222333/best-curling-game/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/kmc222333/best-curling-game/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)

原创北欧转播级俯视离线桌面冰壶战术游戏——**100% 离线静态文件、零外部依赖、零网络请求**，桌面 Chrome 键鼠即开即玩。

- **模式**：`1P vs AI Skip`（`Club` / `Regional` / `Skip Master` 三档难度）与 `2P Local` 本地双人轮流对战。
- **队伍**：**NORTHFJORD（绯红队）** vs **SOLSTICE（琥珀金队）**。
- **画面**：`1280×800`（16:10）横版俯视全冰道，采用 C¹ 平滑广播投影（大本营及前保护区 `x = 25.5–32.2m` 为 **1:1 纯等比圆形几何**，`12ft` 大本营直径 `300px`），程序化砾冰纹理、雪松木黄铜护板、冰下通透标线、人字抛光刷冰轨迹、双摆动扫冰刷头、碰撞冲击波、底部常驻 **House Cam** 高倍放大镜与局末 **Caliper** 卡尺测距环。
- **音效**：纯 WebAudio 实时程序化合成（砾冰滑行低鸣、节奏扫冰沙沙声、花岗岩清脆撞击声、违规提醒与计分琶音），零音频文件。

---

## 快速运行

### 方式 1：本地静态服务（推荐，ES Modules）
```bash
node scripts/serve.mjs
# 打开浏览器访问 http://127.0.0.1:8765/
```

### 方式 2：核心物理、规则与 AI 自测（Node 22+）
```bash
node scripts/test_core.mjs
```

---

## 操作说明

| 操作 | 按键 / 鼠标 | 说明 |
|---|---|---|
| **摆帚瞄准** | 鼠标移动 / `WASD` / 方向键 | 在冰面放置队长目标帚，虚线弧线实时预览无刷冰基准旋转轨迹（含撞击后偏转示意）。 |
| **切换旋转（Handle）** | `Q` / `E` 或点击 `CCW` / `CW` | `CW`（内旋顺时针，向右/下方弯）、`CCW`（外旋逆时针，向左/上方弯）。 |
| **蓄力投壶** | 按住 `Space` / 鼠标左键 / Action 按钮 | 底部力量条标注 `SHORT / GUARD / DRAW / HIT / PEEL`，松手掷出；右键或 `Esc` 取消蓄力。 |
| **刷冰控线** | 滑行中按住 `Space` / 鼠标左键 | 冰壶过近掷壶线后激活：降低摩擦 **34%**（延远滑距）并拉直侧移曲率 **58%**，消耗刷冰耐力槽。 |
| **全力冲刺刷冰** | 刷冰同时按住 `Shift`（或连按） | 触发 `HURRY HARD!` 满强度刷冰，加速抛光并飞溅冰屑。 |
| **静音 / 帮助** | `M` / `H` | 一键开关音效或查看规则说明。 |

---

## 完整冰壶规则

- **局数与壶数**：默认 **4 局 × 每队 6 壶**；标题页可选 `2 / 4 / 6` 局与 `6 / 8` 壶/队（WCF 锦标赛制）。总分打平自动进入 **Extra End 决胜局**。
- **后手权（Hammer）**：后手队投本局最后一壶；**得分方下局交出后手**，**空局（0–0 Blank End）保留后手**。顶部常驻金色 `HAMMER` 徽标，局末结算卡明确显示交接。
- **自由防守区（Free Guard Zone, FGZ）**：前 4 壶（6 壶制）或前 5 壶（8 壶制）内，位于远掷壶线与圆心线之间且不在大本营圆圈内的对方占位壶受保护；若被直接击打出界，系统自动**作废投壶并精确还原被碰移的占位壶**（`FGZ VIOLATION — GUARD RESTORED`）。
- **短壶 / 出界判定**：未碰他壶且未完全越过远掷壶线的投壶判短壶移除（`HOG LINE SHORT`）；完全越过底线或触碰侧边护板立即移出冰面（`OUT OF PLAY`）。
- **计分与卡尺测距**：仅触及 `12ft` 大本营圆圈的冰壶有效；距圆心（Button）最近一壶的队伍得分，分值为该队所有比对手最近一壶更靠近圆心的壶数。局末在大本营渲染**同心虚线卡尺圆**，自动避开所有冰壶标注截止距离（如 `CALIPER 97cm`）与 `+1 / +2` 得分徽章。

---

## 目录结构

```text
best-curling-game/
├── LICENSE                      # MIT 许可
├── README.md                    # 本文件
├── PLAN.md                      # 阶段 1 完整拆解方案
├── game/                        # 离线静态成品（零外链、零构建）
│   ├── index.html               # 入口页（含内联 SVG data: favicon）
│   ├── style.css                # 16:10 广播级样式（系统字体回退）
│   └── src/
│       ├── main.js              # 主循环、状态机、键鼠控制与 ?shot= 真实物理回放钩子
│       ├── physics.js           # 1/120s 固定步长砾冰摩擦、旋转侧移、刷冰与花岗岩弹性碰撞
│       ├── rules.js             # 局数/壶数、Hammer、FGZ 恢复、掷壶/底线判定与卡尺计分
│       ├── ai.js                # 同物理前向仿真战术 AI（占位/进营/冻结/清壶）与动态刷冰
│       ├── renderer.js          # 离线砾冰纹理、人字刷冰轨迹缓冲、双刷头、粒子与 House Cam
│       ├── hud.js               # 顶部比分板、Hammer 徽标、控制坞与不遮挡大本营的结算卡
│       └── audio.js             # WebAudio 实时程序化音效
├── screenshots/                 # 4 张 1280×800 真机 Chromium 渲染截图（单张 ≤ 256 KiB）
│   ├── 01-sheet-overview.jpeg
│   ├── 02-aim-power-curl.jpeg
│   ├── 03-sweep-collision.jpeg
│   └── 04-end-scoring.jpeg
└── scripts/
    ├── serve.mjs                # 零依赖本地静态服务
    └── test_core.mjs            # Node 22+ 物理/规则/AI 核心自测脚本
```

---

## 截图说明（均由 Chromium 真实运行代码直出，无修图/合成）

1. **`screenshots/01-sheet-overview.jpeg`**（`1280×800`，128.4 KiB）— **封面全景**：第 3 局中盘（`END 3 / 4`，`3 — 2`，红队 `HAMMER`），完整俯视冰道与大本营、红金两队 7 壶攻防、亮丽人字抛光刷冰轨迹+双摆动刷头+`HURRY HARD!` 与 `LYING 1 · NFJ`。
2. **`screenshots/02-aim-power-curl.jpeg`**（`1280×800`，126.3 KiB）— **瞄准/力量/旋转系统**：绕过中路占位壶的顺时针内旋（`CW`）虚线弧线预览、队长目标帚、`House Cam` 放大镜、`RELEASE DRAW 37%` 分段蓄力条。
3. **`screenshots/03-sweep-collision.jpeg`**（`1280×800`，126.6 KiB）— **刷冰轨迹 + 碰撞瞬间**：长段强刷拉直轨迹直达大本营撞击点，绽放花岗岩冲击波圆环、冰屑与 `HEAVY TAKEOUT IMPACT!`，底部 `CCW`、`HIT 71%` 与消耗后的体力条。
4. **`screenshots/04-end-scoring.jpeg`**（`1280×800`，138.1 KiB）— **局末卡尺计分与后手交接**：右侧大本营叠加 `CALIPER 97cm` 虚线测距圆与 `+1/+2` 得分徽章，左侧空旷冰道停靠结算卡（`3+0+2=5` vs `0+2+0=2`），顶部与卡片同步展示 `HAMMER → SOLSTICE (END 4)`。

---

## 实测验证结果

- **Node `v22.23.4` 核心自测（`scripts/test_core.mjs`）**：**9/9 通过**（进营距离 `29.14m` vs Tee `29.2m`；CW/CCW 对称侧移 `±1.01m`；刷冰增远 `+5.85m` 且显著控直；花岗岩碰撞动量传递；短壶移除；FGZ 违规还原；计分与后手/空局规则；2 局 AI vs AI 完整模拟平均 `6.0ms/shot`；瞄准求解误差 `0.001m`）。
- **静态离线与安全扫描**：`game/` 内零 `http(s)://` 外链、零 `fetch`/XHR/WebSocket/eval。
- **Chromium 实机运行**：9/9 请求全部 `200 OK`（本地 `127.0.0.1`），**0 控制台错误、0 外部网络请求**；实测点击开局后 AI 正确在红队持后手时先手投壶并进入滑行阶段。

---

## 提交前核验状态（尚未正式提交）

- 已按 `best-curling-game-20261228-2125-kit` 原样接入 `vendor/makefun-game.ts`（sha256 与官方 kit 一致）、根目录 Node 22 `main.ts`、`shots.json` 与 `.makefun/owner.json`。
- 已用 Node `v22.23.4` 实测双跑 `MAKEFUN_OUTPUT_DIR=/tmp/curling-out node main.ts`，`dossier.json`（`866,629` B）双跑 `sha256` 一致且 9 个源码文件零截断。
- 待主 Agent 完成新建公开 GitHub 仓（`kmc222333/best-curling-game`）、`kit check` 全项核验并经老板确认后再正式提交。
