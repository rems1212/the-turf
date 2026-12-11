import { useEffect, useMemo, useState } from 'react';
import { getPageNumbers } from './paginationUtils';

export function PaginationControls({ page, pageCount, total, pageSize, onPage, label = 'Pagination' }) {
  if (pageCount <= 1) return null;

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  return (
    <nav className="app-pagination" aria-label={label}>
      <span className="app-pagination-info">Showing {start}–{end} of {total}</span>
      <div className="app-pagination-controls">
        <button type="button" className="app-page-button" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">Previous</button>
        {getPageNumbers(page, pageCount).map((pageNumber) => typeof pageNumber === 'number'
          ? <button
            type="button"
            key={pageNumber}
            className={`app-page-button app-page-number ${pageNumber === page ? 'active' : ''}`}
            onClick={() => onPage(pageNumber)}
            aria-current={pageNumber === page ? 'page' : undefined}
            aria-label={`Page ${pageNumber}`}
          >{pageNumber}</button>
          : <span className="app-page-ellipsis" key={pageNumber} aria-hidden="true">…</span>)}
        <button type="button" className="app-page-button" onClick={() => onPage(page + 1)} disabled={page >= pageCount} aria-label="Next page">Next</button>
      </div>
    </nav>
  );
}

export function PaginatedList({ items, pageSize = 10, resetKey, label, children }) {
  const [page, setPage] = useState(1);
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(items.length / safePageSize));
  const visibleItems = useMemo(
    () => items.slice((page - 1) * safePageSize, page * safePageSize),
    [items, page, safePageSize]
  );

  useEffect(() => {
    if (resetKey !== undefined) setPage(1);
  }, [resetKey]);
  useEffect(() => {
    setPage((currentPage) => Math.min(currentPage, pageCount));
  }, [pageCount]);

  return (
    <>
      {children(visibleItems)}
      <PaginationControls
        page={page}
        pageCount={pageCount}
        total={items.length}
        pageSize={safePageSize}
        onPage={setPage}
        label={label}
      />
    </>
  );
}
