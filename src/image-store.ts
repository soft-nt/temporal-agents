import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { temporalPort } from "./temporal/config.js";

const uuidPattern = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const workflowPattern = new RegExp(`^(?:copilot-v4-)?${uuidPattern}$`);
const imagePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg)$/;
const maxImageBytes = 5 * 1024 * 1024;

export const validWorkflowId = (id: string) => workflowPattern.test(id);

function rootDirectory(): string {
  return join(process.env.IMAGE_STORE_DIR || join(tmpdir(), `copilot-agent-flow-images-${process.getuid?.() ?? "user"}`), `temporal-${temporalPort}`);
}

function directory(workflowId: string): string {
  if (!validWorkflowId(workflowId)) throw new Error("Invalid workflow ID");
  return join(rootDirectory(), workflowId);
}

export async function cleanupImageStores(historyExists: (workflowId: string) => Promise<boolean>): Promise<void> {
  const root = rootDirectory();
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isDirectory() || !validWorkflowId(entry.name)) continue;
    let exists: boolean;
    try {
      exists = await historyExists(entry.name);
    } catch {
      continue;
    }
    if (exists) continue;
    const dir = directory(entry.name);
    try {
      for (const file of await readdir(dir, { withFileTypes: true })) {
        if (file.isFile() && imagePattern.test(file.name)) await unlink(join(dir, file.name));
      }
      await rmdir(dir);
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
}

export function imageReference(workflowId: string, imageId: string): string {
  if (!validWorkflowId(workflowId) || !imagePattern.test(imageId)) throw new Error("Invalid image reference");
  return `/api/agents/${workflowId}/images/${imageId}`;
}

export function imageIdFromReference(workflowId: string, reference: string): string | undefined {
  const prefix = `/api/agents/${workflowId}/images/`;
  if (!validWorkflowId(workflowId) || !reference.startsWith(prefix)) return;
  const imageId = reference.slice(prefix.length);
  return imagePattern.test(imageId) ? imageId : undefined;
}

function imageType(data: Buffer): "png" | "jpg" | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpg";
}

export async function storeImage(workflowId: string, data: Buffer): Promise<string> {
  const type = imageType(data);
  if (!type || data.length > maxImageBytes) throw new Error("Unsupported or oversized image");
  const dir = directory(workflowId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const id = `${randomUUID()}.${type}`;
  await writeFile(join(dir, id), data, { mode: 0o600, flag: "wx" });
  return imageReference(workflowId, id);
}

export async function readStoredImage(workflowId: string, imageId: string): Promise<Buffer> {
  if (!imagePattern.test(imageId)) throw new Error("Invalid image ID");
  const path = join(directory(workflowId), imageId);
  const info = await stat(path);
  if (!info.isFile() || info.size > maxImageBytes) throw new Error("Invalid image file");
  const data = await readFile(path);
  if (data.length > maxImageBytes || imageType(data) !== imageId.split(".").pop()) throw new Error("Invalid image file");
  return data;
}

export async function fetchWikimediaImage(reference: string): Promise<Buffer> {
  const url = new URL(reference);
  if (url.protocol !== "https:" || !["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.host) || url.username || url.password) {
    throw new Error("Unsupported image URL");
  }
  const response = await fetch(url, {
    headers: { "User-Agent": process.env.WIKIMEDIA_USER_AGENT?.trim() || "LocalCopilotResearchDemoBot/1.0 (https://github.com/soft-nt)" },
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.body || !/^image\/(png|jpeg)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw new Error("Image unavailable or unsupported");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxImageBytes) {
      await reader.cancel();
      throw new Error("Image too large");
    }
    chunks.push(Buffer.from(value));
  }
  const data = Buffer.concat(chunks);
  if (!imageType(data)) throw new Error("Invalid image format");
  return data;
}
