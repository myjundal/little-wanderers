type Result<T> = { data: T[] | null; error: { message: string } | null };
type PagedQuery<T> = { range(from: number, to: number): PromiseLike<Result<T>> };

/** Keep PostgREST URLs bounded and read every row within each ID batch. */
export async function readBatchedIds<T>(ids: string[], query: (batch: string[]) => PagedQuery<T>): Promise<Result<T>> {
  const data: T[] = [];
  for (let index = 0; index < ids.length; index += 100) {
    const batch = ids.slice(index, index + 100);
    for (let offset = 0; ; offset += 500) {
      const page = await query(batch).range(offset, offset + 499);
      if (page.error) return { data: null, error: page.error };
      const rows = page.data ?? [];
      data.push(...rows);
      if (rows.length < 500) break;
    }
  }
  return { data, error: null };
}
