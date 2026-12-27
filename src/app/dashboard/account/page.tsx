import { cookies } from "next/headers";
import { AppNav } from "@/components/AppNav";
import { AccountForms } from "@/components/dashboard/AccountForms";
import { passwordRuleFor } from "@/server/account";
import { SESSION_COOKIE } from "@/server/auth";
import { requireUser } from "@/server/session";

export const metadata = { title: "Account" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const user = await requireUser("/dashboard/account");
  const rule = await passwordRuleFor(user, (await cookies()).get(SESSION_COOKIE)?.value);
  return (
    <>
      <AppNav user={user} active="account" />
      <main className="mx-auto flex max-w-xl flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="text-2xl font-bold">Your account</h1>
          <p className="text-sm break-words text-white/60">Signed in as {user.email}</p>
        </div>
        <AccountForms name={user.name} email={user.email} passwordRule={rule} hasPassword={!!user.passwordHash} hasDefaults={!!user.gameDefaults} />
      </main>
    </>
  );
}
