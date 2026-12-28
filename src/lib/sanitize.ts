/**
 * Saved data (localStorage or the cloud row) can be hand-edited, half-written, or written by
 * another site on the same github.io address. Keep only values with the expected shape, so a
 * bad entry is dropped instead of crashing the page.
 */
import { CAMPUSES, defaultFilters, type Block, type Campus, type Filters } from "../types";
import type { UserData, Program, SchedEntry, ProfNote } from "../store";
import type { CompletedCourse, CustomReq } from "./requirements";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const bool = (v: unknown) => v === true;
const arr = <T>(v: unknown, f: (x: unknown) => T | null): T[] =>
  Array.isArray(v) ? v.map(f).filter((x): x is T => x !== null) : [];
const strs = (v: unknown) => arr(v, (x) => (typeof x === "string" ? x : null));
const dict = <T>(v: unknown, f: (x: unknown) => T | null): Record<string, T> => {
  const out: Record<string, T> = {};
  if (!isObj(v)) return out;
  for (const [k, x] of Object.entries(v)) {
    if (k === "__proto__") continue;
    const y = f(x);
    if (y !== null) out[k] = y;
  }
  return out;
};
const campus = (v: unknown): Campus | null => (CAMPUSES.includes(v as Campus) ? (v as Campus) : null);

const entry = (x: unknown): SchedEntry | null =>
  isObj(x) && typeof x.id === "string" ? { id: x.id, active: x.active !== false, label: str(x.label, x.id) } : null;
const program = (x: unknown): Program | null =>
  isObj(x) && typeof x.name === "string" ? { name: x.name, depts: strs(x.depts) } : null;
const completed = (x: unknown): CompletedCourse | null =>
  isObj(x) && typeof x.id === "string" && typeof x.code === "string"
    ? {
        id: x.id, code: x.code, title: str(x.title), credits: num(x.credits), campus: campus(x.campus) ?? "",
        dept: str(x.dept), num: num(x.num), affil: str(x.affil), areas: strs(x.areas),
        ...(typeof x.term === "string" ? { term: x.term } : {}),
      }
    : null;
const custom = (x: unknown): CustomReq | null =>
  isObj(x) && typeof x.id === "string" && typeof x.title === "string"
    ? {
        id: x.id, scope: x.scope === "minor" ? "minor" : "major", parent: str(x.parent), title: x.title,
        needed: num(x.needed, 1), matchers: arr(x.matchers, (m) => (isObj(m) ? (m as CustomReq["matchers"][number]) : null))
          .filter((m) => m.areas === undefined || Array.isArray(m.areas)),
      }
    : null;
const note = (x: unknown): ProfNote | null => (isObj(x) ? { text: str(x.text), tags: strs(x.tags) } : null);

export function cleanUserData(v: unknown): UserData {
  const d = isObj(v) ? v : {};
  return {
    schedules: dict(d.schedules, (l) => (Array.isArray(l) ? arr(l, entry) : null)),
    college: campus(d.college),
    majors: arr(d.majors, program),
    minors: arr(d.minors, program),
    completed: arr(d.completed, completed),
    overrides: dict(d.overrides, (l) => (Array.isArray(l) ? strs(l) : null)),
    manualDone: dict(d.manualDone, (b) => (typeof b === "boolean" ? b : null)),
    manualOptions: dict(d.manualOptions, (b) => (typeof b === "boolean" ? b : null)),
    extraCredits: Math.max(0, num(d.extraCredits)),
    customReqs: arr(d.customReqs, custom),
    interests: strs(d.interests),
    notes: dict(d.notes, note),
    updatedAt: num(d.updatedAt),
  };
}

const block = (x: unknown): Block | null =>
  isObj(x) && typeof x.id === "string" ? { id: x.id, days: strs(x.days), start: num(x.start), end: num(x.end) } : null;

export function cleanFilters(v: unknown): Filters {
  const f = isObj(v) ? v : {};
  return {
    ...defaultFilters,
    q: str(f.q),
    campuses: arr(f.campuses, campus),
    depts: strs(f.depts),
    days: strs(f.days),
    credits: arr(f.credits, (x) => (typeof x === "number" ? x : null)),
    openOnly: bool(f.openOnly),
    reqs: strs(f.reqs),
    reqMode: f.reqMode === "all" ? "all" : "any",
    noBefore: bool(f.noBefore),
    noAfter: bool(f.noAfter),
    noFriday: bool(f.noFriday),
    blocks: arr(f.blocks, block),
    hideConflicts: bool(f.hideConflicts),
    excludeIntro: bool(f.excludeIntro),
    introDepts: strs(f.introDepts),
    excludeSenior: bool(f.excludeSenior),
  };
}
