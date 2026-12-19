export const LIST_DEFAULT = 25;
export const LIST_MAX = 100;

export function parseListPage(
  limit?: number,
  cursor?: string
): { limit: number; offset: number } {
  const size = Math.min(Math.max(1, Math.floor(limit ?? LIST_DEFAULT)), LIST_MAX);
  const raw = cursor?.trim() ?? "";
  const offset = /^\d+$/.test(raw) ? Number(raw) : 0;
  return { limit: size, offset };
}

export function pageMeta(total: number, offset: number, pageSize: number) {
  return {
    total,
    next_cursor: offset + pageSize < total ? String(offset + pageSize) : null
  };
}

export function paginateInMemory<T>(
  items: readonly T[],
  limit?: number,
  cursor?: string
): { items: T[]; total: number; next_cursor: string | null } {
  const { limit: size, offset } = parseListPage(limit, cursor);
  const slice = items.slice(offset, offset + size);
  return { items: slice, ...pageMeta(items.length, offset, slice.length) };
}
