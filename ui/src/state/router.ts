import { useEffect, useState } from "react";

export type Route =
  | { page: "home" }
  | { page: "activity" }
  | { page: "approvals" }
  | { page: "agents" }
  | { page: "agent"; id: number }
  | { page: "settings" };

export type Page = Route["page"];

const PAGES: Page[] = ["home", "activity", "approvals", "agents", "settings"];
const ALIASES: Record<string, Page> = { preferences: "settings", history: "activity", transactions: "approvals", queue: "approvals" };

export function parse(hash: string): Route {
  const h = hash.replace(/^#\/?/, "");
  const m = /^agents?[/-](\d+)$/.exec(h);
  if (m) return { page: "agent", id: Number(m[1]) };
  const p = ALIASES[h] ?? h;
  return (PAGES as string[]).includes(p) ? ({ page: p } as Route) : { page: "home" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parse(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const href = (p: Exclude<Page, "agent">) => `#/${p}`;
export const agentHref = (id: number) => `#/agent/${id}`;

export const TITLES: Record<Page, string> = {
  home: "Home",
  activity: "Activity",
  approvals: "Approvals",
  agents: "Agents",
  agent: "Agent",
  settings: "Settings",
};
