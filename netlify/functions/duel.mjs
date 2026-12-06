import { getStore } from "@netlify/blobs";

const STORE_NAME = "aptechnaya-duels";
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

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function cleanCode(raw) {
  const c = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length >= 4 && c.length <= 12 ? c : null;
}

function sanitizeEntry(raw) {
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

export default async (req) => {
  try {
    const store = getStore({ name: STORE_NAME, consistency: "strong" });
    const url = new URL(req.url);

    // GET /api/duel?code=ABC123 -> получить дуэль и результаты участников
    if (req.method === "GET") {
      const code = cleanCode(url.searchParams.get("code"));
      if (!code) {
        return jsonResponse({ ok: false, error: "Invalid duel code" }, 400);
      }
      const duel = await store.get(`duel_${code}`, { type: "json" });
      if (!duel) {
        return jsonResponse({ ok: false, error: "Дуэль не найдена" }, 404);
      }
      return jsonResponse({ ok: true, duel });
    }

    // POST /api/duel -> создать дуэль (action: 'create') или записать свой результат (action: 'submit')
    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || !body.action) {
        return jsonResponse({ ok: false, error: "Missing action" }, 400);
      }

      if (body.action === "create") {
        const entry = sanitizeEntry(body.entry);
        const seed = Math.max(1, Math.round(Number(body.seed) || Math.floor(Math.random() * 99999999)));
        if (!entry) {
          return jsonResponse({ ok: false, error: "Missing entry" }, 400);
        }

        let code = makeCode();
        for (let tries = 0; tries < 5; tries++) {
          const exists = await store.get(`duel_${code}`);
          if (!exists) break;
          code = makeCode();
        }

        const duel = {
          code,
          seed,
          questionCount: entry.total,
          createdAt: Date.now(),
          creator: entry,
          participants: [entry]
        };

        await store.setJSON(`duel_${code}`, duel);
        return jsonResponse({ ok: true, duel });
      }

      if (body.action === "submit") {
        const code = cleanCode(body.code);
        const entry = sanitizeEntry(body.entry);
        if (!code || !entry) {
          return jsonResponse({ ok: false, error: "Missing code or entry" }, 400);
        }

        const duel = await store.get(`duel_${code}`, { type: "json" });
        if (!duel) {
          return jsonResponse({ ok: false, error: "Дуэль не найдена" }, 404);
        }

        const list = Array.isArray(duel.participants) ? duel.participants.slice() : [];
        const idx = list.findIndex((p) => p.id === entry.id);
        if (idx >= 0) {
          // Обновляем только если улучшил результат
          const prev = list[idx];
          if (entry.correct > prev.correct || (entry.correct === prev.correct && entry.timeSec < prev.timeSec)) {
            list[idx] = entry;
          }
        } else {
          list.push(entry);
        }

        list.sort((a, b) => (b.correct - a.correct) || (a.timeSec - b.timeSec) || (b.xp - a.xp));
        duel.participants = list.slice(0, 20);
        await store.setJSON(`duel_${code}`, duel);
        return jsonResponse({ ok: true, duel });
      }

      return jsonResponse({ ok: false, error: "Unknown action" }, 400);
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  } catch {
    return jsonResponse({ ok: false, error: "Duel storage error" }, 500);
  }
};

export const config = {
  path: "/api/duel",
  method: ["GET", "POST"]
};
