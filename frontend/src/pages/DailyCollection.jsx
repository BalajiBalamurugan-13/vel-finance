import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import { getDailySheet, addPayment, deletePayment } from "../services/transactionService";
import { getCustomerDetails } from "../services/customerService";
import CustomerProfileDrawer from "../components/Customer/CustomerProfileDrawer";
import { useLanguage } from "../context/LanguageContext";
import { toast } from "react-toastify";
import {
  FiCheck,
  FiCalendar,
  FiPrinter,
  FiSearch,
  FiArrowRight,
  FiArrowLeft,
  FiCheckCircle,
  FiAlertCircle,
  FiUser,
  FiRotateCcw,
} from "react-icons/fi";

import { getIstTodayStr, addDaysToIstDate } from "../utils/dateUtils";
import { getOrCreateOperationKey, clearOperationKey } from "../utils/idempotency";
import DataFreshnessBadge from "../components/DataFreshnessBadge";
import { getCacheMeta, formatVerifiedTimeIst } from "../utils/clientCache";
import { useVisibilityRevalidate } from "../utils/useVisibilityRevalidate";

const EMPTY_SHEET = {
  places: [],
  customers: [],
  summary: { total_customers: 0, collected_count: 0, total_collected: 0, total_expected_daily: 0 },
};

export default function DailyCollection() {
  const { t } = useLanguage();
  const [selectedDate, setSelectedDate] = useState(() => getIstTodayStr());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [sheetData, setSheetData] = useState(EMPTY_SHEET);
  const [selectedPlaceId, setSelectedPlaceId] = useState("all");
  const [selectedSession, setSelectedSession] = useState("all"); // "all" | "morning" | "evening"
  const [statusFilter, setStatusFilter] = useState("all"); // "all" | "pending" | "paid"
  const [search, setSearch] = useState("");
  const [inputAmounts, setInputAmounts] = useState({});
  const [submittingCid, setSubmittingCid] = useState(null);

  // Customer Drawer State
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerDetails, setCustomerDetails] = useState(null);
  // Exact Undo Receipt Picker Modal State (for customers with multiple receipts on selectedDate)
  const [undoPickerCustomer, setUndoPickerCustomer] = useState(null);

  const inputRefs = useRef({});
  const pendingOpKeysRef = useRef({});
  const sheetRequestIdRef = useRef(0);
  const lastLoadedDateRef = useRef(null);
  const hasLoadedRef = useRef(false);
  const selectedDateRef = useRef(selectedDate);
  const undoLookupIdRef = useRef(0);

  useEffect(() => {
    selectedDateRef.current = selectedDate;
  }, [selectedDate]);

  // Fetch sheet data on date change (prevents stale out-of-order responses & cross-date input leaks)
  const loadSheet = useCallback(async (dateToFetch, forceRefresh = false) => {
    const targetDate = dateToFetch || selectedDate;
    const reqId = ++sheetRequestIdRef.current;
    const dateChanged = lastLoadedDateRef.current !== null && lastLoadedDateRef.current !== targetDate;
    setLoadError(null);
    if (dateChanged) {
      hasLoadedRef.current = false;
      setHasLoaded(false);
      setUndoPickerCustomer(null);
      setSheetData(EMPTY_SHEET);
      setVerifiedAt(null);
    }
    if (forceRefresh && !dateChanged && hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const data = await getDailySheet(targetDate, { forceRefresh: forceRefresh || dateChanged });
      if (reqId !== sheetRequestIdRef.current) return;
      if (!data || data.error) {
        throw new Error(data?.error || "Empty daily sheet response");
      }
      lastLoadedDateRef.current = targetDate;
      hasLoadedRef.current = true;
      setHasLoaded(true);
      setSheetData(data);
      setVerifiedAt(getCacheMeta(`daily-sheet:${targetDate}`)?.verifiedAt || new Date().toISOString());
      // Pre-fill ONLY DL loans with capped suggested_amount; keep Furniture strictly manual
      const initial = {};
      (data.customers || []).forEach((c) => {
        if (c.type === "DL" && !c.today_paid && Number(c.suggested_amount) > 0) {
          initial[c.customer_id] = String(c.suggested_amount);
        }
      });
      setInputAmounts((prev) => (dateChanged ? initial : { ...initial, ...prev }));
    } catch (err) {
      if (reqId !== sheetRequestIdRef.current) return;
      console.error("Failed to load daily sheet:", err);
      setLoadError("load_failed");
      toast.error(t("daily_collection.load_failed", "Failed to load daily collection sheet."));
    } finally {
      if (reqId === sheetRequestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [selectedDate, t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadSheet(selectedDate, false);
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedDate, loadSheet]);

  // Zero-polling: revalidate end-to-end when returning after >=30s or IST midnight rollover
  useVisibilityRevalidate(
    useCallback(
      ({ rolledOver, newIstDate }) => {
        if (rolledOver && selectedDate < newIstDate) {
          setSelectedDate(newIstDate);
        } else {
          loadSheet(selectedDate, true);
        }
      },
      [selectedDate, loadSheet]
    )
  );

  // Open Customer Drawer
  async function openCustomer(customerId, showLoading = true) {
    setSelectedCustomer(customerId);
    if (showLoading) setCustomerDetails(null);
    try {
      const data = await getCustomerDetails(customerId);
      setCustomerDetails(data);
    } catch (err) {
      console.error(err);
    }
  }

  // Guard writes during loading, refresh, date switch, or failed fetch
  const isDateMismatch = Boolean(sheetData.date && sheetData.date !== selectedDate);
  const actionsDisabled = loading || refreshing || Boolean(loadError) || !hasLoaded || isDateMismatch;

  // Handle single collection payment (no optimistic state change; reloads authoritative backend state)
  async function handleCollect(customer, customAmount = null) {
    if (submittingCid === customer.customer_id) return;
    if (actionsDisabled) {
      toast.warning(t("daily_collection.writes_paused", "Refresh data before recording or undoing payments."));
      return;
    }
    const curPayable =
      customer.current_balance !== undefined ? Number(customer.current_balance) : Number(customer.balance || 0);
    if (curPayable <= 0) {
      toast.warning(t("daily_collection.already_settled", "Already settled"));
      return;
    }

    const rawAmt = customAmount !== null ? customAmount : inputAmounts[customer.customer_id];
    const amt = Number(rawAmt);

    if (!amt || amt <= 0) {
      toast.warning(t("daily_collection.enter_amount") || "Enter valid amount");
      return;
    }

    const paySlot = `pay_${customer.customer_id}`;
    const paySig = JSON.stringify({ c: customer.customer_id, a: amt, d: selectedDate });
    const payKey = getOrCreateOperationKey(pendingOpKeysRef, paySlot, paySig, paySlot);

    setSubmittingCid(customer.customer_id);
    try {
      const res = await addPayment({
        customer_id: customer.customer_id,
        amount_paid: amt,
        payment_date: selectedDate,
        operation_key: payKey,
      });

      clearOperationKey(pendingOpKeysRef, paySlot);

      const insertedTx = Array.isArray(res) ? res[0] : res;
      if (!insertedTx?.id) {
        throw new Error("Server did not confirm payment transaction ID.");
      }

      toast.success(`₹${amt} ${t("daily_collection.paid_badge")}`);

      // Clear this customer's manual input and perform authoritative forced refresh
      // so as-of/current balances, receipts list, counts, and capped suggestions stay consistent.
      setInputAmounts((prev) => {
        const next = { ...prev };
        delete next[customer.customer_id];
        return next;
      });
      await loadSheet(selectedDate, true);

      // Auto-focus next unpaid customer input
      setTimeout(() => {
        focusNextUnpaidCustomer(customer.customer_id);
      }, 50);
    } catch (err) {
      console.error("Failed to add payment:", err);
      const msg = err?.response?.data?.detail || err?.response?.data?.error || err?.message || "Failed to collect payment";
      toast.error(msg);
    } finally {
      setSubmittingCid(null);
    }
  }

  // Focus next unpaid customer
  function focusNextUnpaidCustomer(currentCid) {
    const custs = displayedCustomers;
    const currentIndex = custs.findIndex((c) => c.customer_id === currentCid);
    if (currentIndex >= 0) {
      for (let i = currentIndex + 1; i < custs.length; i++) {
        if (!custs[i].today_paid && inputRefs.current[custs[i].customer_id]) {
          inputRefs.current[custs[i].customer_id]?.focus();
          inputRefs.current[custs[i].customer_id]?.select();
          break;
        }
      }
    }
  }

  // Undo / Delete a single exact receipt (never guesses or sums multiple receipts)
  async function executeUndoReceipt(customer, receipt, expectedDate = selectedDate) {
    if (!receipt?.id) return;
    if (actionsDisabled || selectedDateRef.current !== expectedDate) {
      toast.warning(t("daily_collection.writes_paused", "Refresh data before recording or undoing payments."));
      return;
    }
    const receiptDate = String(receipt.payment_date || expectedDate).slice(0, 10);
    if (receiptDate !== selectedDateRef.current) {
      toast.warning(t("daily_collection.writes_paused", "Refresh data before recording or undoing payments."));
      return;
    }
    const confirmed = window.confirm(
      `${customer.name}\n${t("daily_collection.receipt_label", "Receipt")} #${receipt.id} · ${receiptDate} · ₹${receipt.amount_paid}\n${t("daily_collection.undo_confirm_single", "Undo this receipt?")}`
    );
    if (!confirmed || selectedDateRef.current !== expectedDate) return;

    setSubmittingCid(customer.customer_id);
    try {
      const undoSlot = `undo_${receipt.id}`;
      const undoKey = getOrCreateOperationKey(pendingOpKeysRef, undoSlot, String(receipt.id), undoSlot);
      await deletePayment(receipt.id, undoKey);
      clearOperationKey(pendingOpKeysRef, undoSlot);
      setUndoPickerCustomer(null);
      toast.info(`${t("daily_collection.receipt_label", "Receipt")} #${receipt.id} (₹${receipt.amount_paid}) ${t("daily_collection.undo")}`);

      // Authoritative forced refresh after reversal
      await loadSheet(expectedDate, true);
    } catch (err) {
      console.error("Failed to undo payment:", err);
      const msg = err?.response?.data?.detail || err?.response?.data?.error || t("common.error");
      toast.error(msg);
    } finally {
      setSubmittingCid(null);
    }
  }

  async function handleUndo(customer) {
    if (actionsDisabled) {
      toast.warning(t("daily_collection.writes_paused", "Refresh data before recording or undoing payments."));
      return;
    }

    const lookupDate = selectedDate;
    const lookupId = ++undoLookupIdRef.current;

    // ALWAYS fetch fresh authoritative receipts before Undo (catches multiple receipts,
    // date switches, and another device's latest payment/reversal).
    let receipts;
    try {
      const freshDetails = await getCustomerDetails(customer.customer_id, { forceRefresh: true });
      // Abort silently if selectedDate changed or a newer Undo lookup started during await
      if (selectedDateRef.current !== lookupDate || undoLookupIdRef.current !== lookupId) {
        return;
      }
      receipts = (freshDetails?.transactions || [])
        .filter((tx) => String(tx.payment_date || "").slice(0, 10) === lookupDate)
        .map((tx) => ({
          id: tx.id,
          amount_paid: tx.amount_paid,
          payment_date: String(tx.payment_date || lookupDate).slice(0, 10),
          created_at: tx.created_at,
        }))
        .sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
    } catch (lookupErr) {
      if (selectedDateRef.current !== lookupDate || undoLookupIdRef.current !== lookupId) {
        return;
      }
      console.error("Could not verify fresh receipts for Undo:", lookupErr);
      toast.error(t("daily_collection.undo_lookup_failed", "Could not verify fresh receipts. Please retry."));
      return;
    }

    if (receipts.length === 0) {
      toast.error("No receipts remain on this date. Refreshing...");
      await loadSheet(lookupDate, true);
      return;
    }

    if (receipts.length === 1) {
      await executeUndoReceipt(customer, receipts[0], lookupDate);
      return;
    }

    // Multiple same-day receipts: always let user pick exact receipt (never sum or guess!)
    setUndoPickerCustomer({ ...customer, today_receipts: receipts, lookupDate });
  }

  // Handle Session Change
  function handleSelectSession(session) {
    setSelectedSession(session);
    setSelectedPlaceId("all");
  }

  // Compute session stats for morning and evening collections
  const sessionStats = useMemo(() => {
    let morningTotal = 0, morningCollected = 0, morningAmt = 0;
    let eveningTotal = 0, eveningCollected = 0, eveningAmt = 0;

    (sheetData.customers || []).forEach((c) => {
      const sess = c.place_session || "morning";
      const isPaid = (c.today_paid || 0) > 0;
      const amt = c.today_paid || 0;

      if (sess === "morning") {
        morningTotal += 1;
        if (isPaid) morningCollected += 1;
        morningAmt += amt;
      } else {
        eveningTotal += 1;
        if (isPaid) eveningCollected += 1;
        eveningAmt += amt;
      }
    });

    return {
      morning: { total: morningTotal, collected: morningCollected, amt: morningAmt },
      evening: { total: eveningTotal, collected: eveningCollected, amt: eveningAmt },
    };
  }, [sheetData.customers]);

  // Filter customers by selected session, place and search query
  const displayedCustomers = useMemo(() => {
    let list = sheetData.customers || [];

    if (selectedSession !== "all") {
      list = list.filter((c) => (c.place_session || "morning") === selectedSession);
    }

    if (selectedPlaceId !== "all") {
      if (selectedPlaceId === "unassigned") {
        list = list.filter((c) => !c.place_id);
      } else {
        list = list.filter((c) => c.place_id === Number(selectedPlaceId));
      }
    }

    if (statusFilter === "pending") {
      list = list.filter((c) => !((c.today_paid || 0) > 0));
    } else if (statusFilter === "paid") {
      list = list.filter((c) => (c.today_paid || 0) > 0);
    }

    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.customer_id.toString().includes(q) ||
          (c.address && c.address.toLowerCase().includes(q)) ||
          (c.phone && c.phone.includes(q)) ||
          (c.place_name && c.place_name.toLowerCase().includes(q))
      );
    }

    return list;
  }, [sheetData.customers, selectedSession, selectedPlaceId, statusFilter, search]);

  // Compute place stats for place tabs
  const placeStats = useMemo(() => {
    const stats = {};
    (sheetData.customers || []).forEach((c) => {
      const pid = c.place_id != null ? c.place_id : "unassigned";
      if (!stats[pid]) {
        stats[pid] = { total: 0, collected: 0 };
      }
      stats[pid].total += 1;
      if (c.today_paid > 0) {
        stats[pid].collected += 1;
      }
    });
    return stats;
  }, [sheetData.customers]);

  // Places with customers in priority order, filtered by session if selected
  const activePlaces = useMemo(() => {
    return (sheetData.places || [])
      .filter((p) => placeStats[p.id]?.total > 0)
      .filter((p) => (selectedSession === "all" ? true : (p.session || "morning") === selectedSession));
  }, [sheetData.places, placeStats, selectedSession]);

  // Previous and Next place navigation
  const currentPlaceIndex = activePlaces.findIndex((p) => p.id === Number(selectedPlaceId));
  const prevPlace = currentPlaceIndex > 0 ? activePlaces[currentPlaceIndex - 1] : null;
  const nextPlace = currentPlaceIndex >= 0 && currentPlaceIndex < activePlaces.length - 1 ? activePlaces[currentPlaceIndex + 1] : null;

  // Quick date jump (IST business day)
  function setDateOffset(offset) {
    setSelectedDate(addDaysToIstDate(getIstTodayStr(), offset));
  }

  const pendingCountTotal = Math.max(
    0,
    (sheetData.summary.total_customers || 0) - (sheetData.summary.collected_count || 0)
  );

  // Group displayed customers by route/place order while preserving exact backend priority
  const routeGroups = useMemo(() => {
    const map = new Map();
    displayedCustomers.forEach((c) => {
      const key = c.place_id != null ? String(c.place_id) : "unassigned";
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: c.place_name || "Unassigned",
          session: c.place_session || "morning",
          items: [],
        });
      }
      map.get(key).items.push(c);
    });

    const ordered = [];
    (sheetData.places || []).forEach((p) => {
      const k = String(p.id);
      if (map.has(k)) {
        ordered.push(map.get(k));
        map.delete(k);
      }
    });
    map.forEach((group) => ordered.push(group));
    return ordered;
  }, [displayedCustomers, sheetData.places]);

  const progressPercent = sheetData.summary.total_customers > 0
    ? Math.round((sheetData.summary.collected_count / sheetData.summary.total_customers) * 100)
    : 0;

  return (
    <div className="max-w-[1160px] mx-auto space-y-5">
      {/* Header & Freshness */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <PageHeader
          eyebrow={t("fieldwork.route_order", "Route order")}
          title={t("daily_collection.title")}
          subtitle={t("daily_collection.subtitle")}
        />

        <div className="flex flex-wrap items-center gap-2.5 self-start md:self-auto mb-1">
          <DataFreshnessBadge
            verifiedAt={verifiedAt}
            refreshing={refreshing}
            onRefresh={() => loadSheet(selectedDate, true)}
          />
          <Link
            to="/collection-sheet"
            className="fw-btn-secondary flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs"
          >
            <FiPrinter size={14} />
            <span>{t("daily_collection.print_sheet_link")}</span>
          </Link>
        </div>
      </div>

      {/* Fieldwork Collection Summary Bar */}
      {(() => {
        const statsUnknown = !hasLoaded && Boolean(loadError);
        return (
          <section className="fw-collectionbar p-4 sm:p-5 grid grid-cols-3 gap-0 text-[#FFF7E9]">
            <div className="pr-3 sm:pr-5 border-r border-white/15 min-w-0">
              <span className="block text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#E6EDEA]">
                {t("fieldwork.received", "Received")}
              </span>
              <strong className="block text-[20px] sm:text-[28px] font-semibold text-[#F4D28C] tracking-tight tabular-nums mt-1 truncate">
                {statsUnknown ? "—" : `₹${(sheetData.summary.total_collected || 0).toLocaleString("en-IN")}`}
              </strong>
              <small className="hidden sm:block text-[11px] text-[#E6EDEA]/80 tabular-nums">
                {t("daily_collection.expected_daily")}: {statsUnknown ? "—" : `₹${(sheetData.summary.total_expected_daily || 0).toLocaleString("en-IN")}`}
              </small>
            </div>

            <div className="px-3 sm:px-5 border-r border-white/15 min-w-0">
              <span className="block text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#E6EDEA]">
                {t("fieldwork.paid", "Paid")}
              </span>
              <strong className="block text-[20px] sm:text-[28px] font-semibold text-[#FFF7E9] tracking-tight tabular-nums mt-1">
                {statsUnknown ? "—" : sheetData.summary.collected_count}
              </strong>
              <small className="hidden sm:block text-[11px] text-[#E6EDEA]/80 tabular-nums">
                {statsUnknown ? "—" : `${progressPercent}% of ${sheetData.summary.total_customers}`}
              </small>
            </div>

            <div className="pl-3 sm:pl-5 min-w-0">
              <span className="block text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#E6EDEA]">
                {t("fieldwork.pending", "Pending")}
              </span>
              <strong className="block text-[20px] sm:text-[28px] font-semibold text-[#FFF7E9] tracking-tight tabular-nums mt-1">
                {statsUnknown ? "—" : pendingCountTotal}
              </strong>
              <small className="hidden sm:block text-[11px] text-[#E6EDEA]/80 tabular-nums">
                {statsUnknown
                  ? "—"
                  : `${activePlaces.filter((p) => placeStats[p.id]?.collected === placeStats[p.id]?.total).length}/${activePlaces.length} routes done`}
              </small>
            </div>

            <div className="col-span-3 h-[6px] bg-white/15 rounded-full mt-3.5 overflow-hidden">
              <div
                className="h-full bg-[#EBC77A] rounded-full transition-all duration-500"
                style={{ width: `${statsUnknown ? 0 : progressPercent}%` }}
              />
            </div>
          </section>
        );
      })()}

      {/* Non-destructive stale warning banner when refresh fails after a valid load */}
      {loadError && hasLoaded && (
        <div
          role="alert"
          className="rounded-xl border border-[#635C40] bg-[#2E281B] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F5C478]"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <FiAlertCircle size={15} className="shrink-0" />
            <span>
              {t(
                "daily_collection.stale_warning",
                "Could not refresh. Showing last verified data; payments are paused until refreshed."
              )}
              {verifiedAt ? ` (${formatVerifiedTimeIst(verifiedAt)})` : ""}
            </span>
          </span>
          <button
            type="button"
            onClick={() => loadSheet(selectedDate, true)}
            className="fw-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer shrink-0"
          >
            {t("daily_collection.retry", "Retry")}
          </button>
        </div>
      )}

      {/* Compact Filter Bar: Search, Date & Yesterday/Today */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="fw-field flex items-center gap-2 px-3 flex-1 min-w-0 min-h-[44px]">
            <FiSearch className="text-[#92A5BD] shrink-0" size={16} />
            <input
              type="text"
              placeholder={t("daily_collection.search_placeholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="bg-transparent border-none outline-none text-[#F5F7FA] placeholder:text-[#92A5BD]/80 text-[13px] w-full py-2 min-w-0"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="text-xs text-[#92A5BD] hover:text-[#F5F7FA] px-1 cursor-pointer"
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="relative flex items-center fw-field px-2.5 min-h-[44px] flex-1 sm:flex-initial">
              <FiCalendar size={14} className="text-[#F0C979] shrink-0 mr-1.5" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="bg-transparent border-none outline-none text-[#F5F7FA] font-semibold text-xs color-scheme-dark cursor-pointer"
                aria-label={t("daily_collection.select_date")}
              />
            </div>

            <button
              type="button"
              onClick={() => setDateOffset(-1)}
              className="min-h-[44px] px-3 rounded-[11px] bg-[#223347] hover:bg-[#2D3A4A] border border-[#40516A] text-[#C1CCDC] text-xs font-semibold transition cursor-pointer whitespace-nowrap"
            >
              {t("daily_collection.yesterday_btn", "Yesterday")}
            </button>
            <button
              type="button"
              onClick={() => setDateOffset(0)}
              className="min-h-[44px] px-3 rounded-[11px] bg-[#2D3A4A] hover:bg-[#31465E] border border-[#635C40] text-[#F0C979] text-xs font-bold transition cursor-pointer whitespace-nowrap"
            >
              {t("daily_collection.today_btn", "Today")}
            </button>
          </div>
        </div>

        {/* Status Segmented Pills (All / Pending / Paid) + Session Chips */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: "all", label: t("common.all", "All"), count: sheetData.summary.total_customers || 0 },
              { id: "pending", label: t("fieldwork.pending", "Pending"), count: pendingCountTotal },
              { id: "paid", label: t("fieldwork.paid", "Paid"), count: sheetData.summary.collected_count || 0 },
            ].map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold transition border cursor-pointer tabular-nums ${
                    active
                      ? "bg-[#2D3A4A] border-[#635C40] text-[#F0C979]"
                      : "bg-transparent border-transparent text-[#C1CCDC] hover:bg-[#182434]"
                  }`}
                >
                  {pill.label} ({pill.count})
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => handleSelectSession("all")}
              className={`px-3 py-1.5 rounded-full text-[11px] font-semibold transition border cursor-pointer tabular-nums ${
                selectedSession === "all"
                  ? "bg-[#2D3A4A] border-[#635C40] text-[#F0C979]"
                  : "bg-[#182434] border-[#2B3D52] text-[#C1CCDC] hover:border-[#40516A]"
              }`}
            >
              {t("daily_collection.all_sessions")} ({sheetData.summary.collected_count}/{sheetData.summary.total_customers})
            </button>
            <button
              type="button"
              onClick={() => handleSelectSession("morning")}
              className={`px-3 py-1.5 rounded-full text-[11px] font-semibold transition border cursor-pointer tabular-nums ${
                selectedSession === "morning"
                  ? "bg-[#2D3A4A] border-[#635C40] text-[#F0C979]"
                  : "bg-[#182434] border-[#2B3D52] text-[#C1CCDC] hover:border-[#40516A]"
              }`}
            >
              🌅 {t("daily_collection.morning")} ({sessionStats.morning.collected}/{sessionStats.morning.total})
            </button>
            <button
              type="button"
              onClick={() => handleSelectSession("evening")}
              className={`px-3 py-1.5 rounded-full text-[11px] font-semibold transition border cursor-pointer tabular-nums ${
                selectedSession === "evening"
                  ? "bg-[#2D3A4A] border-[#635C40] text-[#F0C979]"
                  : "bg-[#182434] border-[#2B3D52] text-[#C1CCDC] hover:border-[#40516A]"
              }`}
            >
              🌇 {t("daily_collection.evening")} ({sessionStats.evening.collected}/{sessionStats.evening.total})
            </button>
          </div>
        </div>

        {/* Place Selection Chips (Horizontal Scroll in Route Order) */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <button
            type="button"
            onClick={() => setSelectedPlaceId("all")}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition border cursor-pointer ${
              selectedPlaceId === "all"
                ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                : "bg-[#182434] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
            }`}
          >
            <span>
              {selectedSession === "morning"
                ? t("daily_collection.morning")
                : selectedSession === "evening"
                ? t("daily_collection.evening")
                : t("daily_collection.all_places")}
            </span>
            <span className="text-[10px] opacity-80 tabular-nums">
              {selectedSession === "morning"
                ? `${sessionStats.morning.collected}/${sessionStats.morning.total}`
                : selectedSession === "evening"
                ? `${sessionStats.evening.collected}/${sessionStats.evening.total}`
                : `${sheetData.summary.collected_count}/${sheetData.summary.total_customers}`}
            </span>
          </button>

          {activePlaces.map((place) => {
            const stats = placeStats[place.id] || { total: 0, collected: 0 };
            const isDone = stats.total > 0 && stats.collected === stats.total;
            const isSelected = selectedPlaceId === String(place.id);

            return (
              <button
                key={place.id}
                type="button"
                onClick={() => setSelectedPlaceId(String(place.id))}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition border cursor-pointer ${
                  isSelected
                    ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                    : isDone
                    ? "bg-[#182434] text-[#92DDBA] border-[#40516A]"
                    : "bg-[#182434] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
                }`}
              >
                <span>{place.name}</span>
                <span className="text-[10px] opacity-85 tabular-nums">
                  {isDone ? `✓ ${stats.total}` : `${stats.collected}/${stats.total}`}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Place Stepper (Single place selected) */}
      {selectedPlaceId !== "all" && (
        <div className="flex items-center justify-between bg-[#182434] border border-[#2B3D52] rounded-xl px-4 py-2.5 text-xs">
          {prevPlace ? (
            <button
              type="button"
              onClick={() => setSelectedPlaceId(String(prevPlace.id))}
              className="flex items-center gap-1.5 text-[#C1CCDC] hover:text-[#F5F7FA] transition font-medium cursor-pointer"
            >
              <FiArrowLeft size={14} />
              <span>{prevPlace.name}</span>
            </button>
          ) : (
            <div />
          )}

          <span className="font-semibold text-[#F0C979] text-sm">
            {activePlaces.find((p) => p.id === Number(selectedPlaceId))?.name}
          </span>

          {nextPlace ? (
            <button
              type="button"
              onClick={() => setSelectedPlaceId(String(nextPlace.id))}
              className="flex items-center gap-1.5 text-[#F0C979] hover:text-[#F5F7FA] transition font-semibold cursor-pointer"
            >
              <span>{nextPlace.name}</span>
              <FiArrowRight size={14} />
            </button>
          ) : (
            <div />
          )}
        </div>
      )}

      {/* Historical view notice (separates as-of balance from current payable) */}
      {sheetData.is_historical_view && hasLoaded && !loadError && (
        <div className="rounded-xl border border-[#40516A] bg-[#142439] px-4 py-2.5 text-xs text-[#C1CCDC]">
          {t(
            "daily_collection.historical_view_note",
            "Historical view: balance as of the selected date and current payable balance are shown separately."
          )}
        </div>
      )}

      {/* Customer List (Grouped in Route Order) */}
      {loading ? (
        <div className="py-20 text-center text-[#C1CCDC]">
          <div className="animate-spin w-8 h-8 border-2 border-[#F0C979] border-t-transparent rounded-full mx-auto mb-3" />
          <p className="text-sm font-medium">{t("common.loading")}</p>
        </div>
      ) : loadError && !hasLoaded ? (
        <div className="py-16 px-5 text-center fw-card space-y-3" role="alert">
          <FiAlertCircle size={32} className="mx-auto text-[#F09B95]" />
          <p className="text-[#F09B95] text-sm font-medium">
            {t(
              "daily_collection.load_failed",
              "Failed to load daily collection sheet. Please check your connection and retry."
            )}
          </p>
          <button
            type="button"
            onClick={() => loadSheet(selectedDate, true)}
            className="fw-btn-secondary px-4 py-2 rounded-xl text-sm cursor-pointer"
          >
            {t("daily_collection.retry", "Retry")}
          </button>
        </div>
      ) : displayedCustomers.length === 0 ? (
        <div className="py-16 text-center fw-card">
          <FiUser size={34} className="mx-auto text-[#92A5BD] mb-3 opacity-60" />
          <p className="text-[#C1CCDC] text-sm font-medium">
            {search
              ? t("customers.no_customers")
              : statusFilter === "paid"
              ? t("daily_collection.empty_paid", "No payments collected for this filter yet.")
              : statusFilter === "pending"
              ? t("daily_collection.empty_pending", "No pending customers for this filter.")
              : t("daily_collection.empty_place")}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {routeGroups.map((group) => {
            const grpPaid = group.items.filter((i) => (i.today_paid || 0) > 0).length;
            return (
              <div key={group.key} className="rounded-t-[8px] rounded-b-[10px] overflow-hidden border border-[#2B3D52]">
                {/* Fieldwork Route Header */}
                <div className="px-3.5 py-2.5 flex items-center justify-between bg-[#223347] text-[11px] font-bold uppercase tracking-[0.12em] text-[#F5F7FA]">
                  <span className="truncate">
                    {group.name}
                    {group.session === "evening" && (
                      <span className="ml-2 text-[10px] text-[#F5C478] normal-case tracking-normal font-medium">
                        🌇 {t("daily_collection.evening")}
                      </span>
                    )}
                  </span>
                  <small className="text-[11px] text-[#C1CCDC] font-semibold normal-case tracking-normal tabular-nums shrink-0">
                    {grpPaid}/{group.items.length}
                  </small>
                </div>

                {/* Customer Rows */}
                <div className="divide-y divide-[#2B3D52] border-t border-[#2B3D52]">
                  {group.items.map((c) => {
                    const isPaid = (c.today_paid || 0) > 0;
                    const currentPayable =
                      c.current_balance !== undefined ? Number(c.current_balance) : Number(c.balance || 0);
                    const isAlreadySettled = currentPayable <= 0;
                    const suggestedAmt = c.type === "DL" ? (c.suggested_amount ?? "") : "";
                    const currentInputAmt = inputAmounts[c.customer_id] ?? suggestedAmt;
                    const isSubmitting = submittingCid === c.customer_id;

                    return (
                      <div
                        key={c.customer_id}
                        className={`py-3.5 px-3.5 transition-colors ${
                          isPaid ? "bg-[#142439]" : "bg-[#182434] hover:bg-[#1C2B3F]"
                        }`}
                      >
                        <div className="grid grid-cols-[1fr_auto] md:grid-cols-[minmax(0,1.2fr)_minmax(110px,0.65fr)_auto] items-center gap-x-3 gap-y-2.5">
                          {/* Person */}
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={`w-9 h-9 rounded-full shrink-0 grid place-items-center text-[11px] font-bold tabular-nums border ${
                                isPaid
                                  ? "bg-[#2D3A4A] text-[#92DDBA] border-[#40516A]"
                                  : "bg-[#31465E] text-[#F2C981] border-[#40516A]/60"
                              }`}
                            >
                              {c.customer_id}
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => openCustomer(c.customer_id)}
                                  className="text-[14px] font-semibold text-[#F5F7FA] hover:text-[#F0C979] transition text-left truncate cursor-pointer"
                                  title={t("daily_collection.view_profile")}
                                >
                                  {c.name}
                                </button>
                                {c.type === "Furniture" && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#352B1E] text-[#F5C478] font-semibold border border-[#635C40]/40">
                                    {t("daily_collection.furniture_badge", "Furniture")}
                                  </span>
                                )}
                                {c.is_closed && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#3B2329] text-[#F09B95] font-semibold border border-[#F09B95]/30">
                                    {c.historical_closed_flag
                                      ? t("daily_collection.historical_closed_flag", "Closed later")
                                      : t("customers.closed")}
                                  </span>
                                )}
                                {c.pre_loan_payment_flag && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#352B1E] text-[#F5C478] font-semibold border border-[#635C40]/50">
                                    {t("daily_collection.pre_loan_badge", "Pre-loan")}
                                  </span>
                                )}
                              </div>

                              <div className="text-[11px] text-[#92A5BD] mt-0.5 flex flex-wrap items-center gap-x-2">
                                {c.daily_installment > 0 && (
                                  <span className="tabular-nums">
                                    {t("daily_collection.daily_due_short", "Due")} ₹{c.daily_installment}
                                  </span>
                                )}
                                {c.yesterday_paid > 0 ? (
                                  <span className="text-[#92DDBA] tabular-nums">
                                    {t("daily_collection.yesterday_paid", "Yesterday")} ₹{c.yesterday_paid}
                                  </span>
                                ) : c.last_payment_date ? (
                                  <span className="tabular-nums">
                                    {t("daily_collection.last_paid", "Last Payment")}: {c.last_payment_date} (₹{c.last_payment_amount})
                                  </span>
                                ) : (
                                  <span className="text-[#F5C478]">
                                    {t("daily_collection.yesterday_not_paid")}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Remaining Balance */}
                          <div className="text-right md:text-left shrink-0">
                            <b className="block text-[14px] font-semibold text-[#F5F7FA] tabular-nums">
                              ₹{(c.balance || 0).toLocaleString("en-IN")}
                            </b>
                            <small className="block text-[10px] text-[#92A5BD]">
                              {sheetData.is_historical_view
                                ? t("daily_collection.as_of_balance", "Balance as of date")
                                : t("fieldwork.remaining", "Remaining")}
                            </small>
                            {sheetData.is_historical_view && (
                              <small className="block text-[10px] text-[#F0C979] tabular-nums mt-0.5">
                                {t("daily_collection.current_payable", "Current payable")}: ₹{currentPayable.toLocaleString("en-IN")}
                              </small>
                            )}
                          </div>

                          {/* Record / Paid Action Area */}
                          <div className="col-span-2 md:col-span-1 flex flex-col gap-1.5 md:items-end">
                            {isPaid ? (
                              <div className="flex items-center justify-between md:justify-end gap-2.5 bg-[#2D3A4A] border border-[#40516A] rounded-xl px-3 py-2 min-h-[44px]">
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#92DDBA] tabular-nums">
                                  <FiCheckCircle size={15} className="shrink-0" />
                                  ₹{c.today_paid} {t("daily_collection.paid_badge")}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUndo(c)}
                                  disabled={isSubmitting || actionsDisabled}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#172536] hover:bg-[#3B2329] border border-[#40516A] hover:border-[#F09B95]/50 text-[#C1CCDC] hover:text-[#F09B95] text-[11px] font-semibold transition cursor-pointer touch-manipulation disabled:opacity-50 disabled:cursor-not-allowed"
                                  title={t("daily_collection.undo")}
                                >
                                  <FiRotateCcw size={13} />
                                  <span>{t("daily_collection.undo")}</span>
                                </button>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-center gap-1.5 w-full md:w-auto">
                                  <div className="relative w-[96px] sm:w-[88px] shrink-0">
                                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-[#92A5BD] font-semibold">
                                      ₹
                                    </span>
                                    <input
                                      ref={(el) => (inputRefs.current[c.customer_id] = el)}
                                      type="number"
                                      inputMode="numeric"
                                      onWheel={(e) => e.target.blur()}
                                      value={currentInputAmt}
                                      onChange={(e) =>
                                        setInputAmounts((prev) => ({
                                          ...prev,
                                          [c.customer_id]: e.target.value,
                                        }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          handleCollect(c);
                                        }
                                      }}
                                      placeholder="0"
                                      className="w-full min-h-[44px] md:min-h-[38px] bg-[#203247] border border-[#40516A] rounded-[9px] pl-6 pr-2 text-center text-[#F5F7FA] font-bold text-[14px] tabular-nums focus:outline-none focus:border-[#F0C979]"
                                    />
                                  </div>

                                  <button
                                    type="button"
                                    disabled={isSubmitting || actionsDisabled || isAlreadySettled}
                                    onClick={() => handleCollect(c)}
                                    title={isAlreadySettled ? t("daily_collection.already_settled", "Already settled") : undefined}
                                    className="fw-btn-gold flex-1 md:flex-initial min-h-[44px] md:min-h-[38px] px-3.5 rounded-[10px] text-[12px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                  >
                                    <FiCheck size={14} />
                                    <span>
                                      {isAlreadySettled
                                        ? t("daily_collection.already_settled", "Already settled")
                                        : t("daily_collection.collect_btn")}
                                    </span>
                                  </button>
                                </div>

                                {/* Quick Amount Presets */}
                                <div className="grid grid-cols-5 md:flex md:justify-end gap-1">
                                  {[50, 100, 150, 200].map((preset) => (
                                    <button
                                      key={preset}
                                      type="button"
                                      onClick={() =>
                                        setInputAmounts((prev) => ({
                                          ...prev,
                                          [c.customer_id]: String(preset),
                                        }))
                                      }
                                      className="min-h-[34px] md:min-h-[26px] md:px-2 rounded-[7px] bg-[#223347] hover:bg-[#2D3A4A] border border-[#2B3D52] hover:border-[#635C40] text-[#C1CCDC] text-[10px] font-semibold tabular-nums transition cursor-pointer"
                                    >
                                      {preset}
                                    </button>
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const newAmt = (Number(currentInputAmt) || 0) + 100;
                                      setInputAmounts((prev) => ({
                                        ...prev,
                                        [c.customer_id]: String(newAmt),
                                      }));
                                    }}
                                    className="min-h-[34px] md:min-h-[26px] md:px-2 rounded-[7px] bg-[#223347] hover:bg-[#2D3A4A] border border-[#40516A] text-[#F0C979] text-[10px] font-bold tabular-nums transition cursor-pointer"
                                    title="+ ₹100"
                                  >
                                    +100
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Exact Undo Receipt Picker Modal (when multiple receipts exist on selectedDate) */}
      {undoPickerCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setUndoPickerCustomer(null)}
          />
          <div className="relative z-10 w-full max-w-md bg-[#101A2A] border border-[#40516A] rounded-[18px] p-5 shadow-2xl space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[#F5F7FA]">
                {t("daily_collection.choose_receipt_title", "Select receipt to undo")}
              </h3>
              <p className="text-xs text-[#92A5BD] mt-1">
                #{undoPickerCustomer.customer_id} · {undoPickerCustomer.name} · {selectedDate}
              </p>
            </div>
            <div className="divide-y divide-[#2B3D52] border-y border-[#2B3D52]">
              {(undoPickerCustomer.today_receipts || []).map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <b className="text-[#F5F7FA] tabular-nums block">
                      {t("daily_collection.receipt_label", "Receipt")} #{r.id} · ₹{Number(r.amount_paid || 0).toLocaleString("en-IN")}
                    </b>
                    <small className="text-[11px] text-[#92A5BD] tabular-nums">
                      {r.payment_date || selectedDate}
                      {r.created_at
                        ? ` · ${new Date(r.created_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`
                        : ""}
                    </small>
                  </div>
                  <button
                    type="button"
                    disabled={submittingCid === undoPickerCustomer.customer_id || actionsDisabled}
                    onClick={() => executeUndoReceipt(undoPickerCustomer, r, undoPickerCustomer.lookupDate || selectedDate)}
                    className="px-3 py-1.5 rounded-lg bg-[#3B2329] hover:bg-[#8F3A38] border border-[#F09B95]/40 text-[#F5C2BE] text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {t("daily_collection.undo")}
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setUndoPickerCustomer(null)}
              className="fw-btn-secondary w-full py-2.5 rounded-xl text-sm cursor-pointer"
            >
              {t("customers.cancel", "Cancel")}
            </button>
          </div>
        </div>
      )}

      {/* Customer Profile Drawer */}
      <CustomerProfileDrawer
        open={selectedCustomer !== null}
        onClose={() => {
          setSelectedCustomer(null);
          setCustomerDetails(null);
        }}
        customer={customerDetails}
        refreshCustomer={openCustomer}
        refreshCustomers={() => loadSheet(selectedDate)}
      />
    </div>
  );
}
