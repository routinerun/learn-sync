// One progress on every device, without an account: the progress of a section is kept under a sync code.
// The code is the only key. The server keeps only its SHA-256, so a copy of the database gives nobody a way in.
// The page merges progress itself; the server only refuses a write made on top of an older version.

export const ORIGINS = [/^https:\/\/learn\.routinerun\.com$/, /^https:\/\/algo\.routinerun\.com$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
export const MOST = 256 * 1024;                      // bytes of one progress: Algorhythm with everything learned and all code written is far below
export const KEEP_DAYS = 730;                        // a progress nobody touched for two years is deleted
const SECTION = /^[a-z][a-z0-9-]{0,39}$/;
const BLOCK = /^[A-Za-z0-9][\w.:#-]{0,99}$/;            // the address of a part of a page: "term-invariant", "1-pattern-how"
const NOTE = 1000;                                   // characters of one comment
export const NOTES_A_DAY = 2000;                     // all notes of a day together: a flood stops here, not in the database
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
  if (origin) Object.assign(headers, { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, content-type, if-match", "access-control-allow-methods": "GET, PUT, POST, DELETE, OPTIONS", "access-control-expose-headers": "etag", "access-control-max-age": "86400" });
  if (body && body.version !== undefined) headers.etag = `"${body.version}"`;
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

// store: { get(key, section) -> {data, version} | null, put(key, section, data, version, base) -> bool, drop(key) -> number, sweep(before),
//          note({section, block, lang, page, text, made}), notes(since) -> number }
export async function handle(request, store, limit, now = Date.now()) {
  const url = new URL(request.url), sent = request.headers.get("origin");
  const origin = sent && ORIGINS.some((re) => re.test(sent)) ? sent : null;
  if (sent && !origin) return answer(403, { error: "origin" }, null);
  if (request.method === "OPTIONS") return answer(204, null, origin);
  if (url.pathname === "/") return answer(200, { what: "learn.routinerun.com sync", source: "https://github.com/routinerun/learn-sync" }, origin);
  if (limit && !(await limit(request.headers.get("cf-connecting-ip") || "unknown"))) return answer(429, { error: "slow down" }, origin);

  if (url.pathname === "/v1/feedback") return feedback(request, store, origin, now);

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

// "Not clear": a reader marks a part of a page whose explanation did not land, with a comment if they like.
// It needs no code and keeps no address: which part, the language, the page and the words. Nothing to tie it to a person.
async function feedback(request, store, origin, now) {
  if (request.method !== "POST") return answer(405, { error: "method" }, origin);
  if (!origin) return answer(403, { error: "origin" }, null);           // only from the pages of the sections
  const text = await request.text();
  if (text.length > 4 * NOTE) return answer(413, { error: "too big" }, origin);
  let it;
  try { it = JSON.parse(text); } catch { return answer(400, { error: "json" }, origin); }
  const words = typeof it?.text === "string" ? it.text.trim() : it?.text === undefined ? "" : null;
  if (words === null || !SECTION.test(it?.section || "") || !BLOCK.test(it?.block || "") || !/^[a-z]{2}$/.test(it?.lang || "")
      || !(it.page === undefined || (typeof it.page === "string" && /^[\w.:#-]{0,100}$/.test(it.page))) || words.length > NOTE) return answer(400, { error: "note" }, origin);
  if ((await store.notes(now - 864e5)) >= NOTES_A_DAY) return answer(429, { error: "slow down" }, origin);
  await store.note({ section: it.section, block: it.block, lang: it.lang, page: it.page || "", text: words, made: now });
  return answer(201, { ok: true }, origin);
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
    async sweep(before) {
      await db.prepare("DELETE FROM feedback WHERE made < ?").bind(before).run();
      return (await db.prepare("DELETE FROM progress WHERE updated < ?").bind(before).run()).meta.changes;
    },
    async note(n) { await db.prepare("INSERT INTO feedback (section, block, lang, page, text, made) VALUES (?, ?, ?, ?, ?, ?)").bind(n.section, n.block, n.lang, n.page, n.text, n.made).run(); },
    async notes(since) { return (await db.prepare("SELECT count(*) AS n FROM feedback WHERE made >= ?").bind(since).first()).n; },
  };
}
