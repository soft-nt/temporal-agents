declare const marked: { parse(text: string, options: { breaks: boolean }): string };
declare const DOMPurify: { sanitize(html: string, options: object): DocumentFragment };

const renderedOutputs = new WeakMap<HTMLElement, string>();

export function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export function setContent(element: HTMLElement, content: (string | Node)[]): void {
  const text = content.map((part) => typeof part === "string" ? part : part.textContent).join("");
  if (element.textContent !== text) element.replaceChildren(...content);
}

export function renderOutput(element: HTMLElement, text: string, workflowId?: string): void {
  if (renderedOutputs.get(element) === text) return;
  const fragment = DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li",
      "h1", "h2", "h3", "h4", "h5", "h6", "a", "img", "hr", "table", "thead", "tbody", "tr", "th", "td"],
    ALLOWED_ATTR: ["href", "src", "alt", "title"],
    ALLOW_DATA_ATTR: false,
  });
  fragment.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((link) => {
    try {
      const url = new URL(link.getAttribute("href")!);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Unsupported link");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } catch {
      link.removeAttribute("href");
    }
  });
  fragment.querySelectorAll<HTMLImageElement>("img").forEach((image) => {
    try {
      const src = image.getAttribute("src") ?? "";
      const local = workflowId && src.startsWith(`/api/agents/${workflowId}/images/`) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg)$/.test(src.slice(`/api/agents/${workflowId}/images/`.length));
      const url = new URL(src, location.origin);
      const legacy = url.protocol === "https:" && ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.host) && !url.username && !url.password;
      if (!local && !legacy) throw new Error("Unsupported image");
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
    } catch {
      image.replaceWith(document.createTextNode(image.alt));
    }
  });
  element.replaceChildren(fragment);
  renderedOutputs.set(element, text);
}
