/** Check the Steam key without printing it: GG_STEAM_KEY=... npm run steam-check */
import { fetchSteamLive } from "../src/feed/steam";
import { cfg } from "../src/config";
(async () => {
  if (!cfg.steamKey) throw new Error("GG_STEAM_KEY is not set");
  const all = await fetchSteamLive(cfg.steamKey, []);
  console.log(`Steam OK: ${all.length} live league game(s) in progress`);
  for (const g of all.filter((x) => cfg.leagueIds.includes(String(x.leagueId))))
    console.log(`  [${g.leagueId}] ${g.radiantName} vs ${g.direName}  ${Math.floor(g.gameTimeSec / 60)}:${String(g.gameTimeSec % 60).padStart(2, "0")}  NW lead ${g.radiantLead}  ${g.radiantScore}-${g.direScore}`);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
