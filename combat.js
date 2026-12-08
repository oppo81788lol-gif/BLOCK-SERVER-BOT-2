const { goals } = require('mineflayer-pathfinder');
const U = require('./util');

const HOSTILE = new Set([
  'zombie', 'zombie_villager', 'husk', 'drowned', 'skeleton', 'stray', 'bogged', 'creeper', 'spider',
  'cave_spider', 'witch', 'pillager', 'vindicator', 'slime', 'magma_cube', 'silverfish', 'blaze',
  'piglin_brute', 'hoglin', 'zoglin', 'wither_skeleton', 'guardian', 'vex', 'phantom', 'breeze', 'endermite'
]);
// too dangerous to melee: run away
const AVOID = new Set(['warden', 'ravager', 'evoker', 'ghast', 'elder_guardian', 'wither', 'ender_dragon']);

const WEAPONS = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe'
];

class Combat {
  constructor(bot) {
    this.bot = bot;
    this.lastHit = 0;
    this.targetId = null;
    this.targetSince = 0;
    this.ignore = new Map();
    this.retreatUntil = 0;
    this.lastFlee = 0;
    this.strafeDir = 1;
    this.strafeAt = 0;
  }

  reset() {
    this.targetId = null;
    this.retreatUntil = 0;
    for (const c of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) this.bot.setControlState(c, false);
  }

  isHostile(e) {
    if (!e || !e.position || !this.bot.entity || e.id === this.bot.entity.id) return false;
    const n = e.name;
    if (n === 'enderman' || n === 'zombified_piglin' || n === 'piglin' || n === 'iron_golem' || n === 'wolf') return false;
    return HOSTILE.has(n) || AVOID.has(n) || e.type === 'hostile';
  }

  mustAvoid(e) {
    return AVOID.has(e.name) && e.position.distanceTo(this.bot.entity.position) < 16;
  }

  threats(range = 9) {
    const me = this.bot.entity.position;
    const now = Date.now();
    return Object.values(this.bot.entities)
      .filter((e) => this.isHostile(e) && e.position.distanceTo(me) <= range && !((this.ignore.get(e.id) || 0) > now))
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
  }

  bestWeapon() {
    const inv = this.bot.inventory.items();
    for (const n of WEAPONS) {
      const it = inv.find((i) => i.name === n);
      if (it) return it;
    }
    return null;
  }

  async equipWeapon() {
    const w = this.bestWeapon();
    if (w && !(this.bot.heldItem && this.bot.heldItem.name === w.name)) {
      await this.bot.equip(w, 'hand').catch(() => {});
    }
  }

  cooldown() {
    const n = this.bot.heldItem ? this.bot.heldItem.name : '';
    if (n.endsWith('_axe')) return 1050;
    if (n.endsWith('_sword')) return 640;
    return 520;
  }

  swing(e) {
    const now = Date.now();
    const d = e.position.distanceTo(this.bot.entity.position);
    if (d <= 3.2 && now - this.lastHit > this.cooldown()) {
      this.bot.lookAt(e.position.offset(0, (e.height || 1.6) * 0.9, 0), true).catch(() => {});
      try { this.bot.attack(e); } catch { /* ignore */ }
      this.lastHit = now;
      return true;
    }
    return false;
  }

  // Called every tick while a hostile mob is nearby
  engage(e) {
    const bot = this.bot;
    const now = Date.now();
    if (this.targetId !== e.id) {
      this.targetId = e.id;
      this.targetSince = now;
      bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true);
    }
    // can't reach it for a long time (behind wall, flying...) -> ignore for a while
    if (now - this.targetSince > 12000 && now - this.lastHit > 8000) {
      this.ignore.set(e.id, now + 20000);
      this.targetId = null;
      bot.pathfinder.setGoal(null);
      return;
    }
    if (e.name === 'creeper') {
      // hit and run: never stand next to a creeper
      if (now < this.retreatUntil) return;
      if (this.swing(e)) {
        this.retreatUntil = now + 1000;
        bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(e, 6)), true);
        setTimeout(() => {
          if (this.targetId === e.id) bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true);
        }, 1000);
      }
      return;
    }
    bot.setControlState('sprint', true);
    this.swing(e);
  }

  flee(e) {
    const now = Date.now();
    if (now - this.lastFlee < 1500) return;
    this.lastFlee = now;
    this.targetId = null;
    this.bot.setControlState('sprint', true);
    this.bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(e, 24)), true);
  }

  // Player vs player. Returns false when the target can't be seen.
  pvpTick(entity) {
    const bot = this.bot;
    const now = Date.now();
    const d = entity.position.distanceTo(bot.entity.position);
    if (d > 3.4) {
      if (this.targetId !== entity.id) {
        this.targetId = entity.id;
        bot.pathfinder.setGoal(new goals.GoalFollow(entity, 2), true);
      }
      bot.setControlState('sprint', true);
      return;
    }
    // close range: manual combat so we can strafe + crit
    if (this.targetId) {
      this.targetId = null;
      bot.pathfinder.setGoal(null);
    }
    bot.lookAt(entity.position.offset(0, entity.height * 0.9 || 1.5, 0), true).catch(() => {});
    if (now > this.strafeAt) {
      this.strafeDir = -this.strafeDir;
      this.strafeAt = now + U.rand(350, 900);
    }
    bot.setControlState('left', this.strafeDir > 0);
    bot.setControlState('right', this.strafeDir < 0);
    bot.setControlState('forward', d > 2.3);
    bot.setControlState('back', d < 1.4);
    bot.setControlState('sprint', true);
    const ready = now - this.lastHit > this.cooldown();
    if (ready && bot.entity.onGround) {
      bot.setControlState('jump', true);
      setTimeout(() => bot.setControlState('jump', false), 120);
    }
    if (ready && (!bot.entity.onGround || now - this.lastHit > this.cooldown() + 350)) {
      this.swing(entity);
    }
  }
}

module.exports = Combat;
