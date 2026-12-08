// The "survival tutorial" progression: wood -> tools -> stone -> food -> iron gear -> bed -> base -> diamonds
module.exports = function buildGoals(b) {
  const s = b.skills;
  const STONE = ['stone', 'cobblestone', 'deepslate'];
  const PICKS = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'];
  const hasPick = () => s.hasAny(PICKS);
  const hasStonePlus = () => s.hasAny(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']);
  const hasIronPlus = () => s.hasAny(['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe']);
  const hasSword = () => s.hasAny(['wooden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword']);

  return [
    {
      name: 'wood',
      label: 'lakdi (wood) collect kar raha hu',
      done: () => hasPick() || s.woodEq() >= 12,
      run: (a) => s.gather(s.logNames, () => s.logs() >= 8, a)
    },
    {
      name: 'wood_tools',
      label: 'crafting table aur wooden tools bana raha hu',
      done: () => hasPick(),
      run: async (a) => {
        await s.needWood(12, a);
        const t = await s.ensureTable(a);
        await s.makeTool('wooden_pickaxe', t);
        await s.makeTool('wooden_sword', t);
      }
    },
    {
      name: 'stone_tools',
      label: 'stone mine karke stone tools bana raha hu',
      done: () => hasStonePlus(),
      run: async (a) => {
        if (s.woodEq() < 6) await s.needWood(6, a);
        await s.gather(STONE, () => s.cobble() >= 24, a, { maxExplore: 8 });
        const t = await s.ensureTable(a);
        await s.makeTool('stone_pickaxe', t);
        await s.makeTool('stone_sword', t);
        await s.makeTool('stone_axe', t);
        await b.survival.equipArmor();
      }
    },
    {
      name: 'food',
      label: 'khana (food) dhundh raha hu',
      done: () => s.edible() >= 6,
      run: async (a) => {
        await s.huntFood(10, a);
        await s.cookAll(a);
      }
    },
    {
      name: 'iron_gear',
      label: 'iron dhundh ke iron tools/armor bana raha hu',
      done: () => hasIronPlus(),
      run: async (a) => {
        await s.gather(['coal_ore', 'deepslate_coal_ore'], () => s.inv('coal') >= 6, a, { exploreY: 45, maxExplore: 3 });
        await s.gather(['iron_ore', 'deepslate_iron_ore'], () => s.inv('raw_iron') + s.inv('iron_ingot') >= 11, a, { exploreY: 16, maxExplore: 10 });
        await s.smelt('raw_iron', a);
        const t = await s.ensureTable(a);
        await s.makeTool('iron_pickaxe', t);
        if (!s.have('iron_sword')) await s.makeTool('iron_sword', t);
        for (const piece of ['iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots']) {
          if (s.inv('iron_ingot') >= 4) await s.craftAny([piece], 1, t);
        }
        await b.survival.equipArmor();
        if (!hasSword() && s.have('iron_ingot')) await s.makeTool('iron_sword', t);
      }
    },
    {
      name: 'bed',
      label: 'bed ke liye wool (sheep) dhundh raha hu',
      done: () => s.hasBed() || !!b.state.bedPlaced,
      run: async (a) => {
        await s.hunt(['sheep'], () => s.wool() >= 3, a, 8);
        const t = await s.ensureTable(a);
        await s.needWood(6, a);
        await s.makePlanks(3);
        await s.craftAny(Object.keys(b.mcData.itemsByName).filter((n) => n.endsWith('_bed')), 1, t);
      }
    },
    {
      name: 'base',
      label: 'secret base bana raha hu',
      done: () => !b.cfg.brain.buildBase || !!b.state.base,
      run: async (a) => {
        if (s.cobble() < 14) await s.gather(STONE, () => s.cobble() >= 18, a);
        if (s.woodEq() < 12) await s.needWood(12, a); // for the chest
        await b.builder.build(a);
      }
    },
    {
      name: 'diamonds',
      label: 'diamond dhundh raha hu',
      done: () => s.hasAny(['diamond_pickaxe', 'netherite_pickaxe']),
      run: async (a) => {
        await s.gather(['diamond_ore', 'deepslate_diamond_ore'], () => s.inv('diamond') >= 3, a, { exploreY: -58, maxExplore: 10 });
        const t = await s.ensureTable(a);
        await s.makeTool('diamond_pickaxe', t);
        if (s.inv('diamond') >= 2) await s.makeTool('diamond_sword', t);
      }
    }
  ];
};
