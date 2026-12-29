import PDFDocument from "pdfkit";
import { marked, type Token, type Tokens } from "marked";
import { decodeHTML } from "entities";
import { fileURLToPath } from "node:url";
import { fetchWikimediaImage, imageIdFromReference, readStoredImage } from "./image-store.js";

type Segment = { text: string; bold?: boolean; link?: string; image?: string };

function inline(tokens: Token[], bold = false, link?: string): Segment[] {
  return tokens.flatMap((token): Segment[] => {
    if (token.type === "html" || token.type === "tag") return [];
    if (token.type === "br") return [{ text: "\n", bold, link }];
    if (token.type === "image") return [{ text: decodeHTML(token.text), image: (token as Tokens.Image).href }];
    if (token.type === "link") {
      const linkToken = token as Tokens.Link;
      let href: string | undefined;
      try {
        const url = new URL(linkToken.href);
        if (url.protocol === "https:" || url.protocol === "http:") href = url.href;
      } catch {}
      const parts = inline(linkToken.tokens, bold, href);
      return href ? [...parts, { text: ` (${href})` }] : parts;
    }
    if ("tokens" in token && token.tokens) return inline(token.tokens, bold || token.type === "strong", link);
    return "text" in token && typeof token.text === "string" ? [{ text: decodeHTML(token.text), bold, link }] : [];
  });
}

export async function createSummaryPdf(markdown: string, workflowId?: string): Promise<Buffer> {
  const tokens = marked.lexer(markdown);
  const urls = new Set<string>();
  marked.walkTokens(tokens, (token) => {
    if (token.type !== "image" || urls.size >= 4) return;
    const reference = (token as Tokens.Image).href;
    if (workflowId && imageIdFromReference(workflowId, reference)) {
      urls.add(reference);
      return;
    }
    try {
      const url = new URL(reference);
      if (url.protocol === "https:" && ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.host) && !url.username && !url.password) urls.add(url.href);
    } catch {}
  });
  const images = new Map<string, Buffer>();
  await Promise.all([...urls].map(async (url) => {
    try {
      const imageId = workflowId && imageIdFromReference(workflowId, url);
      images.set(url, imageId && workflowId ? await readStoredImage(workflowId, imageId) : await fetchWikimediaImage(url));
    } catch {}
  }));
  const doc = new PDFDocument({ size: "A4", margins: { top: 62, bottom: 68, left: 62, right: 62 }, bufferPages: true, info: { Title: "Research summary" } });
  const font = (name: string) => fileURLToPath(new URL(`../node_modules/dejavu-fonts-ttf/ttf/${name}.ttf`, import.meta.url));
  doc.registerFont("regular", font("DejaVuSerif"))
    .registerFont("bold", font("DejaVuSerif-Bold"))
    .registerFont("sans", font("DejaVuSans"))
    .registerFont("heading", font("DejaVuSans-Bold"));
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  function write(parts: Segment[], size = 10.5, indent = 0, heading = false) {
    let text: Segment[] = [];
    const writeText = () => {
      const segments = text.filter((part) => part.text);
      if (!segments.length) return;
      doc.x = doc.page.margins.left + indent;
      doc.fontSize(size);
      segments.forEach((part, index) => {
        doc.font(heading ? "heading" : part.bold ? "bold" : "regular").fillColor(part.link ? "#2446cf" : "#15213b");
        doc.text(part.text, {
          continued: index < segments.length - 1,
          width: doc.page.width - doc.page.margins.left - doc.page.margins.right - indent,
          link: part.link,
          underline: !!part.link,
          lineGap: 4,
        });
      });
      text = [];
    };
    for (const part of parts) {
      if (!part.image) {
        text.push(part);
        continue;
      }
      writeText();
      const data = images.get(part.image);
      let rendered = false;
      if (data) {
        try {
          const image = (doc as typeof doc & { openImage(data: Buffer): { width: number; height: number } }).openImage(data);
          if (image.width > 0 && image.height > 0 && image.width * image.height <= 25_000_000) {
            const maxWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right - indent;
            const maxHeight = Math.min(360, doc.page.height - doc.page.margins.top - doc.page.margins.bottom);
            const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
            const height = image.height * scale;
            if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
            doc.image(data, doc.page.margins.left + indent, doc.y, { width: image.width * scale, height });
            doc.y += height + 6;
            rendered = true;
          }
        } catch {}
      }
      if (!rendered) text.push({ text: part.text || "[Image unavailable]" });
    }
    writeText();
    doc.moveDown(0.65);
  }

  function blocks(tokens: Token[], indent = 0) {
    for (const token of tokens) {
      switch (token.type) {
        case "heading": {
          const heading = token as Tokens.Heading;
          if (doc.y + 70 > doc.page.height - doc.page.margins.bottom) doc.addPage();
          doc.moveDown(0.35);
          write(inline(heading.tokens, true), Math.max(11, 19 - heading.depth * 2), indent, true);
          break;
        }
        case "paragraph":
        case "text": {
          const text = token as Tokens.Text;
          write(text.tokens ? inline(text.tokens) : [{ text: decodeHTML(text.text) }], 10.5, indent);
          break;
        }
        case "list": {
          const list = token as Tokens.List;
          list.items.forEach((item, index) => {
            const prefix = list.ordered ? `${Number(list.start) + index}. ` : "• ";
            const [first, ...rest] = item.tokens;
            if (first && "tokens" in first && first.tokens) write([{ text: prefix }, ...inline(first.tokens)], 10, indent + 12);
            else if (first && "text" in first) write([{ text: prefix + first.text }], 10, indent + 12);
            blocks(rest, indent + 24);
          });
          break;
        }
        case "blockquote":
          blocks((token as Tokens.Blockquote).tokens, indent + 16);
          break;
        case "code":
          write([{ text: token.text }], 9, indent + 12);
          break;
        case "html":
          write([{ text: decodeHTML(token.text.replace(/<[^>]*>/g, " ")) }], 10, indent);
          break;
        case "table": {
          const table = token as Tokens.Table;
          for (const row of [table.header, ...table.rows]) {
            const parts: Segment[] = [];
            row.forEach((cell, index) => {
              if (index) parts.push({ text: "  |  " });
              parts.push(...inline(cell.tokens, cell.header));
            });
            write(parts, 9, indent);
          }
          break;
        }
      }
    }
  }

  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  doc.font("heading").fontSize(9).fillColor("#2446cf").text("COPILOT AGENT FLOW", { characterSpacing: 1.2 });
  doc.moveDown(1.2);
  doc.font("heading").fontSize(28).fillColor("#15213b").text("Research summary");
  doc.moveDown(0.5);
  doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.margins.left + width, doc.y).lineWidth(1).strokeColor("#c9d3e2").stroke();
  doc.moveDown(1.2);
  blocks(tokens);
  const pages = doc.bufferedPageRange();
  for (let index = 0; index < pages.count; index++) {
    doc.switchToPage(index);
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 44;
    doc.moveTo(doc.page.margins.left, y - 10).lineTo(doc.page.width - doc.page.margins.right, y - 10).lineWidth(0.5).strokeColor("#c9d3e2").stroke();
    doc.font("sans").fontSize(8).fillColor("#4b5873");
    doc.text("COPILOT AGENT FLOW  /  RESEARCH SUMMARY", doc.page.margins.left, y, { lineBreak: false });
    doc.text(`${index + 1} / ${pages.count}`, doc.page.margins.left, y, { width, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottomMargin;
  }
  doc.end();
  return result;
}
