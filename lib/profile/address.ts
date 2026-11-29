import type { AnswerRecord } from "@/lib/domain";

const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska",
  NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio",
  OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas",
  UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** "14 Vine St - 2, New Haven, CT 06519" -> street, city, state, ZIP. Null when it is not a full US address. */
export function splitUsAddress(value: string): { street: string; city: string; state: string; zip: string } | null {
  const m = value.trim().match(/^(.+?),\s*([A-Za-z .'-]+?),\s*([A-Za-z]{2}|[A-Za-z ]{4,})\.?\s+(\d{5})(?:-\d{4})?(?:,?\s*(?:usa|us|united states))?$/i);
  if (!m) return null;
  const code = m[3].trim().toUpperCase();
  const state = STATES[code] ?? Object.values(STATES).find((s) => s.toLowerCase() === m[3].trim().toLowerCase());
  if (!state) return null;
  return { street: m[1].trim(), city: titleCase(m[2].trim()), state, zip: m[4] };
}

/** When a full address is typed into one field, also fill city / state / ZIP / location so every form gets them. */
export function normalizeAddressAnswers(items: AnswerRecord[]): AnswerRecord[] {
  const out = [...items];
  for (const item of items) {
    if (!/address/i.test(item.key) && !/address/i.test(item.question)) continue;
    const parts = splitUsAddress(item.answer);
    if (!parts) continue;
    item.answer = parts.street;
    const add = (key: string, question: string, answer: string) => {
      if (!out.some((o) => o.key === key)) out.push({ key, question, answer });
    };
    add("city", "City", parts.city);
    add("state_region", "State", parts.state);
    add("postal_code", "ZIP / postal code", parts.zip);
    add("location", "Current location (city, state)", `${parts.city}, ${parts.state}, United States`);
  }
  return out;
}
