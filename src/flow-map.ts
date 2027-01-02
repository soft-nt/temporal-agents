import type { FlowState } from "./temporal/types.js";

type EdgeName = "ask" | "to-quality" | "to-sources" | "from-quality" | "from-sources" | "to-final" | "loop";
type EdgeState = "idle" | "flowing" | "done" | "offered";
type Stop = { x: number; y: number; r: number };

const edgeNames: EdgeName[] = ["loop", "ask", "to-quality", "to-sources", "from-quality", "from-sources", "to-final"];
const svgElement = <K extends keyof SVGElementTagNameMap>(name: K) =>
  document.createElementNS("http://www.w3.org/2000/svg", name);

function horizontalPaths(stops: Stop[], label: { left: number; right: number; y: number }, edgeOfPage: number): Record<EdgeName, string> {
  const [research, quality, sources, you, final] = stops;
  const curve = (a: Stop, b: Stop) => {
    const middle = (a.x + b.x) / 2;
    return `M${a.x} ${a.y}C${middle} ${a.y} ${middle} ${b.y} ${b.x} ${b.y}`;
  };
  const corner = 28;
  const loopY = label.y;
  return {
    ask: `M${edgeOfPage} ${research.y}H${research.x}`,
    "to-quality": curve(research, quality),
    "to-sources": curve(research, sources),
    "from-quality": curve(quality, you),
    "from-sources": curve(sources, you),
    "to-final": `M${you.x} ${you.y}H${final.x}`,
    loop: `M${you.x} ${you.y}V${loopY + corner}Q${you.x} ${loopY} ${you.x - corner} ${loopY}` +
      `H${label.right + 16}M${label.left - 16} ${loopY}H${research.x + corner}Q${research.x} ${loopY} ${research.x} ${loopY + corner}V${research.y - research.r - 22}`,
  };
}

function verticalPaths(stops: Stop[]): Record<EdgeName, string> {
  const [research, quality, sources, you, final] = stops;
  const curveTo = (a: Stop, b: Stop) => {
    const middle = (a.y + b.y) / 2;
    return `C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
  };
  const corner = 22;
  const loopX = 4;
  return {
    ask: `M${research.x} ${research.y - research.r - 20}V${research.y}`,
    "to-quality": `M${research.x} ${research.y}${curveTo(research, quality)}`,
    "to-sources": `M${research.x} ${research.y}${curveTo(research, { ...sources, y: quality.y })}V${sources.y}`,
    "from-quality": `M${quality.x} ${quality.y}V${sources.y}${curveTo({ ...quality, y: sources.y }, you)}`,
    "from-sources": `M${sources.x} ${sources.y}${curveTo(sources, you)}`,
    "to-final": `M${you.x} ${you.y}V${final.y}`,
    loop: `M${you.x} ${you.y}H${loopX + corner}Q${loopX} ${you.y} ${loopX} ${you.y - corner}` +
      `V${research.y + corner}Q${loopX} ${research.y} ${loopX + corner} ${research.y}H${research.x - research.r - 19}`,
  };
}

/** Draws the connectors from the rendered position of each stop, so CSS alone decides the layout. */
export function createFlowMap(map: HTMLElement, discs: HTMLElement[], loopLabel: HTMLElement) {
  const svg = map.querySelector<SVGSVGElement>("svg")!;
  const edges = new Map(edgeNames.map((name) => {
    const group = svgElement("g");
    group.dataset.edge = name;
    group.dataset.state = "idle";
    const paths = ["edge-track", "edge-ink", "edge-dots"].map((className) => {
      const path = svgElement("path");
      path.setAttribute("class", className);
      if (className === "edge-ink") path.setAttribute("pathLength", "1");
      return path;
    });
    group.append(...paths);
    svg.append(group);
    return [name, { group, paths }] as const;
  }));
  const arrow = svgElement("path");
  arrow.setAttribute("class", "loop-arrow");
  edges.get("loop")!.group.append(arrow);

  function draw() {
    const box = map.getBoundingClientRect();
    const stops = discs.map((disc) => {
      const rect = disc.getBoundingClientRect();
      return { x: rect.left + rect.width / 2 - box.left, y: rect.top + rect.height / 2 - box.top, r: rect.width / 2 };
    });
    const vertical = window.getComputedStyle(map).getPropertyValue("--flow-axis").trim() === "y";
    const label = loopLabel.getBoundingClientRect();
    const simple = map.dataset.type === "simple";
    const paths = vertical ? verticalPaths(stops) :
      horizontalPaths(stops, {
        left: label.left - box.left, right: label.right - box.left, y: label.top + label.height / 2 - box.top,
      }, -box.left - 10);
    if (simple) {
      const [research, quality, , , final] = stops;
      paths["to-quality"] = `M${research.x} ${research.y}L${quality.x} ${quality.y}`;
      paths["to-final"] = `M${quality.x} ${quality.y}L${final.x} ${final.y}`;
    }
    for (const [name, edge] of edges) edge.paths.forEach((path) => path.setAttribute("d", paths[name]));
    const { x, y, r } = stops[0];
    arrow.setAttribute("d", vertical
      ? `M${x - r - 24} ${y - 7}l7 7l-7 7`
      : `M${x - 8} ${y - r - 28}l8 8l8 -8`);
  }

  const observer = new ResizeObserver(draw);
  observer.observe(map);
  observer.observe(loopLabel);
  discs.forEach((disc) => observer.observe(disc));

  return {
    update({ round, steps }: FlowState) {
      const simple = map.dataset.type === "simple";
      const into = (index: number): EdgeState =>
        steps[index].status === "running" ? "flowing" : steps[index].status === "pending" ? "idle" : "done";
      const outOf = (index: number): EdgeState => steps[index].status === "completed" ? "done" : "idle";
      const states: Record<EdgeName, EdgeState> = {
        ask: round > 1 ? "done" : into(0),
        "to-quality": into(1),
        "to-sources": into(2),
        "from-quality": outOf(1),
        "from-sources": outOf(2),
        "to-final": into(4),
        loop: round > 1 ? into(0) : steps[3].status === "waiting" ? "offered" : "idle",
      };
      for (const [name, edge] of edges) {
        edge.group.dataset.state = states[name];
        edge.group.style.display = simple && !["ask", "to-quality", "to-final"].includes(name) ? "none" : "";
      }
      draw();
    },
  };
}
