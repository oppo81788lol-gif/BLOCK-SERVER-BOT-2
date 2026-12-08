# Minecraft AI Survival Bot v3.2 (Railway ready)

Aternos / Paper server pe 24/7 online rehne wala bot jo khud survival khelta hai aur AI se baat karta hai.

## Features
- **Never-disconnect engine**: auto-reconnect (backoff + jitter), Aternos offline/starting detect, watchdog, crash-loop recovery, clean exit on Railway redeploy (SIGTERM).
- **Multi-AI chat**: Gemini -> Groq -> OpenRouter -> Mistral. Ek ka limit khatam ho to agla jawab deta hai. Jitni keys daaloge utne providers active.
- **Long-term memory**: owner ki baat ("mera base yaha hai", "mujhe pvp pasand hai") yaad rakhta hai (max 20 notes). Volume lagao to restart ke baad bhi yaad rehta hai.
- **Waypoints**: "yaha ko farm naam se save kar", "farm chal".
- **Survival tutorial autopilot**: wood -> tools -> stone -> khana + cooking -> iron gear -> bed -> secret underground base (chest, furnace, table, torches, bed) -> diamonds.
- **Chest storage**: inventory bhar jaye to extra saaman base ke chest me rakh deta hai.
- **Combat + PvP**: mobs se ladta hai (creeper hit-and-run), khatarnak mobs se bhaagta hai, "mere se pvp kar" / "stop".
- **Help**: problem (bhookh, tools nahi, inventory full, atak gaya) chat me batata hai aur help maangta hai.
- **Dashboard**: `/` pe live status, health/food, current task, AI providers, log.

## Railway pe deploy
1. Is folder ko GitHub repo me upload karo (sab files ek hi folder me hain, koi sub-folder nahi; `node_modules` mat daalna, **`package-lock.json` zaroor daalna**: usme wahi versions fix hain jo 1.21.11 pe kaam karte hain).
2. railway.com -> **New Project -> Deploy from GitHub repo** -> repo chuno.
3. Service -> **Variables** me daalo:
   - `GEMINI_API_KEY` (aur chaho to `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`)
   - `OWNERS` = tumhara Minecraft naam (comma se alag). Khali = sab owner maane jayenge.
   - `MC_HOST`, `MC_PORT` (optional, settings.json ko override karta hai)
   - `DISCORD_WEBHOOK_URL` (optional, offline alert ke liye)
4. (Optional) Service -> **Volumes -> Add Volume**: memory/base ki jagah restart ke baad bhi bachi rahegi.
5. Deploy. `railway.json` healthcheck (`/health`) aur restart policy khud set kar deta hai. Settings -> Networking me **Generate Domain** karo to dashboard dikhega.

Railway pe self-ping ki zarurat nahi, isliye wo apne aap band rehta hai.

## Chat commands
Chat me `bot`, `afk` ya `24h` likho ya whisper karo. Owner ko bina naam ke bhi reply milta hai.
"mere se pvp kar", "20 lakdi la", "iron mine kar", "base chal", "yaha ko farm save kar", "farm chal", "kya problem hai?", "stop".
Bina kisi AI key ke sirf simple commands: follow, come, stop, pvp, sleep.

## Dhyan do
- Bot Aternos server **start nahi** kar sakta; wo tumhe khud start karna hoga.
- Node 22+ chahiye (`.node-version` aur `engines` set hain).
- AI model names badalte rehte hain: `settings.json` me `ai.providers` bana ke models list badal sakte ho.

License: MIT
