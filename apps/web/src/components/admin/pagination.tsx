import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useAdminLanguage } from './admin-language';

export function Pagination({
  page, hasMore, onChange,
}: {
  page: number;
  hasMore: boolean;
  onChange: (page: number) => void;
}) {
  const t = useAdminLanguage();
  return (
    <nav className="admin-pagination" aria-label={t('分页', 'Pagination')}>
      <button
        aria-label={t('上一页', 'Previous page')}
        disabled={page <= 1}
        className="admin-button admin-icon"
        onClick={() => onChange(page - 1)}
      >
        <ChevronLeft size={15} />
      </button>
      <span aria-current="page">{page}</span>
      <button
        aria-label={t('下一页', 'Next page')}
        disabled={!hasMore}
        className="admin-button admin-icon"
        onClick={() => onChange(page + 1)}
      >
        <ChevronRight size={15} />
      </button>
    </nav>
  );
}
