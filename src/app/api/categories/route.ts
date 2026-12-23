import { apiUser, json } from "@/server/session";
import { categorySources } from "@/server/categoryCopy";

/** GET /api/categories: boards whose categories you can copy into your own boards. */
export async function GET() {
  const user = await apiUser();
  if (user instanceof Response) return user;
  return json({ sources: await categorySources(user) });
}
