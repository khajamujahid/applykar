import { beforeAll, describe, expect, it } from "vitest";
import { extractCode, extractVerifyUrl } from "@/lib/inbox/extract";
import { htmlText } from "@/lib/inbox/mime";
import { gmailVerifier, pickVerification, senderMatches, verificationMissText, verifyAts, type MailItem } from "@/lib/inbox/verify-mail";
import { mockGmail } from "./helpers/mock-gmail";

beforeAll(() => {
  process.env.AUTH_GOOGLE_ID ||= "test-client";
  process.env.AUTH_GOOGLE_SECRET ||= "test-secret";
});

const b64 = (s: string) => Buffer.from(s).toString("base64url");

describe("code extraction across real email formats", () => {
  const cases: [string, string, string | null][] = [
    ["Amazon OTP", "Hello,\nTo finish signing in to Amazon.jobs, enter the following one-time passcode (OTP):\n\n   482913\n\nThis code expires in 10 minutes.", "482913"],
    ["Amazon code-first", "123456 is your Amazon.jobs verification code. Don't share it.", "123456"],
    ["Workday sign-in code", "Your verification code is 739104. It will expire in 15 minutes.", "739104"],
    ["Greenhouse security code", "Hi Khaja,\nCopy and paste this code into the security code field on your application: Xk7Qp2Lm\nThis code will expire in 10 minutes.", "Xk7Qp2Lm"],
    ["iCIMS passcode", "Acme Careers\nYour one-time passcode is: 551820\nIf you did not request this, ignore this email.", "551820"],
    ["iCIMS spaced code", "Verification Code: 551 820", "551820"],
    ["SmartRecruiters", "Your verification code: 304917\nEnter it on the application page.", "304917"],
    ["Lever (alnum)", "Your code is: 7QX4K2\nUse it to confirm your email.", "7QX4K2"],
    ["generic 4-digit", "Use the code 8421 to verify your email address.", "8421"],
    ["skips reference number", "Reference #998877. Your verification code is 112233.", "112233"],
    ["skips job id after key", "Your security code for Job ID 10617243 is 660011", "660011"],
    ["skips minutes", "Your verification code expires in 10 minutes: 908172", "908172"],
    ["prefers 6-digit over year", "Your verification code (December 1, 2026): 445566", "445566"],
    ["no code: confirmation", "Thank you for applying to Acme! Job ID 10617243. We'll be in touch.", null],
    ["no code: order number", "Order #123456 has shipped.", null],
    ["no code: interview date", "Your interview is on December 1, 2026 at 10:00.", null],
    ["no code: plain word after key", "Your code is ready. Click the link below.", null],
  ];
  for (const [name, text, want] of cases) it(name, () => expect(extractCode(text)).toBe(want));

  it("reads a code laid out in an HTML-only email", () => {
    const html = `<html><style>.x{color:red}</style><body><p>Your verification code is</p><div style="font-size:24px">&nbsp;607283&nbsp;</div><p>It expires in 10 minutes.</p></body></html>`;
    expect(extractCode(htmlText({ mimeType: "text/html", body: { data: b64(html) } }))).toBe("607283");
  });
});

describe("verification link extraction", () => {
  it("Workday activation link, not the privacy link", () => {
    const text = "Please verify your email: https://acme.wd5.myworkdayjobs.com/en-US/External/activate/9f8e7d6c5b4a39281706?redirect=%2Fjob\nPrivacy: https://www.workday.com/en-us/privacy.html";
    expect(extractVerifyUrl(text)).toBe("https://acme.wd5.myworkdayjobs.com/en-US/External/activate/9f8e7d6c5b4a39281706?redirect=%2Fjob");
  });
  it("Lever confirm link from HTML href with &amp;", () => {
    const html = `<a href="https://jobs.lever.co/acme/confirm?token=abcdef1234567890&amp;e=1">Confirm email</a> <a href="https://hire.lever.co/unsubscribe?u=1">Unsubscribe</a>`;
    expect(extractVerifyUrl(htmlText({ mimeType: "text/html", body: { data: b64(html) } }))).toBe("https://jobs.lever.co/acme/confirm?token=abcdef1234567890&e=1");
  });
  it("SmartRecruiters email-verification link", () => {
    expect(extractVerifyUrl("Confirm: https://jobs.smartrecruiters.com/oneclick-ui/email-verification?token=Zx81kq.")).toBe("https://jobs.smartrecruiters.com/oneclick-ui/email-verification?token=Zx81kq");
  });
  it("iCIMS validation link", () => {
    expect(extractVerifyUrl("Click to validate: https://careers-acme.icims.com/jobs/login?validate=1&token=AbC123xyz")).toBe("https://careers-acme.icims.com/jobs/login?validate=1&token=AbC123xyz");
  });
  it("ignores plain job links and unsubscribe links", () => {
    expect(extractVerifyUrl("See the job: https://boards.greenhouse.io/acme/jobs/123 or unsubscribe https://x.com/unsubscribe?token=1")).toBeNull();
  });
});

const T0 = Date.parse("2026-12-01T16:00:00Z");
const mail = (id: string, from: string, text: string, at: number, subject = "Your verification code"): MailItem => ({ id, from, subject, text, receivedAt: new Date(at) });

describe("matching: sender, age, multiple codes", () => {
  it("maps apply sources to sender families", () => {
    expect(verifyAts("amazon")).toBe("amazon");
    expect(verifyAts("smartrecruiters")).toBe("smartrecruiters");
    expect(verifyAts("rippling")).toBe("generic");
  });
  it("accepts the site's domain or the employer's domain, rejects others", () => {
    expect(senderMatches("Amazon.jobs <no-reply@amazon.jobs>", "amazon", "Amazon")).toBe(true);
    expect(senderMatches("Acme <acme@myworkday.com>", "workday", "Acme")).toBe(true);
    expect(senderMatches("Greenhouse <no-reply@us.greenhouse-mail.io>", "greenhouse", "Acme")).toBe(true);
    expect(senderMatches("noreply@talent.icims.com", "icims", "Acme")).toBe(true);
    expect(senderMatches("Acme Talent <talent@acme.com>", "workday", "Acme Inc.")).toBe(true);
    expect(senderMatches("Bank <alerts@mybank.com>", "amazon", "Amazon")).toBe(false);
    expect(senderMatches("phish <no-reply@amazon.jobs.evil.io>", "amazon", "Amazon")).toBe(false);
    expect(senderMatches("Lever <no-reply@hire.lever.co>", "workday", "Acme")).toBe(false);
  });
  it("wrong sender is ignored even with a valid-looking code", () => {
    const hit = pickVerification([mail("1", "Bank <alerts@mybank.com>", "Your verification code is 111111", T0 + 5_000)], "code", { ats: "amazon", employer: "Amazon", since: new Date(T0) });
    expect(hit).toBeNull();
  });
  it("old emails (before the request) are ignored", () => {
    const hit = pickVerification([mail("1", "no-reply@amazon.jobs", "Your verification code is 222222", T0 - 60_000)], "code", { ats: "amazon", employer: "Amazon", since: new Date(T0) });
    expect(hit).toBeNull();
  });
  it("multiple codes: newest wins, a used one is not reused, employer mention wins", () => {
    const list = [
      mail("a", "no-reply@amazon.jobs", "Your verification code is 333333", T0 + 1_000),
      mail("b", "no-reply@amazon.jobs", "Your verification code is 444444", T0 + 9_000),
    ];
    const used = new Set<string>();
    const first = pickVerification(list, "code", { ats: "amazon", employer: "Amazon", since: new Date(T0), used });
    expect(first?.value).toBe("444444");
    used.add(first!.id);
    expect(pickVerification(list, "code", { ats: "amazon", employer: "Amazon", since: new Date(T0), used })?.value).toBe("333333");
    const gh = [
      mail("x", "no-reply@us.greenhouse-mail.io", "Copy and paste this code into the security code field on your application: Other123", T0 + 9_000, "Security code for your application to Globex"),
      mail("y", "no-reply@us.greenhouse-mail.io", "Copy and paste this code into the security code field on your application: Acme1234", T0 + 2_000, "Security code for your application to Acme"),
    ];
    expect(pickVerification(gh, "code", { ats: "greenhouse", employer: "Acme", since: new Date(T0) })?.value).toBe("Acme1234");
  });
  it("needs-you text never contains a code", () => {
    expect(verificationMissText("code", "amazon", "timeout")).toBe("Amazon jobs verification code (Needs you: none arrived in the connected Gmail within 3 minutes)");
    const saved = { id: process.env.AUTH_GOOGLE_ID, secret: process.env.AUTH_GOOGLE_SECRET };
    delete process.env.AUTH_GOOGLE_ID;
    expect(verificationMissText("link", "workday", "reconnect")).toMatch(/no Google OAuth client/);
    process.env.AUTH_GOOGLE_ID = "id";
    process.env.AUTH_GOOGLE_SECRET = "secret";
    expect(verificationMissText("link", "workday", "reconnect")).toMatch(/reconnected on the Inbox page/);
    if (saved.id === undefined) delete process.env.AUTH_GOOGLE_ID; else process.env.AUTH_GOOGLE_ID = saved.id;
    if (saved.secret === undefined) delete process.env.AUTH_GOOGLE_SECRET; else process.env.AUTH_GOOGLE_SECRET = saved.secret;
    expect(verificationMissText("code", "icims", "no_inbox")).toMatch(/connect your application Gmail/);
  });
});

describe("gmailVerifier against a mocked Gmail API", () => {
  const clock = (start: number) => {
    let t = start;
    return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => (t += ms) };
  };

  it("finds a code that arrives while polling and uses only mail after the request", async () => {
    const c = clock(T0);
    const store = [{ id: "old", from: "no-reply@amazon.jobs", subject: "Your verification code", text: "Your verification code is 999999", at: T0 - 5 * 60_000 }];
    const gmail = mockGmail(store);
    const v = gmailVerifier({ connections: [{ id: "gmail:me", refreshToken: "r" }], ats: "amazon", startedAt: new Date(T0), fetchImpl: gmail.fetchImpl, now: c.now, intervalMs: 10_000,
      sleep: async (ms) => { c.sleep(ms); if (c.now() >= T0 + 30_000 && store.length === 1) store.push({ id: "new", from: "Amazon.jobs <no-reply@amazon.jobs>", subject: "Your Amazon.jobs verification code", text: "enter the following one-time passcode (OTP): 482913", at: c.now() }); } });
    expect(await v.getCode("Amazon")).toBe("482913");
    expect(v.missReason()).toBeNull();
    expect(gmail.calls.filter((u) => u.includes("oauth2")).length).toBe(1); // token cached across polls
  });

  it("times out after ~3 minutes and reports why (no code)", async () => {
    const c = clock(T0);
    const gmail = mockGmail([{ id: "wrong", from: "alerts@mybank.com", subject: "Code", text: "Your verification code is 123123", at: T0 + 1000 }]);
    const v = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "icims", startedAt: new Date(T0), fetchImpl: gmail.fetchImpl, now: c.now, sleep: c.sleep, timeoutMs: 180_000, intervalMs: 10_000 });
    expect(await v.getCode("Acme")).toBeNull();
    expect(v.missReason()).toBe("timeout");
    expect(c.now() - T0).toBeLessThanOrEqual(180_000);
    expect(c.now() - T0).toBeGreaterThanOrEqual(170_000);
  });

  it("stops at the per-site deadline even before 3 minutes", async () => {
    const c = clock(T0);
    const v = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "amazon", startedAt: new Date(T0), fetchImpl: mockGmail([]).fetchImpl, now: c.now, sleep: c.sleep, until: new Date(T0 + 40_000) });
    expect(await v.getCode("Amazon")).toBeNull();
    expect(c.now() - T0).toBeLessThanOrEqual(40_000);
  });

  it("revoked token => reconnect, no polling loop", async () => {
    const c = clock(T0);
    const v = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "workday", startedAt: new Date(T0), fetchImpl: mockGmail([], { tokenOk: false }).fetchImpl, now: c.now, sleep: c.sleep });
    expect(await v.getLink("Acme")).toBeNull();
    expect(v.missReason()).toBe("reconnect");
    expect(c.now()).toBe(T0);
  });

  it("no inbox connected => no_inbox", async () => {
    const v = gmailVerifier({ connections: [], ats: "amazon", startedAt: new Date(T0) });
    expect(await v.getCode("Amazon")).toBeNull();
    expect(v.missReason()).toBe("no_inbox");
  });

  it("finds a Workday verify link in the HTML part", async () => {
    const c = clock(T0);
    const gmail = mockGmail([{ id: "w", from: "Acme <acme@myworkday.com>", subject: "Verify your candidate account", text: "", html: `<p>Verify</p><a href="https://acme.wd5.myworkdayjobs.com/en-US/External/activate/abcdef1234567890abcd">Verify Account</a>`, at: T0 + 2_000 }]);
    const v = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "workday", startedAt: new Date(T0), fetchImpl: gmail.fetchImpl, now: c.now, sleep: c.sleep });
    expect(await v.getLink("Acme")).toBe("https://acme.wd5.myworkdayjobs.com/en-US/External/activate/abcdef1234567890abcd");
  });

  it("each code is used once per application", async () => {
    const c = clock(T0);
    const gmail = mockGmail([{ id: "1", from: "noreply@smartrecruiters.com", subject: "Code", text: "Your verification code: 304917", at: T0 + 1_000 }]);
    const v = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "smartrecruiters", startedAt: new Date(T0), fetchImpl: gmail.fetchImpl, now: c.now, sleep: c.sleep, timeoutMs: 20_000 });
    expect(await v.getCode("Acme")).toBe("304917");
    expect(await v.getCode("Acme")).toBeNull();
  });
});
