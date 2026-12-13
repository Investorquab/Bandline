import type { PostRecord } from "./api.js";
import { s } from "./dom.js";
import { formatPrice, priceNumber } from "./format.js";

/**
 * The strip chart: one dot per signed post, the band shaded around the
 * trace, held-back moves marked, and the vault's age limit drawn as a line
 * so you can see whether the newest post still counts.
 */

export interface ChartPoint {
  x: number;
  y: number;
  lowY: number;
  highY: number;
  rec: PostRecord;
}

export interface ChartLayout {
  width: number;
  height: number;
  plotHeight: number;
  posts: ChartPoint[];
  held: ChartPoint[];
  ageLimitX: number | null;
  top: number;
  bottom: number;
  windowSecs: number;
}

export function layoutChart(
  records: PostRecord[],
  now: number,
  opts: { width: number; height: number; windowSecs: number; maxAgeSecs: number },
): ChartLayout {
  const { width, height, windowSecs } = opts;
  const plotHeight = height - 20;
  const start = now - windowSecs;
  const visible = records.filter((r) => r.at >= start && r.at <= now + 5);
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const r of visible) {
    const p = priceNumber(r.price, r.expo);
    const half = (p * r.bandBps) / 10_000;
    lo = Math.min(lo, p - half);
    hi = Math.max(hi, p + half);
  }
  if (!Number.isFinite(lo)) {
    lo = 0;
    hi = 1;
  }
  if (hi - lo < hi * 1e-6) {
    const pad = hi * 0.01 || 1;
    lo -= pad;
    hi += pad;
  }
  const span = hi - lo;
  const top = hi + span * 0.08;
  const bottom = lo - span * 0.08;
  const xOf = (t: number) => ((t - start) / windowSecs) * width;
  const yOf = (p: number) => ((top - p) / (top - bottom)) * plotHeight;
  const point = (r: PostRecord): ChartPoint => {
    const p = priceNumber(r.price, r.expo);
    const half = (p * r.bandBps) / 10_000;
    return { x: xOf(r.at), y: yOf(p), lowY: yOf(p - half), highY: yOf(p + half), rec: r };
  };
  const limitX = xOf(now - opts.maxAgeSecs);
  return {
    width,
    height,
    plotHeight,
    posts: visible.filter((r) => r.kind === "post").map(point),
    held: visible.filter((r) => r.kind === "held").map(point),
    ageLimitX: limitX >= 0 && limitX <= width ? limitX : null,
    top,
    bottom,
    windowSecs,
  };
}

function bandPath(points: ChartPoint[]): string {
  if (points.length === 0) return "";
  const upper = points.map((p) => `${p.x.toFixed(1)} ${p.highY.toFixed(1)}`);
  const lower = [...points].reverse().map((p) => `${p.x.toFixed(1)} ${p.lowY.toFixed(1)}`);
  return `M${upper.join(" L")} L${lower.join(" L")} Z`;
}

export function renderChart(
  records: PostRecord[],
  now: number,
  opts: { width: number; height: number; windowSecs: number; maxAgeSecs: number; label: string },
): SVGElement {
  const L = layoutChart(records, now, opts);
  const grid: SVGElement[] = [];
  for (let i = 1; i < 5; i++) {
    const y = (L.plotHeight / 5) * i;
    grid.push(s("line", { x1: 0, y1: y, x2: L.width, y2: y }));
  }
  for (let i = 1; i < 10; i++) {
    const x = (L.width / 10) * i;
    grid.push(s("line", { x1: x, y1: 0, x2: x, y2: L.plotHeight }));
  }
  const svg = s(
    "svg",
    {
      viewBox: `0 0 ${L.width} ${L.height}`,
      role: "img",
      "aria-label": opts.label,
      class: "chart",
    },
    s("g", { class: "chart-grid" }, grid),
  );

  if (L.posts.length === 0) {
    svg.appendChild(
      s(
        "text",
        { x: L.width / 2, y: L.plotHeight / 2, "text-anchor": "middle", class: "chart-empty" },
        "No posts in this window yet",
      ),
    );
  } else {
    svg.appendChild(s("path", { d: bandPath(L.posts), class: "chart-band" }));
    svg.appendChild(
      s("polyline", {
        points: L.posts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
        class: "chart-trace",
      }),
    );
    L.posts.forEach((p, i) => {
      const last = i === L.posts.length - 1;
      svg.appendChild(
        s(
          "circle",
          {
            cx: p.x.toFixed(1),
            cy: p.y.toFixed(1),
            r: last ? 5 : 2.5,
            class: last ? "chart-dot last" : "chart-dot",
          },
          s(
            "title",
            null,
            `$${formatPrice(p.rec.price, p.rec.expo)} posted by ${p.rec.source === "pull" ? "a visitor's pull" : "the keeper"}`,
          ),
        ),
      );
    });
  }
  for (const p of L.held) {
    svg.appendChild(
      s(
        "path",
        {
          d: `M${(p.x - 5).toFixed(1)} ${(p.y + 5).toFixed(1)} L${p.x.toFixed(1)} ${(p.y - 4).toFixed(1)} L${(p.x + 5).toFixed(1)} ${(p.y + 5).toFixed(1)} Z`,
          class: "chart-held",
        },
        s("title", null, `Held back: moved ${Math.round((p.rec.moveBps ?? 0) / 100)}% inside the cooldown`),
      ),
    );
  }
  if (L.ageLimitX !== null) {
    svg.appendChild(
      s("line", { x1: L.ageLimitX, y1: 0, x2: L.ageLimitX, y2: L.plotHeight, class: "chart-limit" }),
    );
    const anchorEnd = L.ageLimitX > L.width - 110;
    svg.appendChild(
      s(
        "text",
        {
          x: L.ageLimitX + (anchorEnd ? -6 : 6),
          y: 16,
          "text-anchor": anchorEnd ? "end" : "start",
          class: "chart-limit-label",
        },
        `age limit ${opts.maxAgeSecs} s`,
      ),
    );
  }
  const mins = Math.round(L.windowSecs / 60);
  svg.appendChild(s("text", { x: 0, y: L.height - 4, class: "chart-axis" }, `${mins} min ago`));
  svg.appendChild(
    s("text", { x: L.width, y: L.height - 4, "text-anchor": "end", class: "chart-axis" }, "now"),
  );
  return svg;
}
