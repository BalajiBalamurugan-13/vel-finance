import { FiX } from "react-icons/fi";
import { useLanguage } from "../../context/LanguageContext";

function CashDrawer({ open, onClose, cash, summary, onAddInvestment, onOpenLoans }) {
  const { t } = useLanguage();

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />

      <div className="relative z-10 w-full max-w-md bg-[#142439] border-l border-[#40516A] h-full p-5 sm:p-6 overflow-y-auto text-[#F5F7FA] shadow-2xl">
        <div className="flex justify-between items-start gap-3 pb-4 mb-5 border-b border-[#2B3D52]">
          <div>
            <h2 className="text-xl font-semibold text-[#F5F7FA] tracking-tight">
              {t("dashboard.available_cash")}
            </h2>
            <p className="text-[#92A5BD] text-xs mt-1">
              {t("dashboard.cash_flow")} · {new Date().toLocaleDateString("en-IN")}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="h-9 w-9 grid place-items-center rounded-full border border-[#40516A] bg-[#182434] hover:bg-[#2D3A4A] text-[#C1CCDC] hover:text-[#F5F7FA] transition cursor-pointer shrink-0"
          >
            <FiX size={18} />
          </button>
        </div>

        {/* Hero balance box */}
        <div className="fw-hero p-4 sm:p-5 mb-4">
          <p className="text-[#F5F7FA]/80 text-xs font-medium">
            {t("dashboard.available_cash")}
          </p>
          <h1 className="text-3xl font-semibold text-[#F5F7FA] tabular-nums mt-1.5 tracking-tight">
            ₹{(cash?.cash_balance || 0).toLocaleString("en-IN")}
          </h1>
        </div>

        {/* Add Investment button */}
        {onAddInvestment && (
          <button
            type="button"
            onClick={onAddInvestment}
            className="fw-btn-gold w-full mb-5 px-4 py-3 rounded-xl text-sm cursor-pointer"
          >
            {t("dashboard.add_investment")}
          </button>
        )}

        {summary && (
          <div className="divide-y divide-[#2B3D52] border-y border-[#2B3D52] text-sm">
            <div className="py-3 flex justify-between">
              <span className="text-[#C1CCDC]">{t("dashboard.opening_cash")}</span>
              <span className="font-semibold text-[#F5F7FA] tabular-nums">
                ₹{(summary.opening_cash || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between">
              <span className="text-[#92DDBA]">+ {t("dashboard.investment")}</span>
              <span className="font-semibold text-[#92DDBA] tabular-nums">
                ₹{(summary.investments || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between">
              <span className="text-[#92DDBA]">+ {t("dashboard.collections")}</span>
              <span className="font-semibold text-[#92DDBA] tabular-nums">
                ₹{(summary.collections || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between">
              <span className="text-[#92DDBA]">+ {t("dashboard.furniture_advance")}</span>
              <span className="font-semibold text-[#92DDBA] tabular-nums">
                ₹{(summary.advances || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between">
              <span className="text-[#F5C478]">- {t("dashboard.furniture_purchase")}</span>
              <span className="font-semibold text-[#F5C478] tabular-nums">
                ₹{(summary.purchases || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div
              onClick={() => onOpenLoans && onOpenLoans()}
              className={`py-3 flex justify-between items-center transition ${
                onOpenLoans
                  ? "cursor-pointer hover:bg-[#182434] px-2 -mx-2 rounded-lg"
                  : ""
              }`}
              title={onOpenLoans ? t("dashboard.loans_given_details") : undefined}
            >
              <div className="flex items-center gap-2">
                <span className="text-[#F5C478]">- {t("dashboard.loans_given")}</span>
                {onOpenLoans && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/50">
                    {t("dashboard.view_loans_hint")} →
                  </span>
                )}
              </div>
              <span className="font-semibold text-[#F5C478] tabular-nums">
                ₹{(summary.loans || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between">
              <span className="text-[#F5C478]">- {t("dashboard.expenses")}</span>
              <span className="font-semibold text-[#F5C478] tabular-nums">
                ₹{(summary.expenses || 0).toLocaleString("en-IN")}
              </span>
            </div>

            <div className="py-3 flex justify-between items-center">
              <span className="text-[#C1CCDC] font-medium">
                {t("dashboard.net_cash_movement", "Net cash movement")}
              </span>
              {(() => {
                const netMove =
                  summary.net_cash_movement !== undefined
                    ? Number(summary.net_cash_movement)
                    : Number(summary.closing_cash || 0) - Number(summary.opening_cash || 0);
                return (
                  <span
                    className={`font-semibold tabular-nums ${
                      netMove >= 0 ? "text-[#92DDBA]" : "text-[#F09B95]"
                    }`}
                  >
                    {netMove > 0 ? "+" : netMove < 0 ? "-" : ""}₹{Math.abs(netMove).toLocaleString("en-IN")}
                  </span>
                );
              })()}
            </div>

            <div className="py-4 flex justify-between items-center">
              <span className="text-base font-semibold text-[#F5F7FA]">
                {t("dashboard.closing_cash")}
              </span>
              <span className="text-2xl font-semibold text-[#F0C979] tabular-nums">
                ₹{(summary.closing_cash || 0).toLocaleString("en-IN")}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default CashDrawer;