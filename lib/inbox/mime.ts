/** Gmail API message payload helpers (pure). */
export type GmailPart = { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] };

export function decode(data?: string): string {
  if (!data) return "";
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

export function plainText(part: GmailPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) return decode(part.body.data);
  for (const child of part.parts ?? []) {
    const text = plainText(child);
    if (text) return text;
  }
  return "";
}

export function htmlText(part: GmailPart | undefined): string {
  if (!part) return "";
  if (part.mimeType === "text/html" && part.body?.data) {
    // Keep hrefs so verify links survive the HTML-to-text step.
    return decode(part.body.data)
      .replace(/<a [^>]*href="([^"]+)"[^>]*>/gi, " $1 ")
      .replace(/<(?:br|\/p|\/div|\/tr|\/td|\/h\d)[^>]*>/gi, "\n")
      .replace(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n");
  }
  for (const child of part.parts ?? []) {
    const text = htmlText(child);
    if (text) return text;
  }
  return "";
}

export function header(part: GmailPart, name: string): string {
  return part.headers?.find((item) => item.name.toLowerCase() === name)?.value ?? "";
}
