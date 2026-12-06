import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clock, faucet, fetchBoard, fetchHistory, fetchLive, fetchMarkets, solscanAcc, solscanTx, txBuy, txClaim, txSell, yesPrice, type Board, type Kind, type LiveGame, type Market } from "./api";
import { useGG, type GG } from "./wallet";
import { lang, setLang, t } from "./i18n";

// ---------------- data ----------------

type Hist = Record<string, { gt: number; lead: number }[]>;

function useData() {
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [live, setLive] = useState<LiveGame[] | null>(null);
  const [err, setErr] = useState(false);
  const hist = useRef<Hist>({});
  const [, bump] = useState(0);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [m, l] = await Promise.all([fetchMarkets(), fetchLive()]);
        if (!alive) return;
        setMarkets(m.markets);
        setLive(l.games);
        for (const g of l.games) {
          const h = (hist.current[g.matchId] ||= []);
          if (g.gameTimeSec > 0 && (!h.length || h[h.length - 1].gt !== g.gameTimeSec)) h.push({ gt: g.gameTimeSec, lead: g.radiantLead });
          if (h.length > 400) h.shift();
        }
        setErr(false);
        bump((x) => x + 1);
      } catch {
        if (alive) setErr(true);
      }
    };
    tick();
    const id = setInterval(tick, 15_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return { markets, live, err, hist: hist.current };
}

function useRoute() {
  const [h, setH] = useState(location.hash.slice(1) || "/");
  useEffect(() => {
    const on = () => { setH(location.hash.slice(1) || "/"); window.scrollTo(0, 0); };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return h;
}

function useNow() {
  const [n, setN] = useState(Math.floor(Date.now() / 1000));
  useEffect(() => { const id = setInterval(() => setN(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(id); }, []);
  return n;
}

// ---------------- icons ----------------

const ICON: Record<Kind, { d: string; color: string; tint: string }> = {
  nw20: { d: "M5 21V4h11l-2 4 2 4H5", color: "#F2B544", tint: "#F2B54426" },
  fb: { d: "M12 3c3.5 4.6 6 7.9 6 11a6 6 0 0 1-12 0c0-3.1 2.5-6.4 6-11z", color: "#FF8A8A", tint: "#FF6A6A26" },
  rosh20: { d: "M4 4l3 6M20 4l-3 6M6 11c0-1.7 2.7-3 6-3s6 1.3 6 3v3a6 6 0 0 1-12 0zM9.5 13h.01M14.5 13h.01M10 17h4", color: "#C9B6FF", tint: "#A78BFA26" },
  kills: { d: "M4 20L15 9l1.5-4.5L21 3l-1.5 4.5L15 9M20 20L9 9 7.5 4.5 3 3l1.5 4.5L9 9", color: "#8EC5FF", tint: "#60A5FA26" },
  tower1: { d: "M7 21h10M8 21l1-12h6l1 12M7 9h10V5l-2 1.5L12 4 9 6.5 7 5z", color: "#F2B544", tint: "#F2B54426" },
};

const Ic = ({ d, c = "currentColor", s = 20, w = 1.9 }: { d: string; c?: string; s?: number; w?: number }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

const Hex = ({ kind, size = 40 }: { kind: Kind; size?: number }) => (
  <div className="hex prop-ic" style={{ width: size, height: size, background: ICON[kind].tint }}>
    <Ic d={ICON[kind].d} c={ICON[kind].color} s={size / 2} />
  </div>
);

// ---------------- helpers ----------------

function question(m: Market): string {
  const a = m.team_a ?? m.radiant;
  switch (m.kind) {
    case "nw20": return `Radiant ${t("leads in net worth at")} ${clock(m.checkpoint_sec)}?`;
    case "fb": return `${t("First blood")} — ${a}?`;
    case "rosh20": return `${t("Roshan before 20:00")}?`;
    case "kills": return `${t("Kills over")} ${m.kills_line}?`;
    case "tower1": return `${t("First tower")} — ${a}?`;
  }
}

const cents = (p: number) => `${Math.round(p * 100)}¢`;
const eventKey = (m: Market) => m.key.split(":")[0];

function statusLabel(m: Market, now: number) {
  if (m.status === "resolved") return `${t("Result")}: ${m.resolution?.side === "yes" ? t("YES") : t("NO")}`;
  if (m.status === "manual") return t("manual review");
  if (m.status === "void") return t("void — not settled");
  if (m.status === "closed" || now >= m.trading_closes_at) return t("awaiting result");
  return `${t("trading closes in")} ${clock(m.trading_closes_at - now)}`;
}

// ---------------- screens ----------------

function Header() {
  return (
    <header className="top">
      <a href="#/" className="logo">
        <img src="/favicon.svg" alt="" width={30} height={30} style={{ display: "block" }} />
        <span className="logo-name">GG LIVE</span>
      </a>
      <div style={{ display: "flex", gap: 6 }}>
        <button className="cut-s pill" aria-label="Language" onClick={() => setLang(lang === "ru" ? "en" : "ru")}>{lang === "ru" ? "RU" : "EN"}</button>
        <span className="cut-s pill"><span className="dot-live" style={{ background: "#3FE0C5", boxShadow: "0 0 8px #3FE0C5" }} />Devnet</span>
      </div>
    </header>
  );
}

function Sec({ title, note, live }: { title: string; note?: string; live?: boolean }) {
  return (
    <div className="sec">
      {live && <span className="dot-live" />}
      <span className="sec-t">{title}</span>
      <span className="sec-line" />
      {note && <span className="sec-note">{note}</span>}
    </div>
  );
}

function LeadGraph({ points, checkpoint, now }: { points: { gt: number; lead: number }[]; checkpoint: number | null; now: number | null }) {
  const W = 330, H = 120, mid = H / 2;
  const maxT = Math.max(checkpoint ?? 0, ...points.map((p) => p.gt), 600);
  const maxL = Math.max(3000, ...points.map((p) => Math.abs(p.lead)));
  const x = (gt: number) => (gt / maxT) * W;
  const y = (lead: number) => mid - (lead / maxL) * (mid - 8);
  const pts = points.filter((p) => p.gt >= 0);
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p.gt).toFixed(1)} ${y(p.lead).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <svg width="100%" height={H + 14} viewBox={`0 0 ${W} ${H + 14}`} style={{ display: "block", overflow: "visible" }} role="img" aria-label="Net-worth lead over time">
      <defs>
        <linearGradient id="gf" x1="0" y1="0" x2="0" y2={H} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3FE0C5" stopOpacity=".45" /><stop offset=".5" stopColor="#3FE0C5" stopOpacity=".04" />
          <stop offset=".5" stopColor="#FF8A5C" stopOpacity=".04" /><stop offset="1" stopColor="#FF8A5C" stopOpacity=".45" />
        </linearGradient>
        <linearGradient id="gl" x1="0" y1="0" x2="0" y2={H} gradientUnits="userSpaceOnUse">
          <stop offset=".5" stopColor="#3FE0C5" /><stop offset=".5" stopColor="#FF8A5C" />
        </linearGradient>
      </defs>
      <line x1="0" y1={mid} x2={W} y2={mid} stroke="#2C3747" />
      {checkpoint && <rect x={x(checkpoint) - 2} y="0" width="2" height={H} fill="#F2B544" />}
      {checkpoint && <path d={`M${x(checkpoint)} 2 L${x(checkpoint) - 15} 2 L${x(checkpoint) - 11} 8 L${x(checkpoint) - 15} 14 L${x(checkpoint)} 14Z`} fill="#F2B544" />}
      {pts.length > 1 && <path d={`${path} L${x(last.gt).toFixed(1)} ${mid} L${x(pts[0].gt).toFixed(1)} ${mid}Z`} fill="url(#gf)" />}
      {pts.length > 1 && <path d={path} fill="none" stroke="url(#gl)" strokeWidth="2.2" strokeLinejoin="round" />}
      {last && <circle cx={x(last.gt)} cy={y(last.lead)} r="4.5" fill="#080B10" stroke={last.lead >= 0 ? "#3FE0C5" : "#FF8A5C"} strokeWidth="2" />}
      <text x="2" y="10" fontFamily="Inter" fontSize="9" fontWeight="700" fill="#3FE0C5">RADIANT</text>
      <text x="2" y={H - 2} fontFamily="Inter" fontSize="9" fontWeight="700" fill="#FF8A5C">DIRE</text>
      {checkpoint && <text x={x(checkpoint) - 30} y={H + 12} fontFamily="JetBrains Mono" fontSize="10" fontWeight="700" fill="#F2B544">{clock(checkpoint)}</text>}
      {now !== null && last && <text x={Math.max(0, x(last.gt) - 16)} y={H + 12} fontFamily="JetBrains Mono" fontSize="10" fill="#7C8A9A">{t("now")}</text>}
    </svg>
  );
}

function MarketCard({ m, now, onTrade }: { m: Market; now: number; onTrade: (m: Market, side: "yes" | "no") => void }) {
  const p = yesPrice(m);
  const open = m.status === "open" && now < m.trading_closes_at;
  return (
    <section className="cut mkt">
      <div className="meta" style={{ alignItems: "center" }}>
        <span className="disp gold" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, fontWeight: 700, letterSpacing: ".16em" }}>
          <Ic d={ICON.nw20.d} c="#F2B544" s={14} w={2.2} />{t("LIVE MARKET")}
        </span>
        <span>{open ? <>{t("trading closes in")} <span className="num gold" style={{ fontWeight: 800 }}>{clock(m.trading_closes_at - now)}</span></> : statusLabel(m, now)}</span>
      </div>
      <div className="mkt-q">{question(m)}</div>
      <div className="bar" style={{ height: 6, marginTop: 12 }}><div className="y" style={{ width: `${p * 100}%` }} /><div className="n" /></div>
      <div className="yn">
        <button className="cut-s yes" disabled={!open} onClick={() => onTrade(m, "yes")}><span className="lbl">{t("YES")}</span><span className="px">{cents(p)}</span></button>
        <button className="cut-s no" disabled={!open} onClick={() => onTrade(m, "no")}><span className="lbl">{t("NO")}</span><span className="px">{cents(1 - p)}</span></button>
      </div>
      <div className="meta" style={{ marginTop: 10, color: "#7C8A9A" }}>
        <a href={solscanAcc(m.market)} target="_blank" rel="noreferrer">pm-AMM · Solscan ↗</a>
        <span>{t("Settled from game data")}</span>
      </div>
    </section>
  );
}

function PropCard({ m, now, onTrade }: { m: Market; now: number; onTrade: (m: Market, side: "yes" | "no") => void }) {
  const p = yesPrice(m);
  const done = m.status === "resolved" || m.status === "manual" || m.status === "void";
  const inner = (
    <>
      <div className="prop-top">
        <Hex kind={m.kind} />
        <span className="num" style={{ fontSize: 22, fontWeight: 800, color: ICON[m.kind].color }}>{done ? (m.resolution?.side === "yes" ? t("YES") : m.resolution ? t("NO") : "—") : cents(p)}</span>
      </div>
      <span className="prop-q">{question(m)}</span>
      <div className="bar" style={{ marginTop: "auto" }}><div className="y" style={{ width: `${p * 100}%` }} /><div className="n" /></div>
      <span style={{ fontSize: 10, color: "#7C8A9A" }}>{statusLabel(m, now)}</span>
    </>
  );
  return done
    ? <a href={`#/r/${m.market}`} className="cut prop">{inner}</a>
    : <button className="cut prop" onClick={() => onTrade(m, "yes")}>{inner}</button>;
}

function EventRow({ ms, waiting }: { ms: Market[]; waiting: boolean }) {
  const m0 = ms[0];
  return (
    <a href={`#/e/${eventKey(m0)}`} className="cut-s row" style={{ background: "#0E131A", opacity: waiting ? 0.75 : 1 }}>
      <div style={{ width: 54, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
        <span className="num" style={{ fontSize: 15, fontWeight: 800 }}>{m0.scheduled_start ? new Date(m0.scheduled_start * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</span>
        <span style={{ fontSize: 9, color: waiting ? "#F2B544" : "#7C8A9A" }}>{waiting ? t("started") : t("starts")}</span>
      </div>
      <div className="row-main"><span style={{ fontSize: 13, fontWeight: 600 }}>{m0.team_a} <span style={{ color: "#5E6B7B" }}>vs</span> {m0.team_b}</span></div>
      <div style={{ display: "flex", gap: 4 }}>{ms.slice(0, 4).map((m) => <Hex key={m.key} kind={m.kind} size={26} />)}</div>
    </a>
  );
}

function Home({ markets, live, now, onTrade }: { markets: Market[]; live: LiveGame[]; now: number; onTrade: (m: Market, s: "yes" | "no") => void }) {
  const liveMk = new Map(markets.filter((m) => m.kind === "nw20" && m.match_id).map((m) => [m.match_id!, m]));
  // only league games (OpenDota /live also lists ~100 anonymous high-MMR pubs)
  const games = live.filter((g) => g.leagueId > 0 || liveMk.has(g.matchId)).sort((a, b) => Number(liveMk.has(b.matchId)) - Number(liveMk.has(a.matchId)) || b.leagueId - a.leagueId);
  const feat = games[0];
  const rest = games.slice(1, 9);

  const pre = markets.filter((m) => m.kind !== "nw20" && m.status !== "resolved" && m.status !== "manual" && m.status !== "void");
  const events = new Map<string, Market[]>();
  for (const m of pre) events.set(eventKey(m), [...(events.get(eventKey(m)) ?? []), m]);
  const evs = [...events.values()].sort((a, b) => (a[0].scheduled_start ?? 0) - (b[0].scheduled_start ?? 0));
  const settled = markets.filter((m) => m.status === "resolved").slice(0, 6);
  const tradable = (ms: Market[]) => ms.some((m) => m.status === "open" && m.trading_closes_at > now);
  const upcoming = evs.filter(tradable);
  const waiting = evs.filter((ms) => !tradable(ms)).reverse();

  return (
    <>
      <Sec title={t("Featured match")} live />
      {feat ? <FeatCard g={feat} m={liveMk.get(feat.matchId)} /> : <div className="empty">{t("No live Dota games right now.")}</div>}

      {rest.length > 0 && <><Sec title={`${t("Live")} · ${rest.length}`} />
        <div className="list">{rest.map((g) => <LiveRow key={g.matchId} g={g} m={liveMk.get(g.matchId)} />)}</div></>}

      <Sec title={t("Upcoming — markets open")} />
      {upcoming.length ? <div className="list">{upcoming.map((ms) => <EventRow key={eventKey(ms[0])} ms={ms} waiting={false} />)}</div>
        : <div className="empty">{t("No upcoming markets yet — the bot opens them up to 6 h before a series.")}</div>}

      {waiting.length > 0 && <><Sec title={t("In play — awaiting result")} />
        <div className="list">{waiting.map((ms) => <EventRow key={eventKey(ms[0])} ms={ms} waiting />)}</div></>}

      <Sec title={t("Settled")} />
      {settled.length ? <div className="grid2">{settled.map((m) => <PropCard key={m.key} m={m} now={now} onTrade={onTrade} />)}</div>
        : <div className="empty">{t("Nothing settled yet.")}</div>}
    </>
  );
}

const LEAGUES: Record<number, string> = { 20635: "DreamLeague S30" };
const leagueName = (id: number) => LEAGUES[id] ?? (id ? `Dota 2 · league ${id}` : "Dota 2");

function FeatCard({ g, m }: { g: LiveGame; m?: Market }) {
  const lead = g.radiantLead;
  return (
    <a href={`#/m/${g.matchId}`} className="cut feat">
      <div className="meta"><span>{leagueName(g.leagueId)}</span><span className="num gold" style={{ fontWeight: 800 }}>{g.gameTimeSec > 0 ? clock(g.gameTimeSec) : t("Draft")}</span></div>
      <div className="teams" style={{ marginTop: 10 }}>
        <div className="team"><span className="side rad">RADIANT</span><span className="tname">{g.radiantName}</span></div>
        <div className="score"><span className="r">{g.radiantScore}</span><span className="s">:</span><span className="d">{g.direScore}</span></div>
        <div className="team r"><span className="side dire">DIRE</span><span className="tname">{g.direName}</span></div>
      </div>
      <div className="bar" style={{ height: 6, marginTop: 12 }}><div className="y" style={{ width: `${Math.min(90, Math.max(10, 50 + lead / 400))}%` }} /><div className="n" /></div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
        {m ? <span className="cut-s chip"><Ic d={ICON.nw20.d} c="#F2B544" s={12} w={2.4} />{t("YES")} <span className="num">{cents(yesPrice(m))}</span></span>
          : <span style={{ fontSize: 11, color: "#9FB0C0" }}>{t("Net-worth lead")}: <span className="num" style={{ color: lead >= 0 ? "#3FE0C5" : "#FF8A5C" }}>{lead >= 0 ? "+" : ""}{lead}</span></span>}
        <span style={{ flex: 1 }} />
        <span className="disp gold" style={{ fontSize: 12, fontWeight: 800, letterSpacing: ".1em" }}>{t("Open").toUpperCase()} ›</span>
      </div>
    </a>
  );
}

function LiveRow({ g, m }: { g: LiveGame; m?: Market }) {
  return (
    <a href={`#/m/${g.matchId}`} className="cut-s row">
      <div className="row-main">
        <div className="row-line"><span>{g.radiantName}</span><span className="num" style={{ color: "#9FB0C0" }}>{g.radiantScore}</span></div>
        <div className="row-line"><span>{g.direName}</span><span className="num" style={{ color: "#9FB0C0" }}>{g.direScore}</span></div>
        <div className="bar" style={{ height: 3 }}><div className="y" style={{ width: `${Math.min(90, Math.max(10, 50 + g.radiantLead / 400))}%` }} /><div className="n" /></div>
      </div>
      <div className="row-side">
        <span className="num gold" style={{ fontSize: 12, fontWeight: 800 }}>{g.gameTimeSec > 0 ? clock(g.gameTimeSec) : t("Draft")}</span>
        <span style={{ fontSize: 10, color: "#7C8A9A" }}>{LEAGUES[g.leagueId] ?? (g.leagueId ? `L${g.leagueId}` : "pub")}</span>
        {m && <span style={{ fontSize: 10, color: "#3FE0C5", fontWeight: 700 }}>{t("YES")} {cents(yesPrice(m))}</span>}
      </div>
    </a>
  );
}

function MatchScreen({ id, live, markets, hist, now, onTrade }: { id: string; live: LiveGame[]; markets: Market[]; hist: Hist; now: number; onTrade: (m: Market, s: "yes" | "no") => void }) {
  const g = live.find((x) => x.matchId === id);
  const mk = markets.filter((m) => m.match_id === id);
  const nw = mk.find((m) => m.kind === "nw20");
  const pre = mk.filter((m) => m.kind !== "nw20");
  const [server, setServer] = useState<{ gt: number; lead: number }[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => fetchHistory(id).then((h) => alive && setServer(h.points)).catch(() => {});
    load();
    const t2 = setInterval(load, 20_000);
    return () => { alive = false; clearInterval(t2); };
  }, [id]);
  const local = hist[id] ?? [];
  const pts = server.length >= local.length ? server : local;
  return (
    <>
      <div style={{ padding: "4px 16px 0" }}><a className="back" href="#/" aria-label={t("Back")}><Ic d="M15 6l-6 6 6 6" w={2.2} /></a></div>
      {g ? (
        <section style={{ padding: "0 12px" }}>
          <div className="teams">
            <div className="team"><span className="side rad">RADIANT</span><span className="tname">{g.radiantName}</span></div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
              <span className="score"><span className="r">{g.radiantScore}</span><span className="s">/</span><span className="d">{g.direScore}</span></span>
              <span className="num gold" style={{ fontSize: 13, fontWeight: 800 }}>{g.gameTimeSec > 0 ? clock(g.gameTimeSec) : t("Draft")}</span>
            </div>
            <div className="team r"><span className="side dire">DIRE</span><span className="tname">{g.direName}</span></div>
          </div>
          <div className="cut card" style={{ marginTop: 14, background: "linear-gradient(180deg,#111823,#0C1118)" }}>
            <div className="meta" style={{ alignItems: "baseline" }}>
              <span className="disp" style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".14em" }}>{t("Net-worth lead").toUpperCase()}</span>
              <span className="num" style={{ fontSize: 18, fontWeight: 800, color: g.radiantLead >= 0 ? "#3FE0C5" : "#FF8A5C" }}>{g.radiantLead >= 0 ? "+" : ""}{g.radiantLead}</span>
            </div>
            <div style={{ marginTop: 8 }}><LeadGraph points={pts.length ? pts : [{ gt: g.gameTimeSec, lead: g.radiantLead }]} checkpoint={nw ? nw.checkpoint_sec : null} now={g.gameTimeSec} /></div>
          </div>
        </section>
      ) : <div className="empty">{t("No live Dota games right now.")}</div>}

      {nw ? <MarketCard m={nw} now={now} onTrade={onTrade} />
        : <div className="empty" style={{ marginTop: 10 }}>{t("No live market on this game yet")}<br />{t("The bot opens one between 3:00 and 12:00 game time.")}</div>}

      {pre.length > 0 && <><Sec title={t("Map 1 · before start")} />
        <div className="grid2">{pre.map((m) => <PropCard key={m.key} m={m} now={now} onTrade={onTrade} />)}</div></>}
    </>
  );
}

function EventScreen({ ek, markets, now, onTrade }: { ek: string; markets: Market[]; now: number; onTrade: (m: Market, s: "yes" | "no") => void }) {
  const ms = markets.filter((m) => eventKey(m) === ek);
  const m0 = ms[0];
  return (
    <>
      <div style={{ padding: "4px 16px 0" }}><a className="back" href="#/" aria-label={t("Back")}><Ic d="M15 6l-6 6 6 6" w={2.2} /></a></div>
      {m0 && <section style={{ padding: "0 12px" }}>
        <div className="teams">
          <div className="team"><span className="tname">{m0.team_a}</span></div>
          <div className="score"><span className="s">vs</span></div>
          <div className="team r"><span className="tname">{m0.team_b}</span></div>
        </div>
        <div className="meta" style={{ marginTop: 8, justifyContent: "center", gap: 8 }}>
          <span>{t("starts")}</span><span className="num gold">{m0.scheduled_start ? new Date(m0.scheduled_start * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</span>
        </div>
      </section>}
      <Sec title={t("Map 1 · before start")} />
      <div className="grid2">{ms.map((m) => <PropCard key={m.key} m={m} now={now} onTrade={onTrade} />)}</div>
    </>
  );
}

function SettledScreen({ pda, markets }: { pda: string; markets: Market[] }) {
  const m = markets.find((x) => x.market === pda);
  if (!m) return <div className="empty" style={{ marginTop: 20 }}>{t("Loading…")}</div>;
  const r = m.resolution;
  return (
    <>
      <div style={{ padding: "4px 16px 0" }}><a className="back" href="#/" aria-label={t("Back")}><Ic d="M15 6l-6 6 6 6" w={2.2} /></a></div>
      <section style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", padding: "0 16px" }}>
        <div style={{ position: "relative", width: 120, height: 120, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div className="hex" style={{ position: "absolute", inset: 0, background: "linear-gradient(160deg,#3FE0C5,#1A6E62)" }} />
          <div className="hex" style={{ position: "absolute", inset: 5, background: "radial-gradient(circle at 50% 35%,#1C3B3A,#0A1013)" }} />
          <span style={{ position: "relative" }}><Ic d={ICON[m.kind].d} c="#9DF5E6" s={52} w={1.5} /></span>
          <span className="disp" style={{ position: "absolute", bottom: -8, right: -40, transform: "rotate(-8deg)", border: "2px solid #F2B544", color: "#F2B544", fontSize: 11, fontWeight: 800, letterSpacing: ".16em", padding: "3px 8px", background: "#080B10" }}>{t("Market settled").toUpperCase()}</span>
        </div>
        <div style={{ fontSize: 13, color: "#9FB0C0", marginTop: 22 }}>{question(m)}</div>
        <div className="disp" style={{ fontSize: 34, fontWeight: 800, letterSpacing: ".14em", color: r?.side === "yes" ? "#3FE0C5" : "#FF8A5C" }}>{r ? (r.side === "yes" ? t("YES") : t("NO")) : t("manual review")}</div>
      </section>
      <Sec title={t("How it was settled")} />
      <section className="cut card" style={{ margin: "0 12px" }}>
        {r && <div className="kv"><span>{t("Source")}</span><span className="num">{r.source}</span></div>}
        {r && <div className="kv"><span>{t("Resolve transaction")}</span><a href={solscanTx(r.resolve_tx)} target="_blank" rel="noreferrer">Solscan ↗</a></div>}
        {r?.memo_tx && <div className="kv"><span>{t("Receipt on Solana")}</span><a href={solscanTx(r.memo_tx)} target="_blank" rel="noreferrer">Solscan ↗</a></div>}
        <div className="kv"><span>{t("Market account")}</span><a href={solscanAcc(m.market)} target="_blank" rel="noreferrer">Solscan ↗</a></div>
        {r && <div className="kv"><span>sha256</span><span className="num" style={{ fontSize: 10 }}>{r.sha256.slice(0, 10)}…{r.sha256.slice(-6)}</span></div>}
      </section>
      {r && <><Sec title={t("Evidence")} /><div style={{ padding: "0 12px" }}><pre className="ev">{JSON.stringify(r.evidence, null, 2)}</pre></div></>}
      {m.note && <div className="empty" style={{ marginTop: 10 }}>{m.note}</div>}
    </>
  );
}

type Busy = null | "build" | "sign" | "faucet";
function errText(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  if (/reject|denied|cancel/i.test(m)) return t("Cancelled");
  if (/0x1771|slippage|SlippageExceeded/i.test(m)) return t("Price moved, try again");
  if (/insufficient/i.test(m)) return t("Not enough USDC");
  return m.slice(0, 140);
}

function TradeSheet({ m, side, gg, onClose }: { m: Market; side: "yes" | "no"; gg: GG; onClose: () => void }) {
  const [s, setS] = useState(side);
  const [amt, setAmt] = useState("10");
  const [busy, setBusy] = useState<Busy>(null);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const p = s === "yes" ? yesPrice(m) : 1 - yesPrice(m);
  const a = Math.max(0, Number(amt) || 0);
  const tokens = (a * 0.98) / Math.max(p, 0.01);
  const usdc = gg.pf?.usdc ?? 0;
  const closed = m.status !== "open" || m.trading_closes_at * 1000 < Date.now();

  async function buy() {
    if (!gg.address) return;
    setErr(null); setDone(null);
    try {
      setBusy("build");
      const { tx } = await txBuy(gg.address, m.market, s, a);
      setBusy("sign");
      setDone(await gg.signAndSend(tx));
    } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  }
  async function getUsdc() {
    if (!gg.address) return;
    setErr(null); setBusy("faucet");
    try { await faucet(gg.address); setTimeout(gg.refresh, 3000); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  }

  let cta: ReactNode;
  if (closed) cta = <button className="cut cta" disabled>{t("trading closed")}</button>;
  else if (!gg.ready) cta = <button className="cut cta" disabled>{t("Loading…")}</button>;
  else if (!gg.authenticated) cta = <button className="cut cta" onClick={() => gg.login()}>{t("Sign in with Telegram")}</button>;
  else if (!gg.address) cta = <button className="cut cta" disabled>{t("Creating your wallet…")}</button>;
  else if (gg.pf && usdc < a) cta = <button className="cut cta" disabled={busy !== null} onClick={getUsdc}>{busy === "faucet" ? t("Sending…") : t("Get test USDC")}</button>;
  else cta = <button className="cut cta" disabled={busy !== null || a < 0.5} onClick={buy}>
    {busy === "build" ? t("Preparing…") : busy === "sign" ? t("Signing…") : `${t("Buy")} ${s === "yes" ? t("YES") : t("NO")} · $${a}`}</button>;

  return (
    <div className="sheet-bg" onClick={onClose}>
      <section className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <Hex kind={m.kind} size={52} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="disp" style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.2 }}>{question(m)}</div>
            <div style={{ fontSize: 11, color: "#7C8A9A", marginTop: 3 }}>{m.team_a ?? m.radiant} vs {m.team_b ?? m.dire}</div>
          </div>
          <button className="back" aria-label="Close" onClick={onClose}><Ic d="M6 6l12 12M18 6L6 18" w={2.2} /></button>
        </div>
        <div className="yn" style={{ marginTop: 0 }}>
          <button className="cut-s yes" style={s === "yes" ? {} : { background: "#0F1F1C", color: "#8FF3E2" }} onClick={() => setS("yes")}><span className="lbl">{t("YES")}</span><span className="px">{cents(yesPrice(m))}</span></button>
          <button className="cut-s no" style={s === "no" ? {} : { background: "#1A1412", color: "#FFB59A" }} onClick={() => setS("no")}><span className="lbl">{t("NO")}</span><span className="px">{cents(1 - yesPrice(m))}</span></button>
        </div>
        <div>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <label htmlFor="amt" style={{ fontSize: 10, fontWeight: 700, letterSpacing: ".16em", color: "#7C8A9A" }}>{t("Stake").toUpperCase()}</label>
            {gg.pf && <span className="num" style={{ fontSize: 11, color: "#7C8A9A" }}>{t("Balance")}: ${usdc.toFixed(2)}</span>}
          </div>
          <div className="cut amt" style={{ marginTop: 8 }}><span className="num" style={{ fontSize: 22, color: "#7C8A9A" }}>$</span>
            <input id="amt" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} /><span style={{ fontSize: 11, color: "#7C8A9A" }}>USDC</span></div>
          <div className="chips4" style={{ marginTop: 8 }}>{["5", "10", "25", "50"].map((v) => <button key={v} className={`cut-s ${amt === v ? "on" : ""}`} onClick={() => setAmt(v)}>{v}</button>)}</div>
        </div>
        <div className="cut card" style={{ background: "#0A0E14", borderColor: "#1D2633" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
            <div><div style={{ fontSize: 10, fontWeight: 700, letterSpacing: ".16em", color: "#7C8A9A" }}>{(s === "yes" ? t("If YES wins") : t("If NO wins")).toUpperCase()}</div>
              <div className="num" style={{ fontSize: 30, fontWeight: 800, color: "#3FE0C5" }}>${tokens.toFixed(2)}</div></div>
            {a > 0 && <span className="num" style={{ fontSize: 13, fontWeight: 800, color: "#04201B", background: "#3FE0C5", padding: "4px 8px" }}>+{Math.round((tokens / a - 1) * 100)}%</span>}
          </div>
          <div className="chips4" style={{ gridTemplateColumns: "repeat(3,1fr)", marginTop: 10, fontSize: 10, color: "#7C8A9A" }}>
            <div>{t("Tokens")}<div className="num" style={{ fontSize: 13, fontWeight: 800, color: "#E9EEF3" }}>{tokens.toFixed(1)}</div></div>
            <div>{t("Avg price")}<div className="num" style={{ fontSize: 13, fontWeight: 800, color: "#E9EEF3" }}>{cents(p)}</div></div>
            <div>{t("Fee")}<div className="num" style={{ fontSize: 13, fontWeight: 800, color: "#E9EEF3" }}>2%</div></div>
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#C9D3DD" }}>
          <span>⚡ {t("Gas paid by us")}</span><span>🛡 {t("Your wallet, your funds")}</span>
        </div>
        {cta}
        {done && <a className="note" style={{ color: "#3FE0C5" }} href={solscanTx(done)} target="_blank" rel="noreferrer">✓ {t("Done — view on Solscan")} ↗</a>}
        {err && <span className="note" style={{ color: "#FF8A5C" }}>{err}</span>}
        {!done && !err && <span className="note">{t("Devnet · test USDC, no real money")}</span>}
      </section>
    </div>
  );
}

function PositionsScreen({ gg, markets }: { gg: GG; markets: Market[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string } | null>(null);
  if (!gg.authenticated) return <SignInCard gg={gg} />;
  if (!gg.pf) return <div className="empty" style={{ marginTop: 20 }}>{t("Loading…")}</div>;
  const byPda = new Map(markets.map((m) => [m.market, m]));
  async function act(key: string, build: () => Promise<{ tx: string }>) {
    setBusy(key); setMsg(null);
    try { const { tx } = await build(); const sig = await gg.signAndSend(tx); setMsg({ ok: true, text: t("Done — view on Solscan"), sig }); }
    catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(null); }
  }
  const ps = gg.pf.positions;
  return (
    <>
      <Sec title={t("Positions")} note={`$${gg.pf.usdc.toFixed(2)} USDC`} />
      {ps.length === 0 && <div className="empty">{t("No positions yet — pick a market on the Matches tab.")}</div>}
      <div style={{ display: "grid", gap: 10, padding: "0 12px" }}>
        {ps.map((p) => {
          const m = byPda.get(p.market);
          const side: "yes" | "no" = p.yes >= p.no ? "yes" : "no";
          const qty = side === "yes" ? p.yes : p.no;
          const px = m ? (side === "yes" ? yesPrice(m) : 1 - yesPrice(m)) : 0;
          const won = p.resolution && p.resolution === side;
          const open = m?.status === "open" && m.trading_closes_at * 1000 > Date.now();
          return (
            <div key={p.market} className="cut card">
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                {m && <Hex kind={m.kind} size={40} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="disp" style={{ fontSize: 14, fontWeight: 700 }}>{m ? question(m) : p.name}</div>
                  <div className="num" style={{ fontSize: 12, color: side === "yes" ? "#3FE0C5" : "#FF8A5C", marginTop: 3 }}>
                    {qty.toFixed(2)} × {side === "yes" ? t("YES") : t("NO")}{open && ` · ${t("now")} ${cents(px)} ≈ $${(qty * px).toFixed(2)}`}</div>
                </div>
              </div>
              <div style={{ marginTop: 10 }}>
                {open && <button className="cut-s on" style={{ width: "100%", minHeight: 40 }} disabled={busy !== null}
                  onClick={() => act(p.market, () => txSell(gg.address!, p.market, side, Math.floor(qty * 1e4) / 1e4))}>{busy === p.market ? t("Signing…") : t("Sell all")}</button>}
                {p.status === "resolved" && won && <button className="cut-s on" style={{ width: "100%", minHeight: 40 }} disabled={busy !== null}
                  onClick={() => act(p.market, () => txClaim(gg.address!, p.market))}>{busy === p.market ? t("Signing…") : `${t("Claim")} $${qty.toFixed(2)}`}</button>}
                {p.status === "resolved" && !won && <span className="note">{t("Settled")}: {p.resolution === "yes" ? t("YES") : t("NO")}</span>}
                {!open && p.status !== "resolved" && <span className="note">{t("Waiting for settlement")}</span>}
              </div>
            </div>
          );
        })}
      </div>
      {msg && (msg.sig ? <a className="note" style={{ color: "#3FE0C5", display: "block", padding: 12 }} href={solscanTx(msg.sig)} target="_blank" rel="noreferrer">✓ {msg.text} ↗</a>
        : <span className="note" style={{ color: "#FF8A5C", display: "block", padding: 12 }}>{msg.text}</span>)}
    </>
  );
}

function LeaderboardScreen({ me }: { me: string | null }) {
  const [b, setB] = useState<Board | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => fetchBoard().then((x) => alive && (setB(x), setErr(false))).catch(() => alive && setErr(true));
    load();
    const id = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
  const money = (v: number) => `${v < 0 ? "−" : v > 0 ? "+" : ""}$${Math.abs(v).toFixed(2)}`;
  if (!b) return <div className="empty" style={{ marginTop: 20 }}>{err ? t("Stats unavailable, retrying…") : t("Loading…")}</div>;
  const kpi = (label: string, v: string) => (
    <div className="cut-s" style={{ background: "#0E131A", padding: "10px 8px", textAlign: "center" }}>
      <div className="num" style={{ fontSize: 18, fontWeight: 800 }}>{v}</div>
      <div style={{ fontSize: 9, letterSpacing: ".14em", color: "#7C8A9A", marginTop: 2 }}>{label.toUpperCase()}</div>
    </div>
  );
  return (
    <>
      <Sec title={t("On-chain activity")} note="pm-AMM · devnet" />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2,1fr)", gap: 8, padding: "0 12px" }}>
        {kpi(t("Traders"), String(b.users))}
        {kpi(t("Trades"), String(b.trades))}
        {kpi(t("Volume"), `$${b.volumeUsdc.toFixed(0)}`)}
        {kpi(t("Fees to LPs"), `$${b.feesUsdc.toFixed(2)}`)}
      </div>
      <Sec title={t("Leaderboard")} note={t("P&L, test USDC")} />
      {b.leaders.length === 0 && <div className="empty">{t("No trades yet — be the first on a live DreamLeague game.")}</div>}
      <div style={{ display: "grid", gap: 6, padding: "0 12px" }}>
        {b.leaders.map((l, i) => (
          <div key={l.wallet} className="cut-s row" style={{ background: l.wallet === me ? "#1C170D" : "#0E131A", borderColor: l.wallet === me ? "#F2B544" : undefined }}>
            <span className="num" style={{ width: 26, fontWeight: 800, color: i < 3 ? "#F2B544" : "#7C8A9A" }}>{i + 1}</span>
            <div className="row-main" style={{ minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.name ?? short(l.wallet)}{l.wallet === me ? ` · ${t("you")}` : ""}</span>
              <span style={{ fontSize: 10, color: "#7C8A9A" }}>{l.trades} {t("trades")} · ${l.volume.toFixed(0)} {t("volume")}</span>
            </div>
            <span className="num" style={{ fontWeight: 800, color: l.pnl >= 0 ? "#3FE0C5" : "#FF8A5C" }}>{money(l.pnl)}</span>
          </div>
        ))}
      </div>
      <p className="note" style={{ padding: "10px 16px" }}>{t("Counted from on-chain pm-AMM transactions. Open positions at the current pool price.")}</p>
    </>
  );
}

function SignInCard({ gg }: { gg: GG }) {
  return (
    <div className="cut card" style={{ margin: "16px 12px", textAlign: "center" }}>
      <div className="disp" style={{ fontSize: 18, fontWeight: 700 }}>{t("Sign in with Telegram")}</div>
      <p style={{ fontSize: 12, color: "#7C8A9A", margin: "8px 0 14px" }}>{t("We create a Solana wallet for you. No seed phrase, no SOL needed — gas is on us.")}</p>
      <button className="cut cta" disabled={!gg.ready} onClick={() => gg.login()}>{t("Sign in")}</button>
    </div>
  );
}

function WalletScreen({ gg }: { gg: GG }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (!gg.authenticated) return <SignInCard gg={gg} />;
  return (
    <>
      <Sec title={t("Wallet")} note={gg.tgName ?? undefined} />
      <div className="cut card" style={{ margin: "0 12px" }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: ".16em", color: "#7C8A9A" }}>USDC (DEVNET)</div>
        <div className="num" style={{ fontSize: 34, fontWeight: 800 }}>${(gg.pf?.usdc ?? 0).toFixed(2)}</div>
        {gg.address && <a className="num" style={{ fontSize: 11, color: "#7C8A9A", wordBreak: "break-all" }} href={solscanAcc(gg.address)} target="_blank" rel="noreferrer">{gg.address} ↗</a>}
        <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
          <button className="cut cta" disabled={busy || !gg.address} onClick={async () => {
            setBusy(true); setMsg(null);
            try { const r = await faucet(gg.address!); setMsg(`${r.usdc ?? 1000} ${t("test USDC on the way")}`); setTimeout(gg.refresh, 3000); } catch (e) { setMsg(errText(e)); } finally { setBusy(false); }
          }}>{busy ? t("Sending…") : t("Get test USDC")}</button>
          <button className="cut-s" style={{ minHeight: 40 }} onClick={() => gg.exportWallet()}>{t("Export key to Phantom")}</button>
          <button className="cut-s" style={{ minHeight: 40 }} onClick={() => gg.logout()}>{t("Sign out")}</button>
        </div>
        {msg && <div className="note" style={{ marginTop: 8 }}>{msg}</div>}
      </div>
    </>
  );
}

// ---------------- app ----------------

export default function App() {
  const route = useRoute();
  const now = useNow();
  const { markets, live, err, hist } = useData();
  const gg = useGG();
  const [trade, setTrade] = useState<{ m: Market; side: "yes" | "no" } | null>(null);

  useEffect(() => {
    const tg = (window as any).Telegram?.WebApp;
    try { tg?.ready(); tg?.expand(); tg?.disableVerticalSwipes?.(); tg?.lockOrientation?.(); tg?.setHeaderColor?.("#080B10"); tg?.setBackgroundColor?.("#080B10"); } catch { /* not in Telegram */ }
  }, []);

  const onTrade = (m: Market, side: "yes" | "no") => setTrade({ m, side });
  const [, seg, arg] = route.split("/");

  const body = useMemo(() => {
    if (!markets || !live) return <div className="empty" style={{ marginTop: 20 }}>{err ? t("Data unavailable, retrying…") : t("Loading…")}</div>;
    if (seg === "m" && arg) return <MatchScreen id={arg} live={live} markets={markets} hist={hist} now={now} onTrade={onTrade} />;
    if (seg === "e" && arg) return <EventScreen ek={arg} markets={markets} now={now} onTrade={onTrade} />;
    if (seg === "r" && arg) return <SettledScreen pda={arg} markets={markets} />;
    if (seg === "p") return <PositionsScreen gg={gg} markets={markets} />;
    if (seg === "w") return <WalletScreen gg={gg} />;
    if (seg === "l") return <LeaderboardScreen me={gg.address} />;
    return <Home markets={markets} live={live} now={now} onTrade={onTrade} />;
  }, [markets, live, err, seg, arg, now, hist, gg]);

  return (
    <div className="app">
      <Header />
      {body}
      <div className="foot">{t("Devnet · test USDC")} · pm-AMM by PREDICT · github.com/foxlernft/gg-live</div>
      <nav className="nav">
        <a href="#/" className={!seg || "mer".includes(seg) ? "on" : ""}><Ic d="M4 7l4-3h8l4 3v10l-4 3H8l-4-3z" />{t("Matches")}</a>
        <a href="#/p" className={seg === "p" ? "on" : ""}><Ic d="M4 19V10M10 19V5M16 19v-6M2 19h20" />{t("Positions")}</a>
        <a href="#/l" className={seg === "l" ? "on" : ""}><Ic d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" />{t("Leaderboard")}</a>
        <a href="#/w" className={seg === "w" ? "on" : ""}><Ic d="M3 7h18v12H3zM16 13h2" />{t("Wallet")}</a>
      </nav>
      {trade && <TradeSheet m={trade.m} side={trade.side} gg={gg} onClose={() => setTrade(null)} />}
    </div>
  );
}
