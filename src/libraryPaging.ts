/** Paging helpers shared by the library file list. */
export const LIBRARY_PAGE_SIZE = 10;

/** Total pages for `total` files; an empty library still has one page. */
export function libraryPageCount(total: number, pageSize = LIBRARY_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
}

/** A one-based page number clamped into the available range. */
export function clampLibraryPage(page: number, total: number, pageSize = LIBRARY_PAGE_SIZE): number {
  const pages = libraryPageCount(total, pageSize);
  const value = Number.isFinite(page) ? Math.floor(page) : 1;
  return Math.min(Math.max(1, value), pages);
}

/** The slice of `items` on a one-based page. */
export function libraryPageItems<T>(
  items: readonly T[],
  page: number,
  pageSize = LIBRARY_PAGE_SIZE,
): T[] {
  const current = clampLibraryPage(page, items.length, pageSize);
  const start = (current - 1) * pageSize;
  return items.slice(start, start + pageSize);
}
