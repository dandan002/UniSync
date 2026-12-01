import "server-only";
import { inflateRawSync } from "node:zlib";

// Recognizing uploaded files by their bytes, not their name or the type the
// browser claims, and getting text out of Word files without a dependency.

export type FileKind = "pdf" | "docx" | "jpeg" | "png" | "webp";

export function sniff(buf: Buffer): FileKind | null {
  if (buf.length < 12) return null;
  const head = buf.subarray(0, 12).toString("latin1");
  if (head.startsWith("%PDF-")) return "pdf";
  if (buf[0] === 0x89 && head.slice(1, 4) === "PNG") return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "webp";
  // A .docx is a zip with word/document.xml inside. Other zips (.xlsx,
  // .pptx, plain archives) don't have it.
  if (buf.readUInt32LE(0) === 0x04034b50 && buf.includes("word/document.xml")) return "docx";
  return null;
}

// Word's XML for a resume is far smaller than this. Anything bigger is a
// zip bomb or not a resume.
const MAX_XML_BYTES = 4 * 1024 * 1024;

// Reads one file out of a zip through the central directory, which holds
// the real sizes even when the local headers don't.
function unzipEntry(buf: Buffer, name: string): Buffer | null {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const packed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (buf.toString("utf8", p + 46, p + 46 + nameLen) === name) {
      if (size > MAX_XML_BYTES) return null;
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + packed > buf.length) return null;
      const data = buf.subarray(start, start + packed);
      if (method === 0) return Buffer.from(data);
      // maxOutputLength stops a lying size field from inflating without end.
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES });
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? "";
  });
}

// The text of a .docx, one line per paragraph. List items get a bullet so
// the rule-based reader can tell them apart. Returns null for a damaged file.
export function docxText(buf: Buffer): string | null {
  let xml: Buffer | null;
  try {
    xml = unzipEntry(buf, "word/document.xml");
  } catch {
    return null;
  }
  if (!xml) return null;
  const body = xml.toString("utf8");
  const lines = body.split(/<\/w:p>/).map((para) => {
    const text = decode(
      para
        .replace(/<w:tab\/>/g, "\t")
        .replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n")
        .replace(/<[^>]+>/g, ""),
    )
      .replace(/[ \t]+/g, " ")
      .trim();
    return text && /<w:numPr>/.test(para) ? `• ${text}` : text;
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Rough checks on a PDF before paying to read it. Page objects in compressed
// object streams aren't counted, so this can undercount but never overcounts.
export function pdfInfo(buf: Buffer): { pages: number; encrypted: boolean } {
  const s = buf.toString("latin1");
  return { pages: (s.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length, encrypted: /\/Encrypt\b/.test(s) };
}
