import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const STORE_NAME = "aptechnaya-leaderboard";
const PLAYERS_PREFIX = "players/";
const DAILY_PREFIX = "daily/";
const ALLOWED_AVATARS = new Set(["🧑‍⚕️", "👩‍⚕️", "👨‍⚕️", "💊", "🩺", "🧬", "🦊", "🦉", "🎅", "⛄", "🦌"]);
const SAFE_DATA_IMG_RE = /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/;

function sanitizeAvatarImg(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 24000) return "";
  return SAFE_DATA_IMG_RE.test(trimmed) ? trimmed : "";
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function getTodayKey() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function getWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function parseInitData(initDataRaw) {
  if (!initDataRaw || typeof initDataRaw !== "string") return null;
  try {
    const params = new URLSearchParams(initDataRaw);
    const hash = params.get("hash");
    const userJson = params.get("user");
    const user = userJson ? JSON.parse(userJson) : null;

    const botToken = typeof Netlify !== "undefined" && Netlify.env
      ? Netlify.env.get("TELEGRAM_BOT_TOKEN")
      : process.env.TELEGRAM_BOT_TOKEN;

    let verified = false;
    if (botToken && hash) {
      const pairs = [];
      for (const [k, v] of params.entries()) {
        if (k !== "hash") pairs.push(`${k}=${v}`);
      }
      pairs.sort();
      const dataCheckString = pairs.join("\n");
      const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
      const expectedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
      verified = hash.length === expectedHash.length &&
        crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expectedHash, "hex"));
      if (!verified) {
        return { invalidSignature: true };
      }
    }

    return { user, verified };
  } catch {
    return null;
  }
}

function sanitizeTelegramId(payload, tgParsed) {
  const tgUser = tgParsed && tgParsed.user ? tgParsed.user : null;
  if (tgUser && tgUser.id) {
    return `tg_${String(tgUser.id).replace(/[^0-9]/g, "")}`;
  }
  const raw = String((payload && payload.id) || "");
  if (/^tg_[0-9]{4,20}$/.test(raw)) {
    return raw;
  }
  // Отклоняем не-Telegram ID (например, web_...), чтобы в рейтинге были ТОЛЬКО участники Telegram
  return null;
}

function sanitizePlayer(payload, tgParsed) {
  const id = sanitizeTelegramId(payload, tgParsed);
  if (!id) return null;

  const tgUser = tgParsed && tgParsed.user ? tgParsed.user : null;
  const fallbackName = tgUser
    ? [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ").trim() || tgUser.username || "Фармацевт"
    : "Фармацевт";

  const rawName = payload && typeof payload.name === "string" && payload.name.trim()
    ? payload.name.trim()
    : fallbackName;

  const username = tgUser && tgUser.username
    ? String(tgUser.username).replace(/[^a-zA-Z0-9_]/g, "").slice(0, 32)
    : (payload && typeof payload.username === "string"
        ? payload.username.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 32)
        : "");

  const avatar = payload && ALLOWED_AVATARS.has(payload.avatar) ? payload.avatar : "🧑‍⚕️";
  const avatarImg = sanitizeAvatarImg(payload && payload.avatarImg);
  const currentWeek = getWeekKey();
  const payloadWeek = payload && typeof payload.weekKey === "string" ? payload.weekKey : currentWeek;
  const weeklyXp = payloadWeek === currentWeek
    ? Math.min(200000, Math.max(0, Math.round(Number(payload && payload.weeklyXp) || 0)))
    : 0;

  return {
    id,
    name: rawName.slice(0, 24),
    username,
    avatar,
    avatarImg,
    isTelegram: true,
    xp: Math.min(1000000, Math.max(0, Math.round(Number(payload && payload.xp) || 0))),
    weeklyXp,
    weekKey: currentWeek,
    blitz: Math.min(50000, Math.max(0, Math.round(Number(payload && payload.blitz) || 0))),
    acc: Math.min(100, Math.max(0, Math.round(Number(payload && payload.acc) || 0))),
    mastered: Math.min(100, Math.max(0, Math.round(Number(payload && payload.mastered) || 0))),
    streak: Math.min(3650, Math.max(0, Math.round(Number(payload && payload.streak) || 0))),
    updatedAt: Date.now()
  };
}

async function fetchTelegramPlayers(store) {
  const { blobs } = await store.list({ prefix: PLAYERS_PREFIX });
  if (!blobs || blobs.length === 0) return [];

  const currentWeek = getWeekKey();
  const tgBlobs = blobs.filter((b) => b.key.startsWith(`${PLAYERS_PREFIX}tg_`));

  // Чистим старые тестовые записи web_... в фоне (не блокируя ответ)
  const webBlobs = blobs.filter((b) => b.key.startsWith(`${PLAYERS_PREFIX}web_`));
  if (webBlobs.length > 0) {
    await Promise.all(webBlobs.map((b) => store.delete(b.key).catch(() => {})));
  }

  const entries = await Promise.all(
    tgBlobs.slice(0, 200).map(async (b) => {
      try {
        const p = await store.get(b.key, { type: "json" });
        if (!p || !p.id || !String(p.id).startsWith("tg_")) return null;
        return {
          ...p,
          isTelegram: true,
          weeklyXp: p.weekKey === currentWeek ? (Number(p.weeklyXp) || 0) : 0,
          streak: Number(p.streak) || 0
        };
      } catch {
        return null;
      }
    })
  );

  return entries
    .filter((p) => p && p.name)
    .sort((a, b) => (b.xp - a.xp) || (b.blitz - a.blitz) || (b.mastered - a.mastered))
    .slice(0, 100);
}

async function fetchDailyLeaderboard(store, dateKey) {
  const prefix = `${DAILY_PREFIX}${dateKey}/`;
  const { blobs } = await store.list({ prefix });
  if (!blobs || blobs.length === 0) return [];

  const tgBlobs = blobs.filter((b) => b.key.startsWith(`${prefix}tg_`));
  const entries = await Promise.all(
    tgBlobs.slice(0, 100).map(async (b) => {
      try {
        return await store.get(b.key, { type: "json" });
      } catch {
        return null;
      }
    })
  );

  return entries
    .filter((e) => e && e.id && e.name)
    .sort((a, b) => (b.correct - a.correct) || (a.timeSec - b.timeSec) || (b.xp - a.xp))
    .slice(0, 50);
}

export default async (req) => {
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const url = new URL(req.url);
    const dateKey = url.searchParams.get("date") || getTodayKey();
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : getTodayKey();

    if (req.method === "GET") {
      const [players, daily] = await Promise.all([
        fetchTelegramPlayers(store),
        fetchDailyLeaderboard(store, safeDate)
      ]);
      return jsonResponse({
        ok: true,
        players,
        daily,
        date: safeDate,
        weekKey: getWeekKey(),
        count: players.length,
        updatedAt: Date.now()
      });
    }

    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || !body.player) {
        return jsonResponse({ ok: false, error: "Missing player payload" }, 400);
      }

      const tgParsed = parseInitData(body.initData);
      if (tgParsed && tgParsed.invalidSignature) {
        return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
      }

      const player = sanitizePlayer(body.player, tgParsed);
      if (!player) {
        // Не сохраняем браузерных гостей в общий рейтинг Telegram, но отдаём актуальный топ участников Telegram
        const [players, daily] = await Promise.all([
          fetchTelegramPlayers(store),
          fetchDailyLeaderboard(store, safeDate)
        ]);
        return jsonResponse({
          ok: true,
          telegramOnlyNotice: true,
          players,
          daily,
          date: safeDate,
          weekKey: getWeekKey(),
          count: players.length,
          updatedAt: Date.now()
        });
      }

      const key = `${PLAYERS_PREFIX}${player.id}`;
      const existing = await store.get(key, { type: "json" }).catch(() => null);
      const currentWeek = getWeekKey();
      const prevWeekly = existing && existing.weekKey === currentWeek ? (Number(existing.weeklyXp) || 0) : 0;

      const merged = existing
        ? {
            ...player,
            avatarImg: (body.forceOverwrite || player.avatarImg) ? player.avatarImg : (existing.avatarImg || ""),
            xp: Math.max(existing.xp || 0, player.xp),
            weeklyXp: Math.max(prevWeekly, player.weeklyXp),
            weekKey: currentWeek,
            blitz: Math.max(existing.blitz || 0, player.blitz),
            mastered: Math.max(existing.mastered || 0, player.mastered),
            streak: Math.max(existing.streak || 0, player.streak)
          }
        : player;

      await store.setJSON(key, merged);

      // Если передан результат «Смены дня», сохраняем в дневной топ
      if (body.dailyResult && typeof body.dailyResult === "object") {
        const drDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dailyResult.date || ""))
          ? body.dailyResult.date
          : safeDate;
        const dKey = `${DAILY_PREFIX}${drDate}/${player.id}`;
        const prevDaily = await store.get(dKey, { type: "json" }).catch(() => null);
        const newEntry = {
          id: player.id,
          name: player.name,
          username: player.username,
          avatar: player.avatar,
          avatarImg: player.avatarImg,
          isTelegram: true,
          correct: Math.min(20, Math.max(0, Math.round(Number(body.dailyResult.correct) || 0))),
          total: Math.min(20, Math.max(1, Math.round(Number(body.dailyResult.total) || 7))),
          timeSec: Math.min(3600, Math.max(1, Math.round(Number(body.dailyResult.timeSec) || 60))),
          xp: Math.min(5000, Math.max(0, Math.round(Number(body.dailyResult.xp) || 0))),
          streak: merged.streak,
          date: drDate,
          updatedAt: Date.now()
        };
        // Записываем первую/лучшую попытку дня
        const shouldSave = !prevDaily ||
          newEntry.correct > prevDaily.correct ||
          (newEntry.correct === prevDaily.correct && newEntry.timeSec < prevDaily.timeSec);
        if (shouldSave) {
          await store.setJSON(dKey, newEntry);
        }
      }

      const [players, daily] = await Promise.all([
        fetchTelegramPlayers(store),
        fetchDailyLeaderboard(store, safeDate)
      ]);
      return jsonResponse({
        ok: true,
        me: merged,
        players,
        daily,
        date: safeDate,
        weekKey: currentWeek,
        count: players.length,
        updatedAt: Date.now()
      });
    }

    if (req.method === "DELETE") {
      const body = await req.json().catch(() => ({}));
      const tgParsed = parseInitData(body.initData);
      if (tgParsed && tgParsed.invalidSignature) {
        return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
      }
      const id = sanitizeTelegramId({ id: body.id }, tgParsed);
      if (id) {
        await store.delete(`${PLAYERS_PREFIX}${id}`);
      }
      const [players, daily] = await Promise.all([
        fetchTelegramPlayers(store),
        fetchDailyLeaderboard(store, safeDate)
      ]);
      return jsonResponse({ ok: true, players, daily, count: players.length });
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch {
    return jsonResponse({ ok: false, error: "Leaderboard storage error" }, 500);
  }
};

export const config = {
  path: "/api/leaderboard",
  method: ["GET", "POST", "DELETE"]
};
