import type { Memory, MemoryType } from "./memory";

// A Record, so that adding a kind of memory fails the type check until it is here.
const HEADINGS: Record<MemoryType, string> = {
  project: "Projects",
  decision: "Decisions",
  person: "People",
  note: "Notes",
  chat: "Chats",
};

/** Names come from apps, so keep them from starting a new line of Markdown. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const day = (timestamp: string) => timestamp.slice(0, 10);

function entry(memory: Memory): string {
  const title = memory.about ? oneLine(memory.about) : day(memory.created_at);
  const saved = [`Saved ${day(memory.created_at)}`];
  if (day(memory.updated_at) !== day(memory.created_at)) saved.push(`updated ${day(memory.updated_at)}`);
  if (memory.source) saved.push(`from ${oneLine(memory.source)}`);
  return `### ${title}\n\n${memory.content.trim()}\n\n_${saved.join(", ")}_`;
}

/** Every memory as one readable Markdown document, grouped by kind. */
export function toMarkdown(memories: Memory[]): string {
  const sections = Object.entries(HEADINGS).flatMap(([type, heading]) => {
    const entries = memories.filter((memory) => memory.type === type).map(entry);
    return entries.length > 0 ? [`## ${heading}`, ...entries] : [];
  });
  return `${["# Memories", ...sections].join("\n\n")}\n`;
}
