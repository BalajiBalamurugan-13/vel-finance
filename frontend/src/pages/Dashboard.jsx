import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  FiArrowDownLeft,
  FiArrowRight,
  FiArrowUpRight,
  FiCheckSquare,
  FiChevronRight,
  FiUserPlus,
} from "react-icons/fi";
import { useLanguage } from "../context/LanguageContext";
import { getDashboard, getTodayCashFlow } from "../services/dashboardService";
import { getBusinessSummary, getLoanRisk } from "../services/transactionService";
import DataFreshnessBadge from "../components/DataFreshnessBadge";
import { getCacheMeta } from "../utils/clientCache";
import { useVisibilityRevalidate } from "../utils/useVisibilityRevalidate";
import { getIstTodayStr } from "../utils/dateUtils";
import CollectionDrawer from "../components/Dashboard/CollectionDrawer";
import NotPaidSection from "../components/Dashboard/NotPaidSection";
import ExpenseDrawer from "../components/Dashboard/ExpenseDrawer";
import NetDrawer from "../components/Dashboard/NetDrawer";
import CashDrawer from "../components/Dashboard/CashDrawer";
import InvestmentDrawer from "../components/Dashboard/InvestmentDrawer";
import LoanGivenDrawer from "../components/Dashboard/LoanGivenDrawer";
import CustomerProfileDrawer from "../components/Customer/CustomerProfileDrawer";
import { getCustomerDetails } from "../services/customerService";

function formatINR(value) {
  return Number(value || 0).toLocaleString("en-IN");
}

function getIstHeadingDate() {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date());
  } catch {
    return getIstTodayStr();
  }
}

function Dashboard() {
  const { t } = useLanguage();
  const [dashboardData, setDashboardData] = useState(null);
  const [portfolioStats, setPortfolioStats] = useState(null);
  const [riskStats, setRiskStats] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [selectedCard, setSelectedCard] = useState(null);
  const [cashFlow, setCashFlow] = useState(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  const loadDashboard = useCallback(async (forceRefresh = false) => {
    setLoadError(null);
    setRefreshing(true);
    try {
      const todayIst = getIstTodayStr();
      const [data, summaryRes, riskRes] = await Promise.all([
        getDashboard(todayIst, { forceRefresh }),
        getBusinessSummary({ forceRefresh }).catch(() => null),
        getLoanRisk({}, { forceRefresh }).catch(() => null),
      ]);
      setDashboardData(data);
      if (summaryRes) setPortfolioStats(summaryRes);
      if (riskRes) setRiskStats(riskRes);
      setVerifiedAt(
        getCacheMeta(`dashboard:${todayIst}`)?.verifiedAt ||
          new Date().toISOString()
      );
    } catch (err) {
      console.error("Failed to load dashboard:", err);
      setLoadError(
        "Unable to load dashboard. Please check your connection and retry."
      );
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadDashboard(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [loadDashboard]);

  // Zero-polling: revalidate end-to-end when returning after >=30s or IST midnight rollover
  useVisibilityRevalidate(
    useCallback(() => {
      loadDashboard(true);
    }, [loadDashboard])
  );

  async function openCashDrawer() {
    setSelectedCard("cash");
    try {
      const flow = await getTodayCashFlow(getIstTodayStr(), {
        forceRefresh: false,
      });
      setCashFlow(flow);
    } catch (err) {
      console.error("Failed to load cash flow:", err);
    }
  }

  async function handleInvestmentSuccess() {
    await loadDashboard(true);
  }

  if (loadError && !dashboardData) {
    return (
      <div className="flex items-center justify-center h-[65vh]">
        <div className="text-center space-y-4 fw-card p-8 max-w-sm">
          <p className="text-[#F09B95] font-medium text-sm">{loadError}</p>
          <button
            type="button"
            onClick={() => loadDashboard(true)}
            className="fw-btn-gold px-5 py-2.5 rounded-xl text-sm cursor-pointer"
          >
            {t("auth.retry", "Retry")}
          </button>
        </div>
      </div>
    );
  }

  if (!dashboardData) {
    return (
      <div className="flex items-center justify-center h-[65vh]">
        <div className="text-center">
          <div className="w-10 h-10 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-[#C1CCDC] text-sm">
            {t("common.loading", "Loading...")}
          </p>
        </div>
      </div>
    );
  }

  const cashBalance = Number(dashboardData.cash?.cash_balance || 0);
  const collectedToday = Number(dashboardData.summary?.total_collected || 0);
  const expenseToday = Number(dashboardData.summary?.total_expense || 0);
  const dashFlow = dashboardData.cash_flow || null;
  const netToday =
    dashFlow?.net_cash_movement !== undefined
      ? Number(dashFlow.net_cash_movement)
      : Number(dashboardData.summary?.net_cash_movement ?? dashboardData.summary?.net_amount ?? 0);
  const todayLoansList = dashboardData?.today_loans?.loans || [];
  const dlLoansCount = todayLoansList.filter((item) => item.type !== "Furniture").length;
  const furnLoansCount = todayLoansList.filter((item) => item.type === "Furniture").length;
  const todayInvestments = Number(dashFlow?.investments || 0);
  const todayAdvances = Number(dashFlow?.advances || 0);
  const todayPurchases = Number(dashFlow?.purchases || 0);
  const todayLoansCash =
    dashFlow?.loans !== undefined
      ? Number(dashFlow.loans || 0)
      : todayLoansList
          .filter((item) => item.type !== "Furniture")
          .reduce((sum, item) => sum + Number(item.cash_deducted ?? item.net_given ?? 0), 0);

  // Real collection progress derived purely from today's backend records
  const paidCustomerIds = new Set(
    (dashboardData.today_collections || [])
      .map((c) => c.customer_id)
      .filter((id) => id !== null && id !== undefined)
  );
  const paidCount = paidCustomerIds.size;
  const pendingCount = (dashboardData.not_paid || []).length;
  const eligibleTotal = paidCount + pendingCount;
  const progressPct =
    eligibleTotal > 0 ? Math.round((paidCount / eligibleTotal) * 100) : 0;

  const outstandingVal =
    portfolioStats?.as_of_outstanding ?? portfolioStats?.outstanding;
  const activeLoansVal =
    portfolioStats?.active_loans_as_of ?? portfolioStats?.active_loans;
  const atRiskVal = riskStats?.summary?.at_risk_count;

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Titleline */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD]">
            {getIstHeadingDate()} · IST
          </p>
          <h1 className="text-[26px] sm:text-[30px] font-semibold text-[#F5F7FA] tracking-[-0.03em] leading-tight mt-0.5">
            {t("fieldwork.today", "Today")}
          </h1>
        </div>

        <DataFreshnessBadge
          verifiedAt={verifiedAt}
          refreshing={refreshing}
          onRefresh={() => loadDashboard(true)}
        />
      </div>

      {/* Midnight Navy Gradient Hero */}
      <section className="fw-hero p-5 sm:p-6 lg:px-7 lg:py-6 grid grid-cols-[1fr_104px] sm:grid-cols-[1fr_196px] gap-4 sm:gap-6 items-center">
        <div className="min-w-0">
          <div className="text-[12px] sm:text-[13px] font-medium text-[#FFF7E8]/85">
            {t("dashboard.available_cash", "Available Cash")}
          </div>

          <div className="text-[36px] sm:text-[52px] lg:text-[62px] font-semibold text-[#FFF7E8] tracking-[-0.04em] leading-[1.1] tabular-nums mt-1 mb-2 truncate">
            <span className="text-[0.58em] align-[0.26em] text-[#FFF7E8]/85 mr-1">
              {cashBalance < 0 ? "-₹" : "₹"}
            </span>
            {formatINR(Math.abs(cashBalance))}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] sm:text-[12px] text-[#FFF7E8]/85">
            <span>
              {t("dashboard.cash_flow", "Cash Flow")}
            </span>
            <button
              type="button"
              onClick={openCashDrawer}
              className="inline-flex items-center gap-0.5 font-semibold text-[#FFF7E8] underline decoration-[#F4CF82] underline-offset-4 hover:text-[#F4CF82] transition cursor-pointer"
            >
              <span>{t("fieldwork.details", "Details")}</span>
              <FiChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* Real Collection Progress Dial */}
        <div className="flex flex-col items-center gap-1.5">
          <div
            className="fw-dial w-[94px] h-[94px] sm:w-[144px] sm:h-[144px]"
            style={{ "--fw-pct": `${progressPct}%` }}
            role="img"
            aria-label={`${progressPct}% collected (${paidCount} of ${eligibleTotal})`}
          >
            <div className="text-center">
              <strong className="block text-[23px] sm:text-[32px] font-semibold text-[#F4CF82] tracking-[-0.04em] leading-none tabular-nums">
                {progressPct}%
              </strong>
              <small className="block text-[9px] sm:text-[10px] text-[#FFF7E8]/85 mt-1 tabular-nums">
                {paidCount}/{eligibleTotal}
              </small>
            </div>
          </div>
          <span className="text-[10px] sm:text-[11px] text-[#FFF7E8]/90 text-center tabular-nums">
            {pendingCount === 0 && eligibleTotal > 0
              ? t("fieldwork.all_paid_short", "all paid")
              : `${pendingCount} ${t("fieldwork.pending", "pending")}`}
          </span>
        </div>
      </section>

      {/* Primary Action Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-[1.5fr_1fr] gap-3">
        <Link
          to="/daily-collection"
          className="fw-btn-gold min-h-[62px] sm:min-h-[68px] rounded-2xl px-4 sm:px-5 py-3.5 flex items-center gap-3.5 text-left"
        >
          <FiCheckSquare size={24} className="shrink-0" />
          <div className="min-w-0">
            <b className="block text-[15px] sm:text-[16px] font-bold tracking-tight leading-snug">
              {t("fieldwork.continue_collection", "Continue collection")}
            </b>
            <small className="block text-[11px] opacity-80 mt-0.5 truncate">
              {t("fieldwork.continue_collection_sub", "Route order · Quick entry")}
            </small>
          </div>
          <FiArrowRight size={20} className="ml-auto shrink-0" />
        </Link>

        <Link
          to="/add-customer"
          className="fw-btn-secondary min-h-[60px] sm:min-h-[68px] rounded-2xl px-4 sm:px-5 py-3.5 flex items-center gap-3.5 text-left"
        >
          <FiUserPlus size={22} className="shrink-0 text-[#F0C979]" />
          <div className="min-w-0">
            <b className="block text-[15px] sm:text-[16px] font-semibold tracking-tight leading-snug text-[#F5F7FA]">
              {t("fieldwork.new_customer", "New customer")}
            </b>
            <small className="block text-[11px] text-[#C1CCDC] mt-0.5 truncate">
              {t("fieldwork.new_customer_sub", "DL or Furniture loan")}
            </small>
          </div>
        </Link>
      </div>

      {/* Compact Two-Column Fieldwork Ledger: Portfolio + Today's Cash Movement */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-1">
        {/* Portfolio */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-[16px] font-semibold text-[#F5F7FA] tracking-tight">
              {t("fieldwork.portfolio", "Portfolio")}
            </h2>
            <Link
              to="/business-summary"
              className="text-[12px] font-semibold text-[#F0C979] hover:underline underline-offset-4"
            >
              {t("business_summary.view_details", "Details")}
            </Link>
          </div>

          <div className="divide-y divide-[#2B3D52] border-y border-[#2B3D52]">
            <Link
              to="/business-summary"
              className="flex items-center justify-between gap-3 py-3.5 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition"
            >
              <span className="text-[13px] text-[#C1CCDC]">
                {t("fieldwork.customer_outstanding", "Customer outstanding")}
              </span>
              <b className="text-[17px] font-semibold text-[#F5F7FA] tabular-nums">
                {outstandingVal !== undefined && outstandingVal !== null
                  ? `₹${formatINR(outstandingVal)}`
                  : "—"}
              </b>
            </Link>

            <Link
              to="/customers"
              className="flex items-center justify-between gap-3 py-3.5 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition"
            >
              <span className="text-[13px] text-[#C1CCDC]">
                {t("fieldwork.active_loans", "Active loans")}
              </span>
              <b className="text-[17px] font-semibold text-[#F5F7FA] tabular-nums">
                {activeLoansVal !== undefined && activeLoansVal !== null
                  ? formatINR(activeLoansVal)
                  : "—"}
              </b>
            </Link>

            <Link
              to="/loan-risk"
              className="flex items-center justify-between gap-3 py-3.5 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition"
            >
              <span className="text-[13px] text-[#C1CCDC]">
                {t("fieldwork.at_risk_loans", "At risk")}
              </span>
              <b
                className={`text-[17px] font-semibold tabular-nums ${
                  Number(atRiskVal) > 0 ? "text-[#F5C478]" : "text-[#F5F7FA]"
                }`}
              >
                {atRiskVal !== undefined && atRiskVal !== null
                  ? formatINR(atRiskVal)
                  : "—"}
              </b>
            </Link>

            <button
              type="button"
              onClick={() => setSelectedCard("expense")}
              className="w-full flex items-center justify-between gap-3 py-3.5 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
            >
              <span className="text-[13px] text-[#C1CCDC]">
                {t("fieldwork.operating_expenses_today", "Operating expenses today")}
              </span>
              <b className="text-[17px] font-semibold text-[#F5F7FA] tabular-nums">
                ₹{formatINR(expenseToday)}
              </b>
            </button>
          </div>
        </section>

        {/* Today's Cash Movement */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-[16px] font-semibold text-[#F5F7FA] tracking-tight">
              {t("fieldwork.cash_movement_today", "Today's cash movement")}
            </h2>
            <Link
              to="/history"
              className="text-[12px] font-semibold text-[#F0C979] hover:underline underline-offset-4"
            >
              {t("fieldwork.view_history", "History")}
            </Link>
          </div>

          <div className="divide-y divide-[#2B3D52] border-y border-[#2B3D52]">
            {todayInvestments > 0 && (
              <div className="w-full flex items-center gap-3 py-3 px-1.5 -mx-1.5">
                <span className="h-8 w-8 rounded-full bg-[#2D3A4A] text-[#92DDBA] grid place-items-center shrink-0">
                  <FiArrowDownLeft size={16} />
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                    {t("dashboard.investment", "Investment")}
                  </b>
                </div>
                <span className="ml-auto text-[14px] font-semibold text-[#92DDBA] tabular-nums whitespace-nowrap">
                  +₹{formatINR(todayInvestments)}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSelectedCard("collected")}
              className="w-full flex items-center gap-3 py-3 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
            >
              <span className="h-8 w-8 rounded-full bg-[#2D3A4A] text-[#92DDBA] grid place-items-center shrink-0">
                <FiArrowDownLeft size={16} />
              </span>
              <div className="min-w-0">
                <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                  {t("fieldwork.collections_today", "Collections received")}
                </b>
                <small className="block text-[11px] text-[#92A5BD] tabular-nums">
                  {paidCount} {t("daily_collection.collected_count", "collected")}
                </small>
              </div>
              <span className="ml-auto text-[14px] font-semibold text-[#92DDBA] tabular-nums whitespace-nowrap">
                +₹{formatINR(collectedToday)}
              </span>
            </button>

            {todayAdvances > 0 && (
              <div className="w-full flex items-center gap-3 py-3 px-1.5 -mx-1.5">
                <span className="h-8 w-8 rounded-full bg-[#2D3A4A] text-[#92DDBA] grid place-items-center shrink-0">
                  <FiArrowDownLeft size={16} />
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                    {t("dashboard.furniture_advance", "Furniture Advance")}
                  </b>
                </div>
                <span className="ml-auto text-[14px] font-semibold text-[#92DDBA] tabular-nums whitespace-nowrap">
                  +₹{formatINR(todayAdvances)}
                </span>
              </div>
            )}

            {todayPurchases > 0 && (
              <button
                type="button"
                onClick={() => setSelectedCard("loans")}
                className="w-full flex items-center gap-3 py-3 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
              >
                <span className="h-8 w-8 rounded-full bg-[#352B1E] text-[#F5C478] grid place-items-center shrink-0">
                  <FiArrowUpRight size={16} />
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                    {t("dashboard.furniture_purchase", "Furniture Purchase")}
                  </b>
                  {furnLoansCount > 0 && (
                    <small className="block text-[11px] text-[#92A5BD] tabular-nums">
                      {furnLoansCount}
                    </small>
                  )}
                </div>
                <span className="ml-auto text-[14px] font-semibold text-[#F5F7FA] tabular-nums whitespace-nowrap">
                  -₹{formatINR(todayPurchases)}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedCard("loans")}
              className="w-full flex items-center gap-3 py-3 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
            >
              <span className="h-8 w-8 rounded-full bg-[#352B1E] text-[#F5C478] grid place-items-center shrink-0">
                <FiArrowUpRight size={16} />
              </span>
              <div className="min-w-0">
                <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                  {t("fieldwork.new_loans_today", "New loans disbursed")}
                </b>
                <small className="block text-[11px] text-[#92A5BD] tabular-nums">
                  {dlLoansCount} DL
                </small>
              </div>
              <span className="ml-auto text-[14px] font-semibold text-[#F5F7FA] tabular-nums whitespace-nowrap">
                {todayLoansCash > 0 ? `-₹${formatINR(todayLoansCash)}` : "₹0"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedCard("expense")}
              className="w-full flex items-center gap-3 py-3 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
            >
              <span className="h-8 w-8 rounded-full bg-[#352B1E] text-[#F5C478] grid place-items-center shrink-0">
                <FiArrowUpRight size={16} />
              </span>
              <div className="min-w-0">
                <b className="block text-[13px] font-semibold text-[#F5F7FA] truncate">
                  {t("dashboard.expenses", "Expenses")}
                </b>
                <small className="block text-[11px] text-[#92A5BD] tabular-nums">
                  {(dashboardData.today_expenses || []).length} entries
                </small>
              </div>
              <span className="ml-auto text-[14px] font-semibold text-[#F5F7FA] tabular-nums whitespace-nowrap">
                {expenseToday > 0 ? `-₹${formatINR(expenseToday)}` : "₹0"}
              </span>
            </button>

            {dashboardData.expense_detail_ambiguous && (
              <div className="py-2 px-1.5 text-[11px] text-[#F5C478]">
                {t(
                  "dashboard.detail_ambiguous_warning",
                  "Some legacy expense details could not be uniquely matched; cash totals are unaffected."
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setSelectedCard("net")}
              className="w-full flex items-center gap-3 py-3 hover:bg-[#182434]/40 px-1.5 -mx-1.5 rounded-lg transition text-left cursor-pointer"
            >
              <div className="min-w-0 pl-11">
                <b className="block text-[13px] font-semibold text-[#C1CCDC] truncate">
                  {t("fieldwork.net_movement_today", "Net cash movement")}
                </b>
              </div>
              <span
                className={`ml-auto text-[15px] font-bold tabular-nums whitespace-nowrap ${
                  netToday >= 0 ? "text-[#F0C979]" : "text-[#F09B95]"
                }`}
              >
                {netToday > 0 ? `+₹${formatINR(netToday)}` : netToday < 0 ? `-₹${formatINR(Math.abs(netToday))}` : "₹0"}
              </span>
            </button>
          </div>
        </section>
      </div>

      {/* Pending / Not Paid Today */}
      <div className="pt-2">
        <NotPaidSection customers={dashboardData.not_paid || []} />
      </div>

      {/* Existing Drawers (preserved intact) */}
      <CollectionDrawer
        open={selectedCard === "collected"}
        onClose={() => setSelectedCard(null)}
        collections={dashboardData.today_collections}
      />
      <ExpenseDrawer
        open={selectedCard === "expense"}
        onClose={() => setSelectedCard(null)}
        expenses={dashboardData.today_expenses}
      />
      <NetDrawer
        open={selectedCard === "net"}
        onClose={() => setSelectedCard(null)}
        summary={dashboardData.summary}
      />
      <CashDrawer
        open={selectedCard === "cash"}
        onClose={() => setSelectedCard(null)}
        cash={dashboardData.cash}
        summary={cashFlow}
        onAddInvestment={() => setSelectedCard("investment")}
        onOpenLoans={() => setSelectedCard("loans")}
      />
      <LoanGivenDrawer
        open={selectedCard === "loans"}
        onClose={() => setSelectedCard(null)}
        loans={todayLoansList}
        date={getIstHeadingDate()}
        onSelectCustomer={async (cid) => {
          try {
            const cust = await getCustomerDetails(cid);
            setSelectedCustomer(cust);
            setSelectedCustomerId(cid);
          } catch (e) {
            console.error("Failed to load customer", e);
          }
        }}
      />
      {selectedCustomer && (
        <CustomerProfileDrawer
          open={Boolean(selectedCustomer)}
          onClose={() => {
            setSelectedCustomer(null);
            setSelectedCustomerId(null);
          }}
          customer={selectedCustomer}
          refreshCustomer={async () => {
            if (selectedCustomerId) {
              const updated = await getCustomerDetails(selectedCustomerId);
              setSelectedCustomer(updated);
            }
          }}
          refreshCustomers={() => loadDashboard(true)}
        />
      )}
      <InvestmentDrawer
        open={selectedCard === "investment"}
        onClose={() => setSelectedCard(null)}
        onSuccess={handleInvestmentSuccess}
      />
    </div>
  );
}

export default Dashboard;