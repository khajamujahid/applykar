/**
 * Fixed answers for question shapes where the generic catalog match gives the wrong answer. Uses only facts that hold
 * for the owner (U.S. lawful permanent resident, USA-only, adult, never worked for government, no defense-competitor
 * bid work) and his saved answers. Runs before the catalog in planForm.
 *
 *  - { leave: true }: a legal/personal item he must answer himself (signature, consent, attestation). Required ones
 *    become "Needs you".
 *  - { skip: true }: a conditional follow-up that does not apply to him; leave it blank and do not block.
 *  - { value }: the answer, mapped to the form's options by the caller.
 */
export type RuleResult = { leave: true; reason?: string } | { skip: true } | { value: string; agree?: true } | null;

/**
 * Plain agreements he approved Applykar to accept for him (Dec 2026): terms, privacy notices, data/recording consent,
 * "the information is accurate" certifications, confidentiality and EEO acknowledgments, and e-signatures (his legal
 * name, today's date). Never for criminal/background history or checks, disability/veteran/demographics, birth or
 * citizenship documents, or anything that is more than a plain "I agree".
 */
const NOT_PLAIN = /convict|felon|criminal|arrest|misdemeanor|pleaded|guilty|background (check|screen|investigation)|drug (test|screen)|disabilit|veteran|gender|race|ethnic|hispanic|sexual orientation|pronoun|citizen|birth|passport|visa|immigration|sponsor|social security|ssn|salary|compensation|relocat|smoke.?free|tobacco|piercing|tattoo|dress code|non-?compete/i;
const AGREE_OPT = /^(yes|i agree|agree|i accept|accept|i acknowledge|acknowledged?|i understand|understood|i certify|certified|i confirm|confirm(ed)?|i consent|consent|i have read|i've read|true|i attest|signed)\b/i;
const NOT_AGREE_OPT = /\b(not|no|disagree|decline|don'?t|do not|refuse|withdraw)\b/i;

function today(): string {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
}

/** The agreeing answer for a plain agreement, or null when the form offers no clear "I agree". */
export function agreeAnswer(q: string, opts: string[], saved: (key: string) => string | null): RuleResult {
  if (NOT_PLAIN.test(q)) return null;
  if (opts.length === 1) return NOT_AGREE_OPT.test(opts[0]!) && !/^i (have read|agree|acknowledge|understand|certify|accept)/i.test(opts[0]!) ? null : { value: opts[0]!, agree: true };
  if (opts.length) {
    const yes = opts.find((o) => AGREE_OPT.test(o.trim()) && !NOT_AGREE_OPT.test(o.replace(AGREE_OPT, "")));
    return yes ? { value: yes, agree: true } : null;
  }
  // A typed field: the date beside a signature is today's date; a signature / name box takes his legal name.
  const name = saved("legal_name");
  if (/\bdate\b/i.test(q) && !/birth|start|availab/i.test(q) && !/name/i.test(q)) return { value: today(), agree: true };
  if (/initials/i.test(q)) return name ? { value: name.split(/\s+/).map((p) => p[0]!.toUpperCase()).join(""), agree: true } : null;
  if (/signature|sign|\bname\b/i.test(q)) return name ? { value: name, agree: true } : null;
  return { value: "I agree", agree: true };
}

const NON_US =
  /\b(canada|canadian|united kingdom|u\.k\.|\buk\b|britain|british|england|scotland|wales|ireland|europe|european|\beu\b|eea|india|mexico|australia|new zealand|germany|france|netherlands|spain|brazil|singapore|japan|latam|latin america|philippines|poland|portugal|israel|argentina|colombia|costa rica|uruguay|chile|toronto|vancouver|montreal|ottawa|calgary|london|dublin|berlin, germany|amsterdam|paris|madrid|bangalore|bengaluru|hyderabad|mumbai|delhi|gurgaon|pune|sydney|melbourne|tel aviv|warsaw|krakow|lisbon|sao paulo)\b/i;
const US_MARK = /united states|\bu\.?s\.?a?\b|\bamerica\b/i;
const HOME_AREA = /connecticut|\bct\b|new haven|hartford|meriden|berlin|wallingford|waterbury|bridgeport|stamford|norwalk|new britain|middletown|remote/i;

const yesNo = (options: string[]) => options.length > 0 && options.every((o) => /^(yes|no)\b/i.test(o.trim()) || !o.trim());
const firstNo = (options: string[]) => options.find((o) => /^no\b/i.test(o.trim())) ?? options.find((o) => /\b(not|never|have not|haven'?t|do not|don'?t)\b/i.test(o) && !/prefer not/i.test(o));

export function ruleAnswer(label: string, options: string[], saved: (key: string) => string | null): RuleResult {
  const q = label.replace(/\s+/g, " ").trim();
  if (!q) return null;
  const opts = options.map((o) => o.trim()).filter(Boolean);

  // "Applicant Initials:" (Appfolio, Ashby): the first letter of each name token. Not a full signature attestation.
  if (/\b(applicant\s+)?initials\b/i.test(q) && q.length <= 60 && !/signature|attest|certif|acknowledg|declare|i agree|under penalty/i.test(q) && !opts.length) {
    const full = (saved("legal_name") ?? saved("full_name") ?? "").trim();
    const initials = full.split(/\s+/).filter((t) => /^[A-Za-z]/.test(t)).map((t) => t[0]!.toUpperCase()).join("");
    if (initials.length >= 2) return { value: initials };
  }
  // Legal statements and identity details only he can give (Needs you, with the reason shown).
  // Approved plain agreements: answered with "I agree" / Yes (still Needs you when the form has no clear agree option).
  const agreeOr = (reason: string): RuleResult => agreeAnswer(q, opts, saved) ?? { leave: true, reason };
  const plain = !NOT_PLAIN.test(q);
  if (plain && /i hereby (declare|certify|affirm)|declare that (the|all) (information|statements)|i certify|certify that|\battest|under penalty/i.test(q)) return agreeOr("legal certification with no clear agree option");
  if (plain && /double-?check (all )?(of )?the information|accuracy is crucial|ensur(e|ing) (the )?accuracy|(information|answers|details) (provided )?(above |herein )?(is|are) (true|accurate|correct|complete)|information (you('ve| have) )?provided\b.{0,80}\b(true|accurate|correct)|confirm (that )?(all )?(the )?(information|answers) .{0,30}(accurate|correct|true)/i.test(q)) return agreeOr("accuracy confirmation with no clear agree option");
  if (plain && /^legal agreements?$|terms (and|&) conditions|terms of (use|service)|i agree to the (terms|privacy)|legal (agreement|terms)/i.test(q)) return agreeOr("legal agreement with no clear agree option");
  if (plain && /\bccpa\b|notice at collection|privacy notification|california (consumer )?privacy/i.test(q)) return agreeOr("privacy notice with no clear agree option");
  if (plain && /equal (employment )?opportunity employer/i.test(q) && /acknowledg|agree|understand|confirm/i.test(q)) return agreeOr("EEO acknowledgment with no clear agree option");
  if (/i hereby (declare|certify|affirm)|declare that (the|all) (information|statements)|i certify|certify that|\battest|under penalty/i.test(q)) return { leave: true, reason: "legal certification you must make yourself" };
  if (/country of (your )?birth|place of birth|birth ?country|countries (of which|where) you (are|hold) (a )?citizen|list (all )?(of )?(your )?(countries of )?citizenships?|all countries .{0,30}citizen/i.test(q)) return { leave: true, reason: "birth country / citizenship details" };

  // B6/B7: signatures and the date that goes with them are his to sign.
  if (/signature|\be-?sign\b|sign (here|below)|sign your name|electronically sign/i.test(q) || (/today['’]?s date/i.test(q) && !/\?/.test(q))) return agreeOr("signature (no saved legal name)");
  // Dec 4 2026 (JazzHR/Zigtale/Yotta gaps). Facts: Green Card holder, authorized to work in the U.S., no sponsorship now
  // or later, open to relocate and to hybrid/onsite, available immediately, salary $95k-$120k, currently at Optum.
  // Hybrid / in-person attendance ("Can you attend weekly in-person meetings, with or without a reasonable accommodation?").
  // Must run before the "essential functions / reasonable accommodation" catalog match, which has no saved answer.
  if (/\b(in[- ]person|on-?site|in[- ]office|at (the|a|our|an) (company|office)|designated (location|office))\b/i.test(q) && /\b(can you|could you|are you (able|willing|comfortable|ok|okay)|will you|would you|do you (agree|understand)|able to|willing to)\b|attend/i.test(q) && !/currently (based|located|live|reside)|where (do|are) you|remote only|work (only )?remote/i.test(q) && (!opts.length || opts.some((o) => /^yes\b/i.test(o)))) {
    return { value: "Yes" };
  }
  // Age: any "at least N years old" with N up to 21 is Yes (he is an adult).
  {
    const age = /at least (\d{2}) years?( of age| old)?|(\d{2}) (years (of age )?)?or older|(\d{2})\+ years? old|over (the age of )?(\d{2})\b|age of (\d{2})\b/i.exec(q);
    const n = age ? Number(age[1] ?? age[3] ?? age[5] ?? age[7] ?? age[8]) : NaN;
    if (Number.isFinite(n) && n >= 14 && n <= 21 && /\bage\b|years?|old/i.test(q)) return { value: opts.length ? (opts.find((o) => /^yes\b/i.test(o)) ?? "Yes") : "Yes" };
  }
  // "Authorized to lawfully work in the country where this role is located": every role Applykar applies to is in the U.S.
  if (/authori[sz]ed|eligible|legally|lawfully|right to work/i.test(q) && /(country|location|place|region) (where )?(this|the) (role|job|position|opportunity) is (located|based)|where (this|the) (role|job|position) is (located|based)/i.test(q) && !/sponsor/i.test(q)) {
    return { value: opts.length ? (opts.find((o) => /^yes\b/i.test(o)) ?? "Yes") : "Yes" };
  }
  // Start date as a lead-time dropdown ("How soon could you start?"): the shortest lead time on the list (he is available immediately).
  if (/how (soon|quickly)\b.{0,30}\b(start|begin|join)|how soon .{0,30}start|earliest (you|date).{0,30}(start|begin|join)/i.test(q)) {
    if (!opts.length) return { value: "Immediately" };
    const real = opts.filter((o) => !/^--|no answer|^select|^choose/i.test(o));
    const pick = real.find((o) => /immediate|asap|right away|^now\b|this week/i.test(o)) ?? real.find((o) => /\b(within )?(1|one|2|two)\s*(weeks?|wks?)\b|less than (2|two|a|1) /i.test(o)) ?? null;
    return pick ? { value: pick } : null;
  }
  // "Do you live in or near <city>?" with a "No, but I'd move" option: he is open to relocating.
  if (opts.length && /\b(live|reside|located|based)\b.{0,12}\b(in or near|near|within|in)\b/i.test(q)) {
    const move = opts.find((o) => /\b(i'?d|i would|willing to|happy to)\b.{0,20}\b(move|relocate)|would (move|relocate)|relocat/i.test(o));
    if (move && saved("willing_to_relocate") !== "No") return { value: move };
  }
  // Other paid work (current job, freelance, business). He works at Optum now.
  if (/(any|have) (other|another) (paid )?(work|job|employment|income)|other paid work|another job, contract|(other|outside) (employment|paid work|jobs?)\b.{0,40}\b(if you join|after you (join|start))|if you join.{0,60}(other|another) (paid )?(work|job)/i.test(q) && !/(former|previous|prior)/i.test(q)) {
    if (!opts.length) return { value: "Yes. I am currently employed full-time at Optum." };
    const end = opts.find((o) => /\b(end|leave|resign|quit|stop|wrap)\b.{0,30}\b(before|prior|by|when)\b/i.test(o));
    return end ? { value: end } : opts.some((o) => /^yes\b/i.test(o.trim())) ? { value: "Yes" } : { leave: true, reason: "other paid work (you are at Optum now)" };
  }
  // Pay as a yes/no ("The base salary range is $100,000-$120,000 ... Does that work for you?"): accept a posted figure or
  // range that reaches his floor ($95k). A posted base below the floor is his call.
  if (/\$\s?\d/.test(q) && /(does|do|is|would|will) (that|this|it|the (salary|pay|range|compensation|offer))( range)?\s*(work|sound|suit|fit)|work for you|are you (ok|okay|fine|comfortable|happy) with|acceptable|do you accept|is (that|this) (ok|okay|fine)/i.test(q) && !/hour|\/hr|per hr|monthly a month only/i.test(q.replace(/up to \$[\d,]+ a month[^?.]*/i, ""))) {
    const body = q.replace(/(plus|and)\s+up to \$[\d,.]+\s*(k|a month|per month|\/mo)[^.?]*/i, "").replace(/\$\s?[\d,.]+\s*(k)?\s*(a|per|\/)\s*(month|mo)\b/gi, "");
    const nums = [...body.matchAll(/\$\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?[kK]\b|\d{5,6})/g)].map((m) => { const t = m[1]!.replace(/[,\s]/g, ""); return /k$/i.test(t) ? Number(t.slice(0, -1)) * 1000 : Number(t); }).filter((n) => n >= 30000);
    if (nums.length) {
      const hi = Math.max(...nums);
      const lo = Math.min(...nums);
      if (hi < 95000) return { leave: true, reason: `posted pay tops out at $${hi.toLocaleString("en-US")}, below your $95,000 floor` };
      if (!opts.length) return { value: "Yes" };
      const yes = opts.filter((o) => /^yes\b/i.test(o.trim()));
      const plain = yes.find((o) => !/\b(only|but|top|upper|higher|negotiat)\b/i.test(o)) ?? null;
      const top = yes.find((o) => /top|upper|higher/i.test(o)) ?? null;
      const choice = lo >= 95000 ? plain : (top ?? plain);
      return choice ? { value: choice } : null;
    }
  }
  // Links to things he built: his GitHub and portfolio (real links from his profile). Never code, files or artifacts.
  if (!opts.length && /\b(links?|urls?)\b.{0,30}\b(things|projects?|apps?|repos?|work|something|examples?)\b.{0,40}\b(built|made|created|shipped|worked on)|links? to (your|any|one to three).{0,40}(projects?|work|portfolio|github|repo|code)/i.test(q) && /^links?\b/i.test(q) && !/paste|screenshot|pull request|instructions|claude\.md|agents\.md|upload|attach/i.test(q)) {
    const links = [saved("github"), saved("portfolio")].filter(Boolean) as string[];
    if (links.length) return { value: links.join("\n") };
  }

  // Residence facts (he lives in New Haven, Connecticut, Eastern time).
  if (/\b(reside|live|located|based)\b[^?]{0,20}\b(in|within)\b[^?]{0,40}\bcalifornia\b/i.test(q) && /puerto rico|resident|privacy|notice/i.test(q) && !/connecticut/i.test(q) && !/relocat|willing/i.test(q) && (opts.length || /\?/.test(q))) {
    return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  }
  if (/\btime ?zone\b/i.test(q) && /(reside|currently|your|located|based|live)/i.test(q) && !/willing|able to work|overlap|hours/i.test(q)) {
    return { value: opts.find((o) => /eastern|\b(et|est|edt)\b|new york|utc-?5|gmt-?5/i.test(o)) ?? "Eastern Time (ET)" };
  }
  if (/^(what|which) state\b[^?]{0,40}\b(reside|live|located|based)\b|state (of|you) (residence|reside|live in)|^state of residence/i.test(q) && !/\bnot\b/i.test(q)) {
    const ct = opts.find((o) => /^connecticut$|^ct$/i.test(o.trim()));
    if (ct || !opts.length) return { value: ct ?? "Connecticut" };
    // A short state list without Connecticut (Breezy "DC / VA / TX / … / Other"): he lives in none of them -> Other.
    const other = opts.find((o) => /^other\b/i.test(o.trim()));
    if (other) return { value: other };
  }
  // "Which location are you applying for?" from a list of offices: only his own state/city, then Remote, then United States,
  // then Other. Never a neighbouring state; with none of those the field is left for him.
  if (opts.length && /(which|what) (job |office |work )?location\b.{0,30}\b(applying|interested|apply)/i.test(q) && !/relocat/i.test(q)) {
    const best =
      opts.find((o) => /connecticut|\bct\b|new haven|hartford/i.test(o)) ??
      opts.find((o) => /remote/i.test(o)) ??
      opts.find((o) => /^(united states( of america)?|usa|u\.s\.a?\.?|us)$/i.test(o.trim())) ??
      opts.find((o) => /^other\b/i.test(o.trim()));
    return best ? { value: best } : null;
  }
  // Sanctioned-country residency / citizenship screens (Cuba, Iran, North Korea, Syria, Crimea): he is neither.
  if (/\b(citizen|resident|national)\b[^?]{0,60}\b(cuba|iran|north korea|syria|crimea)\b/i.test(q)) {
    return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  }
  // Travel up to a quarter of the time is fine for him (more, or "overnight/international", is left).
  if (/\b(able|willing|comfortable|ok(ay)?|open)\b[^?]{0,20}\btravel/i.test(q) && /(\d{1,2})\s*%/.test(q) && Number(/(\d{1,2})\s*%/.exec(q)?.[1]) <= 25 && !/international|overseas|abroad|weekend/i.test(q)) {
    return { value: opts.length ? (opts.find((o) => /^yes\b/i.test(o)) ?? "Yes") : "Yes" };
  }
  // Willingness (not an authorization form): "Are you willing to undergo a background check / drug test?" -> Yes.
  if (/(background (check|screen|investigation)|drug (test|screen)|pre-?employment (screening|testing|test))/i.test(q) && /\b(willing|able|comfortable|open to|undergo|submit to|pass|agree to (a |an |undergo|complete|take))\b/i.test(q) && !/authori[sz]e|permission|release|disclosure|fcra|convict|felon|criminal|arrest|history/i.test(q)) {
    return { value: opts.length ? (opts.find((o) => /^yes\b/i.test(o)) ?? "Yes") : "Yes" };
  }
  if (/background (check|screen|investigation)/i.test(q) && /authori[sz]|agree|consent|acknowledg|permission/i.test(q)) return { leave: true, reason: "background check consent" };
  // #32: HCP / prescriber transfer-of-value tracking (Abbott etc.): he is a software engineer, not a clinician.
  if (/health ?care professionals?|\bHCPs?\b|licensed prescriber|transfers? of value/i.test(q) && /physician|prescriber|none of the above/i.test(`${q} ${opts.join(" ")}`)) {
    return { value: opts.find((o) => /none of the above/i.test(o)) ?? "None of the above" };
  }
  // #52: he holds a degree, so high-school-or-equivalent questions are Yes.
  if (/high school (diploma|education)?\s*(or|\/)\s*(equivalent|ged)|\b(ged|high school diploma)\b/i.test(q) && /do you|have you|did you|completed|obtained|possess|equivalent\??$/i.test(q) && !/highest|level of education|school name|name of/i.test(q)) {
    return { value: opts.find((o) => /^yes\b/i.test(o)) ?? "Yes" };
  }
  // Degree held: B.Tech in Computer Science (2012) and a Master's in Data Science (University of New Haven). No doctorate.
  if (/^(do|did|have|has|are) you\b.{0,40}\b(bachelor'?s?|undergraduate|four[- ]year|4[- ]year|college)\b.{0,20}\b(degree|diploma)/i.test(q) || /\b(bachelor'?s?|master'?s?)\b.{0,3}\s*(degree)?\s*(or (higher|equivalent|above)|in (a )?(related|computer|engineering|data|technical|quantitative|stem))/i.test(q) && /\b(do you|have you|did you|you have|you hold)\b/i.test(q)) {
    return { value: opts.find((o) => /^yes\b/i.test(o)) ?? "Yes" };
  }
  if (/^(do|did|have|has|are) you\b.{0,40}\b(master'?s?|graduate)\b.{0,20}\b(degree)/i.test(q) && !/or (higher|above)/i.test(q)) {
    return { value: opts.find((o) => /^yes\b/i.test(o)) ?? "Yes" };
  }
  if (/^(do|did|have|has|are) you\b.{0,40}\b(ph\.?d|doctorate|doctoral)\b/i.test(q)) {
    return { value: firstNo(opts) ?? "No" };
  }
  // Notice period / start restrictions: none (saved availability is Immediately).
  if (/notice period|restrictions? on your availability|availability to start|any (commitments|obligations) (that )?(would|may) (prevent|delay)/i.test(q) && /\?|do you|have you|are there/i.test(q) && !/how (long|many)|what is|start date|when/i.test(q)) {
    return opts.length ? { value: firstNo(opts) ?? "No" } : { value: "No notice period; available immediately" };
  }
  // "Located within, or planning to relocate to be within, a reasonable commute of ..." -> Yes (he relocates / commutes for the role).
  if (/located within.{0,60}(commute|relocat)|planning to relocate.{0,60}commute|within a reasonable commute/i.test(q) && !(NON_US.test(q) && !US_MARK.test(q)) && !/remote only/i.test(q)) {
    return { value: opts.find((o) => /^yes\b/i.test(o)) ?? "Yes" };
  }
  // Licenses he does not hold (FINRA / Series): none.
  if (/finra|series (6|7|63|65|66)\b|securities license/i.test(q) && /hold|have|maintain|licen[sc]e|registration/i.test(q)) {
    if (/^(have|do|did|are) you\b|\bever (held|maintained|had)\b/i.test(q)) return opts.length ? { value: firstNo(opts) ?? "No" } : { value: "No" };
    if (!opts.length) return { value: "None" };
  }
  // Address country field.
  if (/^(home |mailing |residential |permanent |current )?(address )?country\*?$/i.test(q) && /address|home|mailing|residential/i.test(q)) {
    return { value: opts.find((o) => /^united states( of america)?$|^usa?$/i.test(o)) ?? "United States" };
  }
  // #53: full-time availability is Yes.
  if (/full[- ]?time/i.test(q) && /willing|open to|available|able to|interested|looking for|work (on|in) (a )?full/i.test(q) && !/part[- ]?time only|currently (employed|working) full/i.test(q)) {
    return { value: opts.find((o) => /^yes\b/i.test(o)) ?? "Yes" };
  }
  // #38: "the school in which you received your highest level of education" names a school, not the degree line.
  if (/\b(school|university|college|institution)\b/i.test(q) && /(name|indicate|which|what|list|attended|received|graduated from)\b/i.test(q) && !/high school|diploma|ged\b|did you|have you|are you|do you|years?\b|gpa/i.test(q) && !opts.length) {
    const v = saved("school");
    if (v) return { value: v };
  }
  // #37: disability / accommodation questions come only from his saved answer, never a default.
  if (/essential functions|reasonable accommodation/i.test(q)) {
    const v = saved("essential_functions");
    return v ? { value: v } : { leave: true, reason: "disability / accommodation question (no saved answer)" };
  }
  // #42: employer conduct policies (smoke-free, drug-free, dress / appearance) are his to accept.
  if (/smoke.?free|tobacco.?free|drug.?free|appearance|dress code|piercing|tattoo/i.test(q) && /polic|abide|agree|comply|acknowledg|able to/i.test(q)) return { leave: true, reason: "employer policy acknowledgment" };
  // B5: consent to texts, data processing, background checks, call recording.
  if (/background (check|screen|investigation)/i.test(q) && /authori[sz]|agree|consent|acknowledg|permission/i.test(q)) return { leave: true, reason: "background check consent" };
  // Text-message updates opt-in with an explicit "No - I do not consent" choice (Rippling disables Apply until one is
  // picked): use his saved text-message consent, else No (never opted in by default).
  if (/text messag|\bsms\b|receive texts/i.test(q) && opts.length >= 2) {
    const no = opts.find((o) => /\b(do not|don'?t) (consent|agree|wish|want)/i.test(o));
    const yes = opts.find((o) => o !== no && (/^yes\b/i.test(o.trim()) || /^i (consent|agree)/i.test(o.trim())));
    if (no && yes) return { value: /^yes\b/i.test((saved("sms_consent") ?? "").trim()) ? yes : no };
  }
  if (/\bconsent\b|text messag|\bsms\b|receive texts|opt.?in to (text|messages)|record(ing|ed)? (of )?(the |this |your )?(interview|call|conversation)|(interview|call)s? (may|will) be recorded/i.test(q)) return agreeOr("consent with no clear agree option");
  if (/privacy (notice|policy|statement)/i.test(q) && /read|agree|acknowledg|accept|understand/i.test(q)) return agreeOr("privacy notice with no clear agree option");
  if (/background (check|screen|investigation)/i.test(q) && /authori[sz]|agree|consent|acknowledg|permission/i.test(q)) return { leave: true, reason: "background check consent" };
  // ATS #5: confidentiality / non-disclosure attestation ("I agree that I will not disclose…").
  if (/i agree that i will not disclose|will not (disclose|use).{0,80}confidential|confidential (or|and) proprietary information|(agree|acknowledge|understand)[^.]{0,40}\b(not to|will not|won'?t) (disclose|share|use|reproduce)|confidentiality (obligation|agreement|acknowledg)/i.test(q)) return agreeOr("confidentiality acknowledgment with no clear agree option");

  // B8: inverted age question ("If you are under 18 …"). He is an adult.
  if (/\b(under|younger than|less than) (the age of )?18\b|\bif you are a minor\b/i.test(q)) {
    if (!opts.length) return { value: "Not applicable - I am over 18" };
    return { value: opts.find((o) => /18 or older|over 18|not under|i am 18|n\/?a\b|not applicable/i.test(o)) ?? firstNo(opts) ?? "No" };
  }

  // Travel percentage bands ("None / 0-25% / 25%-50% …"): the lowest real band, not "None" (which can read as unwilling).
  if (/travel/i.test(q) && (/percent|%|how much/i.test(q) || opts.filter((o) => /%/.test(o)).length >= 2)) {
    const bands = opts
      .map((o) => ({ o, lo: Number((o.match(/(\d+)\s*%?/) ?? [])[1] ?? NaN) }))
      .filter((b) => /%/.test(b.o) && Number.isFinite(b.lo) && !/^\s*0\s*%\s*$/.test(b.o));
    if (bands.length) return { value: bands.sort((a, b) => a.lo - b.lo)[0]!.o };
    if (!opts.length) return { value: "Up to 25%" };
  }

  // B20: GPA is not on his resume; never put a degree name in a GPA box.
  // GPA / test scores are not on his resume: N/A (never a degree name).
  // Test acronyms only in caps ("Act" in VEVRAA / ADA text is not the ACT), or lowercase with "score".
  if ((/\bgpa\b|grade point|\b(sat|act|gre|gmat|lsat|mcat) scores?\b/i.test(q) || /\b(SAT|ACT|GRE|GMAT|LSAT|MCAT)\b/.test(q)) && !/\bsaturday\b|veteran|vevraa|disabilit/i.test(q)) {
    return opts.length ? (opts.find((o) => /^(n\/?a|not applicable|none)\b/i.test(o)) ? { value: opts.find((o) => /^(n\/?a|not applicable|none)\b/i.test(o))! } : null) : { value: "N/A" };
  }
  // Employment history with the hiring company (SpaceX-style widget) -> none.
  if (/^(?!employment)[\w&/ .'-]{2,60} employment history$/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  // #13: never terminated / asked to resign.
  if (!/veteran|vevraa/i.test(q) && /terminated|asked to resign|discharged|dismissed from|fired from/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  // #14 / #21: employee referral -> No.
  // "…please state the employee's name": a name field, not a yes/no -> N/A.
  if (!opts.length && /\breferr(ed|al)\b/i.test(q) && /\bname\b|who referred/i.test(q) && !/how did you|source/i.test(q)) return { value: "N/A" };
  if (/\breferr(ed|al)\b/i.test(q) && /employee|by (a|an|any)\b|current|staff|someone/i.test(q) && !/how did you|source/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  // #15: visa type follow-up -> N/A (permanent resident).
  if (/visa type|type of visa/i.test(q)) return { value: opts.length ? (opts.find((o) => /^(n\/?a|not applicable|none)\b|permanent resident|green card/i.test(o)) ?? "N/A") : "N/A" };
  // #16: outside employment / conflicts -> No.
  if (/outside (employment|business|consulting)|conflict of interest|could conflict|conflicts? with (this role|the company)/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  // #32: payments to health care professionals -> None of the above (software engineer).
  if (/health ?care professional|\bhcps?\b|physician|prescriber/i.test(q) && opts.length) {
    const none = opts.find((o) => /none of the above|^none\b|not applicable|neither/i.test(o));
    if (none) return { value: none };
  }
  // #24: clearance -> None.
  if (/clearance/i.test(q)) {
    if (!opts.length) return /^(do|does|have|are)\b/i.test(q) ? { value: "No" } : { value: "None" };
    const none = opts.find((o) => /^(none|no( active)? clearance|n\/?a|not applicable|i do not (have|hold))/i.test(o.trim()));
    if (none) return { value: none };
    if (yesNo(opts)) return { value: "No" };
  }

  // B2-B4: other countries. He is authorized in the U.S. only and is not relocating abroad.
  if (NON_US.test(q) && !US_MARK.test(q)) {
    if (/^if (you('| a)re|you are) (currently )?(based|located|living|residing)/i.test(q)) return { skip: true };
    if (/authori[sz]|eligible|right to work|legally (able|permitted)|permit/i.test(q) && !/sponsor/i.test(q)) {
      return opts.length ? { value: firstNo(opts) ?? "No" } : { value: "No - I am not authorized to work there. I am a U.S. lawful permanent resident looking for U.S. roles only." };
    }
    if (/sponsor|visa/i.test(q)) return opts.length ? { leave: true } : { value: "I am not authorized to work there. I am a U.S. lawful permanent resident looking for U.S. roles only." };
    if (/relocat|move to|willing to (work|be based)/i.test(q)) return opts.length ? { value: firstNo(opts) ?? "No" } : { value: "No - United States only" };
  }

  // Conditional sponsorship follow-ups and student-visa (OPT/CPT) questions: not applicable to a permanent resident.
  if (/^if (you )?(do )?(require|need)|^if you('re| are) not (authori[sz]ed|eligible)/i.test(q) && /sponsor|authori[sz]ation|visa/i.test(q) && !opts.length) {
    return { value: "Not applicable - I am a U.S. lawful permanent resident (Green Card holder) and do not need sponsorship." };
  }
  if (/\b(OPT|CPT)\b/.test(q) || /stem (opt )?extension|\bf-?1 (visa|status|student)/i.test(q)) {
    if (!opts.length) return { value: "Not applicable - I am a U.S. lawful permanent resident (Green Card holder)." };
    return { value: opts.find((o) => /^(n\/?a|not applicable)\b/i.test(o.trim())) ?? firstNo(opts) ?? "No" };
  }

  // ATS #9-#10: never worked for any government (state/local/federal, SETA, A&AS, SGE, IT exchange).
  if (/government (civilian )?start date|start date.{0,40}government|government.{0,40}(end|separation) date/i.test(q)) return { skip: true };
  if (/state or local government|government entity|\bseta\b|a&as|special government employee|information technology exchange|(employed|worked) (by|for) (the |a )?(u\.?s\.? |federal |state |local )?government|government (employee|official|contracting officer)|civilian or military capacity/i.test(q)) {
    return opts.length ? { value: firstNo(opts) ?? "No" } : { value: "No" };
  }
  // ATS #7: has not bid on programs against this employer.
  // Never served: "Are you transitioning out of the military? If so, when…" is No, not an EEO decline (#57).
  if (/transition(ing)? (out of|from) the military|separating from (the )?military|leaving (active duty|the military)/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };
  if (/(bid|proposal|capture|competition).{0,120}competitor|competitor.{0,120}(bid|proposal|capture)/i.test(q)) return { value: opts.length ? (firstNo(opts) ?? "No") : "No" };

  // ATS #6/#8: export control / U.S. Person. As a U.S. lawful permanent resident he is a U.S. Person.
  if (/export[- ]control|\bu\.?s\.? person\b|\bitar\b|deemed export/i.test(q)) {
    // Workday hides the Yes/No options from us: a "please confirm YES if…" prompt wants Yes, not the status line.
    if (!opts.length) return { value: /confirm|do you (meet|qualify)|are you (a )?u\.?s\.? person|meet (one of )?(these|the) status/i.test(q) ? "Yes" : "U.S. Lawful Permanent Resident (Green Card holder)" };
    if (yesNo(opts)) return { value: /confirm|meet one of|are you (a )?u\.?s\.? person|do you (meet|qualify)/i.test(q) ? "Yes" : "Yes" };
    const pr = opts.find((o) => /permanent resident|green card|\blpr\b/i.test(o) && !/not|non-/i.test(o));
    const person = opts.find((o) => /u\.?s\.? person/i.test(o) && !/\bnot\b|non-/i.test(o));
    return pr ? { value: pr } : person ? { value: person } : null;
  }

  // #21: free-text citizenship / eligibility.
  if (!opts.length && /citizenship|employment eligibility|work (authori[sz]ation|eligibility) status|current work authori[sz]ation/i.test(q)) {
    return { value: "U.S. Lawful Permanent Resident (Green Card holder), authorized to work for any U.S. employer without sponsorship" };
  }
  // #21: "This is a hybrid role in X. Please confirm how you will meet this requirement" -> open to relocate.
  if (/hybrid|on-?site|in[- ]office|office-centric|(working|work|be) (from|in|at) (our|the) [\w ,.-]{0,40}office|days (per|a|each) week.{0,30}office/i.test(q) && /confirm|able to meet|meet this requirement|can you meet|can you commit/i.test(q) && !(NON_US.test(q) && !US_MARK.test(q))) {
    return opts.length ? { value: opts.find((o) => /relocat|yes|able|will/i.test(o) && !/\bnot\b|unable/i.test(o)) ?? "Yes" } : { value: "Yes - I am open to relocating and can meet the hybrid/onsite schedule." };
  }
  // #27: preferred work location from a list -> closest option (Connecticut, remote, anywhere).
  if (opts.length && /preferred (work )?location|location preference|where would you (like|prefer) to work/i.test(q)) {
    const best = opts.find((o) => /connecticut|\bct\b|new haven|hartford/i.test(o)) ?? opts.find((o) => /remote/i.test(o)) ?? opts.find((o) => /any(where)?|no preference|flexible|open/i.test(o)) ?? opts.find((o) => /new york|boston|\bny\b|\bma\b/i.test(o));
    if (best) return { value: best };
  }

  // B13: citizenship-status dropdowns that offer a permanent-resident option.
  if (opts.length && /citizen|permanent resident|citizenship|immigration status|right to work|source of your|authori[sz]ation status|work authori[sz]ation|authori[sz]ation to work|eligibility/i.test(q)) {
    const pr = opts.find((o) => /permanent resident|green card|\blpr\b/i.test(o) && !/\bnot\b|non-/i.test(o));
    if (pr) return { value: pr };
  }
  // B26: country-relative work-authorization dropdowns ("authorized to work … in the country where this role is based").
  if (opts.length && /authori[sz]|work (status|eligibility)|right to work/i.test(q) && !yesNo(opts)) {
    const ok = opts.find((o) => /(authori[sz]ed|eligible) to work/i.test(o) && !/\b(require|sponsor|renewal|not)\b/i.test(o));
    if (ok) return { value: ok };
  }

  // An availability *date* field wants a date, not the word "Immediately": today's date means available now.
  if (/availab\w*\s+date|date of availab|earliest availab|availab\w*\s+(to|for)\s+(begin|start)/i.test(q) && !/government|previous|employment (start|end)/i.test(q) && !opts.length) return { value: today() };
  // B16: start date is "Immediately" (his saved availability), never a date two weeks out.
  if (/date available|available start|start date|when can you (start|begin)|earliest (start|available)|date you (can|could) (start|begin)/i.test(q) && !/government|previous|employment (start|end)/i.test(q) && !opts.length) {
    // A field literally called "... date" is a date picker: today's date means "available now".
    if (/\bdate\b/i.test(q) && q.replace(/[*:]/g, "").trim().length <= 30) return { value: today() };
    return { value: saved("availability") ?? "Immediately" };
  }
  // B15: a startup / small-team story would mislabel Optum/Staples/BMW (not startups); he writes this one.
  if (/start-?up|small (engineering )?team|early[- ]stage company/i.test(q) && /tell|describe|time when|example|share/i.test(q)) return { leave: true };
  // Lyft-style "reside in commutable proximity … or relocate" sentence options.
  if (opts.length && /commut|proximity|reside (within|near)|relocat/i.test(q)) {
    const willing = opts.find((o) => /willing to relocate|will relocate|i (currently )?(reside|live) (within|in|near)/i.test(o) && !/\bnot\b/i.test(o));
    if (willing && !(NON_US.test(q) && !US_MARK.test(q))) return { value: willing };
  }

  // ATS #11: the relocation-locations text box wants places, not "Yes".
  if (/relocat/i.test(q) && /which|what|where|list|type city/i.test(q) && /location|cit(y|ies)|state/i.test(q) && !opts.length) return { value: "Open to relocate anywhere in the US" };
  // Willing to work onsite / hybrid / in the office: Yes (open to relocating within the U.S.).
  if (/\b(able|willing|comfortable|open|prepared|available)\b.{0,25}\b(work(ing)?|be|being|come|coming|report(ing)?|travel|commut(e|ing))\b.{0,60}\b(on-?site|in[- ]office|in[- ]person|hybrid|office|headquarters|hq)\b/i.test(q) && !(NON_US.test(q) && !US_MARK.test(q)) && !/part[- ]?time|weekend|overnight|night shift/i.test(q)) {
    return { value: opts.length ? (opts.find((o) => /^yes\b/i.test(o)) ?? opts.find((o) => /relocat|willing|able/i.test(o) && !/\bnot\b|unable/i.test(o)) ?? "Yes") : "Yes" };
  }
  // "Do you live in one of the following states: …": Yes when Connecticut is listed.
  if (/(live|reside|located|based) (in|within) (one|any) of (the )?(following|these) (u\.?s\.? )?states/i.test(q)) {
    return { value: opts.length ? (opts.find((o) => (/connecticut|\bCT\b/i.test(q) ? /^yes\b/i : /^no\b/i).test(o)) ?? (/connecticut|\bCT\b/i.test(q) ? "Yes" : "No")) : /connecticut|\bCT\b/i.test(q) ? "Yes" : "No" };
  }
  // "Are you currently based in any of these countries?": Yes when the United States is listed.
  if (/(based|located|residing|living|reside|live) in (any|one) of (these|the following|the listed) countr/i.test(q)) {
    const us = opts.find((o) => /^(united states( of america)?|usa|u\.?s\.?a?\.?)$/i.test(o)) ?? opts.find((o) => /united states|\busa\b/i.test(o));
    if (us) return { value: us };
    // The list is not shown (combobox): it is a "Are you based in one of the countries we hire in?" yes/no and he is in the U.S.
    if (yesNo(opts) || !opts.length) return { value: "Yes" };
  }
  // "Are you located in the Dallas Fort Worth area? … No relocation is provided." He lives in New Haven, CT and the role
  // offers no relocation, so the honest answer is No (never Yes from the hybrid/relocation answers).
  if (/\b(are|do) you\b[^?]{0,20}\b(based|located|living|residing|reside|live)\b[^?]{0,10}\b(in|near|within)\b/i.test(q) && /no relocation|relocation (is )?not (provided|offered|available)|not (provide|offer)(ing)? relocation|local candidates only/i.test(q) && !HOME_AREA.test(q)) {
    return { value: opts.length ? (opts.find((o) => /^no\b/i.test(o.trim())) ?? "No") : "No" };
  }
  // Currently based in a specific city outside Connecticut (Los Angeles, Austin, …) is a fact about where he lives today:
  // answer Yes only when the question also offers relocation; otherwise it is his call.
  if (/\b(currently|presently)\b[^?]{0,20}\b(based|located|living|residing|reside|live)\b[^?]{0,10}\b(in|near|within)\b/i.test(q) && !/relocat|willing|open to|or be willing/i.test(q) && !HOME_AREA.test(q) && !US_MARK.test(q) && !(NON_US.test(q) && !US_MARK.test(q)) && /\b(in|near|within)\s+[A-Z][a-z]+/.test(q) && !/united states|\bU\.?S\.?\b|any of|following|these/i.test(q)) {
    return { leave: true, reason: "currently based in a specific city outside Connecticut" };
  }
  // ATS #1 / B17: commute questions. "commute … or relocate" -> Yes (he will relocate within the U.S.).
  if (/commut/i.test(q)) {
    if (/relocat/i.test(q)) return { value: "Yes" };
    if (HOME_AREA.test(q)) return { value: "Yes" };
    // A named onsite site outside Connecticut: his call (distance, schedule).
    // He is open to relocating / commuting anywhere in the U.S. (approved), so a named onsite site is Yes.
    if (/\b(to|of|in|near|from) (the )?[A-Z][a-zA-Z.]+/.test(q) && !(NON_US.test(q) && !US_MARK.test(q))) return { value: "Yes" };
  }

  // B19: "If located in the US, in what city and state do you reside?" -> a place, not "Yes".
  if (/city (and|&|,|\/) ?state|city, state/i.test(q) && !opts.length) {
    const city = saved("city");
    const state = saved("state_region");
    if (city && state) return { value: `${city}, ${state}` };
  }

  // B22: comfortable with the posted range -> Yes (his range is flexible; the band match happens elsewhere).
  if (/comfortable with the (posted |listed )?(salary|pay|compensation) range/i.test(q)) return { value: "Yes" };
  // Salary asked together with an hourly rate: give both from saved answers.
  if (/salary/i.test(q) && /hourly|rate/i.test(q) && !opts.length) {
    const salary = saved("salary_expectation");
    if (salary) return { value: salary };
  }

  // B9: how did you hear -> LinkedIn, else a job board / careers-site option, else a web/search source, else Other.
  if (/how (did )?you (first )?(hear|heard|find|found|learn|learned)|hear(d)? about (us|this|the)|learn about .{0,40}(employer|role|job|position|us)|where did you (first )?(hear|find|see|learn)|^source$|referral source/i.test(q) && !/\breferr(ed|al)\b.*\b(by|employee)\b/i.test(q.replace(/referral source/i, ""))) {
    if (!opts.length) return { value: "LinkedIn" };
    const pickOpt = (re: RegExp) => opts.find((o) => re.test(o));
    const value =
      pickOpt(/linkedin/i) ??
      pickOpt(/job (board|site|posting)|online (job|posting)|indeed|glassdoor|ziprecruiter|handshake/i) ??
      pickOpt(/career(s)? (site|page|website)|company (website|site|page)|careers? website|corporate website|\bwebsite\b/i) ??
      pickOpt(/internet|online|web ?search|google|search engine|social media/i) ??
      pickOpt(/^other\b/i);
    return value ? { value } : null;
  }

  // B11/B12/B27: location / country dropdowns -> US / Connecticut option, else Other when every option is abroad.
  if (opts.length && /location|country|where (do|are) you (live|reside|based|located)|reside/i.test(q) && !/relocat|work location|preferred location/i.test(q)) {
    const state = saved("state_region") ?? "Connecticut";
    const stateRe = new RegExp(`\\b(${state}|${state === "Connecticut" ? "CT" : state})\\b`, "i");
    const usState = opts.find((o) => stateRe.test(o) && !/canada|india|australia/i.test(o));
    if (usState) return { value: usState };
    const us = opts.find((o) => /^(united states( of america)?|usa|u\.s\.a?\.?|us|america)$/i.test(o.trim())) ?? opts.find((o) => /^(united states|usa|u\.s\.)\b/i.test(o.trim()) && !/-|–/.test(o));
    if (us) return { value: us };
    const other = opts.find((o) => /^other\b/i.test(o.trim()));
    if (other && opts.filter((o) => o !== other).every((o) => !US_MARK.test(o) && !stateRe.test(o))) return { value: other };
  }

  return null;
}
