import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { AppNav } from "@/components/AppNav";
import { LocalTime } from "@/components/LocalTime";
import { CopyToMineButton } from "@/components/dashboard/actions";
import { prisma } from "@/server/db";
import { boardSummary } from "@/server/boards";
import { requireUser } from "@/server/session";

export const metadata = { title: "All boards" };
export const dynamic = "force-dynamic";

type Search = { q?: string; user?: string; status?: string };

const STATUSES = ["ACTIVE", "ARCHIVED", "TRASHED"] as const;

/** Super-admin: every board on the site, from every account. Read-only: preview, practice, export. */
export default async function AdminBoardsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const me = await requireUser("/admin/boards");
  if (!me.isAdmin) notFound();
  const sp = await searchParams;
  const q = sp.q?.trim() ?? "";
  const status = STATUSES.find((s) => s === sp.status);

  const where: Prisma.BoardWhereInput = {
    ...(sp.user ? { ownerId: sp.user } : {}),
    ...(status ? { status } : {}),
    ...(q
      ? {
          OR: [
            { title: { contains: q, mode: "insensitive" } },
            { description: { contains: q, mode: "insensitive" } },
            { owner: { email: { contains: q, mode: "insensitive" } } },
            { owner: { name: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  const [boards, total, owner] = await Promise.all([
    prisma.board.findMany({ where, include: { owner: { select: { name: true, email: true } } }, orderBy: { updatedAt: "desc" }, take: 500 }),
    prisma.board.count({ where }),
    sp.user ? prisma.user.findUnique({ where: { id: sp.user }, select: { name: true, email: true } }) : null,
  ]);

  const href = (patch: Partial<Search>) => {
    const next = { ...sp, ...patch };
    const params = new URLSearchParams(Object.entries(next).filter(([, v]) => v !== undefined && v !== "") as [string, string][]);
    const s = params.toString();
    return `/admin/boards${s ? `?${s}` : ""}`;
  };

  return (
    <>
      <AppNav user={me} active="admin" />
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-bold">
            All boards
            {owner && <span className="text-white/60"> · {owner.name || owner.email}</span>}
          </h1>
          <Link href="/admin" className="text-sm text-gold underline">← Admin</Link>
        </div>

        <form className="flex flex-wrap items-center gap-2" action="/admin/boards">
          {sp.user && <input type="hidden" name="user" value={sp.user} />}
          {status && <input type="hidden" name="status" value={status} />}
          <input name="q" defaultValue={q} placeholder="Search title, description or owner" className="input min-w-[16rem] flex-1" />
          <button className="btn-ghost !px-3 !py-1.5 text-sm">Search</button>
        </form>

        <div className="flex flex-wrap gap-1.5 text-sm">
          <Link href={href({ status: undefined })} className={`rounded px-2 py-1 ${!status ? "bg-gold text-black" : "bg-white/10"}`}>All</Link>
          {STATUSES.map((s) => (
            <Link key={s} href={href({ status: s })} className={`rounded px-2 py-1 ${status === s ? "bg-gold text-black" : "bg-white/10"}`}>
              {s.toLowerCase()}
            </Link>
          ))}
          {sp.user && <Link href={href({ user: undefined })} className="rounded bg-white/10 px-2 py-1">✕ every owner</Link>}
        </div>

        <div className="text-sm text-white/50">{total > boards.length ? `Showing ${boards.length} of ${total}` : `${total} board${total === 1 ? "" : "s"}`}</div>

        <section className="card overflow-x-auto !p-0">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-panel-2 text-left text-white/60">
              <tr>
                <th className="px-3 py-2">Board</th>
                <th className="px-3 py-2">Owner</th>
                <th className="px-3 py-2">Rounds</th>
                <th className="px-3 py-2">Updated</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {boards.map((b) => {
                const s = boardSummary(b);
                return (
                  <tr key={b.id} className="border-t border-line">
                    <td className="px-3 py-2">
                      <div className="font-semibold">
                        {b.title}
                        {b.status !== "ACTIVE" && <span className="ml-1.5 rounded bg-white/10 px-1.5 text-xs text-white/60">{b.status.toLowerCase()}</span>}
                      </div>
                      {b.description && <div className="line-clamp-1 text-xs text-white/50">{b.description}</div>}
                    </td>
                    <td className="px-3 py-2">
                      <Link href={href({ user: b.ownerId })} className="hover:underline">
                        <div>{b.owner.name || "—"}</div>
                        <div className="text-xs text-white/50">{b.owner.email}</div>
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-white/60">
                      {s.rounds.join(" + ") || "—"}
                      {s.hasFinal && " + final"}
                    </td>
                    <td className="px-3 py-2 text-white/60"><LocalTime at={b.updatedAt} kind="short" /></td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1.5">
                        <Link href={`/boards/${b.id}/preview`} className="btn-ghost !px-3 !py-1.5 text-sm">View</Link>
                        {b.status !== "TRASHED" && <Link href={`/boards/${b.id}/practice`} className="btn-ghost !px-3 !py-1.5 text-sm">Practice</Link>}
                        <a href={`/api/boards/${b.id}/export`} className="btn-ghost !px-3 !py-1.5 text-sm">Export</a>
                        {b.ownerId !== me.id && <CopyToMineButton boardId={b.id} />}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!boards.length && (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-white/60">No boards match.</td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
