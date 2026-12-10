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
  "any can not you are has had his her our see way lot bit day yes who how get non much many also lab labs currently right now today end ends ending start starts starting gen ed eds noon midnight am pm").split(/\s+/));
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
  [/\bir\b/, ["IR"]],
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

export function answerLocally(question: string, courses: Course[], areas: AreaInfo[], ctx: AtlasContext): LocalAnswer {
  const q = question.toLowerCase().replace(/[’‘]/g, "'");
  const notes: string[] = [];
  const preds: ((c: Course) => boolean)[] = [];
  const used = new Set<string>(); // words already understood, so they are not reused as topic keywords
  const useWords = (s: string) => (s.match(/[a-z']+/g) || []).forEach((w) => used.add(w));
  const termDepts = new Set(courses.map((c) => c.dept));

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
  const profIndex = new Map<string, string[]>();
  const vocab = new Set<string>();
  for (const c of courses) {
    for (const n of c.instructors) {
      const last = n.toLowerCase().split(/\s+/).pop()!.replace(/[^a-z'-]/g, "");
      if (last.length >= 3) profIndex.set(last, [...new Set([...(profIndex.get(last) || []), n])]);
    }
    for (const w of `${c.title} ${c.description}`.toLowerCase().match(/[a-z']+/g) || []) vocab.add(w);
  }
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
  const avoidIntro = /(?:avoid|exclude|no|skip|without|not)\s+(?:the\s+)?intro(?:ductory)?(?:\s+level)?\s*([a-z\s,/&]*?)(?:\.|\?|$|\bclasses\b|\bcourses\b)/.exec(q);
  const upper = /\b(?:upper[- ]division|advanced|upper[- ]level)\b/.test(q);
  if (avoidIntro) {
    const d = deptsIn(avoidIntro[1]);
    useWords(avoidIntro[0]);
    if (d.length) { preds.push((c) => !(c.intro && d.includes(c.dept))); notes.push(`no intro ${d.join("/")}`); }
    else { preds.push((c) => !c.intro); notes.push("not intro-level"); }
  }
  if (upper) { preds.push((c) => !c.intro); notes.push("upper-division (number 100+, not intro-titled)"); useWords("advanced"); }
  else if (!avoidIntro && /\bintro(?:ductory)?\b|\bbeginners?\b/.test(q)) { preds.push((c) => c.intro); notes.push("intro-level"); used.add("beginner"); used.add("beginners"); }

  // ---------- days ----------
  let days: string[] | null = null;
  for (const p of DAY_PATTERNS) if (p.re.test(q)) { days = p.days; break; }
  if (!days) {
    const found = SINGLE_DAYS.filter(([re]) => re.test(q)).map(([, d]) => d);
    if (found.length) days = found;
  }
  if (days) {
    const d = days;
    preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.every((x) => d.includes(x))));
    notes.push(`meets only ${days.join("")}`);
  }

  // ---------- times ----------
  const after = /\bafter\s+((?:\d{1,2})(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon)/.exec(q);
  const before = /\b(?:before|by)\s+((?:\d{1,2})(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon)/.exec(q);
  if (after) { const t = parseClock(after[1]); if (t !== null) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.length === 0 || m.start >= t)); notes.push(`starts at or after ${fmtTime(t)}`); } }
  if (before) { const t = parseClock(before[1]); if (t !== null) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.days.length === 0 || m.end <= t)); notes.push(`ends by ${fmtTime(t)}`); } }
  const at = !after && !before ? /\bat\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\d{1,2}:\d{2})/.exec(q) : null;
  if (at) { const t = parseClock(at[1]); if (t !== null) { preds.push((c) => c.hasTimes && c.meetings.some((m) => m.days.length > 0 && Math.abs(m.start - t) <= 15)); notes.push(`starts around ${fmtTime(t)}`); } }
  if (/\bmornings?\b/.test(q) && !after && !before) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.end <= 12 * 60 + 15)); notes.push("morning"); }
  if (/\bafternoons?\b/.test(q) && !after && !before) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.start >= 12 * 60)); notes.push("afternoon"); }
  if (/\bevenings?\b|\bat night\b|\bnight classes\b/.test(q)) { preds.push((c) => c.hasTimes && c.meetings.every((m) => m.start >= 17 * 60)); notes.push("evening"); used.add("night"); }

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
  if (/\bpomona\b/.test(q)) campuses.push("PO");
  if (/\bpitzer\b/.test(q)) campuses.push("PZ");
  if (/\bscripps\b/.test(q)) campuses.push("SC");
  if (/\bmudd\b|\bhmc\b|\bharvey\b/.test(q)) campuses.push("HM");
  if (/\bcmc\b|claremont mckenna/.test(q)) campuses.push("CM");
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
  function deptsIn(s: string): string[] {
    const out = new Set<string>();
    let t = CONCEPTS.reduce((x, c) => x.replace(new RegExp(c.re.source, "g"), " "), s);
    for (const [re, codes] of DEPT_ALIASES) if (re.test(t)) { codes.filter((d) => termDepts.has(d)).forEach((d) => out.add(d)); t = t.replace(new RegExp(re.source, "g"), " "); }
    // full department names from the data ("asian american studies", "music", "spanish")
    const names = areas
      .filter((a) => !/^\d/.test(a.area) && termDepts.has(a.area))
      .map((a) => ({ code: a.area, name: a.description.toLowerCase().replace(/&/g, "and") }))
      .filter((a) => /^[a-z' ]+$/.test(a.name) && a.name.length >= 3)
      .sort((a, b) => b.name.length - a.name.length);
    for (const a of names) {
      const re = new RegExp(`\\b${esc(a.name)}\\b`);
      if (re.test(t)) { out.add(a.code); t = t.replace(re, " "); }
    }
    // a bare department code typed on its own: "ECON classes", "any POST classes"
    for (const w of t.match(/[a-z]+/g) || []) if (w.length >= 3 && termDepts.has(w.toUpperCase()) && !vocab.has(w)) out.add(w.toUpperCase());
    return [...out];
  }
  const deptSource = q.replace(avoidIntro?.[0] || "§", " ");
  const depts = codeMatches.length || profNames.length ? [] : deptsIn(deptSource);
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
  const inDept = (c: Course) => !depts.length || depts.includes(c.dept);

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
      return { text: lines.join("\n\n"), ids: [] };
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
    return { text: lines.join("\n\n"), ids: near.map((c) => c.id) };
  }

  if (!understoodSomething) {
    lines.push(`I couldn't connect that to anything in the ${ctx.termKey} course data. I can look up a course code (like ECON 052), a professor, a topic (like “climate” or “elections”), a department, a college, days and times, open seats, prereqs, and clashes with your schedule.`);
    return { text: lines.join("\n\n"), ids: [] };
  }

  if (pool.length === 0) {
    lines.push(`I read that as: ${notes.join(", ")}. Nothing in ${ctx.termKey} matched all of that. Try dropping a day, time or other limit.`);
    return { text: lines.join("\n\n"), ids: [] };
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
    return { text: lines.join("\n\n"), ids: onePerCourse(shown).map((c) => c.id) };
  }

  // ---------- general search ----------
  let ordered = usedKw ? pool : openFirst(pool);
  if (easy) ordered = [...ordered].sort((a, b) => a.weeklyMin - b.weeklyMin || a.dayCount - b.dayCount || b.openSeats - a.openSeats);
  if (!usedKw && !/\bclosed\b|\bfull\b/.test(q)) ordered = openFirst(ordered);
  const top = onePerCourse(ordered).slice(0, 6);
  const courseCount = onePerCourse(pool).length;
  if (deptDropped) lines.push(`No ${depts.join("/")} course matched “${kw.join(" ")}”, so I searched every department.`);
  lines.push(`I read that as: ${notes.join(", ")}. ${courseCount} course${courseCount === 1 ? "" : "s"} matched; ${top.length === 1 ? "here it is" : `here are the top ${top.length}`}.`);
  return { text: lines.join("\n\n"), ids: top.map((c) => c.id) };
}
