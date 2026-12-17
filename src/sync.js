// One progress on every device, without an account: the progress of a section is kept under a sync code.
// The code is the only key. The server keeps only its SHA-256, so a copy of the database gives nobody a way in.
// The page merges progress itself; the server only refuses a write made on top of an older version.

export const ORIGINS = [/^https:\/\/learn\.routinerun\.com$/, /^https:\/\/algo\.routinerun\.com$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
export const MOST = 256 * 1024;                      // bytes of one progress: Algorhythm with everything learned and all code written is far below
export const KEEP_DAYS = 730;                        // a progress nobody touched for two years is deleted
const SECTION = /^[a-z][a-z0-9-]{0,39}$/;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";   // Crockford base32: no I, L, O, U

// What a person types: any case, dashes and spaces, O for 0, I and L for 1. Null when it is not a code.
export function normalize(code) {
  const plain = String(code ?? "").toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(plain) ? plain : null;
}

export async function keyOf(code) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("learn-sync:" + code)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newCode() {                          // 60 random bits, for tests and for the page
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => ALPHABET[b & 31]).join("");
}

function answer(status, body, origin) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin" };
  if (origin) Object.assign(headers, { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, content-type, if-match", "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS", "access-control-expose-headers": "etag", "access-control-max-age": "86400" });
  if (body && body.version !== undefined) headers.etag = `"${body.version}"`;
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

// store: { get(key, section) -> {data, version} | null, put(key, section, data, version, base) -> bool, drop(key) -> number, sweep(before) }
export async function handle(request, store, limit, now = Date.now()) {
  const url = new URL(request.url), sent = request.headers.get("origin");
  const origin = sent && ORIGINS.some((re) => re.test(sent)) ? sent : null;
  if (sent && !origin) return answer(403, { error: "origin" }, null);
  if (request.method === "OPTIONS") return answer(204, null, origin);
  if (url.pathname === "/") return answer(200, { what: "learn.routinerun.com sync", source: "https://github.com/routinerun/learn-sync" }, origin);
  if (limit && !(await limit(request.headers.get("cf-connecting-ip") || "unknown"))) return answer(429, { error: "slow down" }, origin);

  const auth = (request.headers.get("authorization") || "").match(/^Sync\s+(.+)$/i), code = auth && normalize(auth[1]);
  if (!code) return answer(401, { error: "code" }, origin);
  const key = await keyOf(code), [, v, part, section] = url.pathname.split("/");
  if (v !== "v1" || part !== "progress") return answer(404, { error: "path" }, origin);

  if (request.method === "DELETE" && !section) return answer(200, { deleted: await store.drop(key) }, origin);
  if (!SECTION.test(section || "")) return answer(404, { error: "section" }, origin);
  if (request.method === "GET") {
    const row = await store.get(key, section);
    return row ? answer(200, row, origin) : answer(404, { error: "none" }, origin);
  }
  if (request.method === "PUT") {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > MOST) return answer(413, { error: "too big" }, origin);
    let data;
    try { data = JSON.parse(text); } catch { return answer(400, { error: "json" }, origin); }
    if (!data || typeof data !== "object" || Array.isArray(data)) return answer(400, { error: "json" }, origin);
    // The version the page merged into. A write on top of an older one would lose answers from another device.
    const base = Number((request.headers.get("if-match") || '"0"').replace(/"/g, ""));
    if (!Number.isInteger(base) || base < 0) return answer(400, { error: "if-match" }, origin);
    if (!(await store.put(key, section, text, base + 1, base, now))) return answer(409, (await store.get(key, section)) ?? { error: "gone" }, origin);
    return answer(200, { version: base + 1 }, origin);
  }
  return answer(405, { error: "method" }, origin);
}

// The same store over a Cloudflare D1 database.
export function d1(db) {
  return {
    async get(key, section) {
      const row = await db.prepare("SELECT data, version FROM progress WHERE key = ? AND section = ?").bind(key, section).first();
      return row ? { data: JSON.parse(row.data), version: row.version } : null;
    },
    async put(key, section, text, version, base, now) {
      const done = base === 0
        ? await db.prepare("INSERT INTO progress (key, section, data, version, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key, section) DO NOTHING").bind(key, section, text, version, now).run()
        : await db.prepare("UPDATE progress SET data = ?, version = ?, updated = ? WHERE key = ? AND section = ? AND version = ?").bind(text, version, now, key, section, base).run();
      return done.meta.changes === 1;
    },
    async drop(key) { return (await db.prepare("DELETE FROM progress WHERE key = ?").bind(key).run()).meta.changes; },
    async sweep(before) { return (await db.prepare("DELETE FROM progress WHERE updated < ?").bind(before).run()).meta.changes; },
  };
}
