import assert from "node:assert/strict";
import { test } from "node:test";
import { handle, keyOf, MOST, newCode, normalize } from "../src/sync.js";

// The same contract as the D1 store, in memory.
function memory() {
  const rows = new Map();
  return {
    rows,
    async get(key, section) { const r = rows.get(key + "/" + section); return r ? { data: JSON.parse(r.data), version: r.version } : null; },
    async put(key, section, text, version, base, now) {
      const r = rows.get(key + "/" + section);
      if ((r?.version ?? 0) !== base) return false;
      rows.set(key + "/" + section, { data: text, version, updated: now });
      return true;
    },
    async drop(key) { let n = 0; for (const k of [...rows.keys()]) if (k.startsWith(key + "/")) { rows.delete(k); n++; } return n; },
    async sweep(before) { for (const [k, r] of rows) if (r.updated < before) rows.delete(k); },
  };
}
const ORIGIN = "https://algo.routinerun.com";
const ask = (store, method, path, { code, body, base, origin = ORIGIN } = {}, limit) =>
  handle(new Request("https://sync.routinerun.com" + path, { method, body, headers: { ...(origin ? { origin } : {}), ...(code ? { authorization: "Sync " + code } : {}), ...(base !== undefined ? { "if-match": `"${base}"` } : {}) } }), store, limit);

test("a code is read the way a person types it", () => {
  assert.equal(normalize("k7qf-2m9x-hd4p"), "K7QF2M9XHD4P");
  assert.equal(normalize(" K7QF 2M9X HD4P "), "K7QF2M9XHD4P");
  assert.equal(normalize("OIL0-0000-0000"), "011000000000");
  assert.equal(normalize("K7QF-2M9X"), null);
  assert.equal(normalize("K7QF-2M9X-HD4U"), null);
  for (let i = 0; i < 50; i++) assert.equal(normalize(newCode()).length, 12);
});

test("the server keeps the hash of a code, never the code", async () => {
  const store = memory(), code = newCode();
  await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"known":{}}', base: 0 });
  const [key] = store.rows.keys();
  assert.ok(!key.includes(code));
  assert.equal(key, (await keyOf(code)) + "/algorithms");
});

test("a second device reads what the first wrote", async () => {
  const store = memory(), code = newCode();
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code })).status, 404);
  const put = await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"known":{"p-hash":{"box":1,"due":5}}}', base: 0 });
  assert.equal(put.status, 200);
  assert.equal(put.headers.get("etag"), '"1"');
  const got = await ask(store, "GET", "/v1/progress/algorithms", { code: code.toLowerCase().replace(/(....)/g, "$1-") });
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), { data: { known: { "p-hash": { box: 1, due: 5 } } }, version: 1 });
});

test("a write on top of an older version is refused with the newer one", async () => {
  const store = memory(), code = newCode();
  await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"a":1}', base: 0 });
  await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"a":2}', base: 1 });
  const late = await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"a":3}', base: 1 });
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { data: { a: 2 }, version: 2 });
  const first = await ask(store, "PUT", "/v1/progress/algorithms", { code, body: '{"a":4}', base: 0 });
  assert.equal(first.status, 409);
});

test("sections of one code are apart, and deleting takes them all", async () => {
  const store = memory(), code = newCode(), other = newCode();
  await ask(store, "PUT", "/v1/progress/algorithms", { code, body: "{}", base: 0 });
  await ask(store, "PUT", "/v1/progress/system-design", { code, body: "{}", base: 0 });
  await ask(store, "PUT", "/v1/progress/algorithms", { code: other, body: "{}", base: 0 });
  const gone = await ask(store, "DELETE", "/v1/progress", { code });
  assert.deepEqual(await gone.json(), { deleted: 2 });
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code })).status, 404);
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code: other })).status, 200);
});

test("what is not a progress does not get in", async () => {
  const store = memory(), code = newCode();
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", {})).status, 401);
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code: "nope" })).status, 401);
  assert.equal((await ask(store, "GET", "/v1/progress/Bad_Name", { code })).status, 404);
  assert.equal((await ask(store, "PUT", "/v1/progress/algorithms", { code, body: "not json", base: 0 })).status, 400);
  assert.equal((await ask(store, "PUT", "/v1/progress/algorithms", { code, body: "[1]", base: 0 })).status, 400);
  assert.equal((await ask(store, "PUT", "/v1/progress/algorithms", { code, body: JSON.stringify({ x: "a".repeat(MOST) }), base: 0 })).status, 413);
  assert.equal(store.rows.size, 0);
});

test("only our pages may ask, and too many asks are slowed down", async () => {
  const store = memory(), code = newCode();
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code, origin: "https://evil.example" })).status, 403);
  const pre = await ask(store, "OPTIONS", "/v1/progress/algorithms", { origin: "https://learn.routinerun.com" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "https://learn.routinerun.com");
  assert.equal((await ask(store, "GET", "/v1/progress/algorithms", { code }, async () => false)).status, 429);
});

test("a progress nobody touched for long is swept", async () => {
  const store = memory(), code = newCode();
  await handle(new Request("https://sync.routinerun.com/v1/progress/algorithms", { method: "PUT", body: "{}", headers: { authorization: "Sync " + code } }), store, null, 1000);
  await store.sweep(2000);
  assert.equal(store.rows.size, 0);
});
