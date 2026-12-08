const { Vec3 } = require('vec3');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

function isAir(b) {
  return !b || b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air';
}

function isLiquid(b) {
  return !!b && (b.name === 'water' || b.name === 'lava' || b.name === 'bubble_column');
}

const OFFS6 = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
];

// true if the block itself or any neighbour is water/lava (digging it could flood us)
function nearLiquid(bot, pos) {
  for (const [dx, dy, dz] of [[0, 0, 0], ...OFFS6]) {
    const b = bot.blockAt(pos.offset(dx, dy, dz));
    if (b && (isLiquid(b) || b.name === 'fire' || b.name === 'magma_block')) return true;
  }
  return false;
}

// pathfinder.goto with a hard timeout (never hangs the brain)
function goto(bot, goal, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      try { bot.pathfinder.setGoal(null); } catch { /* ignore */ }
      reject(new Error('goto timeout'));
    }, timeoutMs);
    bot.pathfinder.goto(goal).then(
      () => { if (done) return; done = true; clearTimeout(t); resolve(); },
      (e) => { if (done) return; done = true; clearTimeout(t); reject(e); }
    );
  });
}

// Walk to dropped items nearby so they get picked up
async function pickupDrops(bot, goals, maxDist = 8, alive = () => true) {
  for (let i = 0; i < 6 && alive(); i++) {
    const me = bot.entity.position;
    const drop = bot.nearestEntity((e) => e.name === 'item' && e.position.distanceTo(me) <= maxDist);
    if (!drop) return;
    try {
      await goto(bot, new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.8), 6000);
    } catch { /* ignore */ }
    await sleep(150);
  }
}

// Place an item from inventory on the floor next to the bot. Returns the new block or null.
async function placeNear(bot, itemName) {
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return null;
  await bot.equip(item, 'hand');
  const base = bot.entity.position.floored();
  const offs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]];
  for (const [dx, dz] of offs) {
    const target = base.offset(dx, 0, dz);
    const ref = bot.blockAt(target.offset(0, -1, 0));
    if (ref && ref.boundingBox === 'block' && isAir(bot.blockAt(target)) && isAir(bot.blockAt(target.offset(0, 1, 0)))) {
      try {
        await bot.lookAt(target.offset(0.5, 0, 0.5), true);
        await bot.placeBlock(ref, new Vec3(0, 1, 0));
        await sleep(200);
        const placed = bot.blockAt(target);
        if (placed && !isAir(placed)) return placed;
      } catch { /* try next spot */ }
    }
  }
  return null;
}

function countItems(bot, pred) {
  const f = typeof pred === 'string' ? (i) => i.name === pred : pred;
  return bot.inventory.items().filter(f).reduce((s, i) => s + i.count, 0);
}

module.exports = { Vec3, sleep, rand, isAir, isLiquid, nearLiquid, goto, pickupDrops, placeNear, countItems, OFFS6 };
