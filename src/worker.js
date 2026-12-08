import { DurableObject } from "cloudflare:workers";
import crypto from "node:crypto";

const ALLOWED_AVATARS = new Set(["🧑‍⚕️", "👩‍⚕️", "👨‍⚕️", "💊", "🩺", "🧬", "🦊", "🦉", "🎅", "⛄", "🦌"]);
const SAFE_DATA_IMG_RE = /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+\/=]+$/;
const DUEL_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (power of 2)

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
  return new Date().toISOString().slice(0, 10);
}

function getWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function makeDuelCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += DUEL_CODE_CHARS[bytes[i] & 31];
  }
  return out;
}

function makeRandomSeed() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return (arr[0] % 99999999) + 1;
}

function cleanDuelCode(raw) {
  const c = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length >= 4 && c.length <= 12 ? c : null;
}

function parseInitData(initDataRaw, botToken) {
  if (!initDataRaw || typeof initDataRaw !== "string") return null;
  try {
    const params = new URLSearchParams(initDataRaw);
    const hash = params.get("hash");
    const userJson = params.get("user");
    const user = userJson ? JSON.parse(userJson) : null;

    let verified = false;
    if (botToken && hash) {
      if (!/^[0-9a-f]{64}$/i.test(hash)) {
        return { invalidSignature: true };
      }
      const pairs = [];
      for (const [k, v] of params.entries()) {
        if (k !== "hash") pairs.push(`${k}=${v}`);
      }
      pairs.sort();
      const dataCheckString = pairs.join("\n");
      const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
      const expectedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
      verified = crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expectedHash, "hex"));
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
    mastered: Math.min(500, Math.max(0, Math.round(Number(payload && payload.mastered) || 0))),
    streak: Math.min(3650, Math.max(0, Math.round(Number(payload && payload.streak) || 0))),
    updatedAt: Date.now()
  };
}

function sanitizeDuelEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "player";
  const name = String(raw.name || "Фармацевт").trim().slice(0, 24) || "Фармацевт";
  const username = String(raw.username || "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 32);
  const avatar = ALLOWED_AVATARS.has(raw.avatar) ? raw.avatar : "🧑‍⚕️";
  const avatarImg = sanitizeAvatarImg(raw.avatarImg);
  return {
    id,
    name,
    username,
    avatar,
    avatarImg,
    correct: Math.min(20, Math.max(0, Math.round(Number(raw.correct) || 0))),
    total: Math.min(20, Math.max(1, Math.round(Number(raw.total) || 7))),
    timeSec: Math.min(3600, Math.max(1, Math.round(Number(raw.timeSec) || 1))),
    xp: Math.min(5000, Math.max(0, Math.round(Number(raw.xp) || 0))),
    finishedAt: Date.now()
  };
}

export class GameStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS players (
          id TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          xp INTEGER NOT NULL DEFAULT 0,
          blitz INTEGER NOT NULL DEFAULT 0,
          mastered INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS daily_scores (
          date_key TEXT NOT NULL,
          player_id TEXT NOT NULL,
          data TEXT NOT NULL,
          correct INTEGER NOT NULL DEFAULT 0,
          time_sec INTEGER NOT NULL DEFAULT 60,
          xp INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (date_key, player_id)
        );
        CREATE TABLE IF NOT EXISTS duels (
          code TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    });
  }

  _fetchPlayers() {
    const currentWeek = getWeekKey();
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT data FROM players WHERE id LIKE 'tg_%' ORDER BY xp DESC, blitz DESC, mastered DESC LIMIT 100"
      )
      .toArray();

    const players = [];
    for (const row of rows) {
      try {
        const p = JSON.parse(row.data);
        if (!p || !p.id || !String(p.id).startsWith("tg_") || !p.name) continue;
        players.push({
          ...p,
          isTelegram: true,
          weeklyXp: p.weekKey === currentWeek ? (Number(p.weeklyXp) || 0) : 0,
          streak: Number(p.streak) || 0
        });
      } catch {
        // Ignore malformed JSON row
      }
    }
    return players;
  }

  _fetchDaily(dateKey) {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT data FROM daily_scores WHERE date_key = ? AND player_id LIKE 'tg_%' ORDER BY correct DESC, time_sec ASC, xp DESC LIMIT 50",
        dateKey
      )
      .toArray();

    const daily = [];
    for (const row of rows) {
      try {
        const e = JSON.parse(row.data);
        if (e && e.id && e.name) daily.push(e);
      } catch {
        // Ignore malformed JSON row
      }
    }
    return daily;
  }

  async getLeaderboard(dateKey) {
    return {
      players: this._fetchPlayers(),
      daily: this._fetchDaily(dateKey)
    };
  }

  async upsertPlayer(player, dailyResult, safeDate, forceOverwrite) {
    const existingRows = this.ctx.storage.sql
      .exec("SELECT data FROM players WHERE id = ?", player.id)
      .toArray();

    let existing = null;
    if (existingRows.length > 0) {
      try {
        existing = JSON.parse(existingRows[0].data);
      } catch {
        existing = null;
      }
    }

    const currentWeek = getWeekKey();
    const prevWeekly = existing && existing.weekKey === currentWeek ? (Number(existing.weeklyXp) || 0) : 0;

    const merged = existing
      ? {
          ...player,
          avatarImg: (forceOverwrite || player.avatarImg) ? player.avatarImg : (existing.avatarImg || ""),
          xp: Math.max(existing.xp || 0, player.xp),
          weeklyXp: Math.max(prevWeekly, player.weeklyXp),
          weekKey: currentWeek,
          blitz: Math.max(existing.blitz || 0, player.blitz),
          mastered: Math.max(existing.mastered || 0, player.mastered),
          streak: Math.max(existing.streak || 0, player.streak)
        }
      : player;

    this.ctx.storage.sql.exec(
      `INSERT INTO players (id, data, xp, blitz, mastered, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         data = excluded.data,
         xp = excluded.xp,
         blitz = excluded.blitz,
         mastered = excluded.mastered,
         updated_at = excluded.updated_at`,
      merged.id,
      JSON.stringify(merged),
      merged.xp,
      merged.blitz,
      merged.mastered,
      merged.updatedAt
    );

    if (dailyResult && typeof dailyResult === "object") {
      const drDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dailyResult.date || ""))
        ? dailyResult.date
        : safeDate;
      const prevRows = this.ctx.storage.sql
        .exec("SELECT data FROM daily_scores WHERE date_key = ? AND player_id = ?", drDate, merged.id)
        .toArray();

      let prevDaily = null;
      if (prevRows.length > 0) {
        try {
          prevDaily = JSON.parse(prevRows[0].data);
        } catch {
          prevDaily = null;
        }
      }

      const newEntry = {
        id: merged.id,
        name: merged.name,
        username: merged.username,
        avatar: merged.avatar,
        avatarImg: merged.avatarImg,
        isTelegram: true,
        correct: Math.min(20, Math.max(0, Math.round(Number(dailyResult.correct) || 0))),
        total: Math.min(20, Math.max(1, Math.round(Number(dailyResult.total) || 7))),
        timeSec: Math.min(3600, Math.max(1, Math.round(Number(dailyResult.timeSec) || 60))),
        xp: Math.min(5000, Math.max(0, Math.round(Number(dailyResult.xp) || 0))),
        streak: merged.streak,
        date: drDate,
        updatedAt: Date.now()
      };

      const shouldSave = !prevDaily ||
        newEntry.correct > prevDaily.correct ||
        (newEntry.correct === prevDaily.correct && newEntry.timeSec < prevDaily.timeSec);

      if (shouldSave) {
        this.ctx.storage.sql.exec(
          `INSERT INTO daily_scores (date_key, player_id, data, correct, time_sec, xp)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(date_key, player_id) DO UPDATE SET
             data = excluded.data,
             correct = excluded.correct,
             time_sec = excluded.time_sec,
             xp = excluded.xp`,
          drDate,
          merged.id,
          JSON.stringify(newEntry),
          newEntry.correct,
          newEntry.timeSec,
          newEntry.xp
        );
      }
    }

    return {
      me: merged,
      players: this._fetchPlayers(),
      daily: this._fetchDaily(safeDate)
    };
  }

  async deletePlayer(playerId, safeDate) {
    if (playerId) {
      this.ctx.storage.sql.exec("DELETE FROM players WHERE id = ?", playerId);
    }
    return {
      players: this._fetchPlayers(),
      daily: this._fetchDaily(safeDate)
    };
  }

  async getDuel(code) {
    const rows = this.ctx.storage.sql
      .exec("SELECT data FROM duels WHERE code = ?", code)
      .toArray();
    if (rows.length === 0) return null;
    try {
      return JSON.parse(rows[0].data);
    } catch {
      return null;
    }
  }

  async createDuel(code, entry, seed) {
    const existing = this.ctx.storage.sql
      .exec("SELECT code FROM duels WHERE code = ?", code)
      .toArray();
    if (existing.length > 0) {
      return { exists: true };
    }

    const duel = {
      code,
      seed,
      questionCount: entry.total,
      createdAt: Date.now(),
      creator: entry,
      participants: [entry]
    };

    this.ctx.storage.sql.exec(
      "INSERT INTO duels (code, data, created_at) VALUES (?, ?, ?)",
      code,
      JSON.stringify(duel),
      duel.createdAt
    );

    return { exists: false, duel };
  }

  async submitDuel(code, entry) {
    const duel = await this.getDuel(code);
    if (!duel) return null;

    const list = Array.isArray(duel.participants) ? duel.participants.slice() : [];
    const idx = list.findIndex((p) => p.id === entry.id);
    if (idx >= 0) {
      const prev = list[idx];
      if (entry.correct > prev.correct || (entry.correct === prev.correct && entry.timeSec < prev.timeSec)) {
        list[idx] = entry;
      }
    } else {
      list.push(entry);
    }

    list.sort((a, b) => (b.correct - a.correct) || (a.timeSec - b.timeSec) || (b.xp - a.xp));
    duel.participants = list.slice(0, 20);

    this.ctx.storage.sql.exec(
      "UPDATE duels SET data = ? WHERE code = ?",
      JSON.stringify(duel),
      code
    );

    return duel;
  }
}

async function handleLeaderboard(request, env, url) {
  try {
    const stub = env.GAME_STORE.getByName("leaderboard-main");
    const dateKey = url.searchParams.get("date") || getTodayKey();
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : getTodayKey();

    if (request.method === "GET") {
      const { players, daily } = await stub.getLeaderboard(safeDate);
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

    if (request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !body.player) {
        return jsonResponse({ ok: false, error: "Missing player payload" }, 400);
      }

      const tgParsed = parseInitData(body.initData, env.TELEGRAM_BOT_TOKEN);
      if (tgParsed && tgParsed.invalidSignature) {
        return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
      }

      const player = sanitizePlayer(body.player, tgParsed);
      if (!player) {
        const { players, daily } = await stub.getLeaderboard(safeDate);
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

      const { me, players, daily } = await stub.upsertPlayer(
        player,
        body.dailyResult || null,
        safeDate,
        Boolean(body.forceOverwrite)
      );

      return jsonResponse({
        ok: true,
        me,
        players,
        daily,
        date: safeDate,
        weekKey: getWeekKey(),
        count: players.length,
        updatedAt: Date.now()
      });
    }

    if (request.method === "DELETE") {
      const body = await request.json().catch(() => ({}));
      const tgParsed = parseInitData(body.initData, env.TELEGRAM_BOT_TOKEN);
      if (tgParsed && tgParsed.invalidSignature) {
        return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
      }
      const id = sanitizeTelegramId({ id: body.id }, tgParsed);
      const { players, daily } = await stub.deletePlayer(id, safeDate);
      return jsonResponse({ ok: true, players, daily, count: players.length });
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch (err) {
    console.error(JSON.stringify({ event: "leaderboard_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Leaderboard storage error" }, 500);
  }
}

async function handleDuel(request, env, url) {
  try {
    if (request.method === "GET") {
      const code = cleanDuelCode(url.searchParams.get("code"));
      if (!code) {
        return jsonResponse({ ok: false, error: "Invalid duel code" }, 400);
      }
      const stub = env.GAME_STORE.getByName(`duel:${code}`);
      const duel = await stub.getDuel(code);
      if (!duel) {
        return jsonResponse({ ok: false, error: "Дуэль не найдена" }, 404);
      }
      return jsonResponse({ ok: true, duel });
    }

    if (request.method === "POST") {
      const body = await request.json().catch(() => null);
      if (!body || !body.action) {
        return jsonResponse({ ok: false, error: "Missing action" }, 400);
      }

      if (body.action === "create") {
        const entry = sanitizeDuelEntry(body.entry);
        const seed = Math.max(1, Math.round(Number(body.seed) || makeRandomSeed()));
        if (!entry) {
          return jsonResponse({ ok: false, error: "Missing entry" }, 400);
        }

        for (let tries = 0; tries < 5; tries++) {
          const code = makeDuelCode();
          const stub = env.GAME_STORE.getByName(`duel:${code}`);
          const res = await stub.createDuel(code, entry, seed);
          if (!res.exists) {
            return jsonResponse({ ok: true, duel: res.duel });
          }
        }
        return jsonResponse({ ok: false, error: "Could not allocate duel code" }, 500);
      }

      if (body.action === "submit") {
        const code = cleanDuelCode(body.code);
        const entry = sanitizeDuelEntry(body.entry);
        if (!code || !entry) {
          return jsonResponse({ ok: false, error: "Missing code or entry" }, 400);
        }

        const stub = env.GAME_STORE.getByName(`duel:${code}`);
        const duel = await stub.submitDuel(code, entry);
        if (!duel) {
          return jsonResponse({ ok: false, error: "Дуэль не найдена" }, 404);
        }
        return jsonResponse({ ok: true, duel });
      }

      return jsonResponse({ ok: false, error: "Unknown action" }, 400);
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch (err) {
    console.error(JSON.stringify({ event: "duel_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Duel storage error" }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/leaderboard") {
      return handleLeaderboard(request, env, url);
    }
    if (url.pathname === "/api/duel") {
      return handleDuel(request, env, url);
    }
    return env.ASSETS.fetch(request);
  }
};
