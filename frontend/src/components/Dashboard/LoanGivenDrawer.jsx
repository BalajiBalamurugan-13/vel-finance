import { useMemo, useState } from "react";
import DetailDrawer from "../DetailDrawer";
import { useLanguage } from "../../context/LanguageContext";
import { FiSearch, FiUser, FiArrowRight, FiCalendar } from "react-icons/fi";

function LoanGivenDrawer({
    open,
    onClose,
    loans = [],
    date,
    onSelectCustomer
}) {
    const { t } = useLanguage();
    const [search, setSearch] = useState("");

    const totalLoanAmount = (loans || []).reduce(
        (sum, item) => sum + (Number(item.loan_amount) || 0),
        0
    );

    const totalCashDeducted = (loans || []).reduce(
        (sum, item) => sum + (Number(item.cash_deducted ?? item.net_given) || 0),
        0
    );

    const filteredLoans = useMemo(() => {
        const query = search.toLowerCase().trim();
        if (!query) return loans || [];

        return (loans || []).filter((item) => {
            const name = (item.name || "").toLowerCase();
            const cid = String(item.customer_id || "");
            const place = (item.place_name || "").toLowerCase();
            const phone = String(item.phone || "");
            return (
                name.includes(query) ||
                cid.includes(query) ||
                place.includes(query) ||
                phone.includes(query)
            );
        });
    }, [loans, search]);

    return (
        <DetailDrawer
            open={open}
            onClose={onClose}
            title={`🤝 ${t("dashboard.loans_given_details")}`}
            subtitle={`${(loans || []).length} கடன்கள் • 💸 ${t("dashboard.net_cash_handed")}: ₹${totalCashDeducted.toLocaleString("en-IN")} (மொத்த கடன் ₹${totalLoanAmount.toLocaleString("en-IN")})`}
            headers={[]}
        >
      <div className="space-y-4">
        {/* Search Bar */}
        <div className="relative">
          <FiSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#92A5BD]" size={15} />
          <input
            type="text"
            placeholder={t("customers.search_placeholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="fw-field w-full pl-10 pr-8 py-2.5 text-sm"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#92A5BD] hover:text-[#F5F7FA] cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {/* Summary Row */}
        <div className="grid grid-cols-2 gap-3">
          <div className="fw-card p-3 text-center">
            <span className="text-[11px] text-[#92A5BD] font-medium block">
              {t("dashboard.loan_amount_label")}
            </span>
            <strong className="text-base text-[#F5F7FA] font-semibold block mt-0.5 tabular-nums">
              ₹{totalLoanAmount.toLocaleString("en-IN")}
            </strong>
          </div>

          <div className="bg-[#352B1E] border border-[#635C40]/60 rounded-[16px] p-3 text-center">
            <span className="text-[11px] text-[#F5C478] font-medium block">
              {t("dashboard.net_cash_handed")}
            </span>
            <strong className="text-base text-[#F0C979] font-semibold block mt-0.5 tabular-nums">
              ₹{totalCashDeducted.toLocaleString("en-IN")}
            </strong>
          </div>
        </div>

        {date && (
          <div className="flex items-center gap-1.5 text-xs text-[#92A5BD] px-1">
            <FiCalendar size={13} className="text-[#F0C979]" />
            <span>
              {t("dashboard.date")}: <strong className="text-[#F5F7FA]">{date}</strong>
            </span>
          </div>
        )}

        {/* Loans List */}
        {filteredLoans.length === 0 ? (
          <div className="text-center py-12 fw-card">
            <FiUser size={34} className="mx-auto text-[#92A5BD] opacity-60 mb-2" />
            <p className="text-[#C1CCDC] text-sm font-medium">
              {search ? t("customers.no_customers") : t("dashboard.no_loans_today")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredLoans.map((item) => {
              const cashHanded = Number(item.cash_deducted ?? item.net_given) || 0;
              const loanAmt = Number(item.loan_amount) || 0;
              const deduction = loanAmt - cashHanded;

              return (
                <div
                  key={item.customer_id}
                  className="fw-card p-4 transition hover:border-[#635C40]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0 w-8 h-8 rounded-full bg-[#31465E] text-[#F2C981] font-bold text-xs grid place-items-center tabular-nums">
                        {item.customer_id}
                      </span>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          {onSelectCustomer ? (
                            <button
                              type="button"
                              onClick={() => onSelectCustomer(item.customer_id)}
                              className="font-semibold text-[#F5F7FA] text-sm hover:text-[#F0C979] transition text-left truncate flex items-center gap-1 cursor-pointer"
                            >
                              <span>{item.name}</span>
                              <FiArrowRight size={13} />
                            </button>
                          ) : (
                            <span className="font-semibold text-[#F5F7FA] text-sm truncate">
                              {item.name}
                            </span>
                          )}

                          {item.place_name && item.place_name !== "-" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#142439] text-[#C1CCDC]">
                              {item.place_name}
                            </span>
                          )}

                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-semibold border ${
                              item.type === "Furniture"
                                ? "bg-[#352B1E] text-[#F5C478] border-[#635C40]/50"
                                : "bg-[#2D3A4A] text-[#92DDBA] border-[#40516A]"
                            }`}
                          >
                            {item.type === "Furniture" ? "பர்னிச்சர்" : "DL"}
                          </span>
                        </div>

                        {item.phone && (
                          <p className="text-[11px] text-[#92A5BD] mt-0.5 tabular-nums">
                            {item.phone}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-[#2B3D52] text-xs">
                    <div>
                      <span className="text-[10px] text-[#92A5BD] block">{t("dashboard.loan_amount_label")}</span>
                      <strong className="text-[#F5F7FA] font-semibold tabular-nums">₹{loanAmt.toLocaleString("en-IN")}</strong>
                    </div>

                    <div className="text-center">
                      <span className="text-[10px] text-[#92A5BD] block">{t("dashboard.deduction")}</span>
                      <strong className="text-[#F5C478] font-semibold tabular-nums">-₹{deduction.toLocaleString("en-IN")}</strong>
                    </div>

                    <div className="text-right">
                      <span className="text-[10px] text-[#F0C979] block">{t("dashboard.net_cash_handed")}</span>
                      <strong className="text-[#F0C979] font-bold text-sm tabular-nums">₹{cashHanded.toLocaleString("en-IN")}</strong>
                    </div>
                  </div>

                  {item.daily_installment > 0 && (
                    <div className="mt-2 text-[11px] text-[#92A5BD] flex items-center justify-between bg-[#142439] px-2.5 py-1.5 rounded-lg tabular-nums">
                      <span>தினசரி தவணை: <strong className="text-[#92DDBA]">₹{item.daily_installment}/நாள்</strong></span>
                      {item.due_date && <span>Due: {item.due_date}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
        </DetailDrawer>
    );
}

export default LoanGivenDrawer;
