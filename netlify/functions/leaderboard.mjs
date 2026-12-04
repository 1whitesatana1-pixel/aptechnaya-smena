import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const STORE_NAME = "aptechnaya-leaderboard";
const PREFIX = "players/";
const ALLOWED_AVATARS = new Set(["🧑‍⚕️", "👩‍⚕️", "👨‍⚕️", "💊", "🩺", "🧬", "🦊", "🦉"]);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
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

function sanitizeId(raw) {
  const clean = String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  return clean || null;
}

function sanitizePlayer(payload, tgParsed) {
  const tgUser = tgParsed && tgParsed.user ? tgParsed.user : null;
  const id = tgUser && tgUser.id
    ? `tg_${tgUser.id}`
    : sanitizeId(payload && payload.id);

  if (!id) return null;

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

  return {
    id,
    name: rawName.slice(0, 24),
    username,
    avatar,
    isTelegram: id.startsWith("tg_"),
    xp: Math.min(1000000, Math.max(0, Math.round(Number(payload && payload.xp) || 0))),
    blitz: Math.min(50000, Math.max(0, Math.round(Number(payload && payload.blitz) || 0))),
    acc: Math.min(100, Math.max(0, Math.round(Number(payload && payload.acc) || 0))),
    mastered: Math.min(100, Math.max(0, Math.round(Number(payload && payload.mastered) || 0))),
    updatedAt: Date.now()
  };
}

async function fetchAllPlayers(store) {
  const { blobs } = await store.list({ prefix: PREFIX });
  if (!blobs || blobs.length === 0) return [];

  const entries = await Promise.all(
    blobs.slice(0, 200).map(async (b) => {
      try {
        return await store.get(b.key, { type: "json" });
      } catch {
        return null;
      }
    })
  );

  return entries
    .filter((p) => p && p.id && p.name)
    .sort((a, b) => (b.xp - a.xp) || (b.blitz - a.blitz) || (b.mastered - a.mastered))
    .slice(0, 100);
}

export default async (req) => {
  try {
    const store = getStore(STORE_NAME);

    if (req.method === "GET") {
      const players = await fetchAllPlayers(store);
      return jsonResponse({ ok: true, players, count: players.length, updatedAt: Date.now() });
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
        return jsonResponse({ ok: false, error: "Invalid player ID" }, 400);
      }

      const key = `${PREFIX}${player.id}`;
      // Сохраняем лучший результат, если старое значение не сбрасывалось
      const existing = await store.get(key, { type: "json" }).catch(() => null);
      const merged = existing && !body.forceOverwrite
        ? {
            ...player,
            xp: Math.max(existing.xp || 0, player.xp),
            blitz: Math.max(existing.blitz || 0, player.blitz),
            mastered: Math.max(existing.mastered || 0, player.mastered)
          }
        : player;

      await store.setJSON(key, merged);
      const players = await fetchAllPlayers(store);
      return jsonResponse({ ok: true, me: merged, players, count: players.length, updatedAt: Date.now() });
    }

    if (req.method === "DELETE") {
      const body = await req.json().catch(() => ({}));
      const tgParsed = parseInitData(body.initData);
      if (tgParsed && tgParsed.invalidSignature) {
        return jsonResponse({ ok: false, error: "Invalid Telegram signature" }, 401);
      }
      const id = tgParsed && tgParsed.user && tgParsed.user.id
        ? `tg_${tgParsed.user.id}`
        : sanitizeId(body.id);

      if (id) {
        await store.delete(`${PREFIX}${id}`);
      }
      const players = await fetchAllPlayers(store);
      return jsonResponse({ ok: true, players, count: players.length });
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch (err) {
    return jsonResponse({ ok: false, error: "Leaderboard storage error" }, 500);
  }
};

export const config = {
  path: "/api/leaderboard",
  method: ["GET", "POST", "DELETE"]
};
