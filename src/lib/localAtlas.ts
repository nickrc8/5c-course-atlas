import type { AreaInfo, Campus, Course } from "../types";
import { coursesConflict, fmtMeetings, fmtTime } from "./time";

/**
 * Offline fallback for Ask Atlas. This is NOT a language model: it is a rule-based parser that
 * turns a request into lookups and filters over the real, loaded course data. It is used when the
 * Edge Function (Claude) is not configured or unreachable. Every course it returns is a real
 * section from the loaded term, and every fact it states (times, seats, professor, credits) is
 * read from that section.
 */

export interface AtlasContext {
  college: Campus | null;
  majors: string[];
  minors: string[];
  unmetTitles: string[];
  unmetAreas: string[];
  scheduleIds: string[];
  blocks: { days: string[]; start: number; end: number }[];
  termKey: string;
}

export interface LocalAnswer { text: string; ids: string[] }

const STOP = new Set(("a an the and or of for to in on at me my i find show give want need looking class classes course courses some any that this with without " +
  "doesn't dont don't does not no clash clashes conflict conflicts schedule fits fit what which are is there open seat seats prereq prereqs prerequisite prerequisites " +
  "after before between morning afternoon evening upper division level lower avoid exclude intro introductory only please can could would like have has " +
  "tu th tue tues thu thurs thur tuesday thursday monday wednesday friday mon wed fri mwf tth unmet requirement requirements electives elective humanities " +
  "social science sciences quantitative writing arts fine " +
  // question words and filler a student types that say nothing about the course itself
  "about does do did who whom whose how why when where what's whats teach teaches teaching taught professor prof dr instructor good best great take taking took tell " +
  "time times meet meets meeting credit credits unit units easy chill non major majors minor minors help recommend recommendation recommendations suggest suggestion " +
  "interesting fun cool really kind sort something stuff topic topics focused focus related also just maybe other more less than then should will it its it's be been " +
  "was were am im i'm you your get got know think anything everything offered offer offering semester term spring fall next these those them they their here still yet " +
  "ok okay hey hi thanks thank lol gonna wanna so but if as by from up out all one two list final finals exam exams workload hard difficult grading grade grades " +
  "homework syllabus rating ratings review reviews gpa college colleges campus student students info information details detail section sections there's " +
  "any can not you are has had his her our see way lot bit day yes who how get non much many also lab labs currently right now today end ends ending start starts starting gen ed eds noon midnight am pm option options choice choices tho though around").split(/\s+/));
const isStop = (w: string) => STOP.has(w) || (w.endsWith("s") && STOP.has(w.slice(0, -1)));

const CONCEPTS: { re: RegExp; label: string; areas: string[] }[] = [
  { re: /\bhumanit(?:y|ies)\b/, label: "humanities", areas: ["5HUM", "2LT", "3LIT", "3PHI", "3REL", "1A1", "1A3"] },
  { re: /\bsocial sciences?\b|\bsocial\/behavioral\b/, label: "social science", areas: ["5SOC", "2SS", "3PSY", "3HGE", "1A2"] },
  { re: /\bnatural sciences?\b|\bnat(?:ural)? sci\b|\blab science\b/, label: "natural science", areas: ["5NAT", "2NS", "3SCI", "3LAB", "1A4"] },
  { re: /\bquant(?:itative)?\b|\bmath(?:ematical)? reasoning\b/, label: "quantitative reasoning", areas: ["5QUA", "2MTH", "3MAT", "1A5"] },
  { re: /\bfine arts?\b|\bcreative\b|\bperformance\b/, label: "fine arts", areas: ["2FA", "1A6", "5HUM"] },
  { re: /\bwriting[- ]intensive\b|\bwriting requirement\b/, label: "writing intensive", areas: ["5WRI", "1WIR", "4WRT"] },
];

/** Nicknames students use for departments. Each maps to real department codes in the data. */
const DEPT_ALIASES: [RegExp, string[]][] = [
  [/\bgov(?:t|ernment)?\b|\bpoli(?:tical)?[- ]?sci(?:ence)?\b|\bpolisci\b|\bpolitics\b/, ["GOVT", "POLI", "POST"]],
  [/\becon(?:omics)?\b/, ["ECON"]],
  [/\bpsych(?:ology)?\b/, ["PSYC"]],
  [/\bcs\b|\bcomp[- ]?sci\b|\bcomputer science\b/, ["CSCI"]],
  [/\bbio(?:logy)?\b/, ["BIOL"]],
  [/\bchem(?:istry)?\b/, ["CHEM"]],
  [/\bmaths?\b|\bmathematics\b/, ["MATH"]],
  [/\bphil(?:o|osophy)?\b/, ["PHIL"]],
  [/\benglish\b/, ["ENGL"]],
  [/\bsoc(?:iology)?\b/, ["SOC"]],
  [/\banthro(?:pology)?\b/, ["ANTH"]],
  [/\bneuro(?:science)?\b/, ["NEUR"]],
  [/\bir\b|\binternational relations\b/, ["IR"]],
  [/\bppe\b/, ["PPE"]],
  [/\bpublic policy\b/, ["PPA"]],
  [/\btheat(?:er|re)\b/, ["THEA"]],
  [/\blinguistics\b/, ["LGCS"]],
  [/\bstudio art\b/, ["ART"]],
];

/** Short forms students type in course codes ("cs 62", "gov 101"). */
const CODE_ALIAS: Record<string, string> = {
  cs: "CSCI", gov: "GOVT", econ: "ECON", psych: "PSYC", psy: "PSYC", bio: "BIOL", chem: "CHEM", phil: "PHIL", hist: "HIST", engl: "ENGL",
  span: "SPAN", anth: "ANTH", phys: "PHYS", thea: "THEA", mus: "MUS", neur: "NEUR",
};
// words that look like department codes but are normal English before a number ("after 11", "at 2")
const NOT_CODE = new Set(["after", "before", "at", "by", "until", "til", "till", "around", "from", "to", "is", "in", "on", "under", "over", "than", "and", "or", "the", "id", "pe", "ea", "ms", "sci", "test", "lit", "core", "hum"]);

const DAY_PATTERNS: { re: RegExp; days: string[] }[] = [
  { re: /\btu\/?th\b|\bt\/?th\b|\btth\b|\btues(?:day)?s?\s*(?:\/|and|&|,)?\s*thu(?:rs(?:day)?)?s?\b/, days: ["T", "R"] },
  { re: /\bm\/?w\/?f\b|\bmwf\b|\bmon(?:day)?s?\s*(?:\/|and|&|,)?\s*wed(?:nesday)?s?\s*(?:\/|and|&|,)?\s*fri(?:day)?s?\b/, days: ["M", "W", "F"] },
  { re: /\bm\/?w\b|\bmon(?:day)?s?\s*(?:\/|and|&|,)?\s*wed(?:nesday)?s?\b/, days: ["M", "W"] },
];
const SINGLE_DAYS: [RegExp, string][] = [
  [/\bmon(?:day)?s?\b/, "M"], [/\btue(?:s|sday)?s?\b/, "T"], [/\bwed(?:nesday)?s?\b/, "W"], [/\bthu(?:r|rs|rsday)?s?\b/, "R"], [/\bfri(?:day)?s?\b/, "F"],
];

/** Things students ask about that the Hyperschedule data does not contain. Said plainly instead of guessed. */
const NOT_IN_DATA: [RegExp, string][] = [
  [/\bfinals?\b|\bexams?\b|\bmidterms?\b/, "exams"],
  [/\bgrad(?:ing|es?)\b|\bgpa\b|\bcurve\b/, "grading"],
  [/\bworkload\b|\bhomework\b|\bhard\b|\bdifficult\b|\bpapers?\b/, "workload"],
  [/\bratings?\b|\breviews?\b|\brate my\b|\bgood prof(?:essor)?s?\b|\bbest prof(?:essor)?s?\b/, "professor ratings"],
  [/\bsyllabus\b|\breading list\b/, "syllabi"],
];

function hourToMin(h: number, mer: string | undefined, minute = 0): number {
  let hh = h;
  if (mer === "pm" && hh < 12) hh += 12;
  else if (mer === "am" && hh === 12) hh = 0;
  else if (!mer) { if (hh >= 1 && hh <= 7) hh += 12; } // "after 2" means 2 PM; "after 11" means 11 AM
  return hh * 60 + minute;
}
function parseClock(s: string): number | null {
  if (/\bnoon\b/.test(s)) return 12 * 60;
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/.exec(s);
  if (!m) return null;
  const mer = m[3]?.startsWith("a") ? "am" : m[3]?.startsWith("p") ? "pm" : undefined;
  return hourToMin(Number(m[1]), mer, m[2] ? Number(m[2]) : 0);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stem = (w: string) =>
  w.length > 4 && w.endsWith("ies") ? w.slice(0, -3) + "y"
    : w.length > 4 && /(?:ches|shes|sses|xes)$/.test(w) ? w.slice(0, -2)
      : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
// whole words plus common endings: "climate" finds "climates", but "basket" does not find "basketball"
const wordRe = (w: string) => new RegExp(`\\b(?:${esc(w)}|${esc(stem(w))})(?:s|es|ies|ing|ed|al|ic|ics|y)?\\b`);

/** International-relations topics taught inside government and politics departments ("Int'l Pol Economy", "The New Cold War"). */
const IR_TITLE = /\bint'?l\b|\bintl\b|\binternat\w*|\bglobal\w*|\bforeign\b|\bworld\b|\bcold war\b|\bsecurity\b|\bdiplomac\w*/i;
const GOV_DEPTS = ["GOVT", "POLI", "POST"];
export const isIRish = (c: Course) => c.dept === "IR" || (GOV_DEPTS.includes(c.dept) && IR_TITLE.test(c.title));

interface Index { vocab: Set<string>; profIndex: Map<string, string[]>; termDepts: Set<string>; byLen: Map<number, string[]> }
const indexCache = new WeakMap<Course[], Index>();
function indexFor(courses: Course[]): Index {
  const hit = indexCache.get(courses);
  if (hit) return hit;
  const profIndex = new Map<string, string[]>();
  const vocab = new Set<string>();
  for (const c of courses) {
    for (const n of c.instructors) {
      const last = n.toLowerCase().split(/\s+/).pop()!.replace(/[^a-z'-]/g, "");
      if (last.length >= 3) profIndex.set(last, [...new Set([...(profIndex.get(last) || []), n])]);
    }
    for (const w of `${c.title} ${c.description}`.toLowerCase().match(/[a-z']+/g) || []) vocab.add(w);
  }
  const byLen = new Map<number, string[]>();
  for (const w of vocab) byLen.set(w.length, [...(byLen.get(w.length) || []), w]);
  const idx = { vocab, profIndex, termDepts: new Set(courses.map((c) => c.dept)), byLen };
  indexCache.set(courses, idx);
  return idx;
}

/** Department codes named in a piece of text: nicknames, full names from the data, or a bare code. */
function deptsIn(s: string, areas: AreaInfo[], idx: Index): string[] {
  const out = new Set<string>();
  let t = CONCEPTS.reduce((x, c) => x.replace(new RegExp(c.re.source, "g"), " "), s);
  for (const [re, codes] of DEPT_ALIASES) if (re.test(t)) { codes.filter((d) => idx.termDepts.has(d)).forEach((d) => out.add(d)); t = t.replace(new RegExp(re.source, "g"), " "); }
  // full department names from the data ("asian american studies", "music", "spanish")
  const names = areas
    .filter((a) => !/^\d/.test(a.area) && idx.termDepts.has(a.area))
    .map((a) => ({ code: a.area, name: a.description.toLowerCase().replace(/&/g, "and") }))
    .filter((a) => /^[a-z' ]+$/.test(a.name) && a.name.length >= 3)
    .sort((a, b) => b.name.length - a.name.length);
  for (const a of names) {
    const re = new RegExp(`\\b${esc(a.name)}\\b`);
    if (re.test(t)) { out.add(a.code); t = t.replace(re, " "); }
  }
  // a bare department code typed on its own: "ECON classes", "any POST classes"
  for (const w of t.match(/[a-z]+/g) || []) if (w.length >= 3 && idx.termDepts.has(w.toUpperCase()) && !idx.vocab.has(w)) out.add(w.toUpperCase());
  return [...out];
}

/** One line of plain facts about a section, all read from the data. */
function describe(c: Course): string {
  const who = c.instructors.length ? c.instructors.join(", ") : "Instructor TBA";
  const where = [...new Set(c.meetings.map((m) => m.loc).filter(Boolean))].join(", ");
  const seats = c.status === "C" ? "closed" : `${c.openSeats} of ${c.seatsTotal} seats open`;
  const bits = [who, fmtMeetings(c), where, seats, `${c.credits} credit${c.credits === 1 ? "" : "s"}`];
  if (c.prereq) bits.push("description mentions a prerequisite or permission");
  return `${c.code}-${String(c.section).padStart(2, "0")}, ${c.title}\n   ${bits.filter(Boolean).join(" · ")}`;
}

const onePerCourse = (list: Course[]) => {
  const seen = new Set<string>();
  return list.filter((c) => (seen.has(c.courseKey) ? false : (seen.add(c.courseKey), true)));
};
const openFirst = (list: Course[]) => list.filter((c) => c.isOpen).concat(list.filter((c) => !c.isOpen));

interface Extra { preds: ((c: Course) => boolean)[]; notes: string[] }
type OneAnswer = LocalAnswer & { top: Course[] };

function answerOne(question: string, courses: Course[], areas: AreaInfo[], ctx: AtlasContext, extra: Extra = { preds: [], notes: [] }): OneAnswer {
  const q = question.toLowerCase().replace(/[’‘]/g, "'");
  const notes: string[] = [...extra.notes];
  const preds: ((c: Course) => boolean)[] = [...extra.preds];
  const used = new Set<string>(); // words already understood, so they are not reused as topic keywords
  const useWords = (s: string) => (s.match(/[a-z']+/g) || []).forEach((w) => used.add(w));
  const idx = indexFor(courses);
  const { termDepts, vocab, profIndex } = idx;

  // ---------- course codes: "ECON 52", "gov 101", "csci062" ----------
  const codeHits: { dept: string; num: number; suffix: string; label: string }[] = [];
  for (const m of q.matchAll(/\b([a-z]{2,5})\s?-?\s?(\d{1,3})([a-z]{0,2})\b/g)) {
    const raw = m[1];
    if (NOT_CODE.has(raw)) continue;
    const dept = CODE_ALIAS[raw] || raw.toUpperCase();
    if (!termDepts.has(dept)) continue;
    if (/^(am|pm)$/.test(m[3])) continue; // "at 10am"
    const num = Number(m[2]);
    codeHits.push({ dept, num, suffix: m[3].toUpperCase(), label: `${dept} ${String(num).padStart(3, "0")}${m[3].toUpperCase()}` });
    useWords(m[0]);
  }
  const codeMatches = codeHits.length
    ? courses.filter((c) => codeHits.some((h) => c.dept === h.dept && c.num === h.num && (!h.suffix || c.suffix.toUpperCase() === h.suffix)))
    : [];

  // ---------- professors: "Professor Pitney", "classes taught by Lee", or a surname that is not an ordinary word ----------
  const afterTrigger = new Set<string>();
  for (const m of q.matchAll(/\b(?:prof(?:essor)?|dr|taught by|teach(?:es|ing)? by|instructor)\.?\s+([a-z'-]+)(?:\s+([a-z'-]+))?/g)) {
    afterTrigger.add(m[1]);
    if (m[2]) afterTrigger.add(m[2]);
  }
  const profWords = (q.match(/[a-z'-]+/g) || []).filter((w) => profIndex.has(w) && !isStop(w) && (afterTrigger.has(w) || !vocab.has(w)));
  const profNames = [...new Set(profWords.flatMap((w) => profIndex.get(w)!))];
  profWords.forEach((w) => used.add(w));
  const missingProf = [...afterTrigger].filter((w) => !profIndex.has(w) && !isStop(w) && w.length >= 3 && !termDepts.has(w.toUpperCase()));
  missingProf.forEach((w) => used.add(w));
  if (profNames.length) notes.push(`taught by ${profNames.join(" or ")}`);

  // ---------- intro / upper division ----------
  const avoidIntro = /(?:avoid|exclude|no|skip|without|not)\s+(?:(?:the|a|an)\s+)?intro(?:ductory)?(?:\s+level)?\s*([a-z\s,/&]*?)(?:\.|\?|$|\bclasses\b|\bcourses\b)/.exec(q);
  const upper = /\b(?:upper[- ]division|advanced|upper[- ]level)\b/.test(q);
  if (avoidIntro) {
    const d = deptsIn(avoidIntro[1], areas, idx);
    useWords(avoidIntro[0]);
    if (d.length) { preds.push((c) => !(c.intro && d.includes(c.dept))); notes.push(`no intro ${d.join("/")}`); }
    else { preds.push((c) => !c.intro); notes.push("not intro-level"); }
  }
  if (upper) { preds.push((c) => !c.intro); notes.push("upper-division (number 100+, not intro-titled)"); useWords("advanced"); }
  else if (!avoidIntro && /\bintro(?:ductory)?\b|\bbeginners?\b/.test(q)) { preds.push((c) => c.intro); notes.push("intro-level"); used.add("beginner"); used.add("beginners"); }

  // ---------- things to leave out: "no Friday", "nothing before 11", "no mornings" ----------
  // Handled first and removed, so the rules below don't read them as something wanted.
  let wanted = q;
  const NO = String.raw`\b(?:no|not|nothing|never|without|avoid(?:ing)?|skip|except|don'?t|doesn'?t)\s+(?:(?:want|any|a|the|class(?:es)?|courses?|on|in|that|start(?:s|ing)?|meet(?:s|ing)?|early)\s+){0,4}`;
  const DAY = String.raw`(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri)(?:days?)?\b`;
  const take = (re: RegExp, use: (m: RegExpExecArray) => void) => {
    for (const m of [...wanted.matchAll(re)]) { use(m as RegExpExecArray); useWords(m[0]); wanted = wanted.replace(m[0], " "); }
  };
  const offDays = new Set<string>();
  const addDays = (text: string) => {
    for (const d of text.match(new RegExp(DAY, "g")) || []) offDays.add(d.startsWith("th") ? "R" : d.startsWith("tu") ? "T" : d[0].toUpperCase());
  };
  take(new RegExp(`${NO}(${DAY}(?:\\s*(?:,|/|and|or)\\s*${DAY})*)`, "g"), (m) => addDays(m[1]));
  take(new RegExp(`(${DAY})[- ](?:off|free)\\b`, "g"), (m) => addDays(m[1]));
  if (offDays.size) {
    preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.every((x) => !offDays.has(x))));
    notes.push(`no ${[...offDays].join("")} meetings`);
  }
  const startsFrom = (t: number) => { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.length === 0 || m.start >= t)); notes.push(`starts at or after ${fmtTime(t)}`); };
  const endsBy = (t: number) => { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.length === 0 || m.end <= t)); notes.push(`ends by ${fmtTime(t)}`); };
  const CLOCK = String.raw`((?:\d{1,2})(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon)`;
  // also "no history classes before 11", but not "no prereq classes after 11", where the "no" is about prereqs
  const NO_CLASSES = String.raw`\b(?:no|not any)\s+(?:(?!prereq|intro|clash|conflict)[a-z]+\s+){0,2}(?:class(?:es)?|courses?)\s+(?:(?:that|start(?:s|ing)?|meet(?:s|ing)?)\s+){0,2}`;
  take(new RegExp(`(?:${NO}|${NO_CLASSES})(before|after)\\s+${CLOCK}`, "g"), (m) => { const t = parseClock(m[2]); if (t !== null) (m[1] === "before" ? startsFrom : endsBy)(t); });
  take(new RegExp(`${NO}(morning|afternoon|evening|night)s?\\b`, "g"), (m) => {
    if (m[1] === "morning") startsFrom(/\bearly\b/.test(m[0]) ? 10 * 60 : 12 * 60);
    else endsBy(m[1] === "afternoon" ? 12 * 60 + 15 : 17 * 60);
  });

  // ---------- days ----------
  let days: string[] | null = null;
  for (const p of DAY_PATTERNS) if (p.re.test(wanted)) { days = p.days; break; }
  if (!days) {
    const found = SINGLE_DAYS.filter(([re]) => re.test(wanted)).map(([, d]) => d);
    if (found.length) days = found;
  }
  if (days) {
    const d = days;
    preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.every((x) => d.includes(x))));
    notes.push(`meets only ${days.join("")}`);
  }

  // ---------- times ----------
  const after = /\bafter\s+((?:\d{1,2})(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon)/.exec(wanted);
  const before = /\b(?:before|by)\s+((?:\d{1,2})(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon)/.exec(wanted);
  if (after) { const t = parseClock(after[1]); if (t !== null) startsFrom(t); }
  if (before) { const t = parseClock(before[1]); if (t !== null) endsBy(t); }
  take(new RegExp(`${NO}early\\b(?:\\s+(?:class(?:es)?|courses?|ones?))?`, "g"), () => startsFrom(10 * 60));
  take(new RegExp(`\\bbetween\\s+${CLOCK}\\s*(?:and|to|-)\\s*${CLOCK}`, "g"), (m) => {
    const from = parseClock(m[1]), to = parseClock(m[2]);
    if (from !== null && to !== null && from < to) { startsFrom(from); endsBy(to); }
  });
  take(/\b(?:isn'?t|aren'?t|not)\s+(?:closed|full)\b/g, () => { preds.push((c) => c.isOpen); notes.push("open seats"); });
  take(/\bhalf[- ](?:credit|course)s?\b/g, () => { preds.push((c) => c.courseCredit === 0.5); notes.push("half-credit"); });
  const SCHOOL = String.raw`(?:pomona|pitzer|scripps|harvey mudd|mudd|hmc|cmc|claremont mckenna)\b`;
  const offCampus = new Set<Campus>();
  take(new RegExp(`\\b(?:not|no|except|outside(?: of)?|excluding|without|avoid|skip)\\s+(?:(?:at|from|on|in|any)\\s+){0,2}(${SCHOOL}(?:\\s*(?:,|/|and|or|nor)\\s*${SCHOOL})*)`, "g"), (m) => {
    for (const n of m[1].match(new RegExp(SCHOOL, "g")) || [])
      offCampus.add(n === "pomona" ? "PO" : n === "pitzer" ? "PZ" : n === "scripps" ? "SC" : n === "cmc" || n === "claremont mckenna" ? "CM" : "HM");
  });
  if (offCampus.size) { preds.push((c) => !offCampus.has(c.campus)); notes.push(`not at ${[...offCampus].join("/")}`); }

  const at = !after && !before ? /\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\d{1,2}:\d{2})/.exec(wanted) : null;
  if (at) { const t = parseClock(at[1]); if (t !== null) { preds.push((c) => c.hasTimes && c.meetings.some((m) => m.days.length > 0 && Math.abs(m.start - t) <= 15)); notes.push(`starts around ${fmtTime(t)}`); } }
  if (/\bmornings?\b/.test(wanted) && !after && !before) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.end <= 12 * 60 + 15)); notes.push("morning"); }
  if (/\bafternoons?\b/.test(wanted) && !after && !before) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.start >= 12 * 60)); notes.push("afternoon"); }
  if (/\bevenings?\b|\bat night\b|\bnight classes\b/.test(wanted)) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.start >= 17 * 60)); notes.push("evening"); used.add("night"); }

  // ---------- seats / prereqs / clashes ----------
  const lookupQuestion = /\bwho\b|\bwhen\b|\bwhere\b|\bwhat time\b|\bhow many\b|\bcredits?\b|\bis (?:it|that|there|.{1,30}) (?:still )?open\b|\btell me about\b|\bmeets?\b|\bteach/.test(q);
  if (/\bopen\b|\bseats?\b|\bavailable\b|\bnot full\b/.test(q) && !(lookupQuestion && (codeMatches.length || profNames.length))) {
    preds.push((c) => c.isOpen); notes.push("open seats"); used.add("available"); used.add("full");
  }
  if (/\bno[- ]prereqs?\b|\bwithout prereq|\bno prerequisites?\b|\bwith no prereq/.test(q)) {
    preds.push((c) => !!c.description.trim() && !c.prereq); notes.push("no prerequisite language in the description");
  }
  if (/(?:doesn'?t|does not|don'?t|without|no|avoid)\s+(?:clash|conflict)|\bnot (?:clash|conflict)|\bfits? (?:in )?(?:with )?my schedule\b|\bno conflicts?\b|\bwork with my schedule\b/.test(q)) {
    const sched = courses.filter((c) => ctx.scheduleIds.includes(c.id));
    preds.push((c) => !sched.some((s) => coursesConflict(c, s)) && !ctx.scheduleIds.includes(c.id));
    notes.push(sched.length ? "no clash with your schedule" : "no clash (your schedule is empty)");
  }

  // ---------- campus ----------
  const campuses: Campus[] = [];
  if (/\bpomona\b/.test(wanted)) campuses.push("PO");
  if (/\bpitzer\b/.test(wanted)) campuses.push("PZ");
  if (/\bscripps\b/.test(wanted)) campuses.push("SC");
  if (/\bmudd\b|\bhmc\b|\bharvey\b/.test(wanted)) campuses.push("HM");
  if (/\bcmc\b|claremont mckenna/.test(wanted)) campuses.push("CM");
  ["pomona", "pitzer", "scripps", "mudd", "hmc", "harvey", "cmc", "claremont", "mckenna", "5c", "5cs"].forEach((w) => used.add(w));
  if (campuses.length) { preds.push((c) => campuses.includes(c.campus)); notes.push(`at ${campuses.join("/")}`); }

  // ---------- requirement areas ----------
  const wantAreas = new Set<string>();
  for (const c of CONCEPTS) if (c.re.test(q)) { c.areas.forEach((a) => wantAreas.add(a)); notes.push(c.label); useWords(q.match(c.re)![0]); }
  const wantsReqs = /\bunmet\b|\bmy requirements?\b|\bfit(?:s)? my (?:\w+ )?requirements?\b|\bgen ?eds?\b|\bgeneral ed(?:ucation)?\b/.test(q);
  if (wantsReqs) ["unmet", "general", "education", "gened", "geneds"].forEach((w) => used.add(w));
  if (wantsReqs && ctx.unmetAreas.length) { ctx.unmetAreas.forEach((a) => wantAreas.add(a)); notes.push("your unmet requirements"); }
  if (wantAreas.size) preds.push((c) => c.areas.some((a) => wantAreas.has(a)));

  // ---------- "easy" ----------
  const easy = /\beasy\b|\bchill\b|\blight\b|\bless work\b|\bnot (?:too )?hard\b|\bgpa booster\b/.test(q);
  if (easy) {
    preds.push((c) => c.isOpen && c.hasTimes && !!c.description.trim() && !c.prereq && !c.senior);
    notes.push("“easy” = open, no prerequisite language, light weekly class time (not a workload rating)");
    used.add("light");
  }

  // ---------- departments (soft: dropped if it would hide every topic match) ----------
  const deptSource = q.replace(avoidIntro?.[0] || "§", " ");
  const depts = codeMatches.length || profNames.length ? [] : deptsIn(deptSource, areas, idx);
  const qWords = new Set(q.match(/[a-z]+/g) || []);
  const deptWords: string[] = []; // the words the student used for the department, reused as topics if the department guess is dropped
  if (depts.length) {
    // mark every word of the matched department phrases as understood
    const mark = (s: string) => (s.match(/[a-z]+/g) || []).forEach((w) => { if (qWords.has(w) && !used.has(w)) { used.add(w); deptWords.push(w); } });
    for (const [re] of DEPT_ALIASES) { const m = deptSource.match(re); if (m) mark(m[0]); }
    for (const a of areas) if (depts.includes(a.area)) mark(a.description.toLowerCase());
    depts.forEach((d) => mark(d.toLowerCase()));
  }

  // ---------- what the student said it is not in the data ----------
  const gaps = NOT_IN_DATA.filter(([re]) => re.test(q)).map(([, label]) => label);

  // ---------- topic keywords: everything left over ----------
  const kw = [...new Set((q.match(/[a-z][a-z']*/g) || [])
    .map((w) => w.replace(/'s$/, "").replace(/^'+|'+$/g, ""))
    .filter((w) => w.length >= 3 && !isStop(w) && !used.has(w) && !used.has(stem(w))))];

  const passes = (c: Course) => preds.every((p) => p(c));
  const base = codeMatches.length ? codeMatches : profNames.length ? courses.filter((c) => c.instructors.some((n) => profNames.includes(n))) : courses;
  let pool = base.filter(passes);
  let relaxedNote = "";
  if ((codeMatches.length || profNames.length) && pool.length === 0 && base.length) {
    pool = base;
    relaxedNote = "None of those sections match your other filters, so here are all of them.";
  }
  // "IR" also covers international-relations courses taught in government/politics departments
  const inDept = (c: Course) => !depts.length || depts.includes(c.dept) || (depts.includes("IR") && isIRish(c));

  // rank by topic keywords
  let usedKw = false;
  let partialKw = false;
  let titleHit = false;
  let deptDropped = false;
  if (kw.length) {
    let res = kw.map(wordRe);
    const score = (c: Course) => {
      const title = c.title.toLowerCase();
      const inst = c.instructors.join(" ").toLowerCase();
      const rest = c.searchText;
      let hits = 0, s = 0, titleAll = true;
      for (const re of res) {
        const t = re.test(title) || re.test(c.code.toLowerCase());
        const i = re.test(inst);
        if (t || i) { hits++; s += 4; } else if (re.test(rest)) { hits++; s += 1; }
        if (!t) titleAll = false;
      }
      if (titleAll) s += 6;
      return { hits, s, titleAll };
    };
    const rank = (list: Course[]) => {
      const scored = list.map((c) => ({ c, ...score(c) })).filter((x) => x.hits > 0);
      const best = Math.max(0, ...scored.map((x) => x.hits));
      return { best, list: scored.filter((x) => x.hits === best).sort((a, b) => b.s - a.s || Number(b.c.isOpen) - Number(a.c.isOpen) || a.c.num - b.c.num) };
    };
    let r = rank(pool.filter(inDept));
    let wanted = kw.length;
    if (r.best === 0 && depts.length) {
      // "history of jazz": no HIST course mentions jazz, so search everywhere and treat "history" as a topic word too
      res = [...kw, ...deptWords].map(wordRe);
      const wide = rank(pool);
      if (wide.best > 0) { r = wide; deptDropped = true; wanted = res.length; }
    }
    if (r.best > 0) {
      pool = r.list.map((x) => x.c);
      usedKw = true;
      partialKw = r.best < wanted;
      titleHit = r.list[0].titleAll;
    } else {
      // never quietly ignore what the student asked about
      const lines = [`Nothing in ${ctx.termKey} mentions “${kw.join(" ")}”${notes.length ? ` (with: ${notes.join(", ")})` : ""}. Try a different word for the topic, or fewer limits.`];
      return { text: lines.join("\n\n"), ids: [], top: [] };
    }
  } else {
    pool = pool.filter(inDept);
  }
  if (depts.length && !deptDropped) notes.push(`dept ${depts.join("/")}`);
  if (usedKw) notes.push(partialKw ? `closest matches for “${kw.join(" ")}” (no course mentions every word)` : `mentions “${kw.join(" ")}”`);

  const understoodSomething = notes.length > 0 || codeHits.length > 0 || usedKw;
  const lines: string[] = [];
  if (wantsReqs && !ctx.unmetAreas.length) lines.push("I don't have any unmet requirement areas for you. Set your college and major in the Requirements tab and I can filter by them.");
  if (gaps.length) lines.push(`The course data has no information on ${gaps.join(" or ")}, so I can't answer that part.`);
  for (const w of missingProf) lines.push(`I don't see a professor named “${w}” teaching any section in ${ctx.termKey}.`);

  // ---------- course code that is not offered ----------
  if (codeHits.length && codeMatches.length === 0) {
    const h = codeHits[0];
    const near = onePerCourse(openFirst(courses.filter((c) => c.dept === h.dept)).sort((a, b) => Math.abs(a.num - h.num) - Math.abs(b.num - h.num))).slice(0, 5);
    lines.push(`${codeHits.map((x) => x.label).join(", ")} ${codeHits.length === 1 ? "is" : "are"} not offered in ${ctx.termKey}.${near.length ? ` Closest ${h.dept} courses by number:` : ""}`);
    return { text: lines.join("\n\n"), ids: near.map((c) => c.id), top: [] };
  }

  if (!understoodSomething) {
    lines.push(`I couldn't connect that to anything in the ${ctx.termKey} course data. I can look up a course code (like ECON 052), a professor, a topic (like “climate” or “elections”), a department, a college, days and times, open seats, prereqs, and clashes with your schedule.`);
    return { text: lines.join("\n\n"), ids: [], top: [] };
  }

  if (pool.length === 0) {
    lines.push(`I read that as: ${notes.join(", ")}. Nothing in ${ctx.termKey} matched all of that. Try dropping a day, time or other limit.`);
    return { text: lines.join("\n\n"), ids: [], top: [] };
  }

  // ---------- direct answers: a specific course, professor, or exact title ----------
  const lookup = codeMatches.length > 0 || profNames.length > 0 || lookupQuestion;
  if (lookup) {
    // a code or professor: every matching section. An exact title: that course's sections. Otherwise: the top courses, one section each.
    const sections = codeMatches.length || profNames.length ? openFirst(pool)
      : titleHit ? pool.filter((c) => c.title.toLowerCase() === pool[0].title.toLowerCase())
        : onePerCourse(usedKw ? pool : openFirst(pool));
    const shown = sections.slice(0, 6);
    const who = profNames.length ? `${profNames.join(" and ")} ${profNames.length === 1 ? "teaches" : "teach"} ${onePerCourse(sections).length} course${onePerCourse(sections).length === 1 ? "" : "s"} in ${ctx.termKey}` : `Here's what the ${ctx.termKey} data says`;
    if (relaxedNote) lines.push(relaxedNote);
    if (!codeMatches.length && !profNames.length && usedKw && !titleHit) lines.push(`No course in ${ctx.termKey} is titled “${kw.join(" ")}”. These are the closest matches.`);
    if (!codeMatches.length && !profNames.length && notes.length) lines.push(`I read that as: ${notes.join(", ")}.`);
    lines.push(`${who}${sections.length > shown.length ? ` (first ${shown.length} of ${sections.length} sections)` : ""}:`);
    lines.push(shown.map((c) => `• ${describe(c)}`).join("\n"));
    return { text: lines.join("\n\n"), ids: onePerCourse(shown).map((c) => c.id), top: onePerCourse(openFirst(sections)) };
  }

  // ---------- general search ----------
  let ordered = usedKw ? pool : openFirst(pool);
  if (easy) ordered = [...ordered].sort((a, b) => a.weeklyMin - b.weeklyMin || a.dayCount - b.dayCount || b.openSeats - a.openSeats);
  if (!usedKw && !/\bclosed\b|\bfull\b/.test(q)) ordered = openFirst(ordered);
  const top = onePerCourse(ordered).slice(0, 6);
  const courseCount = onePerCourse(pool).length;
  if (deptDropped) lines.push(`No ${depts.join("/")} course matched “${kw.join(" ")}”, so I searched every department.`);
  lines.push(`I read that as: ${notes.join(", ")}. ${courseCount} course${courseCount === 1 ? "" : "s"} matched; ${top.length === 1 ? "here it is" : `here are the top ${top.length}`}.`);
  return { text: lines.join("\n\n"), ids: top.map((c) => c.id), top: onePerCourse(openFirst(ordered)) };
}

// ======================================================================================
// Front door: cleans up the message, reads a pasted schedule, pulls out exclusions, and
// splits "upper level gov, upper level spanish, intro IR" into separate requests.
// ======================================================================================

/** Words a student is likely to misspell; up to two edits are corrected toward these. */
const KEYWORDS = ["level", "upper", "lower", "intro", "introductory", "literature", "literary", "prerequisite", "options", "conflict", "schedule",
  "politics", "government", "international", "relations", "classes", "courses", "seminar", "advanced", "division", "requirement", "requirements",
  "humanities", "psychology", "economics", "philosophy", "history", "english", "spanish", "french", "biology", "chemistry", "computer", "science",
  "mathematics", "sociology", "anthropology", "professor", "tuesday", "thursday", "wednesday", "monday", "friday", "morning", "afternoon", "evening"];
const SHORT = ["cant", "dont", "wont", "doesnt", "isnt", "gov", "govt", "econ", "psych", "polisci", "prereq", "prereqs", "cmc", "hmc", "pomona", "pitzer", "scripps", "mudd", "tth", "mwf"];

/** Edit distance where swapping two neighbouring letters counts as one edit ("ltierature"). */
function osa(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const cost = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

function fixTypos(q: string, idx: Index): { text: string; fixed: string[] } {
  const fixed: string[] = [];
  const known = (w: string) => idx.vocab.has(w) || isStop(w) || idx.profIndex.has(w) || idx.termDepts.has(w.toUpperCase()) || SHORT.includes(w) || KEYWORDS.includes(w)
    || (w.endsWith("s") && (idx.vocab.has(w.slice(0, -1)) || KEYWORDS.includes(w.slice(0, -1))));
  const text = q.replace(/[a-z][a-z']{3,}/g, (w) => {
    if (w.includes("'") || known(w)) return w;
    let best: string | null = null;
    for (const k of [...SHORT, ...KEYWORDS]) if (Math.abs(k.length - w.length) <= 2 && osa(w, k) <= (w.length >= 5 ? 2 : 1)) { best = k; break; }
    if (!best) {
      outer: for (const len of [w.length, w.length - 1, w.length + 1]) {
        for (const v of idx.byLen.get(len) || []) if (v[0] === w[0] && osa(w, v) === 1) { best = v; break outer; }
      }
    }
    if (best && best !== w) { fixed.push(`${w}→${best}`); return best; }
    return w;
  });
  return { text, fixed };
}

interface Block { days: string[]; start: number; end: number; label: string }
const DAY_LETTER: Record<string, string> = { m: "M", t: "T", w: "W", r: "R", f: "F" };
const TIME_RANGE = /\b(mtwrf|mtwr|mwf|mw|tr|tth|twr|tw|wf|mf|th|tu|m|t|w|r|f)\s+(\d{1,2}):(\d{2})\s*(am|pm)?\s*[-–—]\s*(\d{1,2}):(\d{2})\s*(am|pm)?/g;
const CODE_RE = /\b([a-z]{2,5})\s?-?\s?(\d{1,3})([a-z]{0,2})\b/g;

/** Reads a schedule pasted from the portal ("MW 09:35-10:50AM ... TR 02:45-04:00PM") into blocked times. */
function readPastedSchedule(q: string, idx: Index): { blocks: Block[]; region: [number, number] | null; codes: { dept: string; num: number; suffix: string }[] } {
  const ms = [...q.matchAll(TIME_RANGE)];
  if (!ms.length) return { blocks: [], region: null, codes: [] };
  const blocks = ms.map((m) => {
    const tok = m[1];
    const days = tok === "tth" ? ["T", "R"] : tok === "th" ? ["R"] : tok === "tu" ? ["T"] : tok.split("").map((ch) => DAY_LETTER[ch]).filter(Boolean);
    const endMer = m[7] || m[4] || (Number(m[5]) < 8 || Number(m[5]) === 12 ? "pm" : "am");
    const end = (Number(m[5]) % 12) * 60 + Number(m[6]) + (endMer === "pm" ? 12 * 60 : 0);
    let start = (Number(m[2]) % 12) * 60 + Number(m[3]) + ((m[4] || endMer) === "pm" ? 12 * 60 : 0);
    if (!m[4] && start > end) start -= 12 * 60; // "11:00-12:15PM" starts at 11 AM
    return { days, start, end, label: `${days.join("")} ${fmtTime(start)} to ${fmtTime(end)}` };
  });
  const first = ms[0].index!;
  const before = q.slice(0, first);
  const cut = Math.max(before.lastIndexOf(":"), before.lastIndexOf("\n"));
  const startAt = cut >= 0 ? cut + 1 : first;
  const lastEnd = ms[ms.length - 1].index! + ms[ms.length - 1][0].length;
  // the schedule runs on through room and campus details, and stops at the next comma, semicolon, sentence end or blank line
  const stop = /[,;]|\.\s|\n\n/.exec(q.slice(lastEnd));
  const endAt = stop ? lastEnd + stop.index : q.length;
  const codes: { dept: string; num: number; suffix: string }[] = [];
  for (const m of q.slice(startAt, endAt).matchAll(CODE_RE)) {
    const dept = CODE_ALIAS[m[1]] || m[1].toUpperCase();
    if (!idx.termDepts.has(dept) || NOT_CODE.has(m[1]) || /^(am|pm)$/.test(m[3])) continue;
    codes.push({ dept, num: Number(m[2]), suffix: m[3].toUpperCase() });
  }
  return { blocks, region: [startAt, endAt], codes };
}

/** Courses whose full title appears in the pasted schedule ("The United States Congress MW 09:35..."). */
function titlesIn(text: string, courses: Course[]): Course[] {
  const seen = new Set<string>();
  return courses.filter((c) => {
    const t = c.title.toLowerCase();
    if (t.length < 12 || seen.has(c.courseKey) || !text.includes(t)) return false;
    seen.add(c.courseKey);
    return true;
  });
}

const CONFLICT_PHRASE = /(?:\b(?:that|which|it|they)\s+)?\b(?:do(?:es)?n'?t|does not|do not|can'?t|cant|cannot|won'?t|wont|shouldn'?t|not|no|without)\s+(?:\w+\s+)?(?:clash|conflict|overlap)\w*(?:\s+with)?(?:\s+(?:any of\s+)?(?:these|those|my|the))?(?:\s+(?:times?|classes|courses|schedule))?/g;
const NEG_LEVEL_DEPT = /\b(?:no|not|avoid|exclude|except|without|skip|nothing)\s+(?:(?:any|an?|the)\s+)?(?:(upper[- ]?(?:level|division)|advanced)|(intro(?:ductory)?|lower[- ]?(?:level|division)))?\s*(?:level\s+)?([a-z/&' ]{2,40}?)(?=\s*(?:classes|courses|class|course)?\s*(?:[,.;()]|$))/g;
const NEG_PREREQ_TOPIC = /\(?[^,.;()]{0,12}\b(?:can'?t|cant|cannot|no|not|without|shouldn'?t)\b[^,.;()]{0,30}?\b([a-z]{4,})\s+prereqs?\b[^,.;()]{0,10}\)?/g;

/** Does this section's prerequisite sentence point at a topic ("literature"), directly or through a course it names? */
function prereqMentions(c: Course, topic: string, courses: Course[]): boolean {
  const stemT = topic.slice(0, 6);
  const sentences = c.description.split(/(?<=[.!?])\s+/).filter((x) => /prereq|requisite|permission|completion of/i.test(x));
  for (const s of sentences) {
    const low = s.toLowerCase();
    if (low.includes(stemT)) return true;
    // course numbers named in the sentence: "SPAN 101 PO", or bare "44 or 50" meaning the same department
    const nums = [...low.matchAll(/\b(?:([a-z]{2,5})\s?)?(\d{2,3})([a-z]?)\b/g)];
    for (const n of nums) {
      const dept = n[1] && /^[a-z]{2,5}$/.test(n[1]) && courses.some((x) => x.dept === n[1].toUpperCase()) ? n[1].toUpperCase() : c.dept;
      const ref = courses.find((x) => x.dept === dept && x.num === Number(n[2]));
      if (ref && ref.title.toLowerCase().includes(stemT.slice(0, 5))) return true;
    }
  }
  return false;
}

export function answerLocally(question: string, courses: Course[], areas: AreaInfo[], ctx: AtlasContext): LocalAnswer {
  const idx = indexFor(courses);
  let q = question.toLowerCase().replace(/[’‘]/g, "'").replace(/\bpre\s*-?\s*r+e+q+(?:uisites?)?s?\b/g, "prereq");
  const typo = fixTypos(q, idx);
  q = typo.text;

  const extra: Extra = { preds: [], notes: [] };
  const head: string[] = [];

  // ---------- a pasted schedule: block its times and leave its classes out ----------
  const pasted = readPastedSchedule(q, idx);
  let request = q;
  if (pasted.region) {
    const [a, b] = pasted.region;
    request = q.slice(0, a) + " " + q.slice(b);
    const blocks = pasted.blocks;
    extra.preds.push((c) => c.hasTimes && !c.meetings.some((m) => m.days.length > 0 && blocks.some((bl) => m.days.some((d) => bl.days.includes(d)) && m.start < bl.end && bl.start < m.end)));
    const skip = [...pasted.codes];
    // a title pasted without its code only counts if that course meets at one of the pasted times
    for (const c of titlesIn(q.slice(a, b), courses)) {
      const atPasted = c.meetings.some((m) => blocks.some((bl) => m.start === bl.start && m.days.join("") === bl.days.join("")));
      if (atPasted && !skip.some((k) => k.dept === c.dept && k.num === c.num)) skip.push({ dept: c.dept, num: c.num, suffix: c.suffix.toUpperCase() });
    }
    extra.preds.push((c) => !skip.some((k) => c.dept === k.dept && c.num === k.num && (!k.suffix || c.suffix.toUpperCase() === k.suffix)));
    extra.notes.push("fits around your pasted times");
    const names = skip.map((k) => `${k.dept} ${String(k.num).padStart(3, "0")}${k.suffix}`);
    head.push(`Working around the times you pasted (${blocks.map((x) => x.label).join("; ")})${names.length ? ` and leaving out ${names.join(", ")}` : ""}.`);
    request = request.replace(CONFLICT_PHRASE, " ").replace(/\b(?:with\s+)?(?:these|those)\s+times\b/g, " ");
  }

  // ---------- exclusions: "no upper level IR", "can't have a literature prereq" ----------
  for (const m of request.matchAll(NEG_PREREQ_TOPIC)) {
    const topic = m[1];
    if (/^(have|need|need|require|requires|with|that|this|those|these|class|course|any)$/.test(topic)) continue;
    extra.preds.push((c) => !prereqMentions(c, topic, courses));
    extra.notes.push(`no ${topic} prerequisite`);
    request = request.replace(m[0], " ");
  }
  for (const m of [...request.matchAll(NEG_LEVEL_DEPT)]) {
    const d = deptsIn(m[3], areas, idx);
    if (!d.length) continue;
    const upper = !!m[1], intro = !!m[2];
    const inD = (c: Course) => d.includes(c.dept) || (d.includes("IR") && isIRish(c));
    extra.preds.push((c) => !(inD(c) && (upper ? !c.intro : intro ? c.intro : true)));
    extra.notes.push(`no ${upper ? "upper-level " : intro ? "intro " : ""}${d.join("/")}${d.includes("IR") ? " (including international-relations courses in GOVT/POLI/POST)" : ""}`);
    request = request.replace(m[0], " ");
  }
  if (typo.fixed.length) head.push(`(Read ${typo.fixed.map((f) => f.replace("→", " as ")).join(", ")}.)`);

  // ---------- several requests in one message ----------
  const withoutDepts = (t: string) => {
    let x = t;
    for (const [re] of DEPT_ALIASES) x = x.replace(new RegExp(re.source, "g"), " ");
    for (const a of areas) if (/^[A-Za-z' ]+$/.test(a.description) && a.description.length >= 3) x = x.replace(new RegExp(`\\b${esc(a.description.toLowerCase())}\\b`, "g"), " ");
    return x;
  };
  const pieces = request.split(/[,;\n]|\balso\b|\bplus\b/).flatMap((p) => {
    const halves = p.split(/\band\b/);
    if (!(halves.length > 1 && halves.every((h) => deptsIn(h, areas, idx).length))) return [p];
    // words around the departments ("classes on tuesdays") apply to every half
    const shared = withoutDepts(p).replace(/\band\b/g, " ");
    return halves.map((h) => `${h} ${shared}`);
  }).map((p) => p.trim()).filter((p) => p.replace(/[^a-z0-9]/g, "").length > 0);
  const hasCode = (p: string) => [...p.matchAll(CODE_RE)].some((m) => !NOT_CODE.has(m[1]) && idx.termDepts.has(CODE_ALIAS[m[1]] || m[1].toUpperCase()));
  const asks = pieces.filter((p) => deptsIn(p, areas, idx).length || hasCode(p));
  const modifiers = pieces.filter((p) => !asks.includes(p)).join(" ");

  if (asks.length < 2) {
    const one = answerOne(request, courses, areas, ctx, extra);
    return { text: [...head, one.text].join("\n\n"), ids: one.ids };
  }

  const lines = [...head];
  if (extra.notes.length > 1 || (extra.notes.length && !pasted.region)) lines.push(`For every request: ${extra.notes.filter((n) => n !== "fits around your pasted times").join(", ")}.`);
  const groups: { label: string; options: Course[] }[] = [];
  asks.forEach((ask, i) => {
    const label = ask.replace(/^(?:and\s+|i\s+(?:want|need|would like)\s+(?:a\s+|an\s+|some\s+)?|some\s+|any\s+|a\s+|an\s+)+/, "").replace(/\s+(?:class|classes|course|courses)(?:\s+.*)?$/, "").trim();
    const r = answerOne(`${ask} ${modifiers}`, courses, areas, ctx, extra);
    const wantsSenior = /\bsenior\b|\bthesis\b|\bcapstone\b|\bresearch\b/.test(ask);
    const open = r.top.filter((c) => c.isOpen && (wantsSenior || !c.senior));
    const full = r.top.length - open.length;
    groups.push({ label, options: open });
    if (!open.length) {
      lines.push(`${i + 1}) ${label}: nothing open that fits.${full ? ` ${full} matching course${full === 1 ? " is" : "s are"} full.` : ""}`);
      return;
    }
    const shown = open.slice(0, 5);
    lines.push(`${i + 1}) ${label}: ${open.length} open option${open.length === 1 ? "" : "s"}${open.length > shown.length ? ` (top ${shown.length} shown)` : ""}${full ? `, plus ${full} full` : ""}.\n${shown.map((c) => `[[course:${c.id}]]`).join("")}`);
  });

  // ---------- one pick per request that do not clash with each other ----------
  const pick: Course[] = [];
  const search = (g: number): boolean => {
    if (g === groups.length) return true;
    if (!groups[g].options.length) return search(g + 1);
    for (const c of groups[g].options.slice(0, 8)) {
      if (pick.some((p) => coursesConflict(p, c))) continue;
      pick.push(c);
      if (search(g + 1)) return true;
      pick.pop();
    }
    return false;
  };
  if (groups.filter((g) => g.options.length).length >= 2) {
    lines.push(search(0)
      ? `One combination with no clashes: ${pick.map((c) => `${c.code} (${fmtMeetings(c)})`).join(" + ")}.`
      : "I couldn't find one open option from every request that avoids all the others.");
  }
  lines.push("Seat counts come from the latest snapshot, so check the portal before you register.");
  return { text: lines.join("\n\n"), ids: [] };
}
