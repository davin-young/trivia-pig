"use client";

import { useEffect, useState } from "react";

/** A block of text with a Copy button (prompts, commands, config). */
export function CopyBlock({ text, label, tall }: { text: string; label?: string; tall?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-black/30">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs text-white/60">{label}</span>
        <button
          type="button"
          className="rounded bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-white/20 pointer-coarse:min-h-11 pointer-coarse:px-4"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {}
          }}
        >
          {copied ? "Copied ✓" : "Copy"}
        </button>
      </div>
      <pre className={`overflow-auto whitespace-pre-wrap break-words p-3 text-xs leading-relaxed text-white/85 ${tall ? "max-h-72" : "max-h-48"}`}>{text}</pre>
    </div>
  );
}

type TokenRow = { id: string; name: string; hint: string; lastUsedAt: string | null; createdAt: string };

/** Create, see and revoke personal tokens, with ready-to-paste setup for the new one. */
interface AppRow {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Apps connected by signing in (OAuth), with a button to disconnect each one. */
export function ConnectedApps() {
  const [apps, setApps] = useState<AppRow[] | null>(null);
  async function load() {
    const r = await fetch("/api/me/apps");
    if (r.ok) setApps(((await r.json()) as { apps: AppRow[] }).apps);
  }
  useEffect(() => {
    void load();
  }, []);
  async function disconnect(a: AppRow) {
    if (!confirm(`Disconnect "${a.name}"? It stops working at once and has to sign in again.`)) return;
    await fetch(`/api/me/apps/${a.id}`, { method: "DELETE" });
    void load();
  }
  if (!apps) return null;
  if (!apps.length) return <p className="text-sm text-white/50">No apps connected by sign-in yet.</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {apps.map((a) => (
        <li key={a.id} className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate font-semibold">{a.name}</span>
          <span className="hidden text-xs text-white/50 sm:inline">
            connected {new Date(a.createdAt).toLocaleDateString()} · {a.lastUsedAt ? `used ${new Date(a.lastUsedAt).toLocaleDateString()}` : "never used"}
          </span>
          <button className="rounded bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-red-600" onClick={() => disconnect(a)}>Disconnect</button>
        </li>
      ))}
    </ul>
  );
}

export function TokenManager({ origin }: { origin: string }) {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await fetch("/api/me/tokens");
    if (r.ok) setTokens(((await r.json()) as { tokens: TokenRow[] }).tokens);
  }
  useEffect(() => {
    void load();
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await fetch("/api/me/tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() || "My AI" }) });
    const data = (await r.json().catch(() => ({}))) as { token?: string; error?: string };
    setBusy(false);
    if (!r.ok || !data.token) return setMsg(data.error ?? "Could not create a token.");
    setFresh(data.token);
    setName("");
    void load();
  }

  async function revoke(t: TokenRow) {
    if (!confirm(`Revoke "${t.name}"? Anything using it stops working at once.`)) return;
    await fetch(`/api/me/tokens/${t.id}`, { method: "DELETE" });
    if (fresh?.endsWith(t.hint)) setFresh(null);
    void load();
  }

  const mcpUrl = `${origin}/mcp`;
  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={create} className="flex flex-wrap gap-2">
        <input className="input max-w-xs flex-1" placeholder="Name it, e.g. Claude on my laptop" aria-label="Token name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button className="btn-primary" disabled={busy}>{busy ? "Creating…" : "Create token"}</button>
      </form>
      {msg && <div role="alert" className="rounded-lg bg-red-600/20 p-3 text-sm text-red-200">{msg}</div>}

      {fresh && (
        <div className="flex flex-col gap-2 rounded-xl border border-gold/60 bg-gold/10 p-3">
          <div className="text-sm font-semibold text-gold">Copy your token now. It is not shown again.</div>
          <CopyBlock label="Token" text={fresh} />
          <CopyBlock label="Claude Code: run this once in a terminal" text={`claude mcp add --transport http trivia-pig ${mcpUrl} --header "Authorization: Bearer ${fresh}"`} />
          <CopyBlock
            label="Other MCP apps (Cursor, VS Code and similar): add to the MCP settings file"
            text={JSON.stringify({ mcpServers: { "trivia-pig": { type: "http", url: mcpUrl, headers: { Authorization: `Bearer ${fresh}` } } } }, null, 2)}
          />
          <CopyBlock label="Plain HTTP: list your boards" text={`curl -H "Authorization: Bearer ${fresh}" ${origin}/api/v1/boards`} />
        </div>
      )}

      {tokens && tokens.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold">{t.name}</span>
              <code className="text-xs text-white/50">tp_…{t.hint}</code>
              <span className="hidden text-xs text-white/50 sm:inline">{t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleDateString()}` : "never used"}</span>
              <button className="rounded bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-red-600" onClick={() => revoke(t)}>Revoke</button>
            </li>
          ))}
        </ul>
      )}
      {tokens && tokens.length === 0 && !fresh && <p className="text-sm text-white/50">No tokens yet.</p>}
    </div>
  );
}
