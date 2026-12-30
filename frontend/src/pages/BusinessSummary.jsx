import { useCallback, useEffect, useState } from "react";
import {
  getBusinessSummary,
  getProfitAudit,
} from "../services/transactionService";
import OutstandingDrawer from "../components/BusinessSummary/OutstandingDrawer";
import ProfitAuditSection from "../components/BusinessSummary/ProfitAuditSection";
import DataFreshnessBadge from "../components/DataFreshnessBadge";
import { getCacheMeta } from "../utils/clientCache";
import { useVisibilityRevalidate } from "../utils/useVisibilityRevalidate";
import { useLanguage } from "../context/LanguageContext";

function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN").format(value || 0);
}

function BusinessSummary() {
  const { t } = useLanguage();
  const [data, setData] = useState(null);
  const [profitAudit, setProfitAudit] = useState(null);
  const [auditMode, setAuditMode] = useState("all_time");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [showOutstandingDrawer, setShowOutstandingDrawer] = useState(false);

  const loadSummary = useCallback(async (mode, forceRefresh = false) => {
    setRefreshing(true);
    setLoadError(false);
    try {
      const [res, pAudit] = await Promise.all([
        getBusinessSummary({ forceRefresh }),
        getProfitAudit(mode, { forceRefresh }).catch(() => null),
      ]);
      setData(res);
      setProfitAudit(pAudit);
      setVerifiedAt(
        getCacheMeta("business-summary")?.verifiedAt ||
          getCacheMeta(`profit-audit:${mode}`)?.verifiedAt ||
          new Date().toISOString()
      );
    } catch (err) {
      console.error(err);
      setLoadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      loadSummary(auditMode, false);
    }, 0);
    return () => clearTimeout(t);
  }, [auditMode, loadSummary]);

  useVisibilityRevalidate(
    useCallback(() => {
      loadSummary(auditMode, true);
    }, [auditMode, loadSummary])
  );

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <div className="w-9 h-9 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin" />
        <p className="text-[#C1CCDC] text-sm">{t("common.loading")}</p>
      </div>
    );
  }

  if (loadError && !data) {
    return (
      <div className="max-w-lg mx-auto my-16 fw-card p-8 text-center space-y-4" role="alert">
        <p className="text-[#F09B95] font-medium text-sm">
          {t(
            "business_summary.load_failed",
            "Unable to verify business summary right now. Please retry."
          )}
        </p>
        <button
          type="button"
          onClick={() => loadSummary(auditMode, true)}
          className="fw-btn-gold px-5 py-2.5 rounded-xl text-sm cursor-pointer"
        >
          {t("auth.retry", "Retry")}
        </button>
      </div>
    );
  }

  const displayedOutstanding =
    auditMode === "as_of"
      ? (data?.as_of_outstanding ?? data?.outstanding)
      : data?.outstanding;
  const displayedActiveLoans =
    auditMode === "as_of"
      ? (data?.active_loans_as_of ?? data?.active_loans)
      : data?.active_loans;
  const remainingMargin =
    profitAudit?.portfolio?.remaining_contractual_margin ?? data?.expected_profit;

  const cards = [
    {
      title: t("business_summary.total_outstanding"),
      value: `₹${formatCurrency(displayedOutstanding)}`,
      border: "border-[#635C40]/70 hover:border-[#F0C979]",
      valueColor: "text-[#F0C979]",
      clickable: true,
      hint: `${t("business_summary.view_details")} →`,
      onClick: () => setShowOutstandingDrawer(true),
    },
    {
      title: t("business_summary.total_customers", "Total Customers"),
      value: data?.total_customers ?? 0,
      border: "border-[#2B3D52]",
      valueColor: "text-[#F5F7FA]",
    },
    {
      title: t("business_summary.remaining_contractual_margin"),
      value: `₹${formatCurrency(remainingMargin)}`,
      border: "border-[#2B3D52]",
      valueColor: "text-[#92DDBA]",
    },
    {
      title: t("business_summary.active_loans", "Active Loans"),
      value: displayedActiveLoans ?? 0,
      border: "border-[#2B3D52]",
      valueColor: "text-[#F5F7FA]",
    },
  ];

  return (
    <div className="max-w-[1160px] mx-auto space-y-6 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD] mb-1">
            {t("fieldwork.management", "Management")}
          </p>
          <h1 className="text-[26px] sm:text-[29px] font-semibold text-[#F5F7FA] tracking-[-0.03em]">
            {t("business_summary.title")}
          </h1>
          <p className="text-[#C1CCDC] text-xs sm:text-[13px] mt-1">
            {t("business_summary.subtitle")}
          </p>
        </div>

        <DataFreshnessBadge
          verifiedAt={verifiedAt}
          refreshing={refreshing}
          onRefresh={() => loadSummary(auditMode, true)}
        />
      </div>

      {loadError && data && (
        <div
          role="alert"
          className="rounded-xl border border-[#635C40] bg-[#2E281B] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F5C478]"
        >
          <span>
            {t(
              "business_summary.stale_warning",
              "Could not refresh. Showing last loaded summary."
            )}
          </span>
          <button
            type="button"
            onClick={() => loadSummary(auditMode, true)}
            className="fw-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer"
          >
            {t("auth.retry", "Retry")}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {cards.map((card) => (
          <div
            key={card.title}
            onClick={card.onClick}
            className={`bg-[#182434] rounded-[18px] border ${card.border} p-5 transition ${
              card.clickable
                ? "cursor-pointer hover:bg-[#223347]"
                : ""
            }`}
          >
            <p className="text-[11px] uppercase tracking-wider text-[#92A5BD] font-semibold flex items-center justify-between gap-2">
              <span className="truncate">{card.title}</span>
              {card.clickable && (
                <span className="text-[10px] text-[#F0C979] normal-case tracking-normal shrink-0">
                  {t("business_summary.view_details")}
                </span>
              )}
            </p>

            <h2 className={`text-3xl font-semibold mt-3 tabular-nums ${card.valueColor}`}>
              {card.value}
            </h2>

            {card.hint && (
              <p className="text-[11px] text-[#F0C979]/90 mt-2 font-medium">
                {card.hint}
              </p>
            )}
          </div>
        ))}
      </div>

      <ProfitAuditSection
        audit={profitAudit}
        mode={auditMode}
        onModeChange={setAuditMode}
      />

      {/* Outstanding Breakdown Drawer */}
      <OutstandingDrawer
        open={showOutstandingDrawer}
        onClose={() => setShowOutstandingDrawer(false)}
      />
    </div>
  );
}

export default BusinessSummary;
