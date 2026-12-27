/** The line under the title of the sign-in page: why the person is being asked, from where they were going. */
export function loginIntro(next: string): string {
  if (next.startsWith("/invite/")) return "Sign in or create an account to accept the invitation";
  if (next.startsWith("/share/")) return "Sign in to copy this board";
  if (next === "/player" || next.startsWith("/player?")) return "Sign in to keep your player card";
  if (next === "/tv" || next.startsWith("/tv/")) return "Sign in to connect your TV";
  return "Host sign in";
}
