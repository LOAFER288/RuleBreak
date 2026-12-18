import {
  RESPAWN_TICKS, SPAWN_POINTS, SPAWN_PROTECTION_TICKS, type CombatEvent, type LifeState, type Position,
} from "@rulebreak/shared";

type Player = LifeState & Position;

export type DamageCandidate = {
  attackerId?: string;
  targetId: string;
  source: "shoot" | "melee" | "reflected" | "environment";
  baseDamage: number;
  position: Position;
  time: number;
};

export type DamageResult = DamageCandidate & {
  tick: number;
  actualDamage: number;
  death?: Extract<CombatEvent, { type: "death" }>;
};

export class LifeFrame {
  readonly tick: number;
  private readonly players: ReadonlyMap<string, Player>;

  constructor(players: ReadonlyMap<string, Player>, tick: number) {
    this.players = players;
    this.tick = tick;
  }

  canBeHit(id: string) {
    const player = this.players.get(id);
    return player?.alive === true && player.protectionUntilTick <= this.tick;
  }

  startAttack(id: string) {
    this.players.get(id)!.protectionUntilTick = 0;
  }

  apply(candidate: DamageCandidate): DamageResult {
    const target = this.players.get(candidate.targetId);
    const result: DamageResult = { ...candidate, tick: this.tick, actualDamage: 0 };
    if (!target || !this.canBeHit(candidate.targetId)) return result;
    result.actualDamage = Math.min(target.hp, Math.max(0, candidate.baseDamage));
    if (result.actualDamage === 0) return result;
    target.hp -= result.actualDamage;
    if (target.hp !== 0) return result;

    target.alive = false;
    target.deaths++;
    target.respawnAtTick = this.tick + RESPAWN_TICKS;
    target.protectionUntilTick = 0;
    const attacker = candidate.source !== "environment" && candidate.attackerId !== candidate.targetId
      && candidate.attackerId !== undefined ? this.players.get(candidate.attackerId) : undefined;
    if (attacker) {
      attacker.kills++;
      attacker.scoreHalf += 2;
    }
    result.death = { type: "death", targetId: candidate.targetId,
      killerId: attacker ? candidate.attackerId : undefined,
      position: { x: target.x, y: target.y }, respawnAtTick: target.respawnAtTick };
    return result;
  }
}

export function respawn(player: Player, players: Iterable<Player>, tick: number) {
  if (player.alive || player.respawnAtTick > tick) return false;
  const opponents = [...players].filter(other => other.alive);
  let spawn: Position = SPAWN_POINTS[0];
  let bestDistance = -1;
  for (const point of SPAWN_POINTS) {
    const nearest = Math.min(...opponents.map(other => (other.x - point.x) ** 2 + (other.y - point.y) ** 2));
    if (nearest <= bestDistance) continue;
    spawn = point;
    bestDistance = nearest;
  }
  player.x = spawn.x;
  player.y = spawn.y;
  player.hp = player.maxHp;
  player.alive = true;
  player.respawnAtTick = 0;
  player.protectionUntilTick = tick + SPAWN_PROTECTION_TICKS;
  return true;
}
