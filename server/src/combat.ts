import {
  ATTACK, SIMULATION_HZ, unitDirection, type AttackKind, type CombatCooldowns,
  type CombatEvent, type MoveInput, type Position, type ProjectileState,
} from "@rulebreak/shared";
import { traceProjectile, wallBetween } from "./combat-collision.ts";
import { movePlayer } from "./movement.ts";

type CombatPlayer = Position & CombatCooldowns;
type Hit = {
  kind: AttackKind;
  attackerId: string;
  targetId: string;
  position: Position;
  direction: Position;
  // Fraction of the current simulation step at contact.
  time: number;
  baseDamage: number;
};
type AttackRequest = { aim: Position; receivedAt: number };
type Projectile = { state: ProjectileState; aim: Position; remaining: number };
const projectileStep = ATTACK.shoot.speed / SIMULATION_HZ;
const meleeCos = Math.cos(ATTACK.melee.halfAngle);
interface ProjectileStates {
  set(id: string, state: ProjectileState): void;
  delete(id: string): void;
  clear(): void;
}

export class Combat {
  private readonly pending = new Map<string, Partial<Record<AttackKind, AttackRequest>>>();
  private readonly projectiles = new Map<string, Projectile>();
  private readonly projectileStates: ProjectileStates;
  private nextProjectileId = 0;

  constructor(projectileStates: ProjectileStates) {
    this.projectileStates = projectileStates;
  }

  receive(id: string, player: CombatPlayer, input: MoveInput, previous: MoveInput | undefined, receivedAt: number) {
    const shoot = input.shoot && !previous?.shoot && player.shootCooldownTicks === 0;
    const melee = input.melee && !previous?.melee && player.meleeCooldownTicks === 0;
    if (!shoot && !melee) return;
    const pending = this.pending.get(id) ?? {};
    const request = { aim: unitDirection(input.aimX, input.aimY), receivedAt };
    if (shoot) pending.shoot ??= request;
    if (melee) pending.melee ??= request;
    this.pending.set(id, pending);
  }

  step(players: ReadonlyMap<string, CombatPlayer>, inputExpiresAt: number) {
    const events: CombatEvent[] = [];
    const hits: Hit[] = [];
    for (const [id, player] of players) {
      const pending = this.pending.get(id);
      const melee = player.meleeCooldownTicks === 0 && pending?.melee;
      const shoot = player.shootCooldownTicks === 0 && pending?.shoot;
      const origin = { x: player.x, y: player.y };
      if (melee && melee.receivedAt > inputExpiresAt) {
        player.meleeCooldownTicks = ATTACK.melee.cooldownTicks;
        events.push({ type: "attack", kind: "melee", attackerId: id, origin, aim: melee.aim });
        this.collectMeleeHits(hits, id, origin, melee.aim, players);
      } else if (shoot && shoot.receivedAt > inputExpiresAt) {
        player.shootCooldownTicks = ATTACK.shoot.cooldownTicks;
        events.push({ type: "attack", kind: "shoot", attackerId: id, origin, aim: shoot.aim });
        const state = { ...origin, ownerId: id };
        this.projectiles.set(String(++this.nextProjectileId),
          { state, aim: shoot.aim, remaining: ATTACK.shoot.range });
      }
      if (player.meleeCooldownTicks > 0) player.meleeCooldownTicks--;
      if (player.shootCooldownTicks > 0) player.shootCooldownTicks--;
    }
    this.pending.clear();

    for (const [id, projectile] of this.projectiles) {
      const { state, aim } = projectile;
      const distance = Math.min(projectileStep, projectile.remaining);
      const delta = { x: aim.x * distance, y: aim.y * distance };
      const contact = traceProjectile(state, delta, state.ownerId, players);
      if (contact?.targetId !== undefined) {
        hits.push({ kind: "shoot", attackerId: state.ownerId, targetId: contact.targetId,
          position: contact.position, direction: aim, time: contact.time * distance / projectileStep,
          baseDamage: ATTACK.shoot.damage });
      }
      projectile.remaining -= distance;
      if (contact || projectile.remaining <= 0) {
        this.removeProjectile(id);
      } else {
        state.x += delta.x;
        state.y += delta.y;
        this.projectileStates.set(id, state);
      }
    }

    // Resolve all contacts before applying pushes so simultaneous attacks use
    // the same post-movement positions. Phase 2.3 can consume the ordered hits.
    hits.sort((a, b) => a.time - b.time);
    for (const hit of hits) {
      const event: CombatEvent = { type: "hit", kind: hit.kind, attackerId: hit.attackerId,
        targetId: hit.targetId, position: hit.position };
      if (hit.kind === "melee") {
        const target = players.get(hit.targetId)!;
        const from = { x: target.x, y: target.y };
        movePlayer(target, hit.direction.x, hit.direction.y, 1, ATTACK.melee.knockback);
        event.knockback = { from, to: { x: target.x, y: target.y } };
      }
      events.push(event);
    }
    return { hits, events };
  }

  removePlayer(ownerId: string) {
    this.pending.delete(ownerId);
    for (const [id, projectile] of this.projectiles) {
      if (projectile.state.ownerId === ownerId) this.removeProjectile(id);
    }
  }

  clear() {
    this.pending.clear();
    this.projectiles.clear();
    this.projectileStates.clear();
  }

  private removeProjectile(id: string) {
    this.projectiles.delete(id);
    this.projectileStates.delete(id);
  }

  private collectMeleeHits(hits: Hit[], attackerId: string, origin: Position, aim: Position,
    players: ReadonlyMap<string, CombatPlayer>) {
    for (const [targetId, target] of players) {
      if (targetId === attackerId) continue;
      const delta = { x: target.x - origin.x, y: target.y - origin.y };
      const distance = Math.hypot(delta.x, delta.y);
      const forward = delta.x * aim.x + delta.y * aim.y;
      if (distance > ATTACK.melee.range || forward < distance * meleeCos - 1e-9) continue;
      if (wallBetween(origin, delta) <= 1) continue;
      hits.push({ kind: "melee", attackerId, targetId, position: { x: target.x, y: target.y },
        direction: distance ? unitDirection(delta.x, delta.y) : aim, time: 0, baseDamage: ATTACK.melee.damage });
    }
  }
}
