import { z } from "zod";
import { apiUser, err, json } from "@/server/session";
import { hit } from "@/server/rateLimit";
import { copyCategory } from "@/server/categoryCopy";

const body = z.object({
  boardId: z.string().min(1).max(40),
  categoryId: z.string().min(1).max(40),
  clueIds: z.array(z.string().min(1).max(40)).max(12).optional(),
});

/** POST /api/categories/copy: one category from a board you can see, ready to add to yours (uploads copied too). */
export async function POST(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  if (!hit(`catcopy:${user.id}`, 60, 10 * 60_000)) return err("Too many copies, slow down", 429);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("That could not be copied. Reload the page and try again.");
  const category = await copyCategory(user, parsed.data.boardId, parsed.data.categoryId, parsed.data.clueIds);
  if (!category) return err("Category not found", 404);
  return json({ category });
}
