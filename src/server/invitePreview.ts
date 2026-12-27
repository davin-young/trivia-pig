import { headers } from "next/headers";
import { APP_NAME } from "@/shared/app";
import { getManager } from "./live";
import { CLIENT_IP_HEADER, hit } from "./rateLimit";
import { MAX_ROOM_CODE_LENGTH } from "./watchToken";

/**
 * What a join link says about itself in a chat, or null for the general text. Only for a room
 * code: a watch or audience link holds a signed token instead, and must never lead back to the
 * code. Nothing for a game that is over or does not exist.
 */
export async function invitePreview(code: string): Promise<{ title: string; description: string } | null> {
  if (!new RegExp(`^[A-Za-z0-9]{4,${MAX_ROOM_CODE_LENGTH}}$`).test(code)) return null;
  // Past this, one address is trying codes rather than opening links. The page itself still works.
  if (!hit(`invite-preview:${(await headers()).get(CLIENT_IP_HEADER) ?? "direct"}`, 120, 60_000)) return null;
  const game = await getManager().findByCode(code);
  if (!game || game.status === "FINISHED") return null;
  return {
    title: `Join ${game.boardTitle} on ${APP_NAME}`,
    description: `Room code ${game.code}. Open this on your phone, no app or account.`,
  };
}
