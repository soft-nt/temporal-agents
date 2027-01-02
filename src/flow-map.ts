import type { FlowState } from "./temporal/types.js";
import type { WorkflowDefinition } from "./workflows/types.js";

type EdgeState = "idle" | "flowing" | "done" | "offered";
type Stop = { x: number; y: number; r: number };
type Edge = { group: SVGGElement; paths: SVGPathElement[] };
/** Steps are identified by their position in the definition, which is also the order of the discs. */
type Link = Edge & { from: number; to: number; fanOut: number[]; fanIn: number[] };

const svgElement = <K extends keyof SVGElementTagNameMap>(name: K) =>
  document.createElementNS("http://www.w3.org/2000/svg", name);

function curve(a: Stop, b: Stop) {
  const middle = (a.x + b.x) / 2;
  return `M${a.x} ${a.y}C${middle} ${a.y} ${middle} ${b.y} ${b.x} ${b.y}`;
}

function curveDown(a: Stop, b: Stop) {
  const middle = (a.y + b.y) / 2;
  return `C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
}

/** Stacked layout: parallel steps sit under each other, in separate lanes. */
function verticalLink(stops: Stop[], { from, to, fanOut, fanIn }: Link): string {
  const a = stops[from];
  const b = stops[to];
  const top = stops[fanOut[0]].y;
  const bottom = stops[fanIn.at(-1)!].y;
  return `M${a.x} ${a.y}V${bottom}${curveDown({ ...a, y: bottom }, { ...b, y: top })}V${b.y}`;
}

/** Draws the connectors from the rendered position of each stop, so CSS alone decides the layout. */
export function createFlowMap(map: HTMLElement, loopLabel: HTMLElement) {
  const svg = map.querySelector<SVGSVGElement>("svg")!;
  let discs: HTMLElement[] = [];
  let ids: string[] = [];
  let links: Link[] = [];
  let ask: Edge | undefined;
  let loop: Edge | undefined;
  let gate = -1;
  const arrow = svgElement("path");
  arrow.setAttribute("class", "loop-arrow");

  function edge(color: string): Edge {
    const group = svgElement("g");
    group.dataset.edge = "";
    group.dataset.color = color;
    group.dataset.state = "idle";
    const paths = ["edge-track", "edge-ink", "edge-dots"].map((className) => {
      const path = svgElement("path");
      path.setAttribute("class", className);
      if (className === "edge-ink") path.setAttribute("pathLength", "1");
      return path;
    });
    group.append(...paths);
    svg.append(group);
    return { group, paths };
  }

  const setPath = (target: Edge, path: string) => target.paths.forEach((item) => item.setAttribute("d", path));

  function draw() {
    if (!ask || !discs.length) return;
    const box = map.getBoundingClientRect();
    const stops = discs.map((disc) => {
      const rect = disc.getBoundingClientRect();
      return { x: rect.left + rect.width / 2 - box.left, y: rect.top + rect.height / 2 - box.top, r: rect.width / 2 };
    });
    const vertical = window.getComputedStyle(map).getPropertyValue("--flow-axis").trim() === "y";
    const first = stops[0];
    setPath(ask, vertical ? `M${first.x} ${first.y - first.r - 20}V${first.y}` : `M${-box.left - 10} ${first.y}H${first.x}`);
    for (const link of links) setPath(link, vertical ? verticalLink(stops, link) : curve(stops[link.from], stops[link.to]));
    if (!loop) return;
    const review = stops[gate];
    loopLabel.style.left = vertical ? "" : `${(first.x + review.x) / 2}px`;
    const label = loopLabel.getBoundingClientRect();
    const y = label.top + label.height / 2 - box.top;
    const corner = vertical ? 22 : 28;
    const edgeX = 4;
    setPath(loop, vertical
      ? `M${review.x} ${review.y}H${edgeX + corner}Q${edgeX} ${review.y} ${edgeX} ${review.y - corner}` +
        `V${first.y + corner}Q${edgeX} ${first.y} ${edgeX + corner} ${first.y}H${first.x - first.r - 19}`
      : `M${review.x} ${review.y}V${y + corner}Q${review.x} ${y} ${review.x - corner} ${y}` +
        `H${label.right - box.left + 16}M${label.left - box.left - 16} ${y}H${first.x + corner}` +
        `Q${first.x} ${y} ${first.x} ${y + corner}V${first.y - first.r - 22}`);
    arrow.setAttribute("d", vertical
      ? `M${first.x - first.r - 24} ${first.y - 7}l7 7l-7 7`
      : `M${first.x - 8} ${first.y - first.r - 28}l8 8l8 -8`);
  }

  const observer = new ResizeObserver(draw);

  return {
    show(definition: WorkflowDefinition, nextDiscs: HTMLElement[]) {
      observer.disconnect();
      svg.replaceChildren();
      discs = nextDiscs;
      const steps = definition.stages.flat();
      ids = steps.map((step) => step.id);
      gate = steps.findIndex((step) => step.kind === "review");
      loop = gate < 0 ? undefined : edge("you");
      loop?.group.append(arrow);
      if (loop) loop.group.dataset.edge = "loop";
      loopLabel.hidden = !loop;
      map.dataset.loop = String(!!loop);
      ask = edge(steps[0].color);
      let offset = 0;
      const stages = definition.stages.map((stage) => stage.map(() => offset++));
      links = stages.slice(1).flatMap((targets, index) => {
        const sources = stages[index];
        return sources.flatMap((from) => targets.map((to) => ({
          ...edge(steps[sources.length > 1 ? from : to].color), from, to, fanOut: targets, fanIn: sources,
        })));
      });
      observer.observe(map);
      observer.observe(loopLabel);
      discs.forEach((disc) => observer.observe(disc));
    },
    update({ round, steps }: FlowState) {
      const status = (index: number) => steps.find((step) => step.id === ids[index])?.status ?? "pending";
      const into = (index: number): EdgeState =>
        status(index) === "running" ? "flowing" : status(index) === "pending" ? "idle" : "done";
      if (ask) ask.group.dataset.state = round > 1 ? "done" : into(0);
      for (const link of links) {
        link.group.dataset.state = link.fanIn.length > 1 && link.fanOut.length === 1
          ? status(link.from) === "completed" ? "done" : "idle"
          : into(link.to);
      }
      if (loop) loop.group.dataset.state = round > 1 ? into(0) : status(gate) === "waiting" ? "offered" : "idle";
      draw();
    },
  };
}
