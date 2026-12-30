import { useCallback, useEffect, useRef, useState } from "react";
import { FiAlertCircle } from "react-icons/fi";
import { toast } from "react-toastify";
import {
    getHistoryByDate,
    getCashFlow
} from "../services/historyService";
import { getLoansByDate } from "../services/dashboardService";
import { getCustomerDetails } from "../services/customerService";
import { useLanguage } from "../context/LanguageContext";
import DataFreshnessBadge from "../components/DataFreshnessBadge";
import { getCacheMeta, formatVerifiedTimeIst } from "../utils/clientCache";
import LoanGivenDrawer from "../components/Dashboard/LoanGivenDrawer";
import CustomerProfileDrawer from "../components/Customer/CustomerProfileDrawer";
import { getIstTodayStr } from "../utils/dateUtils";

function History() {
  const { t } = useLanguage();
  const inputStyles = "fw-field w-full px-4 py-3 text-[15px] min-h-[44px]";
  const labelStyles = "block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5";
  const today = getIstTodayStr();

  const [selectedDate, setSelectedDate] = useState(today);
  const [history, setHistory] = useState(null);
  const [cashFlow, setCashFlow] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [showLoansDrawer, setShowLoansDrawer] = useState(false);
  const [loansData, setLoansData] = useState([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const requestIdRef = useRef(0);
  const lastLoadedDateRef = useRef(null);

  const loadHistory = useCallback(async (date, forceRefresh = false) => {
    const reqId = ++requestIdRef.current;
    const dateChanged = lastLoadedDateRef.current !== null && lastLoadedDateRef.current !== date;
    setLoadError(null);
    if (dateChanged) {
      setHistory(null);
      setCashFlow(null);
      setHasLoaded(false);
      setVerifiedAt(null);
      setLoading(true);
    } else if (lastLoadedDateRef.current === date && forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      // Fetch summary and cash flow in parallel instead of a sequential waterfall
      const [data, flow] = await Promise.all([
        getHistoryByDate(date, { forceRefresh }),
        getCashFlow(date, { forceRefresh }),
      ]);
      if (reqId !== requestIdRef.current) return;
      if (!data || data.error || !flow || flow.error) {
        throw new Error(data?.error || flow?.error || "History data unavailable");
      }
      lastLoadedDateRef.current = date;
      setHistory(data);
      setCashFlow(flow);
      setHasLoaded(true);
      setVerifiedAt(
        getCacheMeta(`history:${date}`)?.verifiedAt ||
          getCacheMeta(`cash-flow:${date}`)?.verifiedAt ||
          new Date().toISOString()
      );
    } catch (error) {
      if (reqId !== requestIdRef.current) return;
      console.error(error);
      setLoadError("load_failed");
      toast.error(t("history.load_failed", "Failed to load history for this date."));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  async function handleOpenLoans() {
    try {
      const res = await getLoansByDate(selectedDate);
      setLoansData(res?.loans || []);
      setShowLoansDrawer(true);
    } catch (err) {
      console.error(err);
      toast.error("Failed to load loans given");
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      loadHistory(selectedDate, false);
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedDate, loadHistory]);

  return (
    <div className="max-w-4xl mx-auto pb-10 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD] mb-1">
            {t("fieldwork.management", "Management")}
          </p>
          <h1 className="text-[26px] sm:text-[29px] font-semibold text-[#F5F7FA] tracking-[-0.03em]">
            {t("history.title")}
          </h1>
          <p className="text-[#C1CCDC] text-xs sm:text-[13px] mt-1">
            {t("history.subtitle")}
          </p>
        </div>

        <DataFreshnessBadge
          verifiedAt={verifiedAt}
          refreshing={refreshing}
          onRefresh={() => loadHistory(selectedDate, true)}
        />
      </div>

      <div className="max-w-xs">
        <label className={labelStyles}>{t("history.summary_date")}</label>
        <input
          type="date"
          value={selectedDate}
          onChange={(e) => {
            setSelectedDate(e.target.value);
          }}
          className={`${inputStyles} color-scheme-dark`}
        />
      </div>

      {loadError && hasLoaded && (
        <div
          role="alert"
          className="rounded-xl border border-[#635C40] bg-[#2E281B] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F5C478]"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <FiAlertCircle size={15} className="shrink-0" />
            <span>
              {t("history.stale_warning", "Could not refresh. Showing last verified history.")}
              {verifiedAt ? ` (${formatVerifiedTimeIst(verifiedAt)})` : ""}
            </span>
          </span>
          <button
            type="button"
            onClick={() => loadHistory(selectedDate, true)}
            className="fw-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer shrink-0"
          >
            {t("history.retry", "Retry")}
          </button>
        </div>
      )}

      {loading && !hasLoaded && (
        <div className="py-16 text-center fw-card">
          <div className="animate-spin w-8 h-8 border-2 border-[#F0C979] border-t-transparent rounded-full mx-auto mb-3" />
          <p className="text-sm text-[#C1CCDC]">{t("common.loading")}</p>
        </div>
      )}

      {loadError && !hasLoaded && !loading && (
        <div className="py-16 px-5 text-center fw-card space-y-3" role="alert">
          <FiAlertCircle size={32} className="mx-auto text-[#F09B95]" />
          <p className="text-[#F09B95] text-sm font-medium">
            {t("history.load_failed", "Failed to load history for this date. Please check your connection and retry.")}
          </p>
          <button
            type="button"
            onClick={() => loadHistory(selectedDate, true)}
            className="fw-btn-secondary px-4 py-2 rounded-xl text-sm cursor-pointer"
          >
            {t("history.retry", "Retry")}
          </button>
        </div>
      )}

      {history && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="fw-card p-5">
              <p className="text-[#92A5BD] text-[11px] uppercase tracking-wider font-semibold">
                {t("history.collections")}
              </p>
              <h2 className="text-3xl font-semibold text-[#92DDBA] mt-2 tabular-nums">
                ₹{(history.collection || 0).toLocaleString("en-IN")}
              </h2>
              {Boolean(history.collection_ledger_diff) && (
                <p className="text-[11px] text-[#F5C478] mt-2 tabular-nums">
                  {t("history.ledger_diff_note")}: {history.collection_ledger_diff > 0 ? "+" : ""}₹{history.collection_ledger_diff.toLocaleString("en-IN")} (CB ₹{(history.cashbook_collection || 0).toLocaleString("en-IN")})
                </p>
              )}
            </div>

            <div className="fw-card p-5">
              <p className="text-[#92A5BD] text-[11px] uppercase tracking-wider font-semibold">
                {t("history.expenses")}
              </p>
              <h2 className="text-3xl font-semibold text-[#F5C478] mt-2 tabular-nums">
                ₹{(history.expense || 0).toLocaleString("en-IN")}
              </h2>
            </div>

            <div className="fw-card p-5">
              <p className="text-[#92A5BD] text-[11px] uppercase tracking-wider font-semibold">
                {t("history.net")}
              </p>
              <h2 className={`text-3xl font-semibold mt-2 tabular-nums ${(history.net || 0) >= 0 ? "text-[#F0C979]" : "text-[#F09B95]"}`}>
                ₹{(history.net || 0).toLocaleString("en-IN")}
              </h2>
            </div>
          </div>

          {cashFlow && (
            <div className="fw-card p-5 sm:p-6">
              <h2 className="text-lg font-semibold text-[#F5F7FA] mb-4">
                {t("history.cash_flow")}
              </h2>

              <div className="divide-y divide-[#2B3D52] text-sm">
                <div className="flex justify-between py-2.5">
                  <span className="text-[#C1CCDC]">{t("history.opening_balance")}</span>
                  <span className="font-semibold text-[#F5F7FA] tabular-nums">
                    ₹{(cashFlow.opening_cash || 0).toLocaleString("en-IN")}
                  </span>
                </div>

                <div className="flex justify-between py-2.5 text-[#92DDBA]">
                  <span className="font-medium">+ {t("dashboard.investment")}</span>
                  <span className="tabular-nums">₹{(cashFlow.investments || 0).toLocaleString("en-IN")}</span>
                </div>

                <div className="flex justify-between py-2.5 text-[#92DDBA]">
                  <span className="font-medium">+ {t("dashboard.collections")}</span>
                  <span className="tabular-nums">₹{(cashFlow.collections || 0).toLocaleString("en-IN")}</span>
                </div>

                <div className="flex justify-between py-2.5 text-[#92DDBA]">
                  <span className="font-medium">+ {t("dashboard.furniture_advance")}</span>
                  <span className="tabular-nums">₹{(cashFlow.advances || 0).toLocaleString("en-IN")}</span>
                </div>

                <div className="flex justify-between py-2.5 text-[#F5C478]">
                  <span className="font-medium">- {t("dashboard.furniture_purchase")}</span>
                  <span className="tabular-nums">₹{(cashFlow.purchases || 0).toLocaleString("en-IN")}</span>
                </div>

                <div
                  onClick={handleOpenLoans}
                  className="flex justify-between items-center py-2.5 px-2 -mx-2 rounded-lg hover:bg-[#2D3A4A]/70 cursor-pointer transition group"
                  title={t("dashboard.loans_given_details")}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#F5C478]">- {t("dashboard.loans_given")}</span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/50">
                      {t("dashboard.view_loans_hint")} →
                    </span>
                  </div>
                  <span className="font-semibold text-[#F5C478] tabular-nums">
                    ₹{(cashFlow.loans || 0).toLocaleString("en-IN")}
                  </span>
                </div>

                <div className="flex justify-between py-2.5 text-[#F5C478]">
                  <span className="font-medium">- {t("dashboard.expenses")}</span>
                  <span className="tabular-nums">₹{(cashFlow.expenses || 0).toLocaleString("en-IN")}</span>
                </div>

                <div className="flex justify-between py-2.5 text-[#C1CCDC]">
                  <span className="font-medium">{t("dashboard.net_cash_movement", "Net cash movement")}</span>
                  {(() => {
                    const nm =
                      cashFlow.net_cash_movement !== undefined
                        ? Number(cashFlow.net_cash_movement)
                        : Number(cashFlow.closing_cash || 0) - Number(cashFlow.opening_cash || 0);
                    return (
                      <span className={`font-semibold tabular-nums ${nm >= 0 ? "text-[#92DDBA]" : "text-[#F09B95]"}`}>
                        {nm > 0 ? "+" : nm < 0 ? "-" : ""}₹{Math.abs(nm).toLocaleString("en-IN")}
                      </span>
                    );
                  })()}
                </div>

                <div className="flex items-center justify-between pt-4 mt-1">
                  <span className="text-lg font-semibold text-[#F5F7FA]">
                    {t("history.closing_cash")}
                  </span>
                  <span className="text-2xl font-semibold text-[#F0C979] tabular-nums">
                    ₹{(cashFlow.closing_cash || 0).toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div>
            <h2 className="text-base font-semibold text-[#F5F7FA] mb-2.5">{t("history.transactions")}</h2>

            {history.transactions.length === 0 ? (
              <div className="fw-card p-6 text-center text-[#92A5BD] text-sm">
                {t("history.no_transactions")}
              </div>
            ) : (
              <div className="overflow-hidden rounded-[16px] border border-[#2B3D52] bg-[#182434]">
                <div className="grid grid-cols-[60px_1fr_100px] bg-[#142439] px-4 py-3 text-[#92A5BD] font-semibold uppercase tracking-wider text-[11px]">
                  <div>ID</div>
                  <div>{t("dashboard.name")}</div>
                  <div className="text-right">{t("dashboard.amount")}</div>
                </div>

                {history.transactions.map((tr) => (
                  <div
                    key={`${tr.customer_id}-${tr.created_at || tr.id}`}
                    className="grid grid-cols-[60px_1fr_100px] items-center px-4 py-3 border-t border-[#2B3D52] text-sm"
                  >
                    <div className="font-medium text-[#C1CCDC] tabular-nums">
                      {tr.customer_id}
                    </div>
                    <div className="font-semibold text-[#F5F7FA] truncate">
                      {tr.customer_name}
                    </div>
                    <div className="text-right font-semibold text-[#92DDBA] tabular-nums">
                      ₹{tr.amount}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <h2 className="text-base font-semibold text-[#F5F7FA] mb-2.5">{t("history.expenses")}</h2>
            {history.expense_detail_ambiguous && (
              <div className="mb-2.5 rounded-xl border border-[#635C40] bg-[#2E281B] px-3.5 py-2 text-xs text-[#F5C478]">
                {t(
                  "dashboard.detail_ambiguous_warning",
                  "Some legacy expense details could not be uniquely matched; cash totals are unaffected."
                )}
              </div>
            )}

            {history.expenses.length === 0 ? (
              <div className="fw-card p-6 text-center text-[#92A5BD] text-sm">
                {t("history.no_expenses")}
              </div>
            ) : (
              <div className="overflow-hidden rounded-[16px] border border-[#2B3D52] bg-[#182434]">
                <div className="grid grid-cols-[1fr_80px_100px] bg-[#142439] px-4 py-3 text-[#92A5BD] font-semibold uppercase tracking-wider text-[11px]">
                  <div>{t("dashboard.note")}</div>
                  <div>{t("dashboard.time")}</div>
                  <div className="text-right">{t("dashboard.amount")}</div>
                </div>

                {history.expenses.map((e) => (
                  <div
                    key={e.id}
                    className="grid grid-cols-[1fr_80px_100px] items-center px-4 py-3 border-t border-[#2B3D52] text-sm"
                  >
                    <div className="font-semibold text-[#F5F7FA] truncate">
                      {e.note}
                    </div>
                    <div className="text-xs text-[#92A5BD] tabular-nums">
                      {e.created_at
                        ? new Date(e.created_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : "-"}
                    </div>
                    <div className="text-right font-semibold text-[#F5C478] tabular-nums">
                      ₹{e.amount}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Loans Given Details Drawer for Selected History Date */}
      <LoanGivenDrawer
        open={showLoansDrawer}
        onClose={() => setShowLoansDrawer(false)}
        loans={loansData}
        date={selectedDate}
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

      {/* Customer Profile Drawer Drilldown */}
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
          refreshCustomers={() => loadHistory(selectedDate)}
        />
      )}
    </div>
  );
}

export default History;