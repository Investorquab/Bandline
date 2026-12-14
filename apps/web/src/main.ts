import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-semi-condensed/600.css";
import "@fontsource/barlow-semi-condensed/700.css";
import "./style.css";
import { COINGECKO_API_URL } from "./components.js";
import { h, replace, s } from "./dom.js";
import { borrowPage } from "./pages/borrow.js";
import { buildersPage } from "./pages/builders.js";
import { countsPage } from "./pages/counts.js";
import { feedPage } from "./pages/feed.js";
import { feedsPage } from "./pages/feeds.js";
import { howPage } from "./pages/how.js";
import { link, matchRoute, setNavigate } from "./router.js";
import { FeedStore } from "./store.js";

export type Page = (root: HTMLElement, store: FeedStore, params: Record<string, string>) => () => void;

const PAGES: Record<string, { page: Page; title: string; nav: string | null }> = {
  feeds: { page: feedsPage, title: "Bandline: CoinGecko prices that Solana programs can check", nav: "/" },
  feed: { page: feedPage, title: "Bandline feed", nav: "/" },
  borrow: { page: borrowPage, title: "Try a borrow · Bandline", nav: "/borrow" },
  builders: { page: buildersPage, title: "For builders · Bandline", nav: "/builders" },
  how: { page: howPage, title: "How it checks · Bandline", nav: "/how" },
  counts: { page: countsPage, title: "Counts · Bandline", nav: "/counts" },
};

function logo(): SVGElement {
  return s(
    "svg",
    { width: 34, height: 34, viewBox: "0 0 34 34", "aria-hidden": "true" },
    s("path", {
      d: "M3 6 C9 6 10 22 17 24 S27 27 31 27",
      fill: "none",
      stroke: "#1D3A8A",
      "stroke-width": 3,
      "stroke-linecap": "round",
    }),
    s("circle", { cx: 31, cy: 27, r: 3, fill: "#D2491F" }),
  );
}

const NAV: [string, string][] = [
  ["/", "Feeds"],
  ["/borrow", "Try a borrow"],
  ["/builders", "For builders"],
  ["/how", "How it checks"],
];

function boot() {
  const app = document.getElementById("app");
  if (!app) return;
  const store = new FeedStore();
  const cluster = h("span", { class: "cluster" }, "Solana devnet");
  const navLinks = NAV.map(([path, label]) => link(path, label));
  const main = h("main", { id: "main", tabindex: -1 });
  replace(
    app,
    h("a", { href: "#main", class: "skip" }, "Skip to content"),
    h(
      "header",
      { class: "site-head" },
      link("/", [logo(), h("span", { class: "wordmark" }, "bandline")], "brand"),
      h("nav", { "aria-label": "Main" }, navLinks),
      cluster,
    ),
    main,
    h(
      "footer",
      { class: "site-foot" },
      h(
        "span",
        { class: "attribution" },
        "Powered by ",
        h("a", { href: COINGECKO_API_URL, target: "_blank", rel: "noopener" }, "CoinGecko API"),
      ),
      h(
        "span",
        null,
        "Devnet only. Publisher key run by Bandline. Not audited by a third party. ",
        link("/counts", "Counts"),
      ),
    ),
  );

  store.subscribe(() => {
    const c = store.data?.cluster;
    cluster.textContent =
      c === "devnet"
        ? "Solana devnet"
        : c === "localnet"
          ? "Local validator"
          : c
            ? "Solana (custom RPC)"
            : "Solana devnet";
  });

  let cleanup: () => void = () => {};
  const render = () => {
    cleanup();
    const route = matchRoute(window.location.pathname);
    const entry = PAGES[route.name];
    for (const [i, a] of navLinks.entries()) {
      const active = entry?.nav === NAV[i]?.[0];
      if (active) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    replace(main);
    if (!entry) {
      document.title = "Not found · Bandline";
      main.appendChild(
        h(
          "section",
          { class: "plain" },
          h("h1", null, "There's no page here"),
          h("p", null, link("/", "Back to the feeds")),
        ),
      );
      cleanup = () => {};
      return;
    }
    document.title = entry.title;
    cleanup = entry.page(main, store, route.params);
  };

  setNavigate((path) => {
    if (path === window.location.pathname) return;
    window.history.pushState(null, "", path);
    render();
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  });
  window.addEventListener("popstate", render);
  store.start();
  render();
}

boot();
