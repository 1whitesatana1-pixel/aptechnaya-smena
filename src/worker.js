import { DurableObject } from "cloudflare:workers";
import crypto from "node:crypto";

const ALLOWED_AVATARS = new Set(["🧑‍⚕️", "👩‍⚕️", "👨‍⚕️", "💊", "🩺", "🧬", "🦊", "🦉", "🎅", "⛄", "🦌"]);
const SAFE_DATA_IMG_RE = /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/;
const DUEL_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 chars (power of 2)
const PRO_PRICE_RUB = 49;
const PRO_PRICE_STR = "49.00";
const PRO_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_PRO_FRAMES = new Set(["", "gold", "neon", "emerald", "ice"]);
const SAFE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const OWNER_PRO_IDS = new Set(["tg_1332906916"]); // Владелец @White1Satana (Big)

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
        CREATE TABLE IF NOT EXISTS subscriptions (
          player_id TEXT PRIMARY KEY,
          active_until INTEGER NOT NULL DEFAULT 0,
          plan TEXT NOT NULL DEFAULT 'pro_1m',
          frame TEXT NOT NULL DEFAULT 'gold',
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS payments (
          order_id TEXT PRIMARY KEY,
          yookassa_id TEXT,
          player_id TEXT NOT NULL,
          email TEXT,
          amount_rub INTEGER NOT NULL DEFAULT 49,
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL DEFAULT 0,
          paid_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    });
  }

  _getProMap() {
    const now = Date.now();
    const map = new Map();
    const rows = this.ctx.storage.sql
      .exec("SELECT player_id, active_until, frame FROM subscriptions WHERE active_until > ? OR player_id IN ('tg_1332906916')", now)
      .toArray();
    for (const r of rows) {
      map.set(r.player_id, {
        activeUntil: Math.max(Number(r.active_until) || 0, OWNER_PRO_IDS.has(r.player_id) ? now + 365 * 86400000 : 0),
        frame: ALLOWED_PRO_FRAMES.has(r.frame) && r.frame ? r.frame : "gold"
      });
    }
    for (const ownerId of OWNER_PRO_IDS) {
      if (!map.has(ownerId)) {
        map.set(ownerId, { activeUntil: now + 365 * 86400000, frame: "gold" });
      }
    }
    return map;
  }

  _fetchPlayers() {
    const currentWeek = getWeekKey();
    const proMap = this._getProMap();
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
        const pro = proMap.get(p.id);
        players.push({
          ...p,
          isTelegram: true,
          isPro: Boolean(pro),
          proFrame: pro ? pro.frame : "",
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

  async getProStatus(playerId) {
    if (!playerId) {
      return { isPro: false, activeUntil: 0, daysLeft: 0, frame: "" };
    }
    const now = Date.now();
    const rows = this.ctx.storage.sql
      .exec("SELECT active_until, frame FROM subscriptions WHERE player_id = ?", playerId)
      .toArray();
    const isOwner = OWNER_PRO_IDS.has(playerId);
    if (rows.length === 0) {
      if (isOwner) {
        return { isPro: true, activeUntil: now + 365 * 86400000, daysLeft: 365, frame: "gold" };
      }
      return { isPro: false, activeUntil: 0, daysLeft: 0, frame: "" };
    }
    const rawUntil = Number(rows[0].active_until) || 0;
    const activeUntil = isOwner ? Math.max(rawUntil, now + 365 * 86400000) : rawUntil;
    const isPro = isOwner || activeUntil > now;
    const daysLeft = isPro ? Math.max(1, Math.ceil((activeUntil - now) / 86400000)) : 0;
    const frame = ALLOWED_PRO_FRAMES.has(rows[0].frame) && rows[0].frame ? rows[0].frame : "gold";
    return { isPro, activeUntil, daysLeft, frame: isPro ? frame : "" };
  }

  async setProFrame(playerId, frame) {
    const status = await this.getProStatus(playerId);
    if (!status.isPro) {
      return { ok: false, error: "PRO subscription required" };
    }
    const safeFrame = ALLOWED_PRO_FRAMES.has(frame) && frame ? frame : "gold";
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO subscriptions (player_id, active_until, plan, frame, updated_at)
       VALUES (?, ?, 'pro_owner', ?, ?)
       ON CONFLICT(player_id) DO UPDATE SET
         frame = excluded.frame,
         updated_at = excluded.updated_at`,
      playerId,
      status.activeUntil || (now + 365 * 86400000),
      safeFrame,
      now
    );
    return { ok: true, status: { ...status, frame: safeFrame } };
  }

  async createPaymentRecord(orderId, yookassaId, playerId, email) {
    this.ctx.storage.sql.exec(
      `INSERT INTO payments (order_id, yookassa_id, player_id, email, amount_rub, status, created_at, paid_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, 0)`,
      orderId,
      yookassaId || "",
      playerId,
      email || "",
      PRO_PRICE_RUB,
      Date.now()
    );
    return { ok: true };
  }

  async getPaymentRecord(orderId) {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT order_id, yookassa_id, player_id, email, amount_rub, status, created_at, paid_at FROM payments WHERE order_id = ?",
        orderId
      )
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  async getLatestPendingPayment(playerId) {
    if (!playerId) return null;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT order_id, yookassa_id, player_id, status, created_at FROM payments WHERE player_id = ? AND status = 'pending' AND yookassa_id != '' AND created_at > ? ORDER BY created_at DESC LIMIT 1",
        playerId,
        cutoff
      )
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  async activatePayment(orderId, yookassaId) {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT order_id, yookassa_id, player_id, status FROM payments WHERE order_id = ? OR (yookassa_id != '' AND yookassa_id = ?)",
        orderId || "",
        yookassaId || ""
      )
      .toArray();

    if (rows.length === 0) {
      return { ok: false, error: "Order not found" };
    }

    const rec = rows[0];
    if (rec.status === "succeeded") {
      const status = await this.getProStatus(rec.player_id);
      return { ok: true, alreadyActivated: true, playerId: rec.player_id, status };
    }

    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE payments SET status = 'succeeded', yookassa_id = COALESCE(NULLIF(?, ''), yookassa_id), paid_at = ? WHERE order_id = ?",
      yookassaId || "",
      now,
      rec.order_id
    );

    const existingSub = this.ctx.storage.sql
      .exec("SELECT active_until, frame FROM subscriptions WHERE player_id = ?", rec.player_id)
      .toArray();

    const prevUntil = existingSub.length > 0 ? (Number(existingSub[0].active_until) || 0) : 0;
    const prevFrame = existingSub.length > 0 && ALLOWED_PRO_FRAMES.has(existingSub[0].frame)
      ? existingSub[0].frame
      : "gold";
    const nextUntil = Math.max(now, prevUntil) + PRO_DURATION_MS;

    this.ctx.storage.sql.exec(
      `INSERT INTO subscriptions (player_id, active_until, plan, frame, updated_at)
       VALUES (?, ?, 'pro_1m', ?, ?)
       ON CONFLICT(player_id) DO UPDATE SET
         active_until = excluded.active_until,
         plan = 'pro_1m',
         frame = excluded.frame,
         updated_at = excluded.updated_at`,
      rec.player_id,
      nextUntil,
      prevFrame || "gold",
      now
    );

    const status = await this.getProStatus(rec.player_id);
    return { ok: true, activated: true, playerId: rec.player_id, status };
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

function getYooKassaAuthHeader(env) {
  const shopId = env.YOOKASSA_SHOP_ID && String(env.YOOKASSA_SHOP_ID).trim();
  const secretKey = env.YOOKASSA_SECRET_KEY && String(env.YOOKASSA_SECRET_KEY).trim();
  if (!shopId || !secretKey) return null;
  return "Basic " + btoa(`${shopId}:${secretKey}`);
}

async function fetchYooKassaPayment(paymentId, authHeader) {
  const res = await fetch(`https://api.yookassa.ru/v3/payments/${encodeURIComponent(paymentId)}`, {
    method: "GET",
    headers: {
      "Authorization": authHeader,
      "Content-Type": "application/json"
    }
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

async function handleProStatus(request, env, url) {
  try {
    const rawId = url.searchParams.get("playerId") || "";
    const playerId = /^tg_[0-9]{4,20}$/.test(rawId) ? rawId : "";
    const stub = env.GAME_STORE.getByName("leaderboard-main");
    let status = await stub.getProStatus(playerId);
    const authHeader = getYooKassaAuthHeader(env);
    const configured = Boolean(authHeader);

    // Self-heal: if user has a pending SBP payment that already succeeded in YooKassa (e.g. delayed webhook), activate immediately
    if (!status.isPro && playerId && authHeader) {
      const pending = await stub.getLatestPendingPayment(playerId);
      if (pending && pending.yookassa_id) {
        const verified = await fetchYooKassaPayment(pending.yookassa_id, authHeader);
        if (verified && verified.status === "succeeded" && verified.paid) {
          const activated = await stub.activatePayment(pending.order_id, verified.id);
          if (activated && activated.ok && activated.status) {
            status = activated.status;
          }
        }
      }
    }

    return jsonResponse({
      ok: true,
      ...status,
      plan: { id: "pro_1m", priceRub: PRO_PRICE_RUB, days: 30, paymentMethod: "sbp" },
      configured
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "pro_status_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "PRO status error" }, 500);
  }
}

async function handleProFrame(request, env) {
  try {
    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }
    const body = await request.json().catch(() => null);
    if (!body) return jsonResponse({ ok: false, error: "Invalid body" }, 400);

    const tgParsed = parseInitData(body.initData, env.TELEGRAM_BOT_TOKEN);
    if (tgParsed && tgParsed.invalidSignature) {
      return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
    }
    const playerId = sanitizeTelegramId({ id: body.playerId }, tgParsed);
    if (!playerId) {
      return jsonResponse({ ok: false, error: "Telegram account required" }, 400);
    }
    const frame = typeof body.frame === "string" ? body.frame.trim() : "gold";
    const stub = env.GAME_STORE.getByName("leaderboard-main");
    const res = await stub.setProFrame(playerId, frame);
    if (!res.ok) {
      return jsonResponse(res, 403);
    }
    return jsonResponse({ ok: true, ...res.status });
  } catch (err) {
    console.error(JSON.stringify({ event: "pro_frame_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Frame update error" }, 500);
  }
}

async function handleYooKassaCreate(request, env, url) {
  try {
    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }
    const body = await request.json().catch(() => null);
    if (!body) return jsonResponse({ ok: false, error: "Missing payload" }, 400);

    const tgParsed = parseInitData(body.initData, env.TELEGRAM_BOT_TOKEN);
    if (tgParsed && tgParsed.invalidSignature) {
      return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
    }

    const playerId = sanitizeTelegramId({ id: body.playerId }, tgParsed);
    if (!playerId) {
      return jsonResponse({ ok: false, error: "Откройте игру через @Phharmacy_bot в Telegram, чтобы привязать подписку к вашему аккаунту." }, 400);
    }

    const email = typeof body.email === "string" ? body.email.trim().slice(0, 120) : "";
    if (!SAFE_EMAIL_RE.test(email)) {
      return jsonResponse({ ok: false, error: "Укажите корректный email для электронного чека (54-ФЗ)." }, 400);
    }

    const authHeader = getYooKassaAuthHeader(env);
    if (!authHeader) {
      return jsonResponse({
        ok: false,
        notConfigured: true,
        error: "Оплата через ЮKassa СБП подключается: добавьте секреты YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY в Cloudflare Workers."
      }, 503);
    }

    const orderId = crypto.randomUUID();
    const returnUrl = `${url.origin}/?pro_order=${encodeURIComponent(orderId)}`;

    const ykPayload = {
      amount: {
        value: PRO_PRICE_STR,
        currency: "RUB"
      },
      capture: true,
      confirmation: {
        type: "redirect",
        return_url: returnUrl
      },
      payment_method_data: {
        type: "sbp"
      },
      description: "PRO-подписка «Аптечная Смена» на 1 месяц (30 дней)",
      metadata: {
        order_id: orderId,
        player_id: playerId,
        plan: "pro_1m"
      },
      receipt: {
        customer: { email },
        items: [
          {
            description: "PRO-подписка «Аптечная Смена» (1 месяц)",
            quantity: "1.00",
            amount: {
              value: PRO_PRICE_STR,
              currency: "RUB"
            },
            vat_code: 1,
            payment_subject: "service",
            payment_mode: "full_payment"
          }
        ]
      }
    };

    const ykRes = await fetch("https://api.yookassa.ru/v3/payments", {
      method: "POST",
      headers: {
        "Authorization": authHeader,
        "Idempotence-Key": orderId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(ykPayload)
    });

    const ykData = await ykRes.json().catch(() => null);
    if (!ykRes.ok || !ykData || !ykData.id || !ykData.confirmation || !ykData.confirmation.confirmation_url) {
      console.error(JSON.stringify({ event: "yookassa_create_failed", status: ykRes.status, detail: ykData }));
      return jsonResponse({
        ok: false,
        error: (ykData && ykData.description) || "Не удалось создать платёж СБП в ЮKassa"
      }, 502);
    }

    const stub = env.GAME_STORE.getByName("leaderboard-main");
    await stub.createPaymentRecord(orderId, ykData.id, playerId, email);

    return jsonResponse({
      ok: true,
      orderId,
      paymentId: ykData.id,
      confirmationUrl: ykData.confirmation.confirmation_url
    });
  } catch (err) {
    console.error(JSON.stringify({ event: "yookassa_create_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Payment creation error" }, 500);
  }
}

async function handleYooKassaWebhook(request, env) {
  try {
    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }
    const authHeader = getYooKassaAuthHeader(env);
    if (!authHeader) {
      return jsonResponse({ ok: false, error: "YooKassa not configured" }, 503);
    }

    const body = await request.json().catch(() => null);
    const event = body && body.event;
    const paymentObj = body && body.object;
    const paymentId = paymentObj && typeof paymentObj.id === "string" ? paymentObj.id : "";

    if (!paymentId) {
      return jsonResponse({ ok: false, error: "Missing payment id" }, 400);
    }

    if (event !== "payment.succeeded") {
      return jsonResponse({ ok: true, ignored: true });
    }

    // Verify payment status directly with YooKassa API to prevent forged webhooks
    const verified = await fetchYooKassaPayment(paymentId, authHeader);
    if (!verified || verified.status !== "succeeded" || !verified.paid) {
      return jsonResponse({ ok: false, error: "Payment not verified as succeeded" }, 400);
    }
    if (!verified.amount || verified.amount.currency !== "RUB" || Number(verified.amount.value) < PRO_PRICE_RUB) {
      return jsonResponse({ ok: false, error: "Invalid payment amount" }, 400);
    }

    const orderId = verified.metadata && verified.metadata.order_id ? String(verified.metadata.order_id) : "";
    const stub = env.GAME_STORE.getByName("leaderboard-main");
    const result = await stub.activatePayment(orderId, verified.id);
    console.log(JSON.stringify({ event: "yookassa_webhook_processed", paymentId: verified.id, orderId, ok: result.ok }));
    return jsonResponse({ ok: true });
  } catch (err) {
    console.error(JSON.stringify({ event: "yookassa_webhook_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Webhook error" }, 500);
  }
}

async function handleYooKassaCheck(request, env, url) {
  try {
    const orderId = String(url.searchParams.get("orderId") || "").trim();
    if (!orderId || orderId.length > 64) {
      return jsonResponse({ ok: false, error: "Invalid orderId" }, 400);
    }

    const stub = env.GAME_STORE.getByName("leaderboard-main");
    const rec = await stub.getPaymentRecord(orderId);
    if (!rec) {
      return jsonResponse({ ok: false, error: "Order not found" }, 404);
    }

    if (rec.status === "succeeded") {
      const status = await stub.getProStatus(rec.player_id);
      return jsonResponse({ ok: true, paid: true, ...status });
    }

    const authHeader = getYooKassaAuthHeader(env);
    if (authHeader && rec.yookassa_id) {
      const verified = await fetchYooKassaPayment(rec.yookassa_id, authHeader);
      if (verified && verified.status === "succeeded" && verified.paid) {
        const activated = await stub.activatePayment(orderId, verified.id);
        return jsonResponse({ ok: true, paid: true, ...(activated.status || {}) });
      }
      return jsonResponse({ ok: true, paid: false, status: verified ? verified.status : rec.status });
    }

    return jsonResponse({ ok: true, paid: false, status: rec.status });
  } catch (err) {
    console.error(JSON.stringify({ event: "yookassa_check_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: false, error: "Payment check error" }, 500);
  }
}

async function tgApiCall(botToken, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return res.json().catch(() => null);
}

function escapeTgHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function handleTelegramWebhook(request, env, url) {
  try {
    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }
    const botToken = env.TELEGRAM_BOT_TOKEN && String(env.TELEGRAM_BOT_TOKEN).trim();
    if (!botToken) {
      return jsonResponse({ ok: true, skipped: "TELEGRAM_BOT_TOKEN not set" });
    }
    const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET && String(env.TELEGRAM_WEBHOOK_SECRET).trim();
    if (expectedSecret) {
      const gotSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (gotSecret !== expectedSecret) {
        return jsonResponse({ ok: false, error: "Unauthorized webhook" }, 401);
      }
    }

    const update = await request.json().catch(() => null);
    if (!update || typeof update !== "object") {
      return jsonResponse({ ok: true });
    }

    const origin = url.origin;
    const bannerUrl = `${origin}/bot-banner.png?v=1`;

    // Handle inline button callbacks
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message && cq.message.chat && cq.message.chat.id;
      await tgApiCall(botToken, "answerCallbackQuery", { callback_query_id: cq.id });
      if (chatId && cq.data === "show_pro") {
        await tgApiCall(botToken, "sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text:
            "<b>👑 PRO-подписка «Аптечная Смена» — 49 ₽/мес</b>\n\n" +
            "Что открывается сразу после оплаты по СБП:\n" +
            "🧪 <b>Проверка рецептов</b> — 12 бланков на опасные взаимодействия\n" +
            "🏷️ <b>Бренды ↔ МНН</b> — 20 топовых аптечных брендов в обе стороны\n" +
            "💉 <b>Шприц-дозатор</b> — 8 клинических задач (мг/кг → мл)\n" +
            "🎁 <b>Квесты PRO + Сундук дня</b> (+150 XP), рамки аватара и значок 👑 в рейтинге\n\n" +
            "<i>Разовый платёж на 30 дней без автосписаний.</i>",
          reply_markup: {
            inline_keyboard: [
              [{ text: "👑 Открыть PRO в приложении", web_app: { url: `${origin}/` } }],
              [{ text: "📄 Публичная оферта", url: `${origin}/offer.html` }]
            ]
          }
        });
      }
      return jsonResponse({ ok: true });
    }

    const msg = update.message;
    if (!msg || !msg.chat || typeof msg.text !== "string") {
      return jsonResponse({ ok: true });
    }

    const chatId = msg.chat.id;
    const firstName = escapeTgHtml((msg.from && msg.from.first_name) || "Коллега");
    const rawText = msg.text.trim();
    const cmd = rawText.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, "");
    const arg = rawText.split(/\s+/).slice(1).join(" ").trim();

    if (cmd === "/pro") {
      await tgApiCall(botToken, "sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text:
          "<b>👑 PRO-подписка «Аптечная Смена» — 49 ₽/мес</b>\n\n" +
          "🧪 <b>Проверка рецептов</b> — 12 клинических бланков\n" +
          "🏷️ <b>Бренды ↔ МНН</b> — 20 хитов аптечной полки\n" +
          "💉 <b>Шприц-дозатор</b> — расчёт дозировок мг/кг → мл\n" +
          "🎁 <b>Квесты PRO</b>, значок 👑 и 4 рамки аватара в рейтинге\n\n" +
          "<i>Оплата через СБП ЮKassa, без автопродления.</i>",
        reply_markup: {
          inline_keyboard: [
            [{ text: "👑 Подключить PRO — 49 ₽/мес", web_app: { url: `${origin}/` } }],
            [{ text: "📄 Публичная оферта", url: `${origin}/offer.html` }]
          ]
        }
      });
      return jsonResponse({ ok: true });
    }

    if (cmd === "/help") {
      await tgApiCall(botToken, "sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text:
          "<b>📖 Как играть в «Аптечную Смену»</b>\n\n" +
          "1. Откройте мини-приложение кнопкой ниже.\n" +
          "2. Выберите тематическую смену, <b>Смену дня</b>, <b>Блиц</b> или вызовите друга на <b>PvP-дуэль</b>.\n" +
          "3. Повторяйте препараты в <b>3D-карточках</b> и шпаргалке окончаний МНН.\n" +
          "4. Язык (RU / EN / 中文) и тема оформления переключаются прямо в шапке игры.",
        reply_markup: {
          inline_keyboard: [
            [{ text: "💊 Открыть «Аптечную Смену»", web_app: { url: `${origin}/` } }]
          ]
        }
      });
      return jsonResponse({ ok: true });
    }

    // Default: /start, /play, or any greeting
    const duelMatch = /^duel[_-]?([A-Za-z0-9]{4,12})$/i.exec(arg);
    const launchUrl = duelMatch ? `${origin}/?duel=${encodeURIComponent(duelMatch[1].toUpperCase())}` : `${origin}/`;
    const launchBtnText = duelMatch ? `⚔️ Принять дуэль ${duelMatch[1].toUpperCase()}` : "💊 Открыть «Аптечную Смену»";

    const caption =
      `<b>Добро пожаловать за первый стол, ${firstName}!</b>\n\n` +
      "🏥 <b>250 препаратов</b>, 15 смен и 22 клинические ловушки\n" +
      "🔥 <b>Смена дня</b>, Блиц, 3D-карточки и <b>PvP-дуэли</b> с друзьями\n" +
      "👑 <b>PRO-лаборатория</b>: Рецепты, Бренды ↔ МНН, Шприц-дозатор и Квесты\n" +
      "🌐 Поддержка RU / EN / 简体中文 и 6 тем оформления\n\n" +
      "Нажмите кнопку ниже, чтобы начать смену 👇";

    const replyMarkup = {
      inline_keyboard: [
        [{ text: launchBtnText, web_app: { url: launchUrl } }],
        [
          { text: "👑 PRO-режимы (49 ₽)", callback_data: "show_pro" },
          { text: "📄 Оферта", url: `${origin}/offer.html` }
        ]
      ]
    };

    const photoRes = await tgApiCall(botToken, "sendPhoto", {
      chat_id: chatId,
      photo: bannerUrl,
      caption,
      parse_mode: "HTML",
      reply_markup: replyMarkup
    });

    if (!photoRes || !photoRes.ok) {
      await tgApiCall(botToken, "sendMessage", {
        chat_id: chatId,
        text: caption,
        parse_mode: "HTML",
        reply_markup: replyMarkup
      });
    }
    return jsonResponse({ ok: true });
  } catch (err) {
    console.error(JSON.stringify({ event: "tg_webhook_error", message: String(err && err.message ? err.message : err) }));
    return jsonResponse({ ok: true });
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
    if (url.pathname === "/api/pro/status") {
      return handleProStatus(request, env, url);
    }
    if (url.pathname === "/api/pro/frame") {
      return handleProFrame(request, env);
    }
    if (url.pathname === "/api/yookassa/create") {
      return handleYooKassaCreate(request, env, url);
    }
    if (url.pathname === "/api/yookassa/webhook") {
      return handleYooKassaWebhook(request, env);
    }
    if (url.pathname === "/api/yookassa/check") {
      return handleYooKassaCheck(request, env, url);
    }
    if (url.pathname === "/api/telegram/webhook") {
      return handleTelegramWebhook(request, env, url);
    }
    const assetRes = await env.ASSETS.fetch(request);
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", "no-cache, must-revalidate");
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers
      });
    }
    return assetRes;
  }
};
