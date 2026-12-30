import { FiPhone, FiMapPin, FiAlertCircle } from "react-icons/fi";
import { useLanguage } from "../../context/LanguageContext";

function formatCurrency(val) {
  return new Intl.NumberFormat("en-IN").format(val || 0);
}

function renderStatusBadge(status, t) {
  if (status === "Current") {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#2D3A4A] text-[#92DDBA] border border-[#40516A]">
        {t("loan_risk.current")}
      </span>
    );
  }
  if (status === "Overdue") {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#352B1E] text-[#F5C478] border border-[#635C40]/60">
        {t("loan_risk.overdue")}
      </span>
    );
  }
  if (status === "At Risk") {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#3B2329] text-[#F09B95] border border-[#F09B95]/40">
        {t("loan_risk.at_risk")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#172536] text-[#F0C979] border border-[#635C40]/50">
      {t("loan_risk.data_issue")}
    </span>
  );
}

function renderGapCell(c, t) {
  if (c.gap_days === null || c.gap_days === undefined) {
    if (c.is_new_loan) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#2D3A4A] text-[#92DDBA] border border-[#40516A]">
          {t("loan_risk.new_loan")}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#142439] text-[#C1CCDC] border border-[#2B3D52]">
        {t("loan_risk.never_paid")}
      </span>
    );
  }

  const safeGap = Math.max(0, c.gap_days);
  const badgeStyle =
    safeGap <= 1
      ? "bg-[#2D3A4A] text-[#92DDBA] border-[#40516A]"
      : safeGap <= 7
      ? "bg-[#352B1E] text-[#F5C478] border-[#635C40]/60"
      : "bg-[#3B2329] text-[#F09B95] border-[#F09B95]/40";

  const label =
    safeGap === 0
      ? t("loan_risk.day_today")
      : safeGap === 1
      ? t("loan_risk.day_one")
      : `${safeGap} ${t("loan_risk.days_gap")}`;

  return (
    <div>
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${badgeStyle}`}>
        {label}
      </span>
      {c.last_payment_date && (
        <span className="block text-[10px] text-[#92A5BD] mt-0.5 tabular-nums">
          {t("loan_risk.last_payment_label", "Last paid")}: {c.last_payment_date}
        </span>
      )}
    </div>
  );
}

export default function RiskTable({
  customers = [],
  isLoading = false,
  onSelectCustomer,
}) {
  const { t } = useLanguage();

  if (isLoading) {
    return (
      <div className="fw-card p-12 text-center">
        <div className="w-9 h-9 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="mt-4 text-sm text-[#C1CCDC]">{t("common.loading")}</p>
      </div>
    );
  }

  if (!customers || customers.length === 0) {
    return (
      <div className="fw-card p-12 text-center">
        <FiAlertCircle className="w-10 h-10 text-[#92A5BD] mx-auto opacity-70" />
        <h3 className="mt-3 text-base font-semibold text-[#F5F7FA]">
          {t("loan_risk.no_customers")}
        </h3>
        <p className="mt-1 text-xs text-[#92A5BD]">
          Try adjusting your search or filter criteria.
        </p>
      </div>
    );
  }

  return (
    <div className="fw-card overflow-hidden">
      {/* ─── Desktop & Tablet Table (md+) ─── */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-[#142439] text-[#92A5BD] font-semibold border-b border-[#2B3D52] uppercase tracking-wider text-[10px]">
            <tr>
              <th className="px-4 py-3">{t("loan_risk.customer")}</th>
              <th className="px-3 py-3">{t("loan_risk.place")}</th>
              <th className="px-3 py-3">{t("loan_risk.loan_info")}</th>
              <th className="px-3 py-3 text-right">{t("loan_risk.paid_today")}</th>
              <th className="px-3 py-3 text-right">{t("loan_risk.paid_7d")}</th>
              <th className="px-3 py-3 text-right">{t("loan_risk.paid_30d")}</th>
              <th className="px-3 py-3 text-right">{t("loan_risk.arrears_col")}</th>
              <th className="px-4 py-3 text-right">{t("loan_risk.outstanding")}</th>
              <th className="px-3 py-3 text-center">{t("loan_risk.gap_days")}</th>
              <th className="px-4 py-3 text-center">{t("loan_risk.status")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#2B3D52] text-[#F5F7FA]">
            {customers.map((c) => {
              const repaidPct =
                c.loan_amount > 0
                  ? Math.min(100, Math.round((c.total_paid / c.loan_amount) * 100))
                  : 0;

              return (
                <tr
                  key={c.customer_id}
                  onClick={() => onSelectCustomer && onSelectCustomer(c.customer_id)}
                  className="hover:bg-[#223347]/70 transition cursor-pointer group"
                >
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="tabular-nums text-[11px] font-bold text-[#F2C981] bg-[#31465E] px-1.5 py-0.5 rounded-md">
                        #{c.customer_id}
                      </span>
                      <span className="font-semibold text-[#F5F7FA] group-hover:text-[#F0C979] transition">
                        {c.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap mt-1">
                      {c.phone && (
                        <a
                          href={`tel:${c.phone}`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-[11px] text-[#92A5BD] hover:text-[#F0C979] transition"
                        >
                          <FiPhone size={11} />
                          <span>{c.phone}</span>
                        </a>
                      )}
                      {c.has_future_receipt && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#352B1E] text-[#F5C478] border border-[#635C40]/50">
                          {t("loan_risk.future_receipt")}: ₹{formatCurrency(c.future_paid)}
                        </span>
                      )}
                      {c.ready_to_close_stale && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/50">
                          {t("loan_risk.stale_rtc")}
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="px-3 py-3.5">
                    <span className="inline-flex items-center gap-1 text-[#C1CCDC] bg-[#142439] px-2 py-0.5 rounded text-[11px]">
                      <FiMapPin size={11} className="text-[#92A5BD]" />
                      {c.place_name || "-"}
                    </span>
                  </td>

                  <td className="px-3 py-3.5">
                    <div className="flex items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[#142439] text-[#C1CCDC]">
                        {c.type}
                      </span>
                      <span className="font-medium text-[#F5F7FA] tabular-nums">
                        ₹{formatCurrency(c.loan_amount)}
                      </span>
                    </div>
                    {c.type === "DL" && c.daily_installment > 0 && (
                      <span className="text-[11px] text-[#92A5BD] block mt-0.5 tabular-nums">
                        ₹{c.daily_installment} / day
                      </span>
                    )}
                    {c.due_date && (
                      <span
                        className={`text-[10px] block mt-0.5 tabular-nums ${
                          c.is_past_due_maturity ? "text-[#F09B95] font-semibold" : "text-[#92A5BD]"
                        }`}
                      >
                        Due: {c.due_date}
                      </span>
                    )}
                  </td>

                  <td className="px-3 py-3.5 text-right tabular-nums">
                    {c.paid_today > 0 ? (
                      <span className="font-semibold text-[#92DDBA]">
                        ₹{formatCurrency(c.paid_today)}
                      </span>
                    ) : (
                      <span className="text-[#92A5BD]/60">-</span>
                    )}
                  </td>
                  <td className="px-3 py-3.5 text-right tabular-nums">
                    {c.paid_last_7d > 0 ? (
                      <span className="text-[#F5F7FA]">₹{formatCurrency(c.paid_last_7d)}</span>
                    ) : (
                      <span className="text-[#92A5BD]/60">-</span>
                    )}
                  </td>
                  <td className="px-3 py-3.5 text-right tabular-nums">
                    {c.paid_last_30d > 0 ? (
                      <span className="text-[#F5F7FA]">₹{formatCurrency(c.paid_last_30d)}</span>
                    ) : (
                      <span className="text-[#92A5BD]/60">-</span>
                    )}
                  </td>

                  <td className="px-3 py-3.5 text-right tabular-nums">
                    {c.overdue_amount > 0 ? (
                      <div>
                        <span
                          className={`font-semibold ${
                            c.risk_status === "At Risk" ? "text-[#F09B95]" : "text-[#F5C478]"
                          }`}
                        >
                          ₹{formatCurrency(c.overdue_amount)}
                        </span>
                        <span className="block text-[10px] text-[#92A5BD] mt-0.5">
                          {c.type === "DL" && c.missed_instalments > 0
                            ? `${c.missed_instalments} ${t("loan_risk.missed_inst")}`
                            : c.is_past_due_maturity
                            ? `${c.days_past_due}${t("loan_risk.past_due_days")}`
                            : ""}
                        </span>
                      </div>
                    ) : (
                      <span className="text-[#92A5BD]/60">-</span>
                    )}
                  </td>

                  <td className="px-4 py-3.5 text-right">
                    <div className="font-semibold text-[#F0C979] tabular-nums">
                      ₹{formatCurrency(c.outstanding)}
                    </div>
                    <div className="flex items-center justify-end gap-1.5 mt-1">
                      <div className="w-14 h-1.5 bg-[#40516A] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#F0C979] rounded-full"
                          style={{ width: `${repaidPct}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-[#92A5BD] tabular-nums">
                        {repaidPct}%
                      </span>
                    </div>
                  </td>

                  <td className="px-3 py-3.5 text-center">{renderGapCell(c, t)}</td>

                  <td className="px-4 py-3.5 text-center">
                    <div className="flex flex-col items-center gap-1">
                      {renderStatusBadge(c.risk_status, t)}
                      {c.is_past_due_maturity && (
                        <span className="text-[10px] font-semibold text-[#F09B95]">
                          {c.days_past_due}{t("loan_risk.past_due_days")}
                        </span>
                      )}
                      {c.data_issue && (
                        <span className="text-[10px] text-[#F0C979]">{c.data_issue}</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ─── Mobile Card View (< md) ─── */}
      <div className="md:hidden divide-y divide-[#2B3D52]">
        {customers.map((c) => {
          const repaidPct =
            c.loan_amount > 0
              ? Math.min(100, Math.round((c.total_paid / c.loan_amount) * 100))
              : 0;

          return (
            <div
              key={c.customer_id}
              onClick={() => onSelectCustomer && onSelectCustomer(c.customer_id)}
              className="p-4 space-y-3 hover:bg-[#223347]/60 transition cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="tabular-nums text-xs font-bold text-[#F2C981] bg-[#31465E] px-1.5 py-0.5 rounded shrink-0">
                    #{c.customer_id}
                  </span>
                  <span className="font-semibold text-[#F5F7FA] text-sm truncate">{c.name}</span>
                </div>
                {renderStatusBadge(c.risk_status, t)}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-[#C1CCDC]">
                <span className="inline-flex items-center gap-1 bg-[#142439] px-2 py-0.5 rounded text-[11px]">
                  <FiMapPin size={10} />
                  {c.place_name || "-"}
                </span>
                <span className="bg-[#142439] px-2 py-0.5 rounded text-[11px] uppercase tabular-nums">
                  {c.type} {c.daily_installment > 0 ? `(₹${c.daily_installment}/d)` : ""}
                </span>
                {c.due_date && (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] tabular-nums ${
                      c.is_past_due_maturity
                        ? "bg-[#3B2329] text-[#F09B95] border border-[#F09B95]/40"
                        : "bg-[#142439] text-[#92A5BD]"
                    }`}
                  >
                    Due: {c.due_date}
                  </span>
                )}
                {c.phone && (
                  <a
                    href={`tel:${c.phone}`}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1 text-[11px] text-[#92DDBA] bg-[#2D3A4A] px-2 py-0.5 rounded ml-auto"
                  >
                    <FiPhone size={10} />
                    <span>{c.phone}</span>
                  </a>
                )}
              </div>

              {(c.has_future_receipt || c.ready_to_close_stale || c.data_issue) && (
                <div className="flex flex-wrap gap-1.5 text-[10px]">
                  {c.has_future_receipt && (
                    <span className="px-2 py-0.5 rounded bg-[#352B1E] text-[#F5C478] border border-[#635C40]/50">
                      {t("loan_risk.future_receipt")}: ₹{formatCurrency(c.future_paid)}
                    </span>
                  )}
                  {c.ready_to_close_stale && (
                    <span className="px-2 py-0.5 rounded bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/50">
                      {t("loan_risk.stale_rtc")}
                    </span>
                  )}
                  {c.data_issue && (
                    <span className="px-2 py-0.5 rounded bg-[#142439] text-[#F0C979]">
                      {c.data_issue}
                    </span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 bg-[#142439] p-2.5 rounded-xl border border-[#2B3D52] text-center tabular-nums">
                <div>
                  <span className="text-[10px] text-[#92A5BD] block">{t("loan_risk.paid_today")}</span>
                  <span className={`text-xs font-semibold ${c.paid_today > 0 ? "text-[#92DDBA]" : "text-[#92A5BD]/60"}`}>
                    ₹{formatCurrency(c.paid_today)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#92A5BD] block">{t("loan_risk.paid_7d")}</span>
                  <span className="text-xs font-semibold text-[#F5F7FA]">
                    ₹{formatCurrency(c.paid_last_7d)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#92A5BD] block">{t("loan_risk.paid_30d")}</span>
                  <span className="text-xs font-semibold text-[#F5F7FA]">
                    ₹{formatCurrency(c.paid_last_30d)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
                <div>
                  <span className="text-[11px] text-[#92A5BD]">{t("loan_risk.outstanding")}: </span>
                  <span className="font-semibold text-[#F0C979] tabular-nums">₹{formatCurrency(c.outstanding)}</span>
                  <span className="text-[10px] text-[#92A5BD] ml-1 tabular-nums">({repaidPct}%)</span>
                  {c.overdue_amount > 0 && (
                    <span className="block text-[11px] tabular-nums text-[#F09B95] mt-0.5">
                      {t("loan_risk.arrears_col")}: ₹{formatCurrency(c.overdue_amount)}
                      {c.type === "DL" && c.missed_instalments > 0
                        ? ` (${c.missed_instalments} ${t("loan_risk.missed_inst")})`
                        : c.is_past_due_maturity
                        ? ` (${c.days_past_due}${t("loan_risk.past_due_days")})`
                        : ""}
                    </span>
                  )}
                </div>
                <div className="text-right shrink-0">{renderGapCell(c, t)}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
