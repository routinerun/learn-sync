import { d1, handle, KEEP_DAYS } from "./sync.js";

export default {
  async fetch(request, env) {
    const limit = env.LIMIT ? async (ip) => (await env.LIMIT.limit({ key: ip })).success : null;
    try {
      return await handle(request, d1(env.DB), limit);
    } catch {
      return new Response(JSON.stringify({ error: "server" }), { status: 500, headers: { "content-type": "application/json" } });
    }
  },
  async scheduled(event, env) {
    await d1(env.DB).sweep(Date.now() - KEEP_DAYS * 864e5);
  },
};
