import { Client, CloseCode, MatchMakeError, ServerError, type Room, type SeatReservation } from "@colyseus/sdk";
import {
  COMBAT_EVENTS, LOBBY_JOIN_PATH, LOBBY_ROOM, MAX_PLAYERS, MOVE_INPUT, MOVE_INPUT_ERROR,
  SIMULATION_HZ, RoomError,
  MATCH_ERROR, READY, START,
  normalizeNickname, normalizeRoomCode,
  type CombatEventBatch, type LobbyState,
} from "@rulebreak/shared";
import { arena } from "./arena";
import { bindMovement } from "./movement-input";

type Lobby = Room<unknown, LobbyState>;

const sdk = new Client(import.meta.env.VITE_SERVER_URL || "http://127.0.0.1:2567");
const form = document.querySelector<HTMLFormElement>("#lobby-form")!;
const controls = document.querySelector<HTMLFieldSetElement>("#lobby-controls")!;
const nicknameInput = document.querySelector<HTMLInputElement>("#nickname")!;
const codeInput = document.querySelector<HTMLInputElement>("#room-code")!;
const createButton = document.querySelector<HTMLButtonElement>("#create-room")!;
const leaveButton = document.querySelector<HTMLButtonElement>("#leave-room")!;
const status = document.querySelector("#connection-status")!;
const errorBox = document.querySelector<HTMLElement>("#room-error")!;
const roomPanel = document.querySelector<HTMLElement>("#room-panel")!;
const roomCodeLabel = document.querySelector("#current-room-code")!;
const memberCount = document.querySelector("#member-count")!;
const dashStatus = document.querySelector('#dash-status')!;
const combatCooldowns = document.querySelector("#combat-cooldowns")!;
const combatFeedback = document.querySelector("#combat-feedback")!;
const lifeHp = document.querySelector("#life-hp")!;
const lifeScore = document.querySelector("#life-score")!;
const lifeRank = document.querySelector("#life-rank")!;
const lifeStatus = document.querySelector("#life-status")!;
const memberList = document.querySelector("#member-list")!;
const readyButton = document.querySelector<HTMLButtonElement>("#ready-player")!;
const startButton = document.querySelector<HTMLButtonElement>("#start-match")!;
const matchStatus = document.querySelector("#match-status")!;
const game = document.querySelector<HTMLElement>("#game")!;
const arenaHeading = document.querySelector<HTMLElement>("#arena-heading")!;
const movementHelp = document.querySelector<HTMLElement>("#movement-help")!;
const arenaStatus = document.querySelector<HTMLElement>("#status")!;
const resultsPanel = document.querySelector<HTMLElement>("#results-panel")!;
const resultReason = document.querySelector("#result-reason")!;
const resultWinners = document.querySelector("#result-winners")!;
const resultRows = document.querySelector("#result-rows")!;

let room: Lobby | undefined;
let busy = false;

function showError(message: string) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function updateControls() {
  form.hidden = room !== undefined;
  roomPanel.hidden = room === undefined;
  controls.disabled = busy;
  leaveButton.disabled = busy;
}

function clearRoom(stopInput?: () => void) {
  room = undefined;
  stopInput?.();
  roomCodeLabel.textContent = "";
  memberCount.textContent = "";
  memberList.replaceChildren();
  matchStatus.textContent = "";
  readyButton.disabled = startButton.disabled = true;
  dashStatus.textContent = '';
  combatCooldowns.textContent = "";
  combatFeedback.textContent = "";
  lifeHp.textContent = lifeScore.textContent = lifeStatus.textContent = lifeRank.textContent = "";
  showResults(false);
  resultReason.textContent = resultWinners.textContent = "";
  resultRows.replaceChildren();
  arena.syncPlayers();
  arena.syncProjectiles();
}

function cooldown(ticks: number) {
  return ticks > 0 ? `冷却 ${(Math.ceil(ticks * 10 / SIMULATION_HZ) / 10).toFixed(1)} s` : "就绪";
}

function showResults(visible: boolean) {
  resultsPanel.hidden = !visible;
  arenaHeading.hidden = movementHelp.hidden = game.hidden = arenaStatus.hidden = visible;
}

function remainingTime(state: LobbyState) {
  const seconds = Math.max(0, Math.ceil((state.endsAt - state.serverTime) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function renderResults(state: LobbyState, sessionId: string) {
  resultReason.textContent = state.resultReason === "insufficient_players" ? "结束原因：在线人数不足" : "结束原因：比赛时间到";
  const winners = Array.from(state.results).filter(row => row.winner);
  resultWinners.textContent = winners.length ? `${winners.length > 1 ? "并列获胜" : "获胜玩家"}：${winners.map(row => row.nickname).join("、")}` : "本局无正常胜者";
  resultRows.replaceChildren(...Array.from(state.results, row => {
    const tr = document.createElement("tr");
    for (const value of [row.rank, row.nickname + (row.playerId === sessionId ? "（你）" : ""), row.kills, row.deaths, row.scoreHalf / 2]) {
      const td = document.createElement("td");
      td.textContent = String(value);
      tr.append(td);
    }
    return tr;
  }));
}

async function rollbackRoom(joined: Lobby, stopInput?: () => void) {
  if (room !== joined) return;
  busy = true;
  status.textContent = "当前未加入房间";
  showError("房间初始化失败，请重新创建或加入房间。");
  try {
    clearRoom(stopInput);
  } finally {
    updateControls();
    try {
      // Close the socket directly: the local session is already discarded.
      await joined.leave(false);
    } catch (error) {
      console.error("Failed to close the room during initialization rollback", error);
    } finally {
      busy = false;
      updateControls();
    }
  }
}

function renderState(state: LobbyState, sessionId: string) {
  roomCodeLabel.textContent = state.roomCode;
  memberCount.textContent = `${state.members.size} / ${MAX_PLAYERS} 人`;
  memberList.replaceChildren(...Array.from(state.members, ([id, member]) => {
    const item = document.createElement("li");
    item.textContent = member.nickname;
    item.append(member.ready ? " · 已准备" : " · 未准备");
    if (id === state.hostId) item.append("（房主）");
    if (id === sessionId) item.append("（你）");
    item.append(member.alive ? ` · ${member.hp} HP` : " · 已阵亡");
    return item;
  }));
}

function connectionError(error: unknown) {
  const code = error instanceof ServerError ? error.status ?? error.code
    : error instanceof MatchMakeError ? error.code : undefined;
  switch (code) {
    case RoomError.invalidNickname: return "请输入 1–16 个字符的有效昵称。";
    case RoomError.invalidCode: return "请输入有效的 6 位房间码。";
    case RoomError.notFound: return "房间不存在或已失效。";
    case RoomError.full: return "房间已满（最多 8 人）。";
    case RoomError.locked: return "房间当前不可加入。";
    default: return "连接失败，请确认服务端已启动后重试。";
  }
}

async function connect(action: "create" | "join") {
  if (busy || room) return;
  const nickname = normalizeNickname(nicknameInput.value);
  if (!nickname) {
    showError("请输入 1–16 个字符的有效昵称。");
    nicknameInput.focus();
    return;
  }
  const roomCode = normalizeRoomCode(codeInput.value);
  if (action === "join" && !roomCode) {
    showError("请输入有效的 6 位房间码。");
    codeInput.focus();
    return;
  }

  busy = true;
  showError("");
  updateControls();
  status.textContent = "正在连接…";
  let connected: Lobby | undefined;
  let stopInput: (() => void) | undefined;
  try {
    if (action === "create") {
      connected = await sdk.create<LobbyState>(LOBBY_ROOM, { nickname });
    } else {
      const response = await sdk.http.post(LOBBY_JOIN_PATH, { body: { roomCode, nickname } });
      connected = await sdk.consumeSeatReservation<LobbyState>(response.data as SeatReservation);
    }
    const joined = connected;
    room = joined;
    joined.reconnection.enabled = false;
    const bindInput = () => bindMovement(game, (input) => {
      if (joined.state?.phase === "Playing") joined.send(MOVE_INPUT, { matchId: joined.state.matchId, ...input });
    }, () => {
      const own = joined.state?.members.get(joined.sessionId);
      return joined.state?.phase === "Playing" && own?.alive ? own : undefined;
    });
    if (joined.state?.phase === "Playing") stopInput = bindInput();
    let inputMatch = joined.state?.phase === "Playing" ? joined.state.matchId : "";
    let lastEventId = 0;
    joined.onMessage<CombatEventBatch>(COMBAT_EVENTS, (batch) => {
      if (room !== joined || joined.state?.phase !== "Playing" || batch.matchId !== joined.state.matchId || batch.eventId <= lastEventId) return;
      lastEventId = batch.eventId;
      arena.showCombat(batch.events);
      const name = (id: string) => joined.state.members.get(id)?.nickname ?? "玩家";
      const feedback = batch.events.flatMap((event) => {
        if (event.type === "attack") return [];
        if (event.type === "respawn") return [`${name(event.playerId)} 已复活`];
        if (event.type === "death") {
          return event.killerId ? [`${name(event.killerId)} 击杀 ${name(event.targetId)} · +1 分`]
            : [`${name(event.targetId)} 已阵亡`];
        }
        if (event.type !== "hit") {
          return [`${name(event.defenderId)} ${event.type === "reflect" ? "弹反" : "格挡"}了 ${name(event.previousOwnerId)} 的子弹`];
        }
        const weapon = event.kind === "melee" ? "近战" : "远程";
        return [`${name(event.attackerId)} ${weapon}命中 ${name(event.targetId)} · ${event.damage} 伤害${event.reflected ? " · 弹反" : ""}`];
      });
      if (feedback.length) combatFeedback.textContent = feedback.join(" / ");
    });
    let previousRoster = "";
    let renderedResult = "";
    const syncState = (state: LobbyState) => {
      if (room !== joined) return;
      arena.syncPlayers(state.members, joined.sessionId);
      arena.syncProjectiles(state.projectiles);
      const own = state.members.get(joined.sessionId);
      const playing = state.phase === "Playing";
      const results = state.phase === "Results";
      const nextInputMatch = playing ? state.matchId : "";
      if (nextInputMatch !== inputMatch) {
        stopInput?.();
        stopInput = playing ? bindInput() : undefined;
        inputMatch = nextInputMatch;
        lastEventId = 0;
        combatFeedback.textContent = "";
        if (playing) game.focus({ preventScroll: true });
      }
      readyButton.disabled = !own || (state.phase !== "Lobby" && state.phase !== "Countdown");
      readyButton.hidden = playing || results;
      readyButton.textContent = own?.ready ? "取消准备" : "准备";
      startButton.hidden = state.hostId !== joined.sessionId || playing || results;
      startButton.disabled = state.phase !== "Lobby" || state.members.size < 2 ||
        ![...state.members.values()].every(member => member.connected && member.ready);
      const phaseLabel = state.phase === "Countdown"
        ? `比赛即将开始：${Math.max(1, Math.ceil((state.startsAt - state.serverTime) / 1000))}`
        : playing ? `剩余 ${remainingTime(state)}` : results ? "比赛结束" : "等待所有玩家准备";
      if (matchStatus.textContent !== phaseLabel) matchStatus.textContent = phaseLabel;
      dashStatus.textContent = !playing || !own?.alive ? "" : own.dashTicks > 0 ? "冲刺中"
        : own.dashCooldownTicks > 0 ? "冲刺冷却 " + (own.dashCooldownTicks / SIMULATION_HZ).toFixed(1) + " s"
        : "冲刺就绪 · 空格";
      combatCooldowns.textContent = playing && own?.alive
        ? `左键射击 ${cooldown(own.shootCooldownTicks)} · 右键近战 ${cooldown(own.meleeCooldownTicks)}` : "";
      lifeHp.textContent = own ? `HP ${own.hp} / ${own.maxHp}` : "";
      lifeScore.textContent = own ? `击杀 ${own.kills} · 死亡 ${own.deaths} · 积分 ${own.scoreHalf / 2}` : "";
      lifeRank.textContent = playing && own?.rank ? `当前排名：第 ${own.rank} 名` : "";
      const until = own?.alive ? own.protectionUntilTick : own?.respawnAtTick ?? 0;
      const seconds = (Math.ceil(Math.max(0, until - state.tick) * 10 / SIMULATION_HZ) / 10).toFixed(1);
      lifeStatus.textContent = !playing || !own ? "" : !own.alive ? `已阵亡 · ${seconds} s 后复活`
        : until > state.tick ? `出生保护 ${seconds} s` : "";
      showResults(results);
      if (results && renderedResult !== state.matchId) {
        renderResults(state, joined.sessionId);
        renderedResult = state.matchId;
      }
      const roster = JSON.stringify([state.hostId, Array.from(state.members, ([id, member]) =>
        [id, member.hp, member.alive, member.ready])]);
      if (roster === previousRoster) return;
      previousRoster = roster;
      renderState(state, joined.sessionId);
    };
    joined.onStateChange((state) => {
      try {
        syncState(state);
      } catch {
        void rollbackRoom(joined, stopInput).catch(console.error);
      }
    });
    joined.onMessage(MOVE_INPUT_ERROR, () => {
      if (room === joined) showError("服务端拒绝了本次操作输入。");
    });
    joined.onMessage<string>(MATCH_ERROR, (reason) => {
      if (room !== joined) return;
      const messages: Record<string, string> = {
        not_host: "只有房主可以开始比赛。",
        not_ready: "至少两名玩家且全员准备后才能开始比赛。",
        already_started: "比赛已经开始或正在倒计时。",
        invalid_ready: "当前不能修改准备状态。",
        invalid_start: "无效的开赛请求。",
        countdown_cancelled: "开赛条件已变化，倒计时取消。请重新准备。",
      };
      showError(messages[reason] ?? "比赛状态异常，请重试。");
    });
    joined.onLeave((code) => {
      if (room !== joined) return;
      clearRoom(stopInput);
      status.textContent = code === CloseCode.CONSENTED ? "已离开房间" : "已与房间断开连接";
      if (code !== CloseCode.CONSENTED) showError("连接已断开，请重新创建或加入房间。");
      updateControls();
    });
    if (joined.state?.members) syncState(joined.state);
    status.textContent = "已连接到房间";
    game.focus({ preventScroll: true });
  } catch (error) {
    if (connected) {
      await rollbackRoom(connected, stopInput).catch(console.error);
    } else {
      status.textContent = "当前未加入房间";
      showError(connectionError(error));
    }
  } finally {
    busy = false;
    updateControls();
  }
}

createButton.addEventListener("click", () => void connect("create"));
readyButton.addEventListener("click", () => {
  const own = room?.state?.members.get(room.sessionId);
  if (!room || !own) return;
  showError("");
  room.send(READY, !own.ready);
});
startButton.addEventListener("click", () => {
  if (!room) return;
  showError("");
  room.send(START);
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  void connect("join");
});
leaveButton.addEventListener("click", async () => {
  if (!room || busy) return;
  busy = true;
  updateControls();
  try {
    await room.leave();
  } catch {
    showError("暂时无法离开房间，请重试。");
  } finally {
    busy = false;
    updateControls();
  }
});
