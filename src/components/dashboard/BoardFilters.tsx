"use client";

import { useState } from "react";
import Form from "next/form";

export interface BoardFilterValues {
  q: string;
  sort: string;
  folder: string;
  tag: string;
}

/** Search, sort and filters above the boards. A pick applies at once; the button is only for browsers without scripts. */
export function BoardFilters({ values, sorts, folders, tags, keep }: { values: BoardFilterValues; sorts: { id: string; label: string }[]; folders: string[]; tags: string[]; keep: Record<string, string | undefined> }) {
  // Kept in state so that a tag or folder clicked on a card shows up here, without rebuilding the
  // form (which would take the focus out of the field in use).
  const [from, setFrom] = useState(values);
  const [now, setNow] = useState(values);
  if ((Object.keys(values) as (keyof BoardFilterValues)[]).some((k) => values[k] !== from[k])) {
    setFrom(values);
    setNow(values);
  }
  const select = (name: "sort" | "folder" | "tag", label: string, options: { id: string; label: string }[]) => (
    <select
      name={name}
      aria-label={label}
      value={now[name]}
      onChange={(e) => {
        setNow({ ...now, [name]: e.target.value });
        e.target.form?.requestSubmit();
      }}
      className="input !w-auto max-w-full max-sm:min-h-11 max-sm:flex-1"
    >
      {options.map((o) => (
        <option key={o.id} value={o.id}>{o.label}</option>
      ))}
    </select>
  );
  return (
    <Form action="/dashboard" scroll={false} className="flex flex-wrap gap-2">
      {Object.entries(keep).map(([name, value]) => value && <input key={name} type="hidden" name={name} value={value} />)}
      <input
        className="input !w-auto min-w-0 flex-1 max-sm:min-h-11 max-sm:basis-full"
        type="search"
        enterKeyHint="search"
        name="q"
        value={now.q}
        onChange={(e) => setNow({ ...now, q: e.target.value })}
        placeholder="Search boards, tags, folders…"
        aria-label="Search boards"
      />
      {select("sort", "Sort by", sorts)}
      {folders.length > 0 && select("folder", "Folder", [{ id: "", label: "All folders" }, { id: "-", label: "No folder" }, ...folders.map((f) => ({ id: f, label: `📁 ${f}` }))])}
      {tags.length > 0 && select("tag", "Tag", [{ id: "", label: "All tags" }, ...tags.map((t) => ({ id: t, label: `#${t}` }))])}
      <noscript>
        <button className="btn-ghost">Filter</button>
      </noscript>
    </Form>
  );
}
