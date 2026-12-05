import { getGmailConnections, markSynced } from "@/lib/inbox/connections";
import { ingestInboundEmail } from "@/lib/inbox/store";

import { header, htmlText, plainText, type GmailPart } from "@/lib/inbox/mime";

/** Sync every connected Gmail inbox. */
export async function syncGmail(options: { newerThan?: string; max?: number } = {}): Promise<{ imported: number; skipped?: string }> {
  const connections = await getGmailConnections();
  if (!connections.length) return { imported: 0, skipped: "Gmail is not connected" };
  let imported = 0;
  const skipped: string[] = [];
  for (const connection of connections) {
    const result = await syncOne(connection, options);
    imported += result.imported;
    if (result.skipped) skipped.push(`${connection.email ?? connection.id}: ${result.skipped}`);
    else await markSynced(connection.id, result.codes);
  }
  return { imported, skipped: skipped.join("; ") || undefined };
}

async function syncOne(
  connection: { refreshToken: string | null },
  options: { newerThan?: string; max?: number },
): Promise<{ imported: number; codes: number; skipped?: string }> {
  const refreshToken = connection?.refreshToken;
  const clientId = process.env.AUTH_GOOGLE_ID;
  const clientSecret = process.env.AUTH_GOOGLE_SECRET;
  if (!refreshToken || !clientId || !clientSecret) return { imported: 0, codes: 0, skipped: "Gmail is not connected" };

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!tokenResponse.ok) return { imported: 0, codes: 0, skipped: "Gmail token refresh failed" };
  const token = (await tokenResponse.json()) as { access_token?: string };
  if (!token.access_token) return { imported: 0, codes: 0, skipped: "Gmail token refresh failed" };

  const query = encodeURIComponent(
    `newer_than:${options.newerThan ?? "21d"} (verification OR verify OR code OR passcode OR confirm OR application OR interview OR unfortunately OR assessment OR hackerrank OR codesignal OR hirevue OR candidate)`,
  );
  const listResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${options.max ?? 25}&q=${query}`, {
    headers: { authorization: `Bearer ${token.access_token}` },
  });
  if (!listResponse.ok) return { imported: 0, codes: 0, skipped: "Gmail list failed" };
  const list = (await listResponse.json()) as { messages?: { id: string }[] };
  let imported = 0;
  let codes = 0;
  for (const message of list.messages ?? []) {
    const detailResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${message.id}?format=full`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    if (!detailResponse.ok) continue;
    const detail = (await detailResponse.json()) as { payload?: GmailPart; internalDate?: string };
    const payload = detail.payload;
    if (!payload) continue;
    const stored = await ingestInboundEmail({
      from: header(payload, "from"),
      to: header(payload, "to"),
      subject: header(payload, "subject"),
      messageId: header(payload, "message-id") || message.id,
      text: plainText(payload) || htmlText(payload),
      receivedAt: detail.internalDate ? new Date(Number(detail.internalDate)) : undefined,
    });
    if (!stored.duplicate) {
      imported += 1;
      if (stored.verificationCode || stored.verifyUrl) codes += 1;
    }
  }
  return { imported, codes };
}
