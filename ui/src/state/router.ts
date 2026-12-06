import { useEffect, useState } from "react";

export type Route = "home" | "assets" | "transactions/queue" | "transactions/history" | "agents" | "names" | "settings";

const ROUTES: Route[] = ["home", "assets", "transactions/queue", "transactions/history", "agents", "names", "settings"];
const ALIASES: Record<string, Route> = {
  transactions: "transactions/queue",
  queue: "transactions/queue",
  history: "transactions/history",
  preferences: "settings",
};

function parse(hash: string): Route {
  const h = hash.replace(/^#\/?/, "");
  if (ALIASES[h]) return ALIASES[h];
  return (ROUTES as string[]).includes(h) ? (h as Route) : "home";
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

export const href = (r: Route) => `#/${r}`;

export const TITLES: Record<Route, string> = {
  home: "Home",
  assets: "Assets",
  "transactions/queue": "Transactions",
  "transactions/history": "Transactions",
  agents: "Agents",
  names: "Names",
  settings: "Settings",
};
