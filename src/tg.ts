/**
 * Telegram front door for @GGLiveSol_bot: profile texts, menu button, /start welcome.
 * Long polling, no webhook, no state. Token comes from the environment only.
 *   TELEGRAM_BOT_TOKEN=... GG_APP_URL=https://live.5-222-26-43.sslip.io npm run tg
 */
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const APP_URL = process.env.GG_APP_URL || "https://live.5-222-26-43.sslip.io";
const REPO = "https://github.com/foxlernft/gg-live";
if (!TOKEN) {
  console.error("TELEGRAM_BOT_TOKEN is not set");
  process.exit(1);
}
const API = `https://api.telegram.org/bot${TOKEN}`;

async function call(method: string, body: Record<string, unknown> = {}): Promise<any> {
  const r = await fetch(`${API}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j: any = await r.json();
  if (!j.ok) throw new Error(`${method}: ${j.description}`);
  return j.result;
}

type L = "en" | "ru";
const TXT: Record<L, { desc: string; short: string; start: (name: string) => string; open: string; how: string; help: string }> = {
  en: {
    desc:
      "GG Live — trade what happens inside a Dota 2 match.\n\n" +
      "🐉 Roshan before 20:00?  🩸 First blood?  💰 Who leads on net worth at 20:00?\n\n" +
      "• Markets open before and during pro games, prices move live\n" +
      "• Settled automatically from game data, with a receipt on Solana\n" +
      "• Sign in with Telegram — your wallet is created for you, no SOL needed\n\n" +
      "Devnet beta: free test USDC, no real money.",
    short: "In-game Dota 2 markets on Solana: Roshan, first blood, net worth. Auto-settled from game data. Devnet beta.",
    start: (n) =>
      `Hey ${n}! 👋\n\n` +
      `<b>GG Live</b> is a prediction market for what happens <i>inside</i> a Dota 2 match — not just who wins.\n\n` +
      `<b>How it works</b>\n` +
      `1. Open the app and sign in with Telegram — a Solana wallet is created for you.\n` +
      `2. Tap <b>Get test USDC</b> in the Wallet tab.\n` +
      `3. Pick a market — Roshan before 20:00, first blood, first tower, net-worth lead — and buy YES or NO.\n` +
      `4. Sell any time before the market closes, or hold: when the game data is in, the market settles itself and you claim the payout.\n\n` +
      `⚡ Gas is on us — you never need SOL.\n` +
      `🧾 Every result is backed by game data and an on-chain receipt.\n\n` +
      `<i>Devnet beta — test money only.</i>`,
    open: "▶ Open GG Live",
    how: "🧾 Open source",
    help: "Open the app with the button below. Questions: @elemenft",
  },
  ru: {
    desc:
      "GG Live — торгуй тем, что происходит внутри матча Dota 2.\n\n" +
      "🐉 Рошан до 20:00?  🩸 Первая кровь?  💰 Кто впереди по золоту на 20:00?\n\n" +
      "• Рынки открываются до и во время про-матчей, цены двигаются вживую\n" +
      "• Расчёт автоматически по данным игры, с квитанцией в Solana\n" +
      "• Вход через Telegram — кошелёк создаётся сам, SOL не нужен\n\n" +
      "Бета на devnet: бесплатные тестовые USDC, без реальных денег.",
    short: "Рынки внутри матчей Dota 2 на Solana: Рошан, первая кровь, золото. Расчёт по данным игры. Бета на devnet.",
    start: (n) =>
      `Привет, ${n}! 👋\n\n` +
      `<b>GG Live</b> — рынок предсказаний на то, что происходит <i>внутри</i> матча Dota 2, а не только на победителя.\n\n` +
      `<b>Как это работает</b>\n` +
      `1. Открой приложение и войди через Telegram — Solana-кошелёк создастся сам.\n` +
      `2. Во вкладке «Кошелёк» нажми <b>Получить 1000 тестовых USDC</b>.\n` +
      `3. Выбери рынок — Рошан до 20:00, первая кровь, первая башня, перевес по золоту — и купи ДА или НЕТ.\n` +
      `4. Продай в любой момент до закрытия или держи до конца: когда придут данные игры, рынок рассчитается сам, и ты заберёшь выплату.\n\n` +
      `⚡ Газ платим мы — SOL не нужен.\n` +
      `🧾 Каждый результат подтверждён данными игры и квитанцией в блокчейне.\n\n` +
      `<i>Бета на devnet — только тестовые деньги.</i>`,
    open: "▶ Открыть GG Live",
    how: "🧾 Открытый код",
    help: "Открой приложение кнопкой ниже. Вопросы: @elemenft",
  },
};

// English for everyone (the app is English by default too); the RU texts stay for a future switch.
const langOf = (_code?: string): L => "en";
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const keyboard = (l: L) => ({
  inline_keyboard: [[{ text: TXT[l].open, web_app: { url: APP_URL } }], [{ text: TXT[l].how, url: REPO }]],
});

async function setupProfile() {
  // drop the per-language Russian texts set by earlier versions, so every client shows English
  for (const code of ["ru", "uk", "be"]) {
    await call("setMyDescription", { description: "", language_code: code });
    await call("setMyShortDescription", { short_description: "", language_code: code });
    await call("deleteMyCommands", { language_code: code });
  }
  for (const l of ["en"] as L[]) {
    const language_code = undefined;
    await call("setMyDescription", { description: TXT[l].desc, language_code });
    await call("setMyShortDescription", { short_description: TXT[l].short, language_code });
    await call("setMyCommands", {
      commands: [
        { command: "start", description: l === "ru" ? "Открыть GG Live" : "Open GG Live" },
        { command: "help", description: l === "ru" ? "Помощь" : "Help" },
      ],
      language_code,
    });
  }
  await call("setChatMenuButton", { menu_button: { type: "web_app", text: "GG Live", web_app: { url: APP_URL } } });
  console.log(`profile set; app = ${APP_URL}`);
}

async function handle(u: any) {
  const msg = u.message;
  if (!msg?.text || msg.chat?.type !== "private") return;
  const l = langOf(msg.from?.language_code);
  const name = esc(msg.from?.first_name || "there");
  if (msg.text.startsWith("/start")) {
    await call("sendMessage", { chat_id: msg.chat.id, text: TXT[l].start(name), parse_mode: "HTML", reply_markup: keyboard(l), link_preview_options: { is_disabled: true } });
  } else {
    await call("sendMessage", { chat_id: msg.chat.id, text: TXT[l].help, reply_markup: keyboard(l) });
  }
}

async function main() {
  await call("deleteWebhook", { drop_pending_updates: false });
  await setupProfile();
  let offset = 0;
  for (;;) {
    try {
      const ups: any[] = await call("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] });
      for (const u of ups) {
        offset = u.update_id + 1;
        handle(u).catch((e) => console.error("reply failed:", e.message));
      }
    } catch (e) {
      console.error("poll:", e instanceof Error ? e.message : e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
main();
