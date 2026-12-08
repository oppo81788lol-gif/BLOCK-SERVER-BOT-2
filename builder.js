// Secret underground base: dig a staircase down, carve a 5x5x3 room, put furniture + torches, seal the entrance.
const { goals } = require('mineflayer-pathfinder');
const U = require('./util');
const { log } = require('./log');
const store = require('./store');

class Builder {
  constructor(brain) {
    this.b = brain;
    this.bot = brain.bot;
  }

  safeSolid(pos) {
    const blk = this.bot.blockAt(pos);
    return !!blk && !U.isAir(blk) && !U.isLiquid(blk);
  }

  async dig(pos) {
    const bot = this.bot;
    const blk = bot.blockAt(pos);
    if (!blk || U.isAir(blk) || U.isLiquid(blk)) return true;
    if (blk.name === 'bedrock') return false;
    if (U.nearLiquid(bot, pos)) return false; // never open a lava/water pocket
    if (bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.5) return false;
    const tool = this.b.skills.bestTool(blk);
    if (tool) await bot.equip(tool, 'hand').catch(() => {});
    try {
      await bot.dig(blk);
      return true;
    } catch {
      return false;
    }
  }

  async build(alive) {
    const bot = this.bot;
    const S = this.b.skills;
    const DEPTH = 6;
    await this.b.calm(alive);

    // pick a horizontal direction whose first block is solid (so we really go into the ground)
    const start = bot.entity.position.floored();
    const dirs = [new U.Vec3(1, 0, 0), new U.Vec3(-1, 0, 0), new U.Vec3(0, 0, 1), new U.Vec3(0, 0, -1)];
    const dir = dirs.find((d) => this.safeSolid(start.plus(d).offset(0, -1, 0))) || dirs[0];
    const perp = new U.Vec3(dir.z, 0, -dir.x);

    // ---- staircase down ----
    let cur = start;
    for (let i = 0; i < DEPTH && alive(); i++) {
      if (!(await this.b.calm(alive))) return;
      const front = cur.plus(dir);
      const next = front.offset(0, -1, 0);
      const ok1 = await this.dig(front.offset(0, 1, 0));
      const ok2 = await this.dig(front);
      const ok3 = await this.dig(next);
      if (!ok1 || !ok2 || !ok3) {
        log('Base', 'unsafe or blocked while digging stairs, stopping at this depth');
        break;
      }
      try {
        await U.goto(bot, new goals.GoalBlock(next.x, next.y, next.z), 12000);
      } catch (e) {
        log('Base', 'stair walk failed: ' + e.message);
        break;
      }
      await U.pickupDrops(bot, goals, 4, alive);
      cur = next;
    }
    const P = bot.entity.position.floored();

    // ---- carve room ----
    for (let a = 0; a <= 4 && alive(); a++) {
      if (!(await this.b.calm(alive))) return;
      const col = P.plus(dir.scaled(a));
      for (let h = 0; h <= 2; h++) await this.dig(col.offset(0, h, 0));
      try {
        await U.goto(bot, new goals.GoalBlock(col.x, col.y, col.z), 8000);
      } catch { /* continue */ }
      for (const sgn of [1, -1, 2, -2]) {
        for (let h = 0; h <= 2; h++) await this.dig(col.plus(perp.scaled(sgn)).offset(0, h, 0));
      }
      await U.pickupDrops(bot, goals, 5, alive);
    }

    // ---- furniture + light ----
    const mid = P.plus(dir.scaled(2));
    try { await U.goto(bot, new goals.GoalBlock(mid.x, mid.y, mid.z), 8000); } catch { /* ignore */ }
    if (!S.have('crafting_table') && !bot.findBlock({ matching: this.b.mcData.blocksByName.crafting_table.id, maxDistance: 8 })) {
      await S.craftAny(['crafting_table'], 1, null);
    }
    await U.placeNear(bot, 'crafting_table');
    if (!S.have('chest')) {
      const tbl = bot.findBlock({ matching: this.b.mcData.blocksByName.crafting_table.id, maxDistance: 6 });
      if (tbl && S.woodEq() >= 8) {
        await S.makePlanks(8);
        await S.craftAny(['chest'], 1, tbl);
      }
    }
    for (const it of ['furnace', 'chest']) await U.placeNear(bot, it);
    const bed = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
    if (bed && (await U.placeNear(bot, bed.name))) this.b.state.bedPlaced = true;
    for (let i = 0; i < 2; i++) if (S.have('torch')) await U.placeNear(bot, 'torch');
    if (!S.have('torch') && S.have('coal') && S.inv('stick') >= 1) {
      await S.craftAny(['torch'], 2, null);
      await U.placeNear(bot, 'torch');
    }

    // ---- seal the entrance (stand at a=1, place a block at the door cell and above it) ----
    const inside = P.plus(dir);
    try { await U.goto(bot, new goals.GoalBlock(inside.x, inside.y, inside.z), 8000); } catch { /* ignore */ }
    const fill = bot.inventory.items().find((i) => ['cobblestone', 'cobbled_deepslate', 'dirt', 'stone'].includes(i.name));
    if (fill) {
      try {
        await bot.equip(fill, 'hand');
        const floor = bot.blockAt(P.offset(0, -1, 0));
        await bot.lookAt(P.offset(0.5, 0.5, 0.5), true);
        await bot.placeBlock(floor, new U.Vec3(0, 1, 0));
        const lower = bot.blockAt(P);
        if (lower && !U.isAir(lower)) {
          const fill2 = bot.inventory.items().find((i) => i.name === fill.name);
          if (fill2) {
            await bot.equip(fill2, 'hand');
            await bot.placeBlock(lower, new U.Vec3(0, 1, 0));
          }
        }
      } catch (e) {
        log('Base', 'could not seal entrance: ' + e.message);
      }
    }

    this.b.state.base = { x: mid.x, y: mid.y, z: mid.z };
    store.save(this.b.state);
    this.b.event('base_built', `secret base ready at ${mid.x}, ${mid.y}, ${mid.z}`, true);
  }
}

module.exports = Builder;
