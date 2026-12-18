import assert from "node:assert/strict";
import { test } from "node:test";
import { handle, keyOf, MOST, newCode, normalize, NOTES_A_DAY } from "../src/sync.js";

// The same contract as the D1 store, in memory.
function memory() {
  const rows = new Map(), kept = [];
  return {
    rows, kept,
    async note(n) { kept.push(n); },
    async notes(since) { return kept.filter((n) => n.made >= since).length; },
    async get(key, section) { const r = rows.get(key + "/" + section); return r ? { data: JSON.parse(r.data), version: r.version } : null; },
    async put(key, section, text, version, base, now) {
      const r = rows.get(key + "/" + section);
      if ((r?.version ?? 0) !== base) return false;
      rows.set(key + "/" + section, { data: text, version, updated: now });
      return true;
    },
    async drop(key) { let n = 0; for (const k of [...rows.keys()]) if (k.startsWith(key + "/")) { rows.delete(k); n++; } return n; },
    async sweep(before) { for (const [k, r] of rows) if (r.updated < before) rows.delete(k); kept.splice(0, kept.length, ...kept.filter((n) => n.made >= before)); },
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

const note = (store, body, origin = ORIGIN, now) => handle(new Request("https://sync.routinerun.com/v1/feedback", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: origin ? { origin } : {} }), store, null, now);
const unclear = { section: "algorithms", block: "term-invariant", lang: "ru", page: "1-terms", text: "  Не понял, при чём тут словарь  " };

test("a reader marks a part as not clear, without a code and without an address", async () => {
  const store = memory();
  const r = await note(store, unclear);
  assert.equal(r.status, 201);
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  assert.deepEqual(Object.keys(store.kept[0]).sort(), ["block", "lang", "made", "page", "section", "text"]);
  assert.equal(store.kept[0].text, "Не понял, при чём тут словарь");
  assert.equal((await note(store, { ...unclear, text: "", page: undefined })).status, 201);
  assert.equal(store.kept[1].page, "");
});

test("a note must be small and say where it is", async () => {
  const store = memory();
  for (const bad of [{ ...unclear, block: "" }, { ...unclear, block: "<script>" }, { ...unclear, section: "Algo rithms" }, { ...unclear, lang: "rus" },
    { ...unclear, page: "a b" }, { ...unclear, text: "a".repeat(1001) }, { ...unclear, text: 5 }]) assert.equal((await note(store, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await note(store, "{")).status, 400);
  assert.equal((await note(store, "x".repeat(5000))).status, 413);
  assert.equal((await note(store, unclear, "https://evil.example")).status, 403);
  assert.equal((await note(store, unclear, null)).status, 403);
  assert.equal((await handle(new Request("https://sync.routinerun.com/v1/feedback", { headers: { origin: ORIGIN } }), store, null)).status, 405);
  assert.equal(store.kept.length, 0);
});

test("a day takes a limited number of notes, and old notes are swept", async () => {
  const store = memory();
  for (let i = 0; i < NOTES_A_DAY; i++) store.kept.push({ ...unclear, made: 1000 });
  assert.equal((await note(store, unclear, ORIGIN, 2000)).status, 429);
  assert.equal((await note(store, unclear, ORIGIN, 1000 + 2 * 864e5)).status, 201);
  await store.sweep(1500);
  assert.equal(store.kept.length, 1);
});
