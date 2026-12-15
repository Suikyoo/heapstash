import { useEffect, useState } from "react";

export type AdminSection = "connections" | "users" | "access" | "audit";
export type Route =
  | { kind: "home" }
  | { kind: "conn"; id: string; path: string }
  | { kind: "admin"; section: AdminSection };

const sections: AdminSection[] = ["connections", "users", "access", "audit"];

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter((s) => s !== "");
  try {
    if (parts[0] === "c" && parts[1]) {
      return { kind: "conn", id: decodeURIComponent(parts[1]), path: parts.slice(2).map(decodeURIComponent).join("/") };
    }
  } catch { return { kind: "home" }; }
  if (parts[0] === "admin" && sections.includes(parts[1] as AdminSection)) return { kind: "admin", section: parts[1] as AdminSection };
  return { kind: "home" };
}

export const connHash = (id: string, path = "") =>
  `#/c/${encodeURIComponent(id)}${path ? "/" + path.split("/").map(encodeURIComponent).join("/") : ""}`;
export const adminHash = (s: AdminSection) => `#/admin/${s}`;

export function navigate(hash: string) { window.location.hash = hash; }

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
