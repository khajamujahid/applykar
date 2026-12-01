import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** L-1: server-side fetches and browser runs only go to public http(s) hosts. */
const BLOCKED_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata(\.google\.internal)?|instance-data)$/i;

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith("::ffff:")) return isPrivateIp(x.slice(7));
    return x === "::" || x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe80") || x.startsWith("ff");
  }
  return true;
}

/** Cheap syntactic check (no DNS): http(s), no credentials, no private literal IPs or internal names. */
export function isSafeUrlSyntax(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (BLOCKED_HOST.test(host)) return false;
  if (isIP(host)) return !isPrivateIp(host);
  return host.includes(".");
}

/** Full check: syntax plus every resolved address is public. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  if (!isSafeUrlSyntax(raw)) throw new Error("URL is not allowed");
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host)) {
    const addrs = await lookup(host, { all: true }).catch(() => []);
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("URL host is not public");
  }
  return url;
}

/** fetch() that re-checks the target on every redirect (max 3 hops). */
export async function safeFetch(raw: string, init: RequestInit = {}, hops = 3): Promise<Response> {
  let current = raw;
  for (let i = 0; i <= hops; i++) {
    await assertPublicUrl(current);
    const res = await fetch(current, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects");
}
