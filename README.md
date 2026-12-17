# learn-sync

One progress across devices for the sections of [learn.routinerun.com](https://learn.routinerun.com/), without accounts.

A person gets a sync code like `K7QM-2XRA-9DFE` on one device and types it, or scans it, on another. The code is the only key. There is no sign-in, no email, no name.

## What the server keeps

- A row per code and section: the progress itself (what is known, seen and trained), a version number and the time of the last change.
- Not the code. The row is filed under `SHA-256("learn-sync:" + code)`, so the database alone does not lead back to a code.
- No IP addresses, no cookies. The rate limit counts requests per IP in memory and keeps nothing.
- Rows not changed for 730 days are deleted every night.

`DELETE /v1/progress` with the code removes every section of that code at once.

## API

All calls carry `Authorization: Sync <code>` and come from an allowed origin.

| Call | Answer |
|------|--------|
| `GET /v1/progress/<section>` | `{data, version}` and `ETag: "<version>"`, or 404 |
| `PUT /v1/progress/<section>` with `If-Match: "<version>"` | `{version}`; 409 with the current `{data, version}` when someone wrote first |
| `DELETE /v1/progress` | `{deleted}` |

On 409 the page joins both copies and writes again. Progress is at most 256 KB.

## Run and deploy

```bash
npm test
```

```bash
npx wrangler deploy
```

`wrangler.toml` has the D1 database, the rate limit and the nightly sweep. `schema.sql` makes the table. `node build.mjs` writes `dist/worker.js`, one file for the Cloudflare editor.

## Licence

MIT.
