import { FiX } from "react-icons/fi";

function DetailDrawer({
  open,
  onClose,
  title,
  subtitle,
  headers = [],
  children,
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />

      <div className="relative z-10 h-full w-full sm:max-w-[680px] bg-[#101A2A] border-l border-[#40516A] flex flex-col shadow-2xl overflow-hidden text-[#F5F7FA]">
        {title || subtitle ? (
          <div className="px-5 py-4 sm:px-6 sm:py-5 border-b border-[#2B3D52] bg-[#0B111D] shrink-0">
            <div className="flex justify-between items-start gap-3">
              <div className="min-w-0">
                {title && (
                  <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#F5F7FA] truncate">
                    {title}
                  </h2>
                )}
                {subtitle && (
                  <p className="text-[#C1CCDC] text-xs sm:text-[13px] mt-1">
                    {subtitle}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                className="h-9 w-9 shrink-0 flex items-center justify-center rounded-full border border-[#40516A] bg-[#182434] hover:bg-[#2D3A4A] hover:border-[#F0C979] text-[#C1CCDC] hover:text-[#F5F7FA] transition cursor-pointer"
                aria-label="Close drawer"
              >
                <FiX size={18} />
              </button>
            </div>

            {headers.length > 0 && (
              <div
                className="grid mt-4 text-[11px] font-semibold uppercase tracking-wider text-[#92A5BD]"
                style={{
                  gridTemplateColumns: `repeat(${headers.length}, minmax(0,1fr))`,
                }}
              >
                {headers.map((header) => (
                  <div key={header}>{header}</div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex justify-end px-4 py-3 border-b border-[#2B3D52] bg-[#0B111D] shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-9 flex items-center justify-center rounded-full border border-[#40516A] bg-[#182434] hover:bg-[#2D3A4A] hover:border-[#F0C979] text-[#C1CCDC] hover:text-[#F5F7FA] transition cursor-pointer"
              aria-label="Close drawer"
            >
              <FiX size={18} />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 pb-8">
          {children}
        </div>
      </div>
    </div>
  );
}

export default DetailDrawer;