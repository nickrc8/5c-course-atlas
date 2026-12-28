import { create } from "zustand";

export type Tab = "search" | "schedule" | "foryou" | "easy" | "requirements";

interface UI {
  tab: Tab;
  prof: string | null;
  atlasOpen: boolean;
  authOpen: boolean;
  filtersOpen: boolean;
  setTab: (t: Tab) => void;
  openProf: (name: string | null) => void;
  setAtlas: (v: boolean) => void;
  setAuth: (v: boolean) => void;
  setFiltersOpen: (v: boolean) => void;
}

const TAB_IDS: Tab[] = ["search", "schedule", "foryou", "easy", "requirements"];
/** The view lives in the URL hash, so reload and the back button keep your place. */
const tabFromUrl = (): Tab => {
  const h = typeof location === "undefined" ? "" : location.hash.slice(1);
  return TAB_IDS.includes(h as Tab) ? (h as Tab) : "search";
};

export const useUI = create<UI>((set, get) => ({
  tab: tabFromUrl(),
  prof: null,
  atlasOpen: false,
  authOpen: false,
  filtersOpen: false,
  setTab: (tab) => {
    if (tab !== get().tab) history.pushState(null, "", `#${tab}`);
    set({ tab });
  },
  openProf: (prof) => set({ prof }),
  setAtlas: (atlasOpen) => set({ atlasOpen }),
  setAuth: (authOpen) => set({ authOpen }),
  setFiltersOpen: (filtersOpen) => set({ filtersOpen }),
}));

if (typeof window !== "undefined") window.addEventListener("popstate", () => useUI.setState({ tab: tabFromUrl() }));
