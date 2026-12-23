/**
 * Historical deliveries, dry run (Aashir, December 22, 2026). Reads the five
 * approved columns of a cleaned copy of the owner's sheet and nothing else.
 * Pure code: it runs in the owner's browser first, so a file with a login in it
 * never leaves the computer, and again on the server. Nothing here saves.
 *
 * "Date Delivered" is the day a line was added to the sheet, not proof that a
 * student received anything. It is shown as "Date Added to Sheet". Dates and
 * warranty ends are kept as written and never worked out from each other.
 */
export const COLUMNS = [
  { key: "added", heading: "Date Delivered", label: "Date Added to Sheet" },
  { key: "status", heading: "Status", label: "Status" },
  { key: "warranty", heading: "Warranty ends", label: "Recorded warranty end" },
  { key: "client", heading: "Client", label: "Client, as written" },
  { key: "by", heading: "Delivered By", label: "Delivered by, as written" },
] as const;
export type ColumnKey = (typeof COLUMNS)[number]["key"];

export const MAX_TABS = 5;
export const MAX_ROWS = 5000;
export const MAX_CHARS = 1_000_000;
const MAX_CELL = 80;

/** One line of the sheet, traced by tab and row number. Text is exactly what the sheet says. */
export type SheetRow = { tab: string; row: number } & Record<ColumnKey, string>;
/** Says where, never what: the refused text itself is not repeated anywhere. */
export type Problem = { tab: string; row: number | null; column: string | null; reason: string };

/** Comma separated text with quotes and line breaks inside quotes, the way Google Sheets saves it. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const D = "(?:0?[1-9]|[12]\\d|3[01])";
const Y = "(?:20\\d\\d|\\d\\d)";
const TIME = "(?:[ T,]+\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm)?)?";
/** Shaped like a calendar date, with days, months and years that exist. A date is the only text that may carry this many digits. */
const IS_DATE = new RegExp(`^(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\\.?,?\\s+)?(?:20\\d\\d-${D}-${D}|${D}([/.-])${D}(?:\\1${Y})?|${MONTH}\\s+${D}(?:st|nd|rd|th)?(?:,?\\s+20\\d\\d)?|${D}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+20\\d\\d)?)${TIME}$`, "i");

/** Why a cell may not come in, or null when it is fine. Strict on purpose: a refused name can be typed again, a password cannot be taken back. */
export function refuse(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/[\r\n]/.test(v)) return "has more than one line";
  if (/@/.test(v)) return "looks like an email address or a handle";
  if (/https?:|www\.|:\/\/|\b[a-z0-9-]+\.(?:com|net|org|io|co|me|gg|app|link|ly|shop|us|uk)\b/i.test(v)) return "looks like a link";
  if (/\b(?:pass(?:word)?|pwd?|passcode|pin|login|2fa|otp|code|backup|recovery|secret)\b/i.test(v)) return "mentions a login";
  // "Replaced 12/21/2026" is a word and a date. Every other run of digits is looked at.
  const rest = v.split(/\s+/).filter((w) => !IS_DATE.test(w)).join(" ");
  if (IS_DATE.test(v) || !rest) return null;
  if ((v.match(/\d/g) ?? []).length >= 7 && /\d/.test(rest)) return "looks like a phone number or a code";
  if (/\d{3,}[-./ ]\d{2,}/.test(rest)) return "looks like a phone number or a code";
  if (v.length > MAX_CELL) return "is longer than this column should be";
  for (const w of rest.split(" ")) {
    const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^\w.,'()/&+-]/].filter((k) => k.test(w)).length;
    if (w.length >= 8 && kinds >= 3) return "looks like a password or a code";
    if (/\S[:|;]\S/.test(w)) return "looks like a login and password together";
    if (/^\d{4,}$/.test(w) && !/^20\d\d$/.test(w)) return "looks like a code";
    if (w.length >= 16 && /\d/.test(w) && /[a-z]/i.test(w)) return "looks like a code";
  }
  return null;
}

const letter = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `number ${i + 1}`);
const plain = (h: string) => h.trim().replace(/\s+/g, " ").toLowerCase();

/** Reads one tab. Any problem means no rows: a file is taken whole or not at all. */
export function readTab(tab: string, text: string): { rows: SheetRow[]; empty: number; problems: Problem[] } {
  const stop = (reason: string, column: string | null = null): { rows: SheetRow[]; empty: number; problems: Problem[] } => ({ rows: [], empty: 0, problems: [{ tab, row: null, column, reason }] });
  if (text.length > MAX_CHARS) return stop("The file is too large for these five columns.");
  const lines = parseCsv(text);
  if (!lines.length) return stop("The file is empty.");
  const problems: Problem[] = [];
  const at = new Map<ColumnKey, number>();
  lines[0].forEach((h, i) => {
    const known = COLUMNS.find((c) => plain(c.heading) === plain(h));
    if (!known) {
      // An empty heading is fine only when nothing stands under it.
      if (h.trim() || lines.some((l) => (l[i] ?? "").trim())) problems.push({ tab, row: 1, column: letter(i), reason: "This column is not one of the five allowed headings." });
    } else if (at.has(known.key)) problems.push({ tab, row: 1, column: letter(i), reason: `${known.heading} is there twice.` });
    else at.set(known.key, i);
  });
  for (const c of COLUMNS) if (!at.has(c.key)) problems.push({ tab, row: 1, column: null, reason: `The heading ${c.heading} is missing.` });
  if (lines.length - 1 > MAX_ROWS) problems.push({ tab, row: null, column: null, reason: `More than ${MAX_ROWS} rows.` });
  if (problems.length) return { rows: [], empty: 0, problems };

  const rows: SheetRow[] = [];
  let empty = 0;
  lines.slice(1).forEach((l, i) => {
    const row = i + 2;
    if (l.slice(lines[0].length).some((x) => x.trim())) problems.push({ tab, row, column: null, reason: "Has more cells than there are headings." });
    const r = { tab, row } as SheetRow;
    for (const c of COLUMNS) {
      r[c.key] = l[at.get(c.key)!] ?? "";
      const why = c.key === "status" && knownStatus(r[c.key]) ? null : refuse(r[c.key]);
      if (why) problems.push({ tab, row, column: c.heading, reason: `This cell ${why}.` });
    }
    if (COLUMNS.every((c) => !r[c.key].trim())) empty++;
    else rows.push(r);
  });
  return problems.length ? { rows: [], empty: 0, problems } : { rows, empty, problems: [] };
}

export type DateRead = { day: string | null; why: string | null };
type Order = "month first" | "day first" | null;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?:[ T,].*)?$/;

/** The same with or without a year, because 12/21 already proves which part is the month. */
const NUMERIC_ANY = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](?:\d{4}|\d{2}))?(?:[ T,].*)?$/;

const dayOf = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** 12/21/2026 proves month first for its whole tab. Without proof, or with proof both ways, 03/04 stays unclear. */
export function dateOrder(values: string[]): Order {
  let month = false;
  let day = false;
  for (const v of values) {
    const m = NUMERIC_ANY.exec(v.trim());
    if (!m) continue;
    if (+m[2] > 12 && +m[1] <= 12) month = true;
    if (+m[1] > 12 && +m[2] <= 12) day = true;
  }
  return month === day ? null : month ? "month first" : "day first";
}

export function readDate(value: string, order: Order): DateRead {
  const v = value.trim();
  if (!v) return { day: null, why: "empty" };
  const bad = { day: null, why: "not a date we can read" };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(v);
  if (m) {
    const day = dayOf(+m[1], +m[2], +m[3]);
    return day ? { day, why: null } : bad;
  }
  m = NUMERIC.exec(v);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    if (a <= 12 && b <= 12 && a !== b && !order) return { day: null, why: "day and month could be either way round" };
    const day = a > 12 ? dayOf(y, b, a) : b > 12 || a === b || order === "month first" ? dayOf(y, a, b) : dayOf(y, b, a);
    return day ? { day, why: null } : bad;
  }
  if (/^\d{1,2}[/.-]\d{1,2}$/.test(v)) return { day: null, why: "no year" };
  const word = /^(?:[a-z]{3,9}\.?,?\s+)??([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i.exec(v) ?? null;
  const back = word ? null : /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?(?:,?\s+(\d{4}))?$/i.exec(v);
  const [name, d, y] = word ? [word[1], word[2], word[3]] : back ? [back[2], back[1], back[3]] : ["", "", ""];
  const mon = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  if (!mon) return bad;
  if (!y) return { day: null, why: "no year" };
  const day = dayOf(+y, mon, +d);
  return day ? { day, why: null } : bad;
}

/** Years the owner picked for one tab. Nothing here is worked out by ACCSHOPP. */
export type YearChoice = {
  tab: string;
  added: number | null;
  /** From this row of the sheet on, another year. For a list that crosses New Year. */
  fromRow: number | null;
  fromYear: number | null;
  /** A year, or "after": the first such day on or after the date added. */
  warranty: number | "after" | null;
};

/** Reads a date, and uses the picked year only where the sheet has none. A written year always wins. */
export function readWithYear(value: string, order: Order, year: number | null): DateRead & { picked: boolean } {
  const r = readDate(value, order);
  if (r.why !== "no year" || year === null) return { ...r, picked: false };
  const v = value.trim();
  const y = readDate(/^\d{1,2}[/.-]\d{1,2}$/.test(v) ? `${v}/${year}`.replace(/[.-]/g, "/") : `${v}, ${year}`, order);
  if (y.day) return { ...y, picked: true };
  return { day: null, why: y.why === "not a date we can read" ? "not a day in the year you picked" : y.why, picked: false };
}

/** Further than this from the date added, a warranty end stays unclear. */
export const WARRANTY_FAR_DAYS = 183;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** The first such day on or after the date added. Only when the owner picked that rule. */
function onOrAfter(value: string, order: Order, from: string | null) {
  const plainRead = readWithYear(value, order, null);
  if (plainRead.why !== "no year" || !from) return plainRead;
  const y = Number(from.slice(0, 4));
  const first = readWithYear(value, order, y);
  const next = first.day && first.day >= from ? first : readWithYear(value, order, y + 1);
  // 12/19 beside an added date of 12/20 is more likely a slip than a warranty of a year.
  if (next.day && daysBetween(from, next.day) > WARRANTY_FAR_DAYS) return { day: null, why: "the next such day is over six months later, so check it", picked: false };
  return next;
}

/** 12/30 beside 1/2 with no years: the list may cross New Year here. Said, never acted on. */
const monthOf = (value: string, order: Order) => {
  const r = readWithYear(value, order, 2024);
  return r.picked && r.day ? Number(r.day.slice(5, 7)) : null;
};

export const STATUSES = ["Delivered", "Replaced", "Returned", "Refunded", "Pending"] as const;
/** The sheet writes "🟢 Delivered". A picture before or after the word is ignored for reading only: the original text is what is kept and shown. */
export const knownStatus = (s: string) => {
  const word = s.replace(/^[\p{So}\uFE0F\u200D\s]+|[\p{So}\uFE0F\u200D\s]+$/gu, "").toLowerCase();
  return STATUSES.find((k) => k.toLowerCase() === word) ?? null;
};

/** A bulk order as the match needs it. No money. */
export type OrderRef = { id: string; buyer: string; soldDay: string; units: number };
/** A unit ACCSHOPP already has a recorded handover for. */
export type UnitRef = { id: string; orderId: string | null; handedOverDay: string };
export type RowRef = { tab: string; row: number };

export type DryRun = {
  tabs: { tab: string; rows: number; empty: number; order: Order }[];
  read: number;
  /** Dates that got their year from the owner's choice. */
  picked: { added: number; warranty: number };
  span: { from: string; to: string } | null;
  mayCrossYear: RowRef[];
  afterToday: RowRef[];
  /** Each line as written and as read, up to LINES_SHOWN. */
  lines: { tab: string; row: number; added: string; addedDay: string | null; warranty: string; warrantyDay: string | null; status: string; by: string }[];
  ready: number;
  statuses: { text: string; rows: number; known: boolean; readAs: string | null }[];
  noClient: RowRef[];
  unclearAdded: (RowRef & { why: string })[];
  unclearWarranty: (RowRef & { why: string })[];
  warrantyBeforeAdded: RowRef[];
  repeats: RowRef[][];
  maybeInAccshopp: (RowRef & { units: number })[];
  suggested: { order: OrderRef; rows: RowRef[]; over: number; short: number }[];
  severalOrders: (RowRef & { orders: number })[];
  noOrder: RowRef[];
};

/** An order is offered for a line added on its day or in the 30 days after it. */
export const ORDER_WINDOW_DAYS = 30;
export const LINES_SHOWN = 500;

export function dryRun(tabs: { tab: string; rows: SheetRow[]; empty: number }[], orders: OrderRef[], units: UnitRef[], years: YearChoice[] = [], today: string | null = null): DryRun {
  const out: DryRun = { tabs: [], read: 0, picked: { added: 0, warranty: 0 }, span: null, mayCrossYear: [], afterToday: [], lines: [], ready: 0, statuses: [], noClient: [], unclearAdded: [], unclearWarranty: [], warrantyBeforeAdded: [], repeats: [], maybeInAccshopp: [], suggested: [], severalOrders: [], noOrder: [] };
  const statuses = new Map<string, number>();
  const same = new Map<string, RowRef[]>();
  const taken = new Map<string, RowRef[]>();
  for (const t of tabs) {
    const order = dateOrder(t.rows.flatMap((r) => [r.added, r.warranty]));
    out.tabs.push({ tab: t.tab, rows: t.rows.length, empty: t.empty, order });
    const pick = years.find((y) => y.tab === t.tab);
    let before: number | null = null;
    for (const r of t.rows) {
      const ref = { tab: r.tab, row: r.row };
      out.read++;
      const later = pick?.fromRow != null && r.row >= pick.fromRow;
      const added = readWithYear(r.added, order, (later ? pick?.fromYear : pick?.added) ?? null);
      const warranty = pick?.warranty === "after" ? onOrAfter(r.warranty, order, added.day) : readWithYear(r.warranty, order, pick?.warranty ?? null);
      if (added.picked) out.picked.added++;
      if (warranty.picked) out.picked.warranty++;
      const month = monthOf(r.added, order);
      if (month && before && Math.abs(month - before) >= 9) out.mayCrossYear.push(ref);
      before = month ?? before;
      if (added.day) out.span = { from: !out.span || added.day < out.span.from ? added.day : out.span.from, to: !out.span || added.day > out.span.to ? added.day : out.span.to };
      if (added.day && today && added.day > today) out.afterToday.push(ref);
      if (out.lines.length < LINES_SHOWN) out.lines.push({ ...ref, added: r.added, addedDay: added.day, warranty: r.warranty, warrantyDay: warranty.day, status: r.status, by: r.by });
      const status = r.status.trim() || "(empty)";
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
      if (!r.client.trim()) out.noClient.push(ref);
      if (added.why) out.unclearAdded.push({ ...ref, why: added.why });
      if (warranty.why) out.unclearWarranty.push({ ...ref, why: warranty.why });
      if (added.day && warranty.day && warranty.day < added.day) out.warrantyBeforeAdded.push(ref);
      if (r.client.trim() && r.added.trim()) {
        const k = JSON.stringify([added.day ?? r.added.trim(), plain(r.client), plain(r.status)]);
        same.set(k, [...(same.get(k) ?? []), ref]);
      }
      if (added.day && knownStatus(r.status)) out.ready++;
      if (!added.day) continue;
      const near = units.filter((u) => Math.abs(daysBetween(u.handedOverDay, added.day!)) <= 1).length;
      if (near) out.maybeInAccshopp.push({ ...ref, units: near });
      const fits = orders.filter((o) => o.soldDay <= added.day! && daysBetween(o.soldDay, added.day!) <= ORDER_WINDOW_DAYS);
      if (fits.length === 1) taken.set(fits[0].id, [...(taken.get(fits[0].id) ?? []), ref]);
      else if (fits.length) out.severalOrders.push({ ...ref, orders: fits.length });
      else out.noOrder.push(ref);
    }
  }
  out.statuses = [...statuses].map(([text, rows]) => ({ text, rows, known: !!knownStatus(text), readAs: knownStatus(text) })).sort((a, b) => b.rows - a.rows);
  out.repeats = [...same.values()].filter((g) => g.length > 1);
  // Nothing is attached past an order's own number of units.
  out.suggested = orders.map((order) => {
    const rows = taken.get(order.id) ?? [];
    return { order, rows: rows.slice(0, order.units), over: Math.max(0, rows.length - order.units), short: Math.max(0, order.units - rows.length) };
  });
  return out;
}
