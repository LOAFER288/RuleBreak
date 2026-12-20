# RuleBreak 初始网络协议

逻辑契约，具体 SDK 接口在 Phase 1 锁版时核对。Colyseus 通过 WebSocket 传输。服务端从连接识别玩家，房间码只用于找房。客户端提交意图，不提交坐标、命中、HP、得分或比赛结果。

## 1. 房间与比赛状态

| 当前状态 | 条件 | 新状态与动作 |
|---|---|---|
| Lobby | 2–8 人全员准备，房主请求开始 | Countdown，生成新 matchId，锁定新入房，设开赛时间 |
| Countdown | 人数或准备条件失效 | Lobby，取消开赛并废弃本局标识 |
| Countdown | 到达开赛时间且条件仍满足 | Playing，设比赛截止时间 |
| Playing | 到达截止时间 | Results，先冻结再按 GDD 第 2 节公布排名 |
| Playing | 持续只有一人在线超过宽限 | Results，原因 insufficient_players，无正常胜者 |
| Results | 房主发起再战 | Lobby，清除上一局状态和准备，重新准备后方可开赛 |
| 任意 | 无人在线且宽限结束 | 销毁房间，取消所有任务、凭据和待发消息 |

多人恢复时取消单人计时。投票、预警和节点均在 Playing 内并行。重赛清除输入、序号确认、生命与弹道、冷却、规则、投票、节点、贡献和积分。跨局消息即使延迟抵达也无效。

**Phase 1 特例**：只在 Lobby 的占位场地验证移动，matchId 为空，无倒计时、战斗或得分。正式比赛接入后只在 Playing 接受参赛操作。Phase 2 可用隔离测试场景验证战斗，不要求提前实现完整房间流程。

**Phase 3.1 实现**：`ready` 消息载荷为布尔值，`start` 无载荷；服务端通过会话识别本人。Countdown 允许取消准备，任何成员退出或准备失效即废弃 matchId、全员重置准备并解锁。服务端同步同一单调时钟基准的毫秒 serverTime、startsAt；倒计时长度 3000 ms，进入 Playing 时 startsAt 更新为实际开始时间，tick 从 0 计数。endsAt 暂为 0（未启用截止），Results 暂不触发。错误通过 `match-error` 返回（not_host、not_ready、already_started、invalid_start、invalid_ready），取消倒计时广播 countdown_cancelled。非 Playing 输入拒绝 not_playing，否则按本局 matchId、递增 seq 和接收超时校验。已预留但未连接的席位也必须通过阶段检查。

**Phase 3.2 实现**：Countdown 的 endsAt 仍为 0；Playing 开始才设置 endsAt = startsAt + 360000。服务端在输入接收、固定步及离房处理前检查截止，`serverTime >= endsAt` 时禁止当步操作或计分。成员 `rank` 为权威实时名次（未开始为 0），按总积分降序且同分同名次；槽位仅用于同分行的稳定显示。Results 同步 `endedAt`（正常为 endsAt，人数不足为服务端发现超宽限的时间）、`resultReason`（time_limit / insufficient_players）与 `results`（排序后的独立快照，行含 playerId、nickname、rank、kills、deaths、scoreHalf、winner）。winner 为服务端判定的共同胜者标记；人数不足时全部 false。快照在进入 Results 时生成一次，成员后续离开不修改结果。Results 不接受局内操作，不启用再战。正式时钟不接受网络配置；Phase 3.1 的离房移除行为保持，离开者不参与本阶段结果，Phase 5 再接完整断线保留及恢复。

## 2. 客户端请求

字段名为逻辑名称。create、join、reconnect 可由框架操作承载。局内请求带 matchId，房间操作绑定当前会话。时间戳为服务端同一时钟的毫秒数，位置为逻辑像素。截止判定使用服务端时间，等于截止时间时已关闭。

| 请求 | 字段 | 验证与结果 |
|---|---|---|
| create / join | nickname，加入另带 roomCode | 昵称最多 16 字符，安全显示。验证房间码、容量及阶段，成功绑定 playerId 并下发当前状态 |
| input | matchId、seq、moveX、moveY、aimX、aimY、dash、melee、shoot | seq 为会话内本局递增整数。移动轴各取 -1、0、1，斜向归一化。瞄准为有限非零方向向量（服务端归一化），动作按键为布尔意图，冷却与合法性由服务端判定 |
| ready / start | ready 带布尔值，start 无参数 | 仅本人改准备，房主按状态表请求开赛 |
| vote | matchId、voteId、ruleId | 当前参赛者在线且未截止，候选合法。每人一票，可覆盖，死亡等待也可投票 |
| rematch | matchId | 仅 Results 的房主可请求回房 |
| leave / reconnect | 主动离开无参数，重连使用私有短期凭据 | 主动离开立即失去资格。重连只恢复原玩家和原房间，拒绝过期或无效凭据 |

Phase 1 只接入 create、join、移动 input、退出与断线清理。校验消息形状、范围、频率、身份和阶段。无效、重复或过期输入不得改变状态。按键释放或窗口失焦发送零移动，断线立即清空输入。失败向本人返回可识别原因，如无效房间、已满、已锁定、无权限或会话失效，不回传敏感信息。

**Phase 2.1**：继续在 Lobby、空 matchId 验证移动与冲刺。input 必须包含上述 7 个字段，不接受附加坐标或冷却值。dash 是空格按住意图，仅 false→true 的边沿请求启动；在冷却中的请求不排队。服务端记住当前模拟步前的首次合法边沿，避免短按因后续 release 被覆盖。按 50 Hz 模拟步计算冲刺 8 步、冷却 150 步（从启动计时），权威状态以 aimX/aimY、dashTicks、dashCooldownTicks 同步；客户端仅显示，20 Hz 同步可能跳过中间步。方向在开始时锁定，移动向量非零时优先，否则瞄准。玩家、输入和冲刺状态在离房时一起清理。

**Phase 2.2**：Lobby 灰盒联机继续使用空 matchId。新客户端同时发送布尔字段 `shoot` 和 `melee`。旧 7 字段移动输入仍可用，缺少两项时视为无攻击意图。只带其中一项、类型错误或附加坐标、目标、伤害等字段的包整体拒绝。攻击仅在 false→true 边沿尝试，保留模拟步前每种武器首个符合条件的边沿及其方向，250 ms 后失效。同一模拟步双武器均可执行时近战优先，冷却内按下不排队。两种独立冷却分别为 25、40 个模拟步。

## 3. 服务端输出

初次加入或恢复时取得完整权威状态，之后同步变化。下列为按阶段增加的字段组。

| 持续状态 | 最小内容 |
|---|---|
| 房间与时钟 | roomCode、hostId、phase、matchId、serverTime、startsAt、endsAt，成员 ID、昵称、连接与准备状态 |
| 玩家与弹道 | 初期只需 ID 与位置。后续补充朝向、速度、HP、存活、保护与复活截止、冷却截止、弹道 ID 与位置，预留 lastProcessedSeq |
| 规则与投票 | 按生效顺序的规则 ID、待生效规则及 effectiveAt、voteId、候选及 closesAt |
| 节点 | 无节点为空，否则有 nodeId、中心、半径、expiresAt、占领者、累计时间、目标时长、是否争夺 |
| 积分与结果 | 每人击杀、死亡、助攻、目标分、总分，结束原因、最终排名及共同胜者列表。分值以整数半分传输 |

瞬时事件含 matchId、eventId、发生时间、类型及相关实体 ID。攻击、命中、击退、死亡、预警、投票结束、节点奖励和结算提示独立发送。死亡带击杀者或环境死因，预警带生效时间。客户端按局和事件 ID 去重，重连从状态恢复 HUD，不重播旧特效或根据特效加分。短期凭据、伤害明细和种子不进入公开状态。

**Phase 2.2**：20 Hz 权威状态同步 `members` 的 `shootCooldownTicks`、`meleeCooldownTicks` 以及 `projectiles`（房间内唯一 ID → `ownerId, x, y`）。弹道被挡、命中、到达最大射程或射手离房时从状态删除。极短弹道可在两次状态同步之间完成，仍通过事件播放射击和命中效果。

`combat-events` 按发生的模拟步批量广播。批包含 `matchId, eventId, timeMs, events`，`eventId` 为房间内递增模拟步号，`timeMs` 为房间模拟时间。批内索引区分同一步的事件。客户端在同一连接内只处理较新的批，离房时清理表现。

| 事件 | 字段 |
|---|---|
| `attack` | `kind`（`shoot` 或 `melee`）、`attackerId`、`origin`、`aim` |
| `hit` | `kind`、`attackerId`、`targetId`、`position`，施加近战击退时附 `knockback.from` 与 `knockback.to` |

客户端以公开试验参数显示预期伤害，服务端命中记录供 Phase 2.3 接入扣血。

**Phase 2.2.1** 沿用 `input` 形状。客户端只提交挥砍意图，所有权、目标、反弹次数、倍率及防御结果由服务端决定。

- 权威 `members` 增加 `defenseTicks, defenseAimX, defenseAimY`，有剩余时间和额度才显示有效扇形。扇形中心用该玩家的权威位置。20 Hz 状态同步可能跳过当步消耗的窗口。
- `projectiles` 增加 `aimX, aimY, reflections`。弹反更新同一 ID 的所有者、位置和方向，方向为来弹方向反转 180°。服务端重置完整初始射程，并使用该模拟步剩余时间继续飞行。格挡、命中或到达生命周期边界删除弹道。
- `combat-events` 新增 `reflect` 和 `block`，两者均带 `defenderId, projectileId, previousOwnerId, position, aim`。`position` 为接触点，弹反事件的 `aim` 为回弹方向，格挡事件的 `aim` 为防御的锁定方向。同一事件继续按房间连接及事件批号去重。收到格挡事件时，客户端播放效果，弹道去留以权威状态为准。
- `hit` 新增 `damage`，即命中时的候选伤害。`attackerId` 为命中时的当前所有者，HUD 直接显示服务端给出的预期伤害。

**Phase 2.3** 继续使用原 `input`，服务端拒绝客户端提交的 HP、击杀与积分字段。死亡期间验证序号，但不执行操作。状态新增 `tick`（50 Hz 模拟步号）以及成员的 `hp, maxHp, alive, respawnAtTick, protectionUntilTick, kills, deaths, scoreHalf`。截止步与状态的 `tick` 共用时基，字段为 0 表示无相应计时；积分显示为 `scoreHalf / 2`。

- `hit.damage` 自此为实际扣除的 HP，`candidateDamage` 为候选伤害，远程的 `reflected` 标记反弹来源。不会对受保护或已死亡角色下发实际伤害的命中事件。
- `death` 事件带 `targetId, killerId?, position, respawnAtTick`。`respawn` 带 `playerId, position`。仍按连接、局标识和事件批号去重。事件可能先于下一份状态补丁，击杀、死亡、HP 和积分以权威状态为准。

## 4. 恢复与同步演进

- 断线即撤销控制、碰撞、占领资格并处理房主迁移。Phase 5 接入 [GDD 第 7 节](GDD.md) 的完整恢复。恢复后废弃旧连接输入，参战时间不早于断线时刻加正常复活时长，死亡者还须满足原复活截止时间。
- 首版直接绘制收到的位置，保留 seq 和 matchId。Phase 6 先量测，再按需插值其他玩家。若增加本地预测，服务端回传 lastProcessedSeq，客户端从权威位置重放未确认输入并平滑校正。弹道与命中仍由服务端裁决。
- 初始可调试验值为模拟 50 Hz、状态同步 20 Hz、输入 25–50 Hz。启用插值后再试约 100 ms 缓冲。它们不构成交付性能指标。
