const { goals } = require('mineflayer-pathfinder');
const U = require('./util');
const { log } = require('./log');
const store = require('./store');
const Combat = require('./combat');
const Survival = require('./survival');
const Skills = require('./skills');
const Builder = require('./builder');
const buildGoals = require('./goals');

const OWNER_ONLY = new Set(['waypoint_set', 'waypoint_go', 'goto', 'gather_wood', 'mine', 'hunt_food', 'build_base', 'go_base', 'sleep', 'craft', 'drop', 'autonomous']);
const KEEP_ALWAYS = /(_pickaxe|_sword|_axe|_shovel|_hoe|_helmet|_chestplate|_leggings|_boots|^shield$|^bow$|^crossbow$|^arrow$|_bed$|^torch$|^crafting_table$|^furnace$|^chest$|golden_apple|_bucket$|^bucket$|^fishing_rod$)/;
const KEEP_AMOUNT = { cobblestone: 64, cobbled_deepslate: 32, dirt: 16, stick: 8, coal: 16, charcoal: 16 };
const MILESTONES = ['iron_ingot', 'raw_iron', 'diamond', 'emerald', 'golden_apple', 'ender_pearl', 'netherite_ingot', 'coal'];

class Brain {
  constructor(bot, mcData, move, cfg, ai) {
    this.bot = bot;
    this.mcData = mcData;
    this.move = move;
    this.cfg = cfg;
    this.ai = ai;
    this.combat = new Combat(bot);
    this.survival = new Survival(bot, mcData);
    this.skills = new Skills(this);
    this.builder = new Builder(this);
    this.goals = buildGoals(this);

    this.state = store.load();
    this.state.memory = Array.isArray(this.state.memory) ? this.state.memory : [];
    this.state.waypoints = this.state.waypoints || {};
    this.lastStore = 0;
    this.running = false;
    this.token = 0;
    this.intent = { type: 'auto' };
    this.fighting = false;
    this.statusText = 'starting';
    this.events = [];
    this.chatLog = [];
    this.goalFail = {};
    this.goalAnnounced = new Set();
    this.seen = new Set();
    this.lastPos = null;
    this.deathPos = null;
    this.sayQueue = [];
    this.sayBusy = false;
    this.lastNarrate = 0;
    this.lastProblem = { text: '', at: 0 };
    this.lastLowHp = 0;
    this.convBusy = false;
    this.convQueue = [];
    this.nextThoughtAt = Date.now() + 120000;
    this.moveCheck = { pos: null, at: Date.now() };
    this.timers = [];
  }

  // ---------------------------------------------------------------- lifecycle
  start() {
    const bot = this.bot;
    this.running = true;

    bot.on('chat', (u, m) => this.onChat(u, m, false));
    bot.on('whisper', (u, m) => this.onChat(u, m, true));
    bot.on('death', () => this.onDeath());
    bot.on('health', () => {
      if (bot.health > 0 && bot.health <= 6 && Date.now() - this.lastLowHp > 60000) {
        this.lastLowHp = Date.now();
        this.event('low_health', `meri health ${Math.round(bot.health)}/20 reh gayi`, true);
      }
    });
    bot.on('playerJoined', (p) => {
      if (!p || p.username === bot.username) return;
      setTimeout(() => this.event('player_joined', `${p.username} server join kiya`), 3000);
    });

    this.timers.push(setInterval(() => this.fastTick(), 250));
    this.timers.push(setInterval(() => this.slowTick(), 5000));
    this.mainLoop();
    log('Brain', 'started');
  }

  stop() {
    this.running = false;
    this.token++;
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  alive() {
    const t = this.token;
    return () => this.running && t === this.token && !!this.bot.entity && this.bot.health > 0;
  }

  async calm(alive) {
    while (this.fighting && alive()) await U.sleep(250);
    return alive();
  }

  setIntent(it) {
    this.token++;
    this.intent = it;
    try { this.bot.pathfinder.setGoal(null); } catch { /* ignore */ }
    this.combat.reset();
  }

  // ---------------------------------------------------------------- talking
  onlineOthers() {
    return Object.keys(this.bot.players).filter((n) => n !== this.bot.username);
  }

  say(text) {
    text = String(text || '').replace(/[\r\n]+/g, ' ').replace(/^[/\s]+/, '').trim().slice(0, 220);
    if (!text) return;
    if (this.sayQueue.length >= 4) this.sayQueue.shift();
    this.sayQueue.push(text);
    if (this.sayBusy) return;
    this.sayBusy = true;
    const next = () => {
      const t = this.sayQueue.shift();
      if (!t) { this.sayBusy = false; return; }
      try { this.bot.chat(t); } catch { /* ignore */ }
      this.chatLog.push(`me: ${t}`);
      if (this.chatLog.length > 20) this.chatLog.shift();
      setTimeout(next, 1400);
    };
    next();
  }

  canned(type, detail) {
    switch (type) {
      case 'died': return 'Arre mar gaya! Wapas aa raha hu, apna saaman dhundhta hu.';
      case 'low_health': return `Bhai health kam hai (${detail}). Koi khana ya golden apple de do!`;
      case 'problem': return `Help chahiye: ${detail}`;
      case 'goal_done': return `Done! ${detail}`;
      case 'base_built': return 'Mera secret base ready hai!';
      case 'player_joined': return `Aur bhai ${detail.split(' ')[0]}, welcome!`;
      case 'found': return `Wah, ${detail}!`;
      default: return '';
    }
  }

  event(type, detail, force = false) {
    this.events.push(`${type}: ${detail}`);
    if (this.events.length > 8) this.events.shift();
    log('Event', `${type}: ${detail}`);
    if (!this.onlineOthers().length) return; // nobody to talk to
    const gap = force ? 8000 : this.cfg.ai.autoTalkGapSec * 1000;
    if (Date.now() - this.lastNarrate < gap) return;
    this.lastNarrate = Date.now();
    (async () => {
      let text = '';
      if (this.ai.enabled) text = await this.ai.narrate(type, detail, this.describe());
      if (!text) text = this.canned(type, detail);
      if (text) this.say(text);
    })().catch(() => {});
  }

  problem(text) {
    if (this.lastProblem.text === text && Date.now() - this.lastProblem.at < 180000) return;
    this.lastProblem = { text, at: Date.now() };
    this.event('problem', text);
  }

  describe() {
    const bot = this.bot;
    if (!bot.entity) return 'not spawned';
    const p = bot.entity.position;
    const counts = {};
    for (const i of bot.inventory.items()) counts[i.name] = (counts[i.name] || 0) + i.count;
    const inv = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([n, c]) => `${n}x${c}`).join(', ') || 'empty';
    const threats = [...new Set(this.combat.threats(16).map((e) => e.name))].join(', ') || 'none';
    return [
      `health ${Math.round(bot.health)}/20, food ${bot.food}/20, position ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`,
      `time: ${bot.time && bot.time.isDay ? 'day' : 'night'}, holding: ${bot.heldItem ? bot.heldItem.name : 'nothing'}`,
      `inventory: ${inv}`,
      `hostile mobs nearby: ${threats}`,
      `players online: ${this.onlineOthers().join(', ') || 'none'}`,
      `current activity: ${this.statusText}${this.fighting ? ' (fighting)' : ''}`,
      `secret base: ${this.state.base ? `yes at ${this.state.base.x},${this.state.base.y},${this.state.base.z}` : 'not built yet'}`,
      `saved places: ${Object.keys(this.state.waypoints).join(', ') || 'none'}`,
      `recent events: ${this.events.slice(-4).join(' | ') || 'none'}`
    ].join('\n');
  }

  snapshot() {
    const b = this.bot;
    return {
      task: this.statusText,
      health: b.health,
      food: b.food,
      fighting: this.fighting,
      base: this.state.base || null,
      intent: this.intent.type,
      ai: this.ai.enabled,
      aiProviders: this.ai.status(),
      notes: this.state.memory.length
    };
  }

  // ---------------------------------------------------------------- chat handling
  isOwner(name) {
    const o = this.cfg.owners;
    return !o.length || o.includes(String(name).toLowerCase());
  }

  onChat(username, message, whisper) {
    const bot = this.bot;
    if (!username || username === bot.username) return;
    this.chatLog.push(`${username}: ${message}`);
    if (this.chatLog.length > 20) this.chatLog.shift();
    const lower = message.toLowerCase();
    const names = [...this.cfg.ai.names, bot.username.toLowerCase()];
    const addressed = whisper || names.some((n) => lower.includes(String(n).toLowerCase()));
    const owner = this.isOwner(username);
    if (!(addressed || (owner && this.cfg.ai.respondToOwnersAlways))) return;
    if (this.convQueue.length < 3) this.convQueue.push([username, message, owner]);
    this.drainConv();
  }

  async drainConv() {
    if (this.convBusy) return;
    this.convBusy = true;
    try {
      while (this.convQueue.length) {
        const [username, message, owner] = this.convQueue.shift();
        let res = null;
        if (this.ai.enabled) {
          res = await this.ai.converse({ sender: username, message, isOwner: owner, state: this.describe(), recent: this.chatLog, notes: this.state.memory });
        }
        if (!res) res = this.fallback(username, message);
        if (res.remember && owner) this.remember(res.remember);
        if (res.say) this.say(res.say);
        if (res.action) await this.runAction(res.action, username, owner);
        await U.sleep(600);
      }
    } catch (e) {
      log('Chat', e.message);
    } finally {
      this.convBusy = false;
    }
  }

  remember(text) {
    const t = String(text).replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
    if (t.length < 4) return;
    if (this.state.memory.some((m) => m.toLowerCase() === t.toLowerCase())) return;
    this.state.memory.push(t);
    if (this.state.memory.length > 20) this.state.memory.shift();
    store.save(this.state);
    log('Memory', `noted: ${t}`);
  }

  // Simple keyword commands when there is no Gemini key / AI is down
  fallback(sender, msg) {
    const m = msg.toLowerCase();
    const known = this.onlineOthers().find((n) => m.includes(n.toLowerCase()) && n.toLowerCase() !== sender.toLowerCase());
    if (/\b(stop|ruk|ruko|enough|bas)\b/.test(m)) return { say: 'Theek hai, ruk gaya.', action: { type: 'stop' } };
    if (/(pvp|fight|duel|ladai|lad )/.test(m)) {
      return { say: 'Chal, ready ho ja!', action: { type: 'pvp', target: known && !/(me|mere|mujh)/.test(m) ? known : 'sender' } };
    }
    if (/\b(follow|saath|chal)\b/.test(m)) return { say: 'Aa raha hu peeche peeche.', action: { type: 'follow', target: sender } };
    if (/\b(come|aao|aa|idhar)\b/.test(m)) return { say: 'Aa gaya bhai.', action: { type: 'come' } };
    if (/\b(sleep|so ja|so jao)\b/.test(m)) return { say: 'Sone ja raha hu.', action: { type: 'sleep' } };
    if (/(status|kaisa|kaise|health|how are)/.test(m)) {
      return { say: `Health ${Math.round(this.bot.health)}/20, food ${this.bot.food}/20. ${this.statusText}.`, action: { type: 'none' } };
    }
    return { say: 'Sun raha hu! (Gemini key set nahi hai to sirf simple commands: follow, come, stop, pvp, sleep)', action: { type: 'none' } };
  }

  playerEntity(name) {
    const key = Object.keys(this.bot.players).find((n) => n.toLowerCase() === String(name).toLowerCase());
    return key ? this.bot.players[key].entity : null;
  }

  async runAction(action, sender, owner) {
    const bot = this.bot;
    const type = String(action.type || 'none');
    if (type === 'none') return;
    const isRequester = this.intent.requester && this.intent.requester.toLowerCase() === sender.toLowerCase();

    if (!owner && OWNER_ONLY.has(type)) {
      this.say('Ye kaam sirf owner bol sakta hai.');
      return;
    }

    switch (type) {
      case 'stop':
        if (owner || isRequester) {
          this.setIntent({ type: 'auto' });
          this.statusText = 'stopped, normal mode';
        }
        return;
      case 'autonomous':
        this.setIntent({ type: 'auto' });
        return;
      case 'pvp': {
        const target = !action.target || action.target === 'sender' ? sender : String(action.target);
        if (target.toLowerCase() !== sender.toLowerCase() && !owner) {
          this.say('Dusron se ladne ke liye owner ka order chahiye.');
          return;
        }
        await this.startPvp(target, sender);
        return;
      }
      case 'follow': {
        const who = !action.target || action.target === 'sender' ? sender : String(action.target);
        if (who.toLowerCase() !== sender.toLowerCase() && !owner) return;
        this.setIntent(this.followTask(who, sender));
        return;
      }
      case 'come':
        this.setIntent(this.comeTask(sender));
        return;
      case 'goto': {
        const x = Number(action.x), y = Number(action.y), z = Number(action.z);
        if (![x, y, z].every(Number.isFinite)) return;
        this.setIntent({
          type: 'task', label: `${x},${y},${z} ja raha hu`, requester: sender,
          run: async (a) => { await this.calm(a); await U.goto(bot, new goals.GoalBlock(Math.floor(x), Math.floor(y), Math.floor(z)), 90000).catch(() => {}); }
        });
        return;
      }
      case 'gather_wood': {
        const n = Math.min(Math.max(parseInt(action.count, 10) || 8, 1), 64);
        this.setIntent({
          type: 'task', label: `${n} lakdi collect kar raha hu`, requester: sender,
          run: async (a) => {
            const start = this.skills.digs || 0;
            await this.skills.gather(this.skills.logNames, () => (this.skills.digs || 0) - start >= n, a);
          }
        });
        return;
      }
      case 'mine': {
        const names = this.oreNames(String(action.block || ''));
        if (!names.length) { this.say('Ye block mujhe samajh nahi aaya.'); return; }
        const n = Math.min(Math.max(parseInt(action.count, 10) || 8, 1), 64);
        this.setIntent({
          type: 'task', label: `${names[0].replace(/_/g, ' ')} mine kar raha hu`, requester: sender,
          run: async (a) => {
            const start = this.skills.digs || 0;
            await this.skills.gather(names, () => (this.skills.digs || 0) - start >= n, a, { maxExplore: 8 });
          }
        });
        return;
      }
      case 'hunt_food':
        this.setIntent({
          type: 'task', label: 'khana dhundh raha hu', requester: sender,
          run: async (a) => { await this.skills.huntFood(10, a); await this.skills.cookAll(a); }
        });
        return;
      case 'build_base':
        this.setIntent({
          type: 'task', label: 'secret base bana raha hu', requester: sender,
          run: async (a) => {
            if (!this.skills.hasAny(['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'])) {
              this.problem('base banane ke liye pickaxe chahiye, abhi nahi hai');
              return;
            }
            if (this.skills.cobble() < 10) await this.skills.gather(['stone', 'cobblestone'], () => this.skills.cobble() >= 14, a);
            await this.builder.build(a);
          }
        });
        return;
      case 'waypoint_set': {
        const name = String(action.name || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
        if (!name) return;
        const e = this.playerEntity(sender);
        const pos = (e && e.position) || bot.entity.position;
        this.state.waypoints[name] = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
        const keys = Object.keys(this.state.waypoints);
        if (keys.length > 15) delete this.state.waypoints[keys[0]];
        store.save(this.state);
        return;
      }
      case 'waypoint_go': {
        const name = String(action.name || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
        const w = this.state.waypoints[name];
        if (!w) { this.say(`"${name}" naam ki koi jagah save nahi hai.`); return; }
        this.setIntent({
          type: 'task', label: `${name} ja raha hu`, requester: sender,
          run: async (a) => { await this.calm(a); await U.goto(bot, new goals.GoalNear(w.x, w.y, w.z, 2), 120000).catch(() => {}); }
        });
        return;
      }
      case 'go_base':
        if (!this.state.base) { this.say('Abhi base bana hi nahi hai.'); return; }
        this.setIntent({
          type: 'task', label: 'base ja raha hu', requester: sender,
          run: async (a) => { const b = this.state.base; await this.calm(a); await U.goto(bot, new goals.GoalNear(b.x, b.y, b.z, 2), 90000).catch(() => {}); }
        });
        return;
      case 'sleep':
        this.setIntent({ type: 'task', label: 'sone ja raha hu', requester: sender, run: (a) => this.sleepNow(a) });
        return;
      case 'craft': {
        const item = String(action.item || '');
        if (!this.mcData.itemsByName[item]) { this.say('Ye item mujhe nahi pata.'); return; }
        const n = Math.min(Math.max(parseInt(action.count, 10) || 1, 1), 16);
        this.setIntent({
          type: 'task', label: `${item} craft kar raha hu`, requester: sender,
          run: async (a) => {
            const t = await this.skills.ensureTable(a);
            await this.skills.makeSticks(2);
            const ok = await this.skills.craftAny([item], n, t);
            if (!ok) this.problem(`${item} craft nahi ho paya, shayad material kam hai`);
          }
        });
        return;
      }
      case 'drop': {
        const item = String(action.item || '');
        const n = Math.min(Math.max(parseInt(action.count, 10) || 1, 1), 64);
        this.setIntent({
          type: 'task', label: `${sender} ko ${item} de raha hu`, requester: sender,
          run: async (a) => {
            const have = bot.inventory.items().find((i) => i.name === item);
            if (!have) { this.say(`Mere paas ${item} nahi hai.`); return; }
            const e = this.playerEntity(sender);
            if (!e) return;
            await U.goto(bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 2), 30000).catch(() => {});
            await bot.lookAt(e.position.offset(0, 1.5, 0), true).catch(() => {});
            await bot.toss(have.type, null, Math.min(n, have.count)).catch(() => {});
          }
        });
        return;
      }
      default:
    }
  }

  oreNames(raw) {
    let n = raw.toLowerCase().trim().replace(/\s+/g, '_');
    if (!n) return [];
    const B = this.mcData.blocksByName;
    const out = [];
    for (const cand of [n, `${n}_ore`]) {
      if (B[cand]) out.push(cand);
      if (B[`deepslate_${cand}`]) out.push(`deepslate_${cand}`);
    }
    if (n === 'stone' || n === 'cobblestone') return ['stone', 'cobblestone', 'deepslate'].filter((x) => B[x]);
    return [...new Set(out)];
  }

  followTask(name, requester) {
    return {
      type: 'task', label: `${name} ko follow kar raha hu`, requester,
      run: async (a) => {
        while (a()) {
          if (!(await this.calm(a))) break;
          const e = this.playerEntity(name);
          if (e && !this.bot.pathfinder.goal) this.bot.pathfinder.setGoal(new goals.GoalFollow(e, 2), true);
          await U.sleep(500);
        }
      }
    };
  }

  comeTask(name) {
    return {
      type: 'task', label: `${name} ke paas ja raha hu`, requester: name,
      run: async (a) => {
        await this.calm(a);
        const e = this.playerEntity(name);
        if (e) await U.goto(this.bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 2), 60000).catch(() => {});
      }
    };
  }

  // ---------------------------------------------------------------- PvP
  async startPvp(name, requester) {
    const e = this.playerEntity(name);
    if (!e) {
      this.say(`${name} mujhe dikh nahi raha, paas aao.`);
      return;
    }
    this.setIntent({ type: 'pvp', target: name, requester, until: Date.now() + this.cfg.brain.pvpMaxSeconds * 1000, lost: 0 });
    this.statusText = `${name} se PvP`;
    await this.combat.equipWeapon();
    await this.survival.equipArmor();
  }

  pvpTick() {
    const it = this.intent;
    if (Date.now() > it.until) {
      this.say('PvP time khatam, gg!');
      this.setIntent({ type: 'auto' });
      return;
    }
    const e = this.playerEntity(it.target);
    if (!e || !e.position) {
      if (++it.lost > 80) { this.say(`${it.target} gayab ho gaya, PvP khatam.`); this.setIntent({ type: 'auto' }); }
      return;
    }
    it.lost = 0;
    this.combat.pvpTick(e);
  }

  // ---------------------------------------------------------------- reflexes (4x per second)
  async fastTick() {
    if (this.tickBusy || !this.running || !this.bot.entity || this.bot.health <= 0) return;
    this.tickBusy = true;
    try {
      const bot = this.bot;
      this.lastPos = bot.entity.position.clone();
      this.survival.hazards();

      if (this.intent.type === 'pvp') { this.pvpTick(); return; }

      const threats = this.combat.threats(9);
      const danger = threats.find((e) => this.combat.mustAvoid(e));
      if (danger || (bot.health <= 6 && threats.length && !this.survival.canHeal())) {
        this.fighting = true;
        this.combat.flee(danger || threats[0]);
        return;
      }
      if (threats.length) {
        this.fighting = true;
        if (bot.health <= 8) await this.survival.healNow();
        await this.combat.equipWeapon();
        this.combat.engage(threats[0]);
        return;
      }
      if (this.fighting) {
        this.fighting = false;
        this.combat.reset();
        bot.pathfinder.setGoal(null);
      }
      await this.survival.maintain();
    } catch (e) {
      log('Tick', e.message);
    } finally {
      this.tickBusy = false;
    }
  }

  slowTick() {
    const bot = this.bot;
    if (!this.running || !bot.entity) return;
    try {
      if (bot.food <= 8 && this.survival.edibleCount() === 0) this.problem('bhookh lag rahi hai aur mere paas khana nahi hai');

      // first-time item milestones
      for (const n of MILESTONES) {
        if (!this.seen.has(n) && this.skills.have(n)) {
          this.seen.add(n);
          if (n !== 'coal') this.event('found', `mujhe pehli baar ${n.replace(/_/g, ' ')} mila`);
        }
      }

      // harmless unstick: jump and nudge if we have not moved for a long time
      const p = bot.entity.position;
      if (!this.moveCheck.pos || p.distanceTo(this.moveCheck.pos) > 1.2) {
        this.moveCheck = { pos: p.clone(), at: Date.now() };
      } else if (Date.now() - this.moveCheck.at > 150000 && this.intent.type !== 'pvp' && !this.statusText.includes('sone')) {
        this.moveCheck.at = Date.now();
        this.problem('lagta hai main kahin atak gaya hu, nikalne ki koshish kar raha hu');
        bot.setControlState('jump', true);
        setTimeout(() => bot.setControlState('jump', false), 400);
        this.skills.explore(() => true).catch(() => {});
      }

      // spontaneous chatter
      if (Date.now() > this.nextThoughtAt) {
        const { idleThoughtMinSec: lo, idleThoughtMaxSec: hi } = this.cfg.ai;
        this.nextThoughtAt = Date.now() + U.rand(lo, hi) * 1000;
        this.event('idle_thought', `casual update: abhi main "${this.statusText}" kar raha hu`);
      }
    } catch (e) {
      log('SlowTick', e.message);
    }
  }

  onDeath() {
    if (this.lastPos) this.deathPos = { x: this.lastPos.x, y: this.lastPos.y, z: this.lastPos.z, t: Date.now() };
    this.setIntent({ type: 'auto' });
    this.fighting = false;
    this.event('died', 'main mar gaya, respawn ho raha hu', true);
  }

  // ---------------------------------------------------------------- main life loop
  async mainLoop() {
    while (this.running) {
      try {
        await this.step();
      } catch (e) {
        log('Brain', 'step error: ' + e.message);
        await U.sleep(1500);
      }
      await U.sleep(250);
    }
  }

  async step() {
    const bot = this.bot;
    if (!bot.entity || bot.health <= 0) { await U.sleep(500); return; }
    if (this.intent.type === 'pvp') { await U.sleep(250); return; }
    if (this.fighting) { await U.sleep(250); return; }
    if (this.intent.type === 'task') return this.runTask();
    return this.autoStep();
  }

  async runTask() {
    const it = this.intent;
    const alive = this.alive();
    this.statusText = it.label;
    try {
      await it.run(alive);
    } catch (e) {
      log('Task', `${it.label}: ${e.message}`);
    }
    if (this.intent === it) this.setIntent({ type: 'auto' });
  }

  keepAmount(it) {
    if (KEEP_ALWAYS.test(it.name) || this.survival.isFood(it)) return Infinity;
    if (it.name.endsWith('_log')) return 16;
    if (it.name.endsWith('_planks')) return 16;
    return KEEP_AMOUNT[it.name] || 0;
  }

  // put surplus items into the base chest when the inventory is nearly full
  async storeSurplus(alive) {
    const bot = this.bot;
    const base = this.state.base;
    if (!base || bot.inventory.emptySlotCount() >= 6) return false;
    if (Date.now() - this.lastStore < 120000) return false;
    this.lastStore = Date.now();
    const chestId = this.mcData.blocksByName.chest.id;
    const chest = bot.findBlock({ matching: chestId, maxDistance: 16, point: new U.Vec3(base.x, base.y, base.z) });
    if (!chest) { this.problem('inventory bhar gaya hai aur base me chest nahi mila'); return false; }
    this.statusText = 'chest me saaman rakh raha hu';
    try {
      await U.goto(bot, new goals.GoalNear(chest.position.x, chest.position.y, chest.position.z, 2), 90000);
      const c = await bot.openContainer(chest);
      try {
        for (const it of bot.inventory.items()) {
          if (!alive()) break;
          const n = it.count - Math.min(this.keepAmount(it), it.count);
          if (n > 0) await c.deposit(it.type, null, n).catch(() => {});
        }
      } finally {
        c.close();
      }
      this.event('stored', 'extra saaman base ke chest me rakh diya');
      return true;
    } catch (e) {
      log('Store', e.message);
      return false;
    }
  }

  isNight() {
    const t = this.bot.time && this.bot.time.timeOfDay;
    return typeof t === 'number' && t >= 13000 && t <= 23000;
  }

  async sleepNow(alive) {
    const bot = this.bot;
    const bedId = (b) => b.name.endsWith('_bed');
    let bed = bot.findBlock({ matching: bedId, maxDistance: 32 });
    if (!bed && this.skills.hasBed()) {
      const it = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
      if (it && (await U.placeNear(bot, it.name))) { this.state.bedPlaced = true; store.save(this.state); }
      bed = bot.findBlock({ matching: bedId, maxDistance: 8 });
    }
    if (!bed) { this.problem('mere paas bed nahi hai sone ke liye'); return false; }
    try {
      await U.goto(bot, new goals.GoalNear(bed.position.x, bed.position.y, bed.position.z, 2), 30000);
      await bot.sleep(bed);
      this.statusText = 'sone gaya hu';
      while (bot.isSleeping && alive()) await U.sleep(1000);
      return true;
    } catch (e) {
      log('Sleep', e.message);
      return false;
    }
  }

  async nightRoutine(alive) {
    const bot = this.bot;
    const hasBed = this.skills.hasBed() || !!bot.findBlock({ matching: (b) => b.name.endsWith('_bed'), maxDistance: 32 });
    if (!hasBed) return false;
    const b = this.state.base;
    if (b && bot.entity.position.distanceTo(new U.Vec3(b.x, b.y, b.z)) > 6) {
      this.statusText = 'raat hai, base wapas ja raha hu';
      await this.calm(alive);
      await U.goto(bot, new goals.GoalNear(b.x, b.y, b.z, 2), 60000).catch(() => {});
    }
    this.statusText = 'raat hai, sone ki koshish';
    const ok = await this.sleepNow(alive);
    if (!ok) await U.sleep(4000);
    return true;
  }

  async autoStep() {
    const bot = this.bot;
    const alive = this.alive();

    // recover items after dying
    if (this.deathPos && Date.now() - this.deathPos.t < 240000) {
      const d = this.deathPos;
      this.deathPos = null;
      this.statusText = 'mare hue jagah se saaman utha raha hu';
      await U.goto(bot, new goals.GoalNear(d.x, d.y, d.z, 2), 60000).catch(() => {});
      await U.pickupDrops(bot, goals, 12, alive);
      return;
    }
    this.deathPos = null;

    if (await this.storeSurplus(alive)) return;
    if (this.isNight() && (await this.nightRoutine(alive))) return;

    const goal = this.pickGoal();
    if (!goal) {
      this.statusText = 'timepass kar raha hu (idle)';
      await this.idle(alive);
      return;
    }
    this.statusText = goal.label;
    try {
      await goal.run(alive);
    } catch (e) {
      log('Goal', `${goal.name}: ${e.message}`);
    }
    if (!alive()) return;
    if (goal.done()) {
      if (!this.goalAnnounced.has(goal.name)) {
        this.goalAnnounced.add(goal.name);
        this.event('goal_done', goal.label.replace(/ raha hu$/, '') + ' complete');
      }
      this.goalFail[goal.name] = null;
    } else {
      const f = this.goalFail[goal.name] || { n: 0, until: 0 };
      f.n++;
      if (f.n >= 3) {
        f.n = 0;
        f.until = Date.now() + 10 * 60000;
        this.problem(`"${goal.label}" me atak gaya hu, 10 min baad phir try karunga`);
      }
      this.goalFail[goal.name] = f;
      await U.sleep(1500);
    }
  }

  pickGoal() {
    if (!this.cfg.brain.survivalGoals) return null;
    const now = Date.now();
    const blocked = (g) => this.goalFail[g.name] && this.goalFail[g.name].until > now;
    if (this.bot.food <= 12 && this.survival.edibleCount() === 0) {
      const f = this.goals.find((g) => g.name === 'food');
      if (f && !blocked(f)) return f;
    }
    return this.goals.find((g) => !blocked(g) && !g.done()) || null;
  }

  async idle(alive) {
    const bot = this.bot;
    const r = Math.random();
    const base = this.state.base;
    try {
      const near = Object.values(bot.players).map((p) => p.entity).filter((e) => e && e !== bot.entity && e.position.distanceTo(bot.entity.position) < 16);
      if (near.length && r < 0.4) {
        await bot.lookAt(near[0].position.offset(0, 1.6, 0));
      } else if (r < 0.75) {
        const c = base ? new U.Vec3(base.x, base.y, base.z) : bot.entity.position;
        const x = Math.floor(c.x + U.rand(-10, 10));
        const z = Math.floor(c.z + U.rand(-10, 10));
        await U.goto(bot, new goals.GoalNearXZ(x, z, 2), 15000).catch(() => {});
      } else if (r < 0.9) {
        bot.setControlState('jump', true);
        await U.sleep(250);
        bot.setControlState('jump', false);
      } else {
        await bot.look(Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.8, false);
        bot.swingArm();
      }
    } catch { /* ignore */ }
    const until = Date.now() + U.rand(3000, 8000);
    while (alive() && Date.now() < until && !this.fighting) await U.sleep(300);
  }
}

module.exports = Brain;
