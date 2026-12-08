const U = require('./util');

const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chorus_fruit', 'suspicious_stew']);
const RAW_FOOD = new Set(['beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cod', 'salmon', 'raw_beef', 'raw_porkchop', 'raw_chicken', 'raw_mutton', 'raw_rabbit', 'raw_cod', 'raw_salmon', 'potato']);
const TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather'];
const ARMOR = [['head', 'helmet'], ['torso', 'chestplate'], ['legs', 'leggings'], ['feet', 'boots']];

class Survival {
  constructor(bot, mcData) {
    this.bot = bot;
    this.mcData = mcData;
    this.eating = false;
    this.lastArmor = 0;
  }

  isFood(i) {
    return !!this.mcData.foodsByName[i.name] && !BAD_FOOD.has(i.name);
  }

  foods() {
    return this.bot.inventory.items().filter((i) => this.isFood(i));
  }

  // food that is ready to eat (cooked / plants)
  edibleCount() {
    return this.foods().filter((i) => !RAW_FOOD.has(i.name)).reduce((s, i) => s + i.count, 0);
  }

  bestFood(allowRaw) {
    const list = this.foods().filter((i) => allowRaw || !RAW_FOOD.has(i.name));
    list.sort((a, b) => (this.mcData.foodsByName[b.name].saturation || 0) - (this.mcData.foodsByName[a.name].saturation || 0));
    return list[0] || null;
  }

  canHeal() {
    return this.bot.inventory.items().some((i) => i.name === 'golden_apple' || i.name === 'enchanted_golden_apple') || this.edibleCount() > 0;
  }

  async eat(item) {
    if (this.eating || !item) return false;
    this.eating = true;
    try {
      await this.bot.equip(item, 'hand');
      await this.bot.consume();
      return true;
    } catch {
      return false;
    } finally {
      this.eating = false;
    }
  }

  // emergency heal in a fight
  async healNow() {
    const gap = this.bot.inventory.items().find((i) => i.name === 'golden_apple' || i.name === 'enchanted_golden_apple');
    if (gap) return this.eat(gap);
    return this.eat(this.bestFood(true));
  }

  async maintain() {
    const bot = this.bot;
    if (this.eating) return;
    const hungry = bot.food <= 14 || (bot.health < 16 && bot.food < 20);
    if (hungry) {
      const f = this.bestFood(false) || (bot.food <= 6 ? this.bestFood(true) : null);
      if (f) await this.eat(f);
    }
    if (Date.now() - this.lastArmor > 15000) {
      this.lastArmor = Date.now();
      await this.equipArmor();
    }
  }

  async equipArmor() {
    const bot = this.bot;
    try {
      for (const [slot, suffix] of ARMOR) {
        const cands = bot.inventory.items().filter((i) => i.name.endsWith('_' + suffix));
        if (!cands.length) continue;
        const tier = (it) => {
          const k = TIERS.findIndex((t) => it.name.startsWith(t));
          return k === -1 ? 99 : k;
        };
        cands.sort((a, b) => tier(a) - tier(b));
        const best = cands[0];
        const cur = bot.inventory.slots[bot.getEquipmentDestSlot(slot)];
        if (!cur || tier(best) < tier(cur)) await bot.equip(best, slot);
      }
      const shield = bot.inventory.items().find((i) => i.name === 'shield');
      const off = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')];
      if (shield && !off) await bot.equip(shield, 'off-hand');
    } catch { /* ignore equip races */ }
  }

  // water / lava escape
  hazards() {
    const e = this.bot.entity;
    if (!e) return;
    if (e.isInLava || e.isInWater) {
      this.bot.setControlState('jump', true);
      this.bot.setControlState('forward', !!e.isInLava);
      this.escaping = true;
    } else if (this.escaping) {
      this.escaping = false;
      this.bot.setControlState('jump', false);
      this.bot.setControlState('forward', false);
    }
  }
}

module.exports = Survival;
module.exports.BAD_FOOD = BAD_FOOD;
module.exports.RAW_FOOD = RAW_FOOD;
