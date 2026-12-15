import { z } from "zod";

// One Zod schema per shape: it gives the TypeScript type, the runtime check
// and the JSON Schema the model sees, so the three can never drift apart.

export const CATEGORIES = ["call", "meeting", "follow_up", "general"] as const;
export const CategorySchema = z.enum(CATEGORIES);

export const NoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  category: CategorySchema,
  createdAt: z.string().describe("ISO 8601 timestamp, UTC"),
});
export type Note = z.infer<typeof NoteSchema>;

// What list_notes returns per note: short enough that a page of them
// doesn't flood the model's context. get_note fetches the full body.
export const NoteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  category: CategorySchema,
  createdAt: z.string(),
});
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

const KEY_PREFIX = "note:";
const keyFor = (id: string) => `${KEY_PREFIX}${id}`;

// Notes live in Workers KV, never in module memory: Cloudflare runs many
// copies of this Worker, and the next call may land on a different one.
export async function createNote(
  kv: KVNamespace,
  input: { title: string; body: string; category: Note["category"] },
): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    title: input.title,
    body: input.body,
    category: input.category,
    createdAt: new Date().toISOString(),
  };
  const summary: NoteSummary = {
    id: note.id,
    title: note.title,
    category: note.category,
    createdAt: note.createdAt,
  };
  // The summary rides along as KV metadata, so listing needs one KV call,
  // not one get per note.
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const raw = await kv.get(keyFor(id));
  if (raw === null) return null;
  // Validate what we read back too: stored data can be old, hand-edited or
  // corrupt. Invalid JSON would throw before safeParse runs, so catch it too.
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = NoteSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteSummary>({ prefix: KEY_PREFIX, limit, cursor });
  const notes = page.keys.flatMap((k) => {
    const parsed = NoteSummarySchema.safeParse(k.metadata);
    return parsed.success ? [parsed.data] : [];
  });
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was nothing to delete, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}
