/** Prints only { ok, code, model } for one tiny AI Gateway call (never the key or the reply text). */
import { chat } from "../lib/ai/gateway";

(async () => {
  const r = await chat([{ role: "user", content: 'Reply with the JSON {"ok":true}' }], { json: true, timeoutMs: 20_000 });
  console.log(JSON.stringify(r.ok ? { ok: true, code: null, model: r.model } : { ok: false, code: r.code, model: null }));
})();
