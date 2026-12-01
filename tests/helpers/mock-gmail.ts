/** A fake Gmail API + Google token endpoint for tests (no network). */
export type FakeMail = { id: string; from: string; subject: string; text?: string; html?: string; at: number };

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function mockGmail(mail: FakeMail[], opts: { tokenOk?: boolean; listOk?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return opts.tokenOk === false ? json({ error: "invalid_grant" }, 400) : json({ access_token: "fake-access", expires_in: 3600 });
    const list = /\/messages\?maxResults=(\d+)&q=([^&]+)/.exec(url);
    if (list) {
      if (opts.listOk === false) return json({ error: "forbidden" }, 403);
      const after = Number(/after:(\d+)/.exec(decodeURIComponent(list[2]))?.[1] ?? 0) * 1000;
      const hits = mail.filter((m) => m.at >= after).sort((a, b) => b.at - a.at).slice(0, Number(list[1]));
      return json({ messages: hits.map((m) => ({ id: m.id })) });
    }
    const one = /\/messages\/([^?]+)\?format=full/.exec(url);
    if (one) {
      const m = mail.find((x) => x.id === one[1]);
      if (!m) return json({}, 404);
      const parts = [
        ...(m.text != null ? [{ mimeType: "text/plain", body: { data: b64url(m.text) } }] : []),
        ...(m.html != null ? [{ mimeType: "text/html", body: { data: b64url(m.html) } }] : []),
      ];
      return json({ id: m.id, internalDate: String(m.at), payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }], parts } });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { fetchImpl, calls };
}
