import {
  ATTACK, MELEE_DEFENSE, SIMULATION_HZ, unitDirection, type AttackKind, type CombatCooldowns,
  type CombatEvent, type MeleeDefenseConfig, type MoveInput, type Position, type ProjectileState,
} from "@rulebreak/shared";
import { defenseContact, inSector, traceProjectile, wallBetween } from "./combat-collision.ts";
import { movePlayer } from "./movement.ts";
import type { DamageResult, LifeFrame } from "./life.ts";

type CombatPlayer = Position & CombatCooldowns & { slot?: number };
type Hit = {
  kind: AttackKind;
  attackerId: string;
  targetId: string;
  position: Position;
  direction: Position;
  // Fraction of the current simulation step at contact.
  time: number;
  baseDamage: number;
  reflected?: boolean;
};
type AttackRequest = { aim: Position; receivedAt: number };
type Projectile = { state: ProjectileState; speed: number; damage: number; initialRange: number; remaining: number };
type Defense = { aim: Position; ticks: number; interactions: number };
type Flight = { id: string; projectile: Projectile; time: number };
type Contact = {
  time: number;
  distance: number;
  position: Position;
  targetId?: string;
  defender?: { id: string; defense: Defense };
  endsFlight: boolean;
};
const sameTime = 1e-9;
const meleeCos = Math.cos(ATTACK.melee.halfAngle);
interface ProjectileStates {
  set(id: string, state: ProjectileState): void;
  delete(id: string): void;
  clear(): void;
}

export class Combat {
  private readonly pending = new Map<string, Partial<Record<AttackKind, AttackRequest>>>();
  private readonly projectiles = new Map<string, Projectile>();
  private readonly defenses = new Map<string, Defense>();
  private readonly projectileStates: ProjectileStates;
  private readonly defenseConfig: MeleeDefenseConfig;
  private nextProjectileId = 0;

  constructor(projectileStates: ProjectileStates, defenseConfig: MeleeDefenseConfig = MELEE_DEFENSE) {
    this.projectileStates = projectileStates;
    this.defenseConfig = { ...defenseConfig };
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

  step(players: ReadonlyMap<string, CombatPlayer>, inputExpiresAt: number, life?: LifeFrame) {
    const events: CombatEvent[] = [];
    const hits: Hit[] = [];
    const damage: DamageResult[] = [];
    const meleeAttacks: { id: string; origin: Position; aim: Position }[] = [];
    const ordered = new Map([...players].sort(([a, first], [b, second]) =>
      (first.slot ?? 0) - (second.slot ?? 0) || (a < b ? -1 : a > b ? 1 : 0)));
    for (const [id, player] of ordered) {
      const pending = this.pending.get(id);
      const melee = player.meleeCooldownTicks === 0 && pending?.melee;
      const shoot = player.shootCooldownTicks === 0 && pending?.shoot;
      const origin = { x: player.x, y: player.y };
      if (melee && melee.receivedAt > inputExpiresAt) {
        player.meleeCooldownTicks = ATTACK.melee.cooldownTicks;
        events.push({ type: "attack", kind: "melee", attackerId: id, origin, aim: melee.aim });
        life?.startAttack(id);
        meleeAttacks.push({ id, origin, aim: melee.aim });
        const config = this.defenseConfig;
        if (config.enabled && config.windowTicks > 0 && config.interactionsPerSwing > 0) {
          this.defenses.set(id, { aim: melee.aim, ticks: config.windowTicks, interactions: config.interactionsPerSwing });
        }
      } else if (shoot && shoot.receivedAt > inputExpiresAt) {
        life?.startAttack(id);
        player.shootCooldownTicks = ATTACK.shoot.cooldownTicks;
        events.push({ type: "attack", kind: "shoot", attackerId: id, origin, aim: shoot.aim });
        const state = { ...origin, ownerId: id, aimX: shoot.aim.x, aimY: shoot.aim.y, reflections: 0 };
        this.projectiles.set(String(++this.nextProjectileId),
          { state, speed: ATTACK.shoot.speed, damage: ATTACK.shoot.damage,
            initialRange: ATTACK.shoot.range, remaining: ATTACK.shoot.range });
      }
      if (player.meleeCooldownTicks > 0) player.meleeCooldownTicks--;
      if (player.shootCooldownTicks > 0) player.shootCooldownTicks--;
    }
    this.pending.clear();

    const targets = new Map([...ordered].filter(([id]) => !life || life.canBeHit(id)));
    const deaths = new Set<string>();
    let deathTime = Infinity;
    const flushDeaths = (before: number) => {
      if (before <= deathTime + sameTime || deaths.size === 0) return false;
      for (const id of deaths) {
        targets.delete(id);
        this.removePlayer(id);
      }
      deaths.clear();
      deathTime = Infinity;
      return true;
    };
    const recordHit = (hit: Hit): Extract<CombatEvent, { type: "hit" }> | undefined => {
      hits.push(hit);
      const result = life?.apply({ ...hit, source: hit.reflected ? "reflected" : hit.kind });
      if (result) {
        damage.push(result);
        if (!result.actualDamage) return;
      }
      const event = { type: "hit" as const, kind: hit.kind, attackerId: hit.attackerId, targetId: hit.targetId,
        position: hit.position, damage: result?.actualDamage ?? hit.baseDamage,
        candidateDamage: result?.baseDamage, reflected: hit.reflected };
      events.push(event);
      if (result?.death) {
        deathTime = Math.min(deathTime, hit.time);
        deaths.add(hit.targetId);
        this.defenses.delete(hit.targetId);
        events.push(result.death);
      }
      return event;
    };
    const meleeHits: Hit[] = [];
    for (const { id, origin, aim } of meleeAttacks) {
      this.collectMeleeHits(meleeHits, id, origin, aim, life ? targets : players);
    }
    const meleeEvents = meleeHits.map(hit => ({ hit, event: recordHit(hit) }));
    this.stepProjectiles(targets, events, recordHit, flushDeaths);
    flushDeaths(Infinity);
    for (const [id, defense] of this.defenses) {
      defense.ticks--;
      if (defense.ticks === 0 || defense.interactions === 0) this.defenses.delete(id);
    }

    // Apply pushes after contacts, keeping geometry fixed for this step.
    for (const { hit, event } of meleeEvents) {
      if (!event || (life && !life.canBeHit(hit.targetId))) continue;
      const target = players.get(hit.targetId)!;
      const from = { x: target.x, y: target.y };
      movePlayer(target, hit.direction.x, hit.direction.y, 1, ATTACK.melee.knockback);
      event.knockback = { from, to: { x: target.x, y: target.y } };
    }
    return { hits, events, damage };
  }

  removePlayer(ownerId: string) {
    this.pending.delete(ownerId);
    this.defenses.delete(ownerId);
    for (const [id, projectile] of this.projectiles) {
      if (projectile.state.ownerId === ownerId) this.removeProjectile(id);
    }
  }

  clear() {
    this.nextProjectileId = 0;
    this.pending.clear();
    this.defenses.clear();
    this.projectiles.clear();
    this.projectileStates.clear();
  }

  activeDefense(id: string): Readonly<Defense> | undefined {
    return this.defenses.get(id);
  }

  private stepProjectiles(players: ReadonlyMap<string, CombatPlayer>, events: CombatEvent[],
    recordHit: (hit: Hit) => void, flushDeaths: (before: number) => boolean) {
    const flights = new Map([...this.projectiles].map(([id, projectile]) => [id, { id, projectile, time: 0 }]));
    while (flights.size) {
      let next: { flight: Flight; contact: Contact } | undefined;
      for (const flight of flights.values()) {
        const contact = this.nextContact(flight, players);
        // Without a contact this step, other flights consuming defense charges
        // cannot change this trajectory.
        if (!contact.endsFlight && !contact.defender) {
          this.advance(flight, contact);
          flights.delete(flight.id);
          this.projectileStates.set(flight.id, flight.projectile.state);
          continue;
        }
        // Flights are traversed in numeric projectile creation order.
        if (!next || contact.time < next.contact.time - sameTime) next = { flight, contact };
      }
      if (!next) break;
      if (flushDeaths(next.contact.time)) {
        for (const id of flights.keys()) {
          if (!this.projectiles.has(id)) flights.delete(id);
        }
        continue;
      }
      const { flight, contact } = next;
      const { id, projectile } = flight;
      const { state } = projectile;
      this.advance(flight, contact);
      if (contact.defender) {
        const event = this.defend(id, projectile, contact.defender, contact.position);
        events.push(event);
        if (event.type === "reflect") {
          if (flight.time < 1 && projectile.remaining > 0) continue;
          if (projectile.remaining > 0) {
            flights.delete(id);
            this.projectileStates.set(id, state);
            continue;
          }
        }
      } else if (contact.targetId !== undefined) {
        recordHit({ kind: "shoot", attackerId: state.ownerId, targetId: contact.targetId,
          position: contact.position, direction: { x: state.aimX, y: state.aimY },
          time: contact.time, baseDamage: projectile.damage, reflected: state.reflections > 0 });
      }
      flights.delete(id);
      this.removeProjectile(id);
    }
  }

  private advance(flight: Flight, contact: Contact) {
    flight.time = contact.time;
    flight.projectile.remaining = Math.max(0, flight.projectile.remaining - contact.distance);
    flight.projectile.state.x = contact.position.x;
    flight.projectile.state.y = contact.position.y;
  }

  private nextContact(flight: Flight, players: ReadonlyMap<string, CombatPlayer>): Contact {
    const { state, speed, remaining } = flight.projectile;
    const perStep = speed / SIMULATION_HZ;
    const distance = Math.min((1 - flight.time) * perStep, remaining);
    const duration = distance / perStep;
    const delta = { x: state.aimX * distance, y: state.aimY * distance };
    const physical = traceProjectile(state, delta, state.ownerId, players);
    const config = this.defenseConfig;
    let first = physical?.time ?? 1;
    let defender: Contact["defender"];
    for (const [id, center] of players) {
      const defense = this.defenses.get(id);
      if (id === state.ownerId || !defense?.interactions
        || (!config.blockAtLimit && state.reflections >= config.maxReflections)) continue;
      const time = defenseContact(state, delta, center, defense.aim, config.radius, config.halfAngle, first);
      if (!Number.isFinite(time) || (defense.ticks === 1 && flight.time + duration * time >= 1)) continue;
      // Wall/boundary wins a tie, then defense, then player body.
      if (defender && time >= first - sameTime) continue;
      if (physical && physical.targetId === undefined && time >= physical.time - sameTime) continue;
      first = time;
      defender = { id, defense };
    }
    return { time: Math.min(1, flight.time + duration * first), distance: distance * first,
      position: { x: state.x + delta.x * first, y: state.y + delta.y * first },
      targetId: physical?.targetId, defender, endsFlight: physical !== undefined || distance >= remaining };
  }

  private defend(id: string, projectile: Projectile, contact: NonNullable<Contact["defender"]>, position: Position) {
    const { state } = projectile;
    const previousOwnerId = state.ownerId;
    contact.defense.interactions--;
    const type = state.reflections < this.defenseConfig.maxReflections ? "reflect" : "block";
    let aim = contact.defense.aim;
    if (type === "reflect") {
      state.ownerId = contact.id;
      state.aimX = 0 - state.aimX;
      state.aimY = 0 - state.aimY;
      state.reflections++;
      projectile.damage *= this.defenseConfig.damageMultiplier;
      projectile.speed *= this.defenseConfig.speedMultiplier;
      projectile.remaining = projectile.initialRange;
      aim = { x: state.aimX, y: state.aimY };
    }
    return { type, defenderId: contact.id, projectileId: id, previousOwnerId, position, aim } as const;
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
      if (!inSector(delta, distance, aim, ATTACK.melee.range, meleeCos)) continue;
      if (wallBetween(origin, delta) <= 1) continue;
      hits.push({ kind: "melee", attackerId, targetId, position: { x: target.x, y: target.y },
        direction: distance ? unitDirection(delta.x, delta.y) : aim, time: 0, baseDamage: ATTACK.melee.damage });
    }
  }
}
