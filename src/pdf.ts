import PDFDocument from "pdfkit";
import { marked, type Token, type Tokens } from "marked";
import { decodeHTML } from "entities";
import { fileURLToPath } from "node:url";

type Segment = { text: string; bold?: boolean; link?: string };

function inline(tokens: Token[], bold = false, link?: string): Segment[] {
  return tokens.flatMap((token): Segment[] => {
    if (token.type === "html" || token.type === "tag") return [];
    if (token.type === "br") return [{ text: "\n", bold, link }];
    if (token.type === "image") return [{ text: decodeHTML(token.text), bold }];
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

export async function createSummaryPdf(markdown: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 54, info: { Title: "Research summary" } });
  const regular = fileURLToPath(new URL("../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf", import.meta.url));
  const bold = fileURLToPath(new URL("../node_modules/dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf", import.meta.url));
  doc.registerFont("regular", regular).registerFont("bold", bold);
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  function write(parts: Segment[], size = 10, indent = 0) {
    const segments = parts.filter((part) => part.text);
    if (!segments.length) return;
    doc.x = doc.page.margins.left + indent;
    doc.fontSize(size);
    segments.forEach((part, index) => {
      doc.font(part.bold ? "bold" : "regular").fillColor(part.link ? "#075a9c" : "#111111");
      doc.text(part.text, {
        continued: index < segments.length - 1,
        width: doc.page.width - doc.page.margins.left - doc.page.margins.right - indent,
        link: part.link,
        underline: !!part.link,
        lineGap: 2,
      });
    });
    doc.moveDown(0.5);
  }

  function blocks(tokens: Token[], indent = 0) {
    for (const token of tokens) {
      switch (token.type) {
        case "heading": {
          const heading = token as Tokens.Heading;
          write(inline(heading.tokens, true), Math.max(12, 19 - heading.depth * 2), indent);
          break;
        }
        case "paragraph":
        case "text": {
          const text = token as Tokens.Text;
          write(text.tokens ? inline(text.tokens) : [{ text: decodeHTML(text.text) }], 10, indent);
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

  doc.font("bold").fontSize(20).text("Research summary").moveDown();
  blocks(marked.lexer(markdown));
  doc.end();
  return result;
}
