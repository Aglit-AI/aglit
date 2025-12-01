import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ToolsPaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

export function ToolsPagination({ currentPage, totalPages, onPageChange }: ToolsPaginationProps) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-end py-2">
      <div className="flex items-center gap-1">
        <button
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage === 1}
          className="p-1 text-slate-300 hover:text-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft size={12} />
        </button>

        {Array.from({ length: totalPages }, (_, i) => i + 1).map(page => (
          <button
            key={page}
            onClick={() => onPageChange(page)}
            className={`w-6 h-6 flex items-center justify-center text-xs font-medium rounded transition-colors ${
              page === currentPage
                ? 'bg-slate-700 text-white'
                : 'text-slate-300 hover:bg-slate-900/40'
            }`}
          >
            {page}
          </button>
        ))}

        <button
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage === totalPages}
          className="p-1 text-slate-300 hover:text-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronRight size={12} />
        </button>
      </div>
    </div>
  );
}
