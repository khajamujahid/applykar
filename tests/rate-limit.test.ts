import { describe, expect, it } from "vitest";
import { clientIp, LIMITS } from "@/lib/rate-limit";

describe("rate limit", () => {
  it("keys by the first forwarded IP", () => {
    expect(clientIp(new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } }))).toBe("1.2.3.4");
    expect(clientIp(new Request("http://x"))).toBe("unknown");
  });
  it("has the planned limits", () => {
    expect(LIMITS.aiChat.limit).toBe(20);
    expect(LIMITS.extensionToken).toEqual({ limit: 5, windowSec: 3600 });
  });
});
