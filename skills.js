const { goals } = require('mineflayer-pathfinder');
const U = require('./util');
const { log } = require('./log');
const { BAD_FOOD, RAW_FOOD } = require('./survival');

const RAW_SMELTABLE = ['raw_beef', 'raw_porkchop', 'raw_chicken', 'raw_mutton', 'raw_rabbit', 'raw_cod', 'raw_salmon', 'beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'potato'];
const ANIMALS = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom'];

class Skills {
  constructor(brain) {
    this.b = brain;
    this.bot = brain.bot;
    this.mcData = brain.mcData;
    this.move = brain.move;
    this.bad = new Map(); // positions we failed on -> retry time
    this.logNames = Object.keys(this.mcData.blocksByName).filter((n) => n.endsWith('_log') && !n.startsWith('stripped_'));
  }

  // ---------- inventory helpers ----------
  inv(pred) { return U.countItems(this.bot, pred); }
  have(name) { return this.inv(name) > 0; }
  logs() { return this.inv((i) => i.name.endsWith('_log')); }
  planks() { return this.inv((i) => i.name.endsWith('_planks')); }
  woodEq() { return this.logs() * 4 + this.planks(); }
  cobble() { return this.inv('cobblestone') + this.inv('cobbled_deepslate'); }
  wool() { return this.inv((i) => i.name.endsWith('_wool')); }
  edible() { return this.b.survival.edibleCount(); }
  hasBed() { return this.inv((i) => i.name.endsWith('_bed')) > 0; }
  hasAny(names) { return names.some((n) => this.have(n)); }
  ids(names) { return names.map((n) => this.mcData.blocksByName[n]).filter(Boolean).map((x) => x.id); }

  // ---------- movement ----------
  async explore(alive, y) {
    const bot = this.bot;
    const p = bot.entity.position;
    const ang = Math.random() * Math.PI * 2;
    const r = 24 + Math.random() * 16;
    const x = Math.floor(p.x + Math.cos(ang) * r);
    const z = Math.floor(p.z + Math.sin(ang) * r);
    try {
      if (y != null && Math.abs(p.y - y) > 6 && alive()) await U.goto(bot, new goals.GoalY(y), 30000);
      if (alive()) await U.goto(bot, new goals.GoalXZ(x, z), 30000);
    } catch { /* ignore */ }
  }

  // ---------- digging ----------
  bestTool(block) {
    try { return this.move.bestHarvestTool ? this.move.bestHarvestTool(block) : null; } catch { return null; }
  }

  async digBlock(block) {
    const bot = this.bot;
    const p = block.position;
    if (U.nearLiquid(bot, p)) return false;
    if (bot.entity.position.distanceTo(p.offset(0.5, 0.5, 0.5)) > 4.3) {
      await U.goto(bot, new goals.GoalGetToBlock(p.x, p.y, p.z), 20000);
    }
    const b = bot.blockAt(p);
    if (!b || b.type !== block.type) return false;
    const tool = this.bestTool(b);
    if (tool) await bot.equip(tool, 'hand');
    if (b.harvestTools && (!bot.heldItem || !b.harvestTools[bot.heldItem.type])) return false; // would not drop anything
    await bot.dig(b);
    return true;
  }

  pickTarget(ids, range) {
    const bot = this.bot;
    const now = Date.now();
    const me = bot.entity.position;
    const spots = bot.findBlocks({ matching: ids, maxDistance: range, count: 16 });
    let best = null;
    let bestScore = Infinity;
    for (const pos of spots) {
      const key = pos.toString();
      if ((this.bad.get(key) || 0) > now) continue;
      const score = pos.distanceTo(me) + Math.max(0, pos.y - me.y) * 1.5; // prefer low blocks (tree bottoms)
      if (score < bestScore) { bestScore = score; best = pos; }
    }
    return best ? bot.blockAt(best) : null;
  }

  // Mine/collect blocks until done() is true. Returns true on success.
  async gather(names, done, alive, o = {}) {
    const ids = this.ids(names);
    if (!ids.length) throw new Error('unknown blocks: ' + names.join(','));
    let fails = 0;
    let explores = 0;
    for (let i = 0; i < (o.max || 150) && alive() && !done(); i++) {
      if (!(await this.b.calm(alive))) return false;
      await this.b.survival.maintain();
      const target = this.pickTarget(ids, o.range || 48);
      if (!target) {
        if (explores++ >= (o.maxExplore || 6)) {
          this.b.problem(`mujhe ${names[0].replace(/_/g, ' ')} aas-paas nahi mil raha`);
          return false;
        }
        await this.explore(alive, o.exploreY);
        continue;
      }
      try {
        const ok = await this.digBlock(target);
        if (ok) {
          fails = 0;
          this.digs = (this.digs || 0) + 1;
          await U.pickupDrops(this.bot, goals, 7, alive);
        } else {
          this.bad.set(target.position.toString(), Date.now() + 5 * 60000);
          fails++;
        }
      } catch (e) {
        this.bad.set(target.position.toString(), Date.now() + 5 * 60000);
        fails++;
        await U.sleep(300);
      }
      if (fails >= 6) return false;
    }
    return done();
  }

  // ---------- crafting ----------
  async craftAny(names, times = 1, table = null) {
    for (const n of names) {
      const item = this.mcData.itemsByName[n];
      if (!item) continue;
      let recipes = [];
      try { recipes = this.bot.recipesFor(item.id, null, 1, table); } catch { /* ignore */ }
      if (recipes.length) {
        try {
          await this.bot.craft(recipes[0], times, table);
          return true;
        } catch (e) {
          log('Craft', `${n} failed: ${e.message}`);
        }
      }
    }
    return false;
  }

  plankNames() { return Object.keys(this.mcData.itemsByName).filter((n) => n.endsWith('_planks')); }

  async makePlanks(n) {
    for (let i = 0; i < 12 && this.planks() < n && this.logs() > 0; i++) {
      if (!(await this.craftAny(this.plankNames(), 1, null))) break;
    }
    return this.planks() >= n;
  }

  async makeSticks(n) {
    for (let i = 0; i < 8 && this.inv('stick') < n; i++) {
      if (this.planks() < 2 && !(await this.makePlanks(2))) return false;
      if (!(await this.craftAny(['stick'], 1, null))) return false;
    }
    return this.inv('stick') >= n;
  }

  async needWood(n, alive) {
    if (this.woodEq() >= n) return true;
    return this.gather(this.logNames, () => this.woodEq() >= n || this.logs() >= Math.ceil(n / 4), alive);
  }

  async ensureTable(alive) {
    const bot = this.bot;
    const id = this.mcData.blocksByName.crafting_table.id;
    let t = bot.findBlock({ matching: id, maxDistance: 24 });
    if (!t) {
      if (!this.have('crafting_table')) {
        await this.needWood(4, alive);
        await this.makePlanks(4);
        await this.craftAny(['crafting_table'], 1, null);
      }
      if (this.have('crafting_table')) t = await U.placeNear(bot, 'crafting_table');
      if (!t) t = bot.findBlock({ matching: id, maxDistance: 24 });
    }
    if (t && bot.entity.position.distanceTo(t.position) > 3.5) {
      await U.goto(bot, new goals.GoalNear(t.position.x, t.position.y, t.position.z, 2), 15000).catch(() => {});
    }
    return t || null;
  }

  async makeTool(name, table) {
    if (this.have(name)) return true;
    if (name.startsWith('wooden_')) await this.makePlanks(6);
    await this.makeSticks(4);
    return this.craftAny([name], 1, table);
  }

  // ---------- smelting / cooking ----------
  async ensureFurnace(alive) {
    const bot = this.bot;
    const id = this.mcData.blocksByName.furnace.id;
    let f = bot.findBlock({ matching: id, maxDistance: 24 });
    if (!f) {
      if (!this.have('furnace')) {
        if (this.cobble() < 8) return null;
        const t = await this.ensureTable(alive);
        if (!(await this.craftAny(['furnace'], 1, t))) return null;
      }
      f = await U.placeNear(bot, 'furnace');
    }
    if (f && bot.entity.position.distanceTo(f.position) > 3.5) {
      await U.goto(bot, new goals.GoalNear(f.position.x, f.position.y, f.position.z, 2), 15000).catch(() => {});
    }
    return f;
  }

  pickFuel(n) {
    const inv = this.bot.inventory.items();
    const coal = inv.find((i) => i.name === 'coal' || i.name === 'charcoal');
    if (coal) return { item: coal, count: Math.min(coal.count, Math.ceil(n / 8)) };
    const pl = inv.find((i) => i.name.endsWith('_planks'));
    if (pl) return { item: pl, count: Math.min(pl.count, Math.ceil(n / 1.5)) };
    const lg = inv.find((i) => i.name.endsWith('_log'));
    if (lg) return { item: lg, count: Math.min(lg.count, Math.ceil(n / 1.5)) };
    return null;
  }

  async smelt(rawName, alive) {
    const bot = this.bot;
    const raw = bot.inventory.items().find((i) => i.name === rawName);
    if (!raw) return 0;
    const f = await this.ensureFurnace(alive);
    if (!f) return 0;
    const fuel = this.pickFuel(raw.count);
    if (!fuel) return 0;
    let got = 0;
    let fur = null;
    try {
      fur = await bot.openFurnace(f);
      await fur.putFuel(fuel.item.type, null, fuel.count);
      await fur.putInput(raw.type, null, raw.count);
      const deadline = Date.now() + raw.count * 11000 + 5000;
      while (alive() && got < raw.count && Date.now() < deadline) {
        await U.sleep(1500);
        if (fur.outputItem()) {
          const out = await fur.takeOutput();
          if (out) got += out.count;
        }
      }
    } catch (e) {
      log('Smelt', e.message);
    } finally {
      try { if (fur) fur.close(); } catch { /* ignore */ }
    }
    return got;
  }

  async cookAll(alive) {
    for (const n of RAW_SMELTABLE) {
      if (!alive()) return;
      if (this.have(n)) await this.smelt(n, alive);
    }
  }

  // ---------- animals / food ----------
  async hunt(animalNames, done, alive, maxTries = 12) {
    const bot = this.bot;
    for (let t = 0; t < maxTries && alive() && !done(); t++) {
      if (!(await this.b.calm(alive))) return false;
      await this.b.survival.maintain();
      const me = bot.entity.position;
      const prey = bot.nearestEntity((e) => animalNames.includes(e.name) && e.position.distanceTo(me) < 48);
      if (!prey) {
        await this.explore(alive);
        continue;
      }
      await this.b.combat.equipWeapon();
      const start = Date.now();
      bot.pathfinder.setGoal(new goals.GoalFollow(prey, 1.5), true);
      while (alive() && bot.entities[prey.id] && Date.now() - start < 25000 && !this.b.fighting) {
        this.b.combat.swing(prey);
        await U.sleep(220);
      }
      bot.pathfinder.setGoal(null);
      await U.sleep(300);
      await U.pickupDrops(bot, goals, 10, alive);
    }
    return done();
  }

  async huntFood(target, alive) {
    return this.hunt(ANIMALS, () => this.edible() + this.rawFoodCount() >= target, alive);
  }

  rawFoodCount() {
    return this.inv((i) => RAW_SMELTABLE.includes(i.name));
  }
}

module.exports = Skills;
module.exports.RAW_SMELTABLE = RAW_SMELTABLE;
module.exports.BAD_FOOD = BAD_FOOD;
module.exports.RAW_FOOD = RAW_FOOD;
