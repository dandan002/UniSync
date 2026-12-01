import { crc32, deflateRawSync } from "node:zlib";

// Builds small .docx files for tests, so no binary fixtures live in the repo.

// A zip with deflated entries. `claimSize` overrides the uncompressed size
// written in the headers, to imitate a zip bomb that lies about it.
export function zip(files: Record<string, string | Buffer>, claimSize?: number): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const packed = deflateRawSync(data);
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const size = claimSize ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, packed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const count = Object.keys(files).length;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// One paragraph per line. Lines starting with "• " become Word list items.
export function docx(lines: string[]): Buffer {
  const body = lines
    .map((l) => {
      const bullet = l.startsWith("• ");
      const text = bullet ? l.slice(2) : l;
      const props = bullet ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : "";
      return `<w:p>${props}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
    })
    .join("");
  return zip({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  });
}

// A typical Filipino student resume, personal-information section and all.
export const SAMPLE_RESUME = [
  "JUAN DELA CRUZ",
  "Blk 5 Lot 2, Brgy. San Isidro, Calamba City, Laguna",
  "juan.delacruz@example.com | 0917 123 4567",
  "CAREER OBJECTIVE",
  "To obtain an OJT position where I can apply my skills in web development.",
  "EDUCATION",
  "Bachelor of Science in Information Technology",
  "Laguna State Polytechnic University 2022 - Present",
  "PROJECTS",
  "Barangay Health Records System 2025",
  "• Built the patient database in MySQL for 3 health centers",
  "• Designed the dashboard in Figma",
  "WORK EXPERIENCE",
  "Service Crew — Jollibee Calamba",
  "June 2023 - Present",
  "• Served about 150 customers per shift",
  "• Trained 2 new crew members",
  "ORGANIZATIONS",
  "Treasurer, Junior Philippine Computer Society 2024 - 2025",
  "• Collected membership fees from 80 members",
  "SKILLS",
  "• HTML, CSS, JavaScript",
  "• MySQL, Figma",
  "• Customer service",
  "LANGUAGES",
  "English, Filipino",
  "PERSONAL INFORMATION",
  "Date of Birth: March 3, 2004",
  "Civil Status: Single",
  "Religion: Roman Catholic",
  "Height: 5'6\"",
  "CHARACTER REFERENCES",
  "Maria Santos, Professor, 0918 765 4321",
];
