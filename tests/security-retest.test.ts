import { beforeEach, describe, expect, it, vi } from "vitest";

const inserted: { key: string; answer: string }[] = [];
vi.mock("@/lib/db/client", async () => {
  const { CATALOG_KEYS } = await import("@/lib/profile/answer-catalog");
  const rows = [...CATALOG_KEYS, "ats_password"].map((key) => ({ key, question: key === "ats_password" ? "Job site account password" : key, answer: "", source: null }));
  const chain = { from: () => chain, where: async () => rows };
  return {
    getDb: () => ({
      select: () => chain,
      insert: () => ({ values: (v: { key: string; answer: string }) => ({ onConflictDoUpdate: async () => { inserted.push(v); } }) }),
    }),
  };
});

describe("N-3: saveAutoAnswers never stores secret keys", () => {
  beforeEach(() => { inserted.length = 0; });
  it("skips the ATS password but saves ordinary drafts", async () => {
    const { matchAnswerKey } = await import("@/lib/profile/answer-catalog");
    const { saveAutoAnswers, getAnswers } = await import("@/lib/services/profiles");
    const label = "Job site account password";
    expect(matchAnswerKey(label, await getAnswers("p1"))).toBe("ats_password");
    const n = await saveAutoAnswers("p1", [
      { label, answer: "hunter2-not-real" },
      { label: "Describe a project you are proud of", answer: "Built a claims pipeline." },
    ]);
    expect(inserted.some((r) => r.key === "ats_password")).toBe(false);
    expect(inserted.some((r) => r.answer.includes("hunter2"))).toBe(false);
    expect(n).toBe(1);
  });
});

describe("N-1: E2E session route ignores ?email=", () => {
  it("always mints for E2E_EMAIL", async () => {
    vi.resetModules();
    const encode = vi.fn(async () => "tok");
    vi.doMock("next-auth/jwt", () => ({ encode }));
    vi.doMock("@/lib/current", () => ({ PROFILE_COOKIE: "applykar_profile" }));
    vi.doMock("@/lib/services/profiles", () => ({ ensureOwner: async () => ({ id: "p", onboardingComplete: true, skills: [], interests: [], locations: [] }), updateProfile: async () => {} }));
    vi.stubEnv("E2E_AUTH", "1");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("AUTH_SECRET", "x".repeat(32));
    vi.stubEnv("E2E_EMAIL", "khaja@applykar.local");
    vi.stubEnv("ALLOWED_EMAILS", "khaja@applykar.local,owner@example.com");
    const { GET } = await import("@/app/api/test/session/route");
    const res = await GET(new Request("http://localhost:4317/api/test/session?email=owner@example.com"));
    expect(res.status).toBe(307);
    expect((encode.mock.calls[0] as unknown as [{ token: { email: string } }])[0].token.email).toBe("khaja@applykar.local");
    vi.unstubAllEnvs();
  });
});
