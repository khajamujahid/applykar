import { describe, expect, it } from "vitest";
import { isPrivateIp, isSafeUrlSyntax } from "@/lib/url-safety";

describe("url safety (SSRF)", () => {
  it("blocks private, loopback, link-local and metadata targets", () => {
    for (const u of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.5", "http://[::1]/", "http://localhost:3000", "http://metadata.google.internal/", "file:///etc/passwd", "https://user:pw@example.com", "http://192.168.1.1"]) expect(isSafeUrlSyntax(u)).toBe(false);
  });
  it("allows public ATS URLs", () => {
    for (const u of ["https://boards.greenhouse.io/x/jobs/1", "https://jobs.lever.co/x/abc", "https://acme.wd5.myworkdayjobs.com/en-US/x"]) expect(isSafeUrlSyntax(u)).toBe(true);
  });
  it("classifies IPs", () => {
    expect(isPrivateIp("8.8.8.8")).toBe(false);
    expect(isPrivateIp("172.20.1.1")).toBe(true);
    expect(isPrivateIp("::ffff:127.0.0.1")).toBe(true);
  });
});
