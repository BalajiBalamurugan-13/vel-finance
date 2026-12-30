import { useEffect, useState, useCallback, useRef } from "react";
import { FiAlertTriangle, FiRefreshCw, FiInfo } from "react-icons/fi";
import { useLanguage } from "../context/LanguageContext";
import PageHeader from "../components/PageHeader";
import RiskSummaryCards from "../components/LoanRisk/RiskSummaryCards";
import RiskFilters from "../components/LoanRisk/RiskFilters";
import RiskTable from "../components/LoanRisk/RiskTable";
import CustomerProfileDrawer from "../components/Customer/CustomerProfileDrawer";
import { getLoanRisk } from "../services/transactionService";
import { getPlaces } from "../services/placeService";
import { getCustomerDetails } from "../services/customerService";

function formatCurrency(val) {
  return new Intl.NumberFormat("en-IN").format(val || 0);
}

export default function LoanRisk() {
  const { t } = useLanguage();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [places, setPlaces] = useState([]);
  const [analysisData, setAnalysisData] = useState(null);

  // Filters state
  const [filters, setFilters] = useState({
    risk_status: "all",
    place_id: null,
    loan_type: "all",
    search: "",
  });

  // Debounced search value to avoid hitting the backend on every keystroke
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(filters.search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [filters.search]);

  // Customer Profile Drawer state
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);

  // Race-condition & cancellation guards
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef(null);

  // Load places once
  useEffect(() => {
    let active = true;
    getPlaces()
      .then((pList) => {
        if (active) setPlaces(Array.isArray(pList) ? pList : []);
      })
      .catch((err) => {
        console.error("Failed to load places:", err);
      });
    return () => {
      active = false;
    };
  }, []);

  // Fetch loan risk data with stale-response protection
  const fetchData = useCallback(
    async (isManualRefresh = false) => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestIdRef.current;

      if (isManualRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const params = {};
        if (filters.place_id !== null && filters.place_id !== undefined) {
          params.place_id = filters.place_id;
        }
        if (filters.risk_status && filters.risk_status !== "all") {
          params.risk_status = filters.risk_status;
        }
        if (filters.loan_type && filters.loan_type !== "all") {
          params.loan_type = filters.loan_type;
        }
        if (debouncedSearch) {
          params.search = debouncedSearch;
        }

        const res = await getLoanRisk(params, {
          signal: controller.signal,
          forceRefresh: isManualRefresh,
        });
        if (reqId !== requestIdRef.current) return;

        if (res?.error) {
          setError(res.error);
        } else {
          setAnalysisData(res);
        }
      } catch (err) {
        if (
          err?.code === "ERR_CANCELED" ||
          err?.name === "CanceledError" ||
          err?.name === "AbortError"
        ) {
          return;
        }
        if (reqId !== requestIdRef.current) return;
        console.error("Failed to load loan risk:", err);
        setError("Unable to load loan risk analysis. Please try again.");
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [filters.place_id, filters.risk_status, filters.loan_type, debouncedSearch]
  );

  // Trigger fetch whenever effective query inputs change
  useEffect(() => {
    const startTimer = setTimeout(() => {
      fetchData(false);
    }, 0);
    return () => {
      clearTimeout(startTimer);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [fetchData]);

  // Handle card click to filter
  const handleSelectStatusFromCard = (statusId) => {
    setFilters((prev) => ({
      ...prev,
      risk_status: statusId,
    }));
  };

  // Open Customer Drawer
  const handleSelectCustomer = async (cid) => {
    try {
      const cust = await getCustomerDetails(cid);
      setSelectedCustomer(cust);
      setSelectedCustomerId(cid);
    } catch (e) {
      console.error("Failed to load customer details:", e);
    }
  };

  const dataQuality = analysisData?.data_quality;
  const futureReceipts = dataQuality?.future_dated_receipts;
  const reconciliation = dataQuality?.reconciliation;
  const anomalies = dataQuality?.anomalies;
  const hasFutureWarning = (futureReceipts?.transaction_count || 0) > 0;

  const anomalyParts = [];
  if (anomalies?.overpayments?.length > 0) {
    anomalyParts.push(`${anomalies.overpayments.length} overpayment(s)`);
  }
  if (anomalies?.stale_ready_to_close?.length > 0) {
    anomalyParts.push(`${anomalies.stale_ready_to_close.length} stale ready-to-close`);
  }
  if (anomalies?.closed_with_balance?.length > 0) {
    anomalyParts.push(`${anomalies.closed_with_balance.length} closed with balance`);
  }
  if (anomalies?.pending_with_payments?.length > 0) {
    anomalyParts.push(`${anomalies.pending_with_payments.length} pending with payments`);
  }
  if (anomalies?.settled_not_marked_ready?.length > 0) {
    anomalyParts.push(`${anomalies.settled_not_marked_ready.length} settled not marked ready`);
  }
  if (anomalies?.data_issue_customers?.length > 0) {
    anomalyParts.push(`${anomalies.data_issue_customers.length} missing/invalid date(s)`);
  }
  if (dataQuality?.invalid_transactions?.invalid_date_count > 0) {
    anomalyParts.push(
      `${dataQuality.invalid_transactions.invalid_date_count} invalid-date receipt(s)`
    );
  }
  if (dataQuality?.invalid_transactions?.non_positive_count > 0) {
    anomalyParts.push(
      `${dataQuality.invalid_transactions.non_positive_count} non-positive receipt(s)`
    );
  }

  return (
    <div className="max-w-[1200px] mx-auto space-y-5 pb-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <PageHeader
          eyebrow={t("fieldwork.operations", "Operations")}
          title={t("loan_risk.title")}
          subtitle={
            analysisData?.as_of_date
              ? `${t("loan_risk.subtitle")} • As of ${analysisData.as_of_date}`
              : t("loan_risk.subtitle")
          }
        />

        <button
          type="button"
          onClick={() => fetchData(true)}
          disabled={refreshing || loading}
          className="fw-btn-secondary self-start sm:self-auto mb-1 flex items-center gap-2 px-4 py-2 rounded-full text-xs cursor-pointer disabled:opacity-50"
        >
          <FiRefreshCw
            className={refreshing ? "animate-spin text-[#F0C979]" : ""}
            size={14}
          />
          <span>{t("loan_risk.refresh")}</span>
        </button>
      </div>

      {/* Data Quality Warning: Future-Dated Receipts */}
      {hasFutureWarning && (
        <div className="p-4 rounded-[18px] bg-[#2E281B] border border-[#635C40] text-[#F5F7FA] space-y-2 text-xs">
          <div className="flex items-start gap-2.5">
            <FiAlertTriangle className="text-[#F5C478] shrink-0 mt-0.5" size={16} />
            <div className="space-y-1 flex-1">
              <p className="font-semibold text-[#F5C478] text-sm">
                {t("loan_risk.future_warning_title")}
              </p>
              <p className="text-[#C1CCDC]">
                {t("loan_risk.future_warning_desc")}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 tabular-nums text-[11px] text-[#F0C979]">
                <span>
                  Receipts: <strong>{futureReceipts.transaction_count}</strong> ({futureReceipts.customer_count} customers)
                </span>
                <span>
                  Amount: <strong>₹{formatCurrency(futureReceipts.total_amount)}</strong>
                </span>
                <span>
                  Dates:{" "}
                  <strong>
                    {(futureReceipts.dates || []).map((d) => d.payment_date).join(", ")}
                  </strong>
                </span>
              </div>
              {reconciliation && (
                <div className="pt-1.5 border-t border-[#635C40]/40 flex flex-wrap gap-x-4 gap-y-1 tabular-nums text-[11px] text-[#C1CCDC]">
                  <span>
                    As-Of Outstanding: <strong className="text-[#F5F7FA]">₹{formatCurrency(reconciliation.portfolio_as_of_outstanding)}</strong>
                  </span>
                  <span>
                    All-Time Outstanding: <strong className="text-[#F5F7FA]">₹{formatCurrency(reconciliation.portfolio_all_time_outstanding)}</strong>
                  </span>
                  <span>
                    Diff: <strong className="text-[#F5C478]">₹{formatCurrency(reconciliation.future_receipt_diff)}</strong>
                  </span>
                  {reconciliation.future_on_inactive_or_excess > 0 && (
                    <span>
                      Inactive/Excess: <strong>₹{formatCurrency(reconciliation.future_on_inactive_or_excess)}</strong>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Anomalies Info Strip */}
      {anomalyParts.length > 0 && (
        <div className="px-4 py-2.5 rounded-xl bg-[#182434] border border-[#2B3D52] text-xs text-[#C1CCDC] flex items-center gap-2 flex-wrap">
          <FiInfo className="text-[#F0C979] shrink-0" size={14} />
          <span className="font-semibold text-[#F5F7FA]">
            {t("loan_risk.anomalies_label")}:
          </span>
          <span>{anomalyParts.join(" • ")}</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-4 rounded-xl bg-[#3B2329] border border-[#F09B95]/50 text-[#F5C2BE] text-sm flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => fetchData(true)}
            className="text-xs font-semibold underline ml-3 cursor-pointer"
          >
            {t("loan_risk.retry")}
          </button>
        </div>
      )}

      {/* KPI Summary Cards */}
      <RiskSummaryCards
        summary={analysisData?.summary}
        activeStatus={filters.risk_status}
        onSelectStatus={handleSelectStatusFromCard}
      />

      {/* Filters Toolbar */}
      <RiskFilters
        filters={filters}
        onChange={setFilters}
        places={places}
        counts={analysisData?.summary}
      />

      {/* Customer Risk & Overdue Table */}
      <RiskTable
        customers={analysisData?.customers || []}
        isLoading={loading}
        onSelectCustomer={handleSelectCustomer}
      />

      {/* Customer Profile Drawer */}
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
          refreshCustomers={() => fetchData(true)}
        />
      )}
    </div>
  );
}
