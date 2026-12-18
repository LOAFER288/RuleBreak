import Phaser from "phaser";
import {
  ARENA_HEIGHT, ARENA_WIDTH, ATTACK, MELEE_DEFENSE, PLAYER_RADIUS, WALLS,
  type CombatEvent, type LobbyMember, type Position, type ProjectileState,
} from "@rulebreak/shared";

const playerColors = [0x66e1d3, 0xffab66, 0xaf9aff, 0xf477a8, 0x80c87c, 0x62aaff, 0xffd760, 0xdbc1af];

class ArenaScene extends Phaser.Scene {
  private readonly markers = new Map<string, {
    body: Phaser.GameObjects.Arc;
    label: Phaser.GameObjects.Text;
    facing: Phaser.GameObjects.Graphics;
  }>();
  private members?: ReadonlyMap<string, LobbyMember>;
  private sessionId?: string;
  private ready = false;
  private combatGraphics?: Phaser.GameObjects.Graphics;
  private projectiles?: ReadonlyMap<string, ProjectileState>;
  private effects: { event: CombatEvent; expiresAt: number }[] = [];

  create() {
    const field = this.add.graphics();
    field.fillStyle(0x152531).fillRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT);
    field.lineStyle(1, 0x243b48);
    for (let x = 64; x < ARENA_WIDTH; x += 64) field.lineBetween(x, 0, x, ARENA_HEIGHT);
    for (let y = 64; y < ARENA_HEIGHT; y += 64) field.lineBetween(0, y, ARENA_WIDTH, y);
    field.lineStyle(4, 0x557887).strokeRect(2, 2, ARENA_WIDTH - 4, ARENA_HEIGHT - 4);
    for (const wall of WALLS) {
      field.fillStyle(0x486173).fillRect(wall.x, wall.y, wall.width, wall.height);
      field.lineStyle(2, 0x8aa5b1).strokeRect(wall.x, wall.y, wall.width, wall.height);
    }
    this.combatGraphics = this.add.graphics();
    this.combatGraphics.setDepth(5);
    this.ready = true;
    this.renderPlayers();
    document.querySelector("#status")!.textContent = "竞技场已加载";
  }

  syncPlayers(members?: ReadonlyMap<string, LobbyMember>, sessionId?: string) {
    this.members = members;
    this.sessionId = sessionId;
    if (this.ready) this.renderPlayers();
  }

  syncProjectiles(projectiles?: ReadonlyMap<string, ProjectileState>) {
    this.projectiles = projectiles;
    if (!projectiles) {
      this.effects = [];
      this.combatGraphics?.clear();
    }
  }

  showCombat(events: CombatEvent[]) {
    const now = performance.now();
    for (const event of events) {
      const duration = event.type === "attack" ? (event.kind === "melee" ? 190 : 140) : 230;
      this.effects.push({ event, expiresAt: now + duration });
    }
  }

  update() {
    const graphics = this.combatGraphics;
    if (!graphics) return;
    graphics.clear();
    for (const projectile of this.projectiles?.values() ?? []) {
      if (projectile.reflections > 0) {
        graphics.lineStyle(3, 0xf472d0);
        graphics.lineBetween(projectile.x - projectile.aimX * 9, projectile.y - projectile.aimY * 9,
          projectile.x, projectile.y);
        graphics.fillStyle(0xf472d0).fillCircle(projectile.x, projectile.y, 4);
      } else {
        graphics.fillStyle(0xfbe29c).fillCircle(projectile.x, projectile.y, 3);
      }
    }
    const now = performance.now();
    this.effects = this.effects.filter(effect => effect.expiresAt > now);
    for (const { event, expiresAt } of this.effects) {
      const opacity = Math.min(1, (expiresAt - now) / 120);
      if (event.type === "attack") {
        const { origin, aim } = event;
        if (event.kind === "shoot") {
          graphics.lineStyle(4, 0xffbc62, opacity);
          graphics.lineBetween(origin.x + aim.x * 12, origin.y + aim.y * 12,
            origin.x + aim.x * 25, origin.y + aim.y * 25);
        } else {
          const { range, halfAngle } = ATTACK.melee;
          this.drawSector(graphics, origin, Math.atan2(aim.y, aim.x), range, halfAngle, 0xa8eefb, opacity);
        }
      } else if (event.type === "hit") {
        const target = this.members?.get(event.targetId);
        if (target) graphics.fillStyle(0xffffff, 0.65 * opacity).fillCircle(target.x, target.y, PLAYER_RADIUS);
        const { position, knockback } = event;
        graphics.lineStyle(2, 0xff9e83, opacity);
        graphics.strokeCircle(position.x, position.y, 6 + 9 * (1 - opacity));
        if (knockback) {
          graphics.lineBetween(knockback.from.x, knockback.from.y, knockback.to.x, knockback.to.y);
        }
      } else if (event.type === "respawn" || event.type === "death") {
        const { x, y } = event.position;
        graphics.lineStyle(3, event.type === "respawn" ? 0x91c8ff : 0xff826f, opacity);
        graphics.strokeCircle(x, y, 14 + 13 * (1 - opacity));
      } else {
        const { x, y } = event.position;
        if (event.type === "reflect") {
          const { aim } = event;
          graphics.lineStyle(3, 0xf472d0, opacity);
          graphics.strokeCircle(x, y, 10);
          graphics.lineBetween(x, y, x + aim.x * 21, y + aim.y * 21);
        } else {
          graphics.lineStyle(3, 0xffce52, opacity);
          graphics.lineBetween(x - 8, y - 8, x + 8, y + 8);
          graphics.lineBetween(x - 8, y + 8, x + 8, y - 8);
        }
      }
    }
    for (const member of this.members?.values() ?? []) {
      if (member.alive && member.protectionUntilTick) {
        graphics.lineStyle(2, 0x91c8ff);
        graphics.strokeCircle(member.x, member.y, PLAYER_RADIUS + 5);
      }
      if (member.defenseTicks <= 0) continue;
      const angle = Math.atan2(member.defenseAimY, member.defenseAimX) - MELEE_DEFENSE.halfAngle;
      const span = MELEE_DEFENSE.halfAngle * 2 / 5;
      graphics.lineStyle(3, 0x64ffe1);
      for (let segment = 0; segment < 5; segment++) {
        const start = angle + segment * span;
        graphics.beginPath();
        graphics.arc(member.x, member.y, MELEE_DEFENSE.radius, start, start + span * 0.72);
        graphics.strokePath();
      }
    }
  }

  private drawSector(graphics: Phaser.GameObjects.Graphics, origin: Position, angle: number,
    radius: number, halfAngle: number, color: number, opacity: number) {
    graphics.fillStyle(color, 0.22 * opacity);
    graphics.lineStyle(2, color, opacity);
    graphics.beginPath();
    graphics.moveTo(origin.x, origin.y);
    graphics.arc(origin.x, origin.y, radius, angle - halfAngle, angle + halfAngle);
    graphics.closePath();
    graphics.fillPath();
    graphics.strokePath();
  }

  private renderPlayers() {
    for (const [id, marker] of this.markers) {
      if (this.members?.get(id)?.alive) continue;
      marker.body.destroy();
      marker.label.destroy();
      marker.facing.destroy();
      this.markers.delete(id);
    }

    if (!this.members) return;
    for (const [id, member] of this.members) {
      if (!member.alive) continue;
      let marker = this.markers.get(id);
      if (!marker) {
        const own = id === this.sessionId;
        const body = this.add.circle(member.x, member.y, PLAYER_RADIUS, playerColors[member.slot]);
        let label: Phaser.GameObjects.Text | undefined;
        let facing: Phaser.GameObjects.Graphics | undefined;
        try {
          body.setStrokeStyle(own ? 3 : 1, own ? 0xffffff : 0x14242e);
          body.setDepth(own ? 2 : 1);
          label = this.add.text(0, 0, own ? `${member.nickname}（你）` : member.nickname, {
            fontFamily: "system-ui, sans-serif",
            fontSize: "17px",
            color: "#ffffff",
            stroke: "#101820",
            strokeThickness: 4,
          });
          label.setDepth(4).setOrigin(0.5);
          facing = this.add.graphics();
          facing.setDepth(3);
        } catch (error) {
          label?.destroy();
          facing?.destroy();
          body.destroy();
          throw error;
        }
        marker = { body, label, facing };
        this.markers.set(id, marker);
      }

      marker.body.setPosition(member.x, member.y);
      const own = id === this.sessionId;
      marker.body.setStrokeStyle(member.dashTicks > 0 ? 4 : own ? 3 : 1,
        member.dashTicks > 0 ? 0xffdc78 : own ? 0xffffff : 0x14242e);
      marker.facing.clear();
      marker.facing.lineStyle(3, 0x101820);
      marker.facing.lineBetween(member.x, member.y,
        member.x + member.aimX * (PLAYER_RADIUS - 2),
        member.y + member.aimY * (PLAYER_RADIUS - 2));
      const labelMargin = marker.label.width / 2 + 4;
      marker.label.setPosition(
        Phaser.Math.Clamp(member.x, labelMargin, ARENA_WIDTH - labelMargin),
        member.y < 46 ? member.y + 28 : member.y - 25,
      );
    }
  }
}

export const arena = new ArenaScene();
