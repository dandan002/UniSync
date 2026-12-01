import { clientIp, sameOrigin } from "@/lib/http";
import { MAX_UPLOAD_BYTES } from "@/lib/import/shared";
import { readResume } from "@/lib/import/read";
import { allow } from "@/lib/limit";

// Reads a resume the student uploads during onboarding. Public, because
// students start before they have an account, so it's limited per IP and
// per file. The file is read in memory and never stored.

export const maxDuration = 60;

function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (!sameOrigin(req)) return fail(403, "Cross-site requests aren't allowed.");
  if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) return fail(415, "Send the file as a form upload.");
  // Room for the form's own boundaries and headers on top of the file.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 64_000) {
    return fail(413, "That file is over 4 MB. Upload a smaller file, or a photo of just your resume.");
  }

  const ip = clientIp(req);
  if (!allow(`import:10m:${ip}`, 6, 10 * 60_000) || !allow(`import:day:${ip}`, 30, 24 * 60 * 60_000)) {
    return fail(429, "That's a lot of uploads. Wait a few minutes, or answer the questions instead.");
  }

  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    return fail(400, "Upload your resume as a file.");
  }
  if (!(file instanceof File) || file.size === 0) return fail(400, "Choose a file first.");
  if (file.size > MAX_UPLOAD_BYTES) return fail(413, "That file is over 4 MB. Upload a smaller file, or a photo of just your resume.");

  const result = await readResume(Buffer.from(await file.arrayBuffer()), file.name);
  if (!result.ok) return fail(result.status, result.error);
  return Response.json(result.data, { headers: { "cache-control": "no-store" } });
}
