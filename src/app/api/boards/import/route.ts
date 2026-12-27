import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { apiUser, err, json } from "@/server/session";
import { reId } from "@/server/boards";
import { parseBoardText, type ParsedBoard } from "@/shared/parseBoardText";

const jsonBody = z.object({
  text: z.string().default(""),
  filename: z.string().max(300).optional(),
  format: z.enum(["csv", "json"]).optional(),
  title: z.string().max(300).optional(),
});

/**
 * Import a board as a NEW board. Accepts either a multipart upload (`file`)
 * or JSON `{ text, filename?, format?: "csv" | "json", title? }`.
 */
export async function POST(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;

  let text = "";
  let filename = "";
  let title: string | undefined;
  const ctype = req.headers.get("content-type") ?? "";
  try {
    if (ctype.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return err("No file");
      if (file.size > 2_000_000) return err("File too large (max 2 MB)", 413);
      text = await file.text();
      filename = file.name;
      title = (form.get("title") as string | null) || undefined;
    } else {
      const body = jsonBody.parse(await req.json());
      text = body.text;
      // The dashboard sends the file's own name; older callers send only a format.
      filename = body.filename ?? (body.format ? `board.${body.format}` : "");
      title = body.title;
    }
  } catch {
    return err("Couldn't read the upload");
  }
  if (!text.trim()) return err("The file is empty");
  if (text.length > 2_000_000) return err("File too large", 413);

  // What is inside decides, not the file's name: our own CSV or JSON, or any other table or list.
  let parsed: ParsedBoard;
  try {
    parsed = parseBoardText(text);
  } catch (e) {
    return err(`Couldn't import: ${(e as Error).message.slice(0, 400)}`);
  }

  const board = await prisma.board.create({
    data: {
      ownerId: user.id,
      title: (title || parsed.title || filename.replace(/\.(csv|json|tsv|txt)$/i, "") || "Imported board").slice(0, 120),
      description: (parsed.description ?? "").slice(0, 1000),
      tags: (parsed.tags ?? []).slice(0, 20).map((t) => t.toLowerCase().slice(0, 30)),
      content: reId(parsed.content) as unknown as Prisma.InputJsonValue,
    },
  });
  // Said by the editor when it opens: a file has no preview, so this is where guesses show up.
  return json({ id: board.id, guessed: parsed.guessed, skipped: parsed.skipped.slice(0, 200), skippedCount: parsed.skipped.length });
}
