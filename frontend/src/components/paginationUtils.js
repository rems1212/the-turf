export function getPageNumbers(page, pageCount) {
  if (pageCount <= 5) return Array.from({ length: pageCount }, (_, index) => index + 1);

  const pages = [1];
  const firstMiddlePage = page >= pageCount - 1
    ? Math.max(2, pageCount - 2)
    : Math.max(2, page - 1);
  const lastMiddlePage = page <= 2
    ? Math.min(pageCount - 1, 3)
    : Math.min(pageCount - 1, page + 1);

  if (firstMiddlePage > 2) pages.push('start-ellipsis');
  for (let pageNumber = firstMiddlePage; pageNumber <= lastMiddlePage; pageNumber += 1) {
    pages.push(pageNumber);
  }
  if (lastMiddlePage < pageCount - 1) pages.push('end-ellipsis');
  pages.push(pageCount);
  return pages;
}
