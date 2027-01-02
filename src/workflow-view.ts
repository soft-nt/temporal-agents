import { groups, stepsOf, workflows } from "./workflows/registry.js";
import type { Step, WorkflowDefinition } from "./workflows/types.js";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, attributes: Record<string, string> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function approvalIcon(): SVGSVGElement {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("class", "approval-icon");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  const person = document.createElementNS("http://www.w3.org/2000/svg", "path");
  person.setAttribute("d", "M6 7a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.5 14a4.5 4.5 0 0 1 7.1-3.7");
  const check = document.createElementNS("http://www.w3.org/2000/svg", "path");
  check.setAttribute("d", "m9 11.5 1.7 1.7 3.8-4.3");
  icon.append(person, check);
  return icon;
}

/** The workflow radios, one block per group. */
export function renderPicker(container: HTMLElement) {
  container.replaceChildren(...Object.entries(groups).flatMap(([group, label]) => {
    const members = workflows.filter((workflow) => workflow.group === group);
    if (!members.length) return [];
    return [element("div", { class: "workflow-group", role: "group", "aria-label": label, "data-group": group },
      element("p", { class: "workflow-group-name" }, label),
      element("div", { class: "workflow-options" }, ...members.map((workflow) =>
        element("div", { class: "workflow-option" },
          element("label", { class: "workflow-option-choice" },
            element("input", { type: "radio", name: "workflow", value: workflow.id }),
            element("span", { class: "workflow-option-title" },
              `${workflow.title} `,
              element("span", { class: "workflow-option-tag" },
                ...(workflow.tag === "Human approval" ? [approvalIcon(), workflow.tag] : [workflow.tag])),
            ),
          ),
          ...(workflow.simulateFailureDemo ? [element("label", { class: "workflow-option-demo" },
            element("input", { type: "checkbox", id: "simulate-failure" }),
            "Simulate a review-step failure and retry",
          )] : []),
          element("details", { class: "workflow-option-details" },
            element("summary", {}, "Details"),
            element("p", { class: "workflow-option-description" }, workflow.description),
          ),
        ))),
    )];
  }));
}

function stop(step: Step, column: number, position: number, parallel: number): HTMLLIElement {
  const item = element("li", {
    class: `stop-${step.id}`, "data-color": step.color, "data-kind": step.kind,
    ...(parallel > 1 ? { "data-lane": String(parallel === 2 ? position * 2 : position) } : {}),
  },
  element("button", {
    class: "stop", type: "button", "data-state": "pending", "aria-pressed": "false", "aria-controls": `${step.id}-step`,
  },
  element("span", { class: "disc", "aria-hidden": "true" }, step.mark),
  element("span", { class: "stop-text" },
    element("span", { class: "stop-name" }, step.label), " ",
    element("span", { class: "step-status" }, "Not started"), " ",
    element("span", { class: "stop-note" }, step.note),
  )));
  item.style.setProperty("--column", String(column + 1));
  item.style.setProperty("--row", parallel > 1 ? String(position + 1) : "1 / -1");
  return item;
}

function chapter(step: Step, final: boolean): HTMLElement {
  const body = element("div", { class: "chapter-body" }, element("p", { class: "chapter-intro" }, step.intro));
  if (step.kind === "agent") {
    body.append(element("p", { class: "retry-note", hidden: "" }), element("p", { class: "activity-status", hidden: "" }),
      element("details", { class: "activity-details", hidden: "" },
        element("summary", {}, element("span", { class: "activity-summary" },
          element("span", {}, "Activity ", element("span", { class: "activity-count" })),
          element("span", { class: "activity-current", hidden: "" }))),
        element("ol", { class: "tool-events", "aria-label": `${step.label} agent activity` })),
      element("details", { class: "prompt-details", hidden: "" },
        element("summary", {}, "Agent prompts"), element("div", { class: "prompt-records" })));
  }
  body.append(element("div", { class: "step-output" }));
  return element("article", {
    id: `${step.id}-step`, class: `chapter${final ? " chapter-final" : ""}`, "data-color": step.color, "data-state": "pending", hidden: "",
  },
  element("header", {}, element("h3", {}, step.label), element("p", { class: "step-status" }, "Not started")),
  body);
}

/** Replaces the map stops and reading chapters with those of a workflow, in step order. */
export function renderSteps(definition: WorkflowDefinition, stopList: HTMLElement, chapterList: HTMLElement) {
  const steps = stepsOf(definition);
  const items = definition.stages.flatMap((stage, column) =>
    stage.map((step, position) => stop(step, column, position, stage.length)));
  const chapters = steps.map((step, index) => chapter(step, index === steps.length - 1));
  stopList.style.setProperty("--columns", String(definition.stages.length));
  stopList.style.setProperty("--rows", String(Math.max(...definition.stages.map((stage) => stage.length))));
  stopList.replaceChildren(...items);
  chapterList.replaceChildren(...chapters);
  return { stops: items.map((item) => item.querySelector<HTMLButtonElement>(".stop")!), chapters };
}
