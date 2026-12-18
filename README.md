# RuleBreak

Phase 2.2.1 支持通过房间码在本地联机。用 WASD 移动、鼠标瞄准、空格冲刺、左键射击、右键挥砍并开启短暂防御。

## 准备环境

安装 Node.js 24 LTS（至少 24.12）、npm 11 和 Git。在项目根目录打开 PowerShell，执行以下命令。

```powershell
node --version
npm --version
git --version
npm ci
```

`npm ci` 按根目录的 `package-lock.json` 安装依赖。全项目共用一份锁文件，各工作区的 `package.json` 列出各自直接使用的依赖。修改依赖时在根目录执行 `npm install` 更新锁文件，并和清单一起提交。

## 启动客户端和服务端

在项目根目录打开两个终端。在第一个终端运行客户端。

```powershell
npm run dev:client
```

打开 [客户端](http://127.0.0.1:5173/)。看到“竞技场已加载”和画布里的矩形网格后，可以创建或加入房间。

在第二个终端运行服务端。

```powershell
npm run dev:server
```

打开 [服务健康检查](http://127.0.0.1:2567/health)，应返回 `{"status":"ok","project":"RuleBreak"}`。也可以在另一个终端运行 `Invoke-RestMethod http://127.0.0.1:2567/health`。在运行服务的终端按 Ctrl+C 即可停止。

启动脚本会先编译 `shared`。改动共享源码后，运行 `npm run build:shared`、刷新页面，并在需要时重启开发进程。

## 双人测试

1. 在两个独立浏览器或浏览器配置文件中打开客户端。A 输入昵称并创建房间，把显示的 6 位房间码给 B。
2. B 输入昵称和房间码并加入。两端应显示相同成员、房主和 `2 / 8 人`。每个浏览器用“你”标出本人的成员条目。
3. 两人分别和同时按 WASD，确认双方都能看到移动。自己的角色有白色描边和“你”标记。松键或移走键盘焦点应停止移动，角色可互相穿过并停在地图边界。如果按键未响应，点击竞技场恢复键盘焦点。
4. 朝墙直走、斜走并冲刺，角色应停在墙外或沿墙滑动。鼠标瞄准时双方应看到朝向变化；静止按空格沿瞄准冲刺，移动时按空格沿移动方向冲刺，双方应看到金色描边。冲刺冷却为 3 秒，冷却内重复按键不再次冲刺。
5. 在开阔处靠近到约四个角色直径以内，互相射击，再贴近到约两个角色直径挥砍。双方应看到同一次命中，且在房间面板看到预期伤害。左、右键各按一下出手，冷却中重复点击无效。尝试在一种武器冷却时使用另一种。

6. 隔着墙尝试射击和贴墙角挥砍，再在同侧把目标击退到墙或边界。确认遮挡生效、双方看到同一结果，角色停在合法位置。尝试同时攻击和冲刺期间攻击。

7. B 点击离开后，A 应回到 `1 / 8 人`，橙色角色消失。B 再次加入后在移动时直接关页，A 也应更新。A 离开后等待约 1 秒，再用原房间码加入，应提示房间不存在或已失效。

### 弹反与格挡

1. 两人到同一开阔区域，相距约六个角色直径，面向对方。A 左键射击，B 在子弹接近时朝 A 右键挥砍。双方应看到弹反提示、紫色弹道向 A 返回。让 A 站住，核对提示显示由 B 命中 A。
2. 等冷却就绪后重做。A 在紫色弹道回到身前时朝 B 右键挥砍。双方应看到黄色格挡标记，紫色弹道消失，A 无新增命中提示。
3. 用移动或冲刺调整防御位置，观察扇形中心随角色移动、方向保持在挥砍时的朝向。隔墙重复射击和挥砍，确认掩体阻挡来弹及防御。

允许房主独自在大厅等待其他玩家。房间码使用去掉易混字符的字母和数字，支持小写输入。房主离开时由最早加入且仍在线的成员接任。断开连接会移除该成员，再加入时获得新的临时身份。房间和未用席位由服务端进程管理。

## 验证工程

```powershell
npm ls --workspaces --depth=0
npm run typecheck
npm run build
npm test
```

`typecheck` 检查三个工作区的应用源码类型。`build` 生成三个工作区各自的 `dist/`。`npm test` 用 Vitest 启动临时 Colyseus 服务，通过真实 HTTP 和 WebSocket 检查健康接口、房间和权威移动。构建后可用 `npm start --workspace @rulebreak/server` 运行服务端 JavaScript。启动前先停止占用 2567 端口的开发服务。

构建后可关闭开发服务，运行 `node scripts/phase21-browser.mjs --combat` 执行 Windows 双浏览器联机验证。脚本用两个独立 Chromium 配置文件启动构建版，检查画布像素、命中、冷却与连接清理。默认用 Chrome，也可用 `CHROME_PATH` 指定 Edge 的可执行文件。可用 `RULEBREAK_TEST_CLIENT_PORT`、`RULEBREAK_TEST_SERVER_PORT` 更换默认测试端口，改服务端口时在构建客户端前将 `VITE_SERVER_URL` 设为匹配的本地服务地址。

本阶段双浏览器专项验收使用 `node scripts/phase21-browser.mjs --defense`，通过画布及房间提示核对弹反、格挡、共用额度及掩体遮挡。双弹测试由额外的 WebSocket 参测客户端提供第二颗来弹。

## 目录和配置

| 路径 | 用途 |
| --- | --- |
| `client/` | `src/lobby.ts` 连接房间，`src/movement-input.ts` 采集按键，`src/arena.ts` 绘制服务端同步的角色位置。 |
| `server/` | `src/join-lobby.ts` 校验房间码并申请席位，`src/lobby-room.ts` 管理名单、输入和模拟，`src/movement.ts` 计算位移与边界，`src/combat.ts` 和 `src/combat-collision.ts` 处理双武器、弹道、命中和击退。 |
| `shared/` | 纯 TypeScript 共享包。两端共用房间和地图参数、输入校验和状态类型。 |
| 根目录 `package.json` | 声明工作区、工具版本和统一执行命令。 |
| `tsconfig.base.json`、各工作区 `tsconfig.json` | 根配置定义公共的严格检查选项，各工作区补充浏览器或 Node.js 的模块和类型设置。 |
| `.gitignore` | 忽略依赖、构建产物及本地凭据文件。 |

开发进度见 [docs/TASKS.md](docs/TASKS.md)。
