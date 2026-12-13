import { type Child, h } from "./dom.js";

type Navigate = (path: string) => void;
let navigateFn: Navigate = (path) => {
  window.location.assign(path);
};

export function setNavigate(fn: Navigate) {
  navigateFn = fn;
}

export function navigate(path: string) {
  navigateFn(path);
}

/** A same-site link that changes page without a reload. */
export function link(path: string, child: Child, cls?: string): HTMLAnchorElement {
  const a = h("a", { href: path, class: cls }, child);
  a.addEventListener("click", (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey)
      return;
    ev.preventDefault();
    navigate(path);
  });
  return a;
}

export interface Route {
  name: string;
  params: Record<string, string>;
}

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function matchRoute(pathname: string): Route {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return { name: "feeds", params: {} };
  if (p === "/borrow") return { name: "borrow", params: {} };
  if (p === "/builders") return { name: "builders", params: {} };
  if (p === "/how") return { name: "how", params: {} };
  if (p === "/counts") return { name: "counts", params: {} };
  const m = /^\/feed\/([^/]+)$/.exec(p);
  if (m?.[1] && MINT.test(m[1])) return { name: "feed", params: { mint: m[1] } };
  return { name: "missing", params: {} };
}
