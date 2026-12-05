/* Workday step engine: pure decisions from a page snapshot (unit-tested). workday.js reads the DOM and acts.
 * Rules: never touch a captcha; never click Next twice on the same step; stop on validation errors or empty required
 * fields; sign in with the saved password, the fallback once after a rejected sign-in, then hand over to the user. */
(function (root) {
  var SIGNIN_FAIL_RE = /incorrect (password|email)|invalid (password|email|credentials|login)|password (is )?(incorrect|invalid|does not match)|wrong password|we don't recognize|didn't match|do not match our records|unable to (sign|log) in|sign[- ]in (failed|unsuccessful)|authentication failed|login failed/i;
  var EXISTS_RE = /email address is already|already (registered|exists|in use)|an account already exists/i;
  var VERIFY_RE = /verify your (email|account)|verification email|resend account verification/i;
  var CONFIRM_RE = /application (was |has been )?(successfully )?submitted|thank you for (applying|your application)|successfully applied|we('ve| have) received your application/i;

  /** A step is identified by its heading, path and the set of form fields on it. */
  function stepSignature(heading, path, fieldIds) {
    var ids = (fieldIds || []).slice().sort().join(",");
    return String(heading || "").trim().toLowerCase().slice(0, 80) + "|" + String(path || "") + "|" + ids.slice(0, 400);
  }

  /**
   * snap: { confirm, adventure, applyManually, signInWithEmail, password, creating, verifyText, errorsText, errors,
   *         nextText, emptyRequired, captcha, sig, clicked (sig -> n), auth: { primaryCreate, primarySignIn, fallback, switched, hasFallback },
   *         idle (finish.js has settled), autoSubmit, submitted, clickedAdventure, clickedManual }
   * returns { action, reason }
   */
  function decide(snap) {
    var s = snap || {};
    var auth = s.auth || {};
    if (s.confirm) return { action: "confirm" };
    if (s.captcha) return { action: "wait", reason: "captcha" };
    if (s.verifyText && !s.password) return { action: "verify-email" };
    if (s.password) {
      if (s.signInWithEmail) return { action: "click-signin-email" };
      if (s.creating) {
        if (s.errorsText && EXISTS_RE.test(s.errorsText) && !auth.switched) return { action: "switch-to-signin" };
        if (!auth.primaryCreate) return { action: "login", password: "primary", mode: "create" };
        return { action: "pause", reason: "signin" };
      }
      if (!auth.primarySignIn) return { action: "login", password: "primary", mode: "signin" };
      if (auth.hasFallback && !auth.fallback) return { action: "login", password: "fallback", mode: "signin" };
      return { action: "pause", reason: "signin" };
    }
    if (s.applyManually && !s.clickedManual) return { action: "click-apply-manually" };
    if (s.adventure && !s.clickedAdventure) return { action: "click-adventure" };
    if (!s.nextText) return { action: "idle" };
    if (!s.idle) return { action: "wait", reason: "filling" };
    if (s.errors) return { action: "pause", reason: "errors" };
    if (s.emptyRequired) return { action: "pause", reason: "required" };
    var isSubmit = /^submit( application)?$/i.test(String(s.nextText).trim());
    if (isSubmit) {
      if (!s.autoSubmit) return { action: "pause", reason: "review" };
      if (s.submitted) return { action: "pause", reason: "submitted-no-confirm" };
      return { action: "submit" };
    }
    if ((s.clicked || {})[s.sig]) return { action: "pause", reason: "same-step" };
    return { action: "next" };
  }

  var api = { decide: decide, stepSignature: stepSignature, SIGNIN_FAIL_RE: SIGNIN_FAIL_RE, EXISTS_RE: EXISTS_RE, VERIFY_RE: VERIFY_RE, CONFIRM_RE: CONFIRM_RE };
  root.ApplykarWorkdayLogic = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
