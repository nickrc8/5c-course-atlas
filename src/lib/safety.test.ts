import { beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({
  row: null as { state: unknown } | null,
  saved: [] as { user_id: string; state: any }[],
  offline: false,
  user: null as { id: string } | null,
  signOutScope: "",
}));
vi.mock("./hyperschedule", () => ({ loadConfig: async () => ({ supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "test" }) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: cloud.user ? { user: cloud.user } : null } }),
      onAuthStateChange: () => ({}),
      signOut: async (o?: { scope?: string }) => { cloud.signOutScope = o?.scope ?? "global"; return { error: null }; },
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: cloud.row, error: null }) }) }),
      upsert: async (v: { user_id: string; state: any }) => {
        if (cloud.offline) return { error: new Error("offline") };
        cloud.saved.push(v);
        return { error: null };
      },
    }),
  }),
}));

import { cleanFilters, cleanUserData } from "./sanitize";
import { normalizeAll } from "./normalize";
import { buildIcs } from "./ics";
import { answerLocally, type AtlasContext } from "./localAtlas";

describe("damaged input", () => {
  it("turns malformed saved data into safe defaults and keeps the good parts", () => {
    const d = cleanUserData({ schedules: { SP2027: null, FA2026: [{ id: "a" }, 5] }, majors: "x", completed: [null], interests: ["law", 3], extraCredits: -4 });
    expect(d.schedules).toEqual({ FA2026: [{ id: "a", active: true, label: "a" }] });
    expect(d.majors).toEqual([]);
    expect(d.completed).toEqual([]);
    expect(d.interests).toEqual(["law"]);
    expect(d.extraCredits).toBe(0);
    const f = cleanFilters({ campuses: "PO", blocks: null, q: 7 });
    expect([f.campuses, f.blocks, f.q]).toEqual([[], [], ""]);
    expect(cleanUserData(null).schedules).toEqual({});
  });

  it("skips a broken course record without losing the term", () => {
    expect(() => normalizeAll([null, {}, { course: null }] as never)).not.toThrow();
  });

  it("leaves no bare carriage return in calendar text", () => {
    const c = { id: "1", code: "X 001", title: "a\rb\r\nc", section: 1, instructors: [], meetings: [{ days: ["M"], start: 600, end: 650, loc: "" }], startDate: 0, endDate: 0, half: null, credits: 1 };
    expect(buildIcs([c as never], "SP2027")).not.toMatch(/\r(?!\n)/);
  });
});

describe("accounts on a shared computer", () => {
  const storage = new Map<string, string>();
  beforeEach(() => {
    vi.resetModules();
    storage.clear();
    Object.assign(cloud, { row: null, saved: [], offline: false, user: null, signOutScope: "" });
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    });
  });
  const start = async (userId: string) => {
    cloud.user = { id: userId };
    const sync = await import("./sync");
    const { useStore } = await import("../store");
    return { sync, useStore };
  };

  it("never uploads one person's data into another person's account", async () => {
    storage.set("atlas-owner", "first");
    const { sync, useStore } = await start("second");
    useStore.getState().setInterests(["private"]);
    await sync.initAuth();
    expect(cloud.saved.at(-1)!.user_id).toBe("second");
    expect(cloud.saved.at(-1)!.state.interests).toEqual([]);
  });

  it("clears the browser without sending the empty data to the cloud", async () => {
    const { sync, useStore } = await start("me");
    await sync.initAuth();
    useStore.getState().setInterests(["law"]);
    await sync.signOutAndClear();
    expect(cloud.signOutScope).toBe("local");
    expect(cloud.saved.at(-1)!.state.interests).toEqual(["law"]);
    expect(useStore.getState().interests).toEqual([]);
  });

  it("keeps the data when the last changes cannot be saved", async () => {
    const { sync, useStore } = await start("me");
    await sync.initAuth();
    useStore.getState().setInterests(["law"]);
    cloud.offline = true;
    await expect(sync.signOutAndClear()).rejects.toThrow(/nothing was cleared/);
    expect(useStore.getState().interests).toEqual(["law"]);
    expect(cloud.signOutScope).toBe("");
  });
});

describe("Ask Atlas reads 'no' correctly", () => {
  const section = (n: number, days: string[], start: number) => ({
    courseAreas: [], credits: 1, permCount: 0, seatsTotal: 10, seatsFilled: 0, status: "O", startDate: 20270119, endDate: 20270507,
    instructors: [{ name: "A Person" }], course: { primaryAssociation: "PZ", code: { department: "HIST", courseNumber: n, suffix: "", affiliation: "PZ" }, title: `History ${n}`, description: "d" },
    schedules: [{ days, startTime: start, endTime: start + 3000, locations: [] }], identifier: { sectionNumber: 1, year: 2027, term: "SP", department: "HIST", courseNumber: n, suffix: "", affiliation: "PZ" },
  });
  const courses = normalizeAll([section(1, ["F"], 9 * 3600), section(2, ["M"], 13 * 3600)] as never);
  const ctx: AtlasContext = { college: null, majors: [], minors: [], unmetTitles: [], unmetAreas: [], scheduleIds: [], blocks: [], termKey: "SP2027" };
  const codes = (q: string) => answerLocally(q, courses, [], ctx).ids.map((id) => courses.find((c) => c.id === id)!.num);

  it.each(["history classes with no friday", "history, friday off", "history classes not on Fridays", "history, nothing before 11", "no history classes before 11", "history and no mornings"])(
    "%s", (q) => { expect(codes(q)).toEqual([2]); });
  it("does not flip a time because of a nearby 'no'", () => { expect(codes("history classes with no prereqs after 11")).toEqual([2]); });
  it.each(["history not at pitzer", "history classes outside pitzer"])("%s", (q) => { expect(codes(q)).toEqual([]); });
  it.each(["history not at pomona", "history, i don't want early classes", "history between 1 and 3pm"])("%s", (q) => { expect(codes(q)).toContain(2); });
  it("still reads a plain request as wanted", () => { expect(codes("history on friday")).toEqual([1]); });
});
