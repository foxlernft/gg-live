// Tiny RU/EN dictionary. Default English; RU via the header switch (saved in localStorage).
const RU: Record<string, string> = {
  "Draft": "Драфт",
  "test USDC on the way": "тестовых USDC уже летят",
  "Get test USDC": "Получить тестовые USDC",
  "void — not settled": "аннулирован — без расчёта",
  "Stats unavailable, retrying…": "Статистика недоступна, пробуем ещё…",
  "On-chain activity": "Активность в блокчейне",
  "Traders": "Трейдеры",
  "Trades": "Сделки",
  "Volume": "Объём",
  "Fees to LPs": "Комиссии LP",
  "P&L, test USDC": "P&L, тестовые USDC",
  "No trades yet — be the first on a live DreamLeague game.": "Сделок пока нет — будь первым на live-игре DreamLeague.",
  "you": "ты",
  "trades": "сделок",
  "volume": "объём",
  "Counted from on-chain pm-AMM transactions. Open positions at the current pool price.": "Считается по транзакциям pm-AMM в блокчейне. Открытые позиции — по текущей цене пула.",
  "In play — awaiting result": "Идёт — ждём итог",
  "started": "начался",
  "Cancelled": "Отменено",
  "Price moved, try again": "Цена сдвинулась, попробуй ещё раз",
  "Not enough USDC": "Не хватает USDC",
  "Sign in with Telegram": "Войти через Telegram",
  "Sign in": "Войти",
  "Creating your wallet…": "Создаём кошелёк…",
  "Sending…": "Отправляем…",
  "Get 1000 test USDC": "Получить 1000 тестовых USDC",
  "Preparing…": "Готовим…",
  "Signing…": "Подписываем…",
  "Buy": "Купить",
  "Balance": "Баланс",
  "Done — view on Solscan": "Готово — смотреть в Solscan",
  "Devnet · test USDC, no real money": "Devnet · тестовые USDC, без реальных денег",
  "No positions yet — pick a market on the Matches tab.": "Позиций пока нет — выбери рынок во вкладке «Матчи».",
  "Sell all": "Продать всё",
  "Claim": "Забрать",
  "Waiting for settlement": "Ждём расчёта",
  "We create a Solana wallet for you. No seed phrase, no SOL needed — gas is on us.": "Мы создадим тебе Solana-кошелёк. Без сид-фразы и без SOL — газ платим мы.",
  "1000 test USDC on the way": "1000 тестовых USDC уже летят",
  "Export key to Phantom": "Экспорт ключа в Phantom",
  "Sign out": "Выйти",
  "Live now": "Сейчас в игре",
  "Featured match": "Главный матч",
  "Live": "Live",
  "Upcoming — markets open": "Скоро — рынки открыты",
  "Settled": "Рассчитанные",
  "No live Dota games right now.": "Сейчас нет live-матчей Доты.",
  "No upcoming markets yet — the bot opens them up to 6 h before a series.": "Пока нет рынков — бот открывает их за 6 ч до матча.",
  "Nothing settled yet.": "Пока ничего не рассчитано.",
  "Open": "Открыть",
  "markets": "рынков",
  "market": "рынок",
  "Net-worth lead": "Перевес по золоту",
  "now": "сейчас",
  "LIVE MARKET": "LIVE-РЫНОК",
  "trading closes in": "торги закроются через",
  "trading closed": "торги закрыты",
  "Settled from game data": "Расчёт по данным игры",
  "YES": "ДА",
  "NO": "НЕТ",
  "No live market on this game yet": "На эту игру live-рынка пока нет",
  "The bot opens one between 3:00 and 12:00 game time.": "Бот открывает его между 3:00 и 12:00 игрового времени.",
  "Map 1 · before start": "Карта 1 · до старта",
  "starts": "старт",
  "Stake": "Ставка",
  "If YES wins": "Если ДА",
  "If NO wins": "Если НЕТ",
  "Tokens": "Токенов",
  "Avg price": "Ср. цена",
  "Fee": "Комиссия",
  "Gas paid by us": "Газ платим мы",
  "Your wallet, your funds": "Деньги в твоём кошельке",
  "Sign in to trade": "Войти и торговать",
  "Trading in the app opens next update — markets are live on devnet already.": "Торговля в приложении — в следующем обновлении; рынки уже работают в devnet.",
  "Market settled": "Рынок рассчитан",
  "Result": "Итог",
  "How it was settled": "Как рассчитано",
  "Source": "Источник",
  "Receipt on Solana": "Квитанция в Solana",
  "Resolve transaction": "Транзакция расчёта",
  "Market account": "Аккаунт рынка",
  "Evidence": "Доказательство",
  "Back": "Назад",
  "Matches": "Матчи",
  "Positions": "Позиции",
  "Leaderboard": "Рейтинг",
  "Wallet": "Кошелёк",
  "Devnet · test USDC": "Devnet · тестовые USDC",
  "manual review": "ручная проверка",
  "awaiting result": "ждём итог",
  "closed": "закрыт",
  "open": "открыт",
  "Loading…": "Загрузка…",
  "Data unavailable, retrying…": "Данные недоступны, повторяем…",
  "First blood": "Первая кровь",
  "Roshan before 20:00": "Рошан до 20:00",
  "Kills over": "Убийств больше",
  "First tower": "Первая башня",
  "leads in net worth at": "впереди по золоту на",
  "Coming next": "Скоро",
};

// English by default (judges, global users). Russian only when the user switches in the header.
function detect(): "ru" | "en" {
  try {
    const saved = localStorage.getItem("gg-lang");
    if (saved === "ru" || saved === "en") return saved;
  } catch { /* storage blocked */ }
  return "en";
}
export function setLang(l: "ru" | "en") {
  try { localStorage.setItem("gg-lang", l); } catch { /* ignore */ }
  location.reload();
}
// kept for reference: Telegram language detection
export function tgLangHint(): "ru" | "en" {
  const tg = (window as any).Telegram?.WebApp?.initDataUnsafe?.user?.language_code as string | undefined;
  const l = (tg || navigator.language || "en").toLowerCase();
  return l.startsWith("ru") || l.startsWith("uk") || l.startsWith("be") ? "ru" : "en";
}

export const lang = detect();
export const t = (s: string) => (lang === "ru" ? RU[s] ?? s : s);
