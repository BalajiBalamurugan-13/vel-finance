import { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { createPortal } from "react-dom";
import { getCustomers } from "../services/customerService";
import { getPlaces } from "../services/placeService";
import PageHeader from "../components/PageHeader";
import { FiPrinter, FiRefreshCw, FiCalendar, FiUsers, FiMapPin, FiCheckSquare } from "react-icons/fi";
import { useLanguage } from "../context/LanguageContext";
import logoWatermark from "../assets/Vel finance logo white.png";
import { calculateDLDailyInstallment } from "../utils/loanCalculations";
import { getIstTodayStr } from "../utils/dateUtils";

// ─── Date Utilities ────────────────────────────────────────────────────────

function toDisplayDate(isoStr) {
  if (!isoStr) return "";
  const [y, m, d] = isoStr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

// ─── DL Daily Collection Amount ─────────────────────────────────────────────
// Source of truth: utils/loanCalculations.js (calculateDLDailyInstallment)
//   <= 5000: 50, <= 10000: 100, > 10000: round(amount / 100)
// Furniture customers: blank cell — collector writes manually.

function getDailyAmount(customer) {
  if (customer.type !== "DL") return "";
  const installment = calculateDLDailyInstallment(customer.loan_amount);
  return installment > 0 ? String(installment) : "";
}

// ─── A4 Landscape Layout Constants ──────────────────────────────────────────
//
// Physical paper:  297 mm wide × 210 mm tall  (A4 landscape)
// @page margin:    7 mm top/bottom, 10 mm left/right
//   Printable width:  297 - 20 = 277 mm
//   Printable height: 210 - 14 = 196 mm
//
// Vertical budget (196 mm):
//   Header block (single line: title + date + page #) =   6.80 mm
//   Table thead row + outer border                   =   5.00 mm
//   29 data rows (worst case, all customer rows)      = 181.54 mm
//   Safety buffer remaining                           =   2.66 mm
//   (Note: Each place-header row is 4.5mm vs 6.0mm customer row, so place headers
//    further increase the safety buffer by 1.5mm per header while taking 1 row slot)
//   Available for data rows                           = 182.0 mm
//
// Row height: 6.0 mm + 0.26 mm border = 6.26 mm pitch
// Rows per half = floor(182.0 / 6.26) = 29
// Items per page = 29 × 2 = 58

const AVAIL_ROW_MM   = 182.0;
const ROW_PITCH_MM   = 6.26;
const ROWS_PER_HALF  = Math.floor(AVAIL_ROW_MM / ROW_PITCH_MM); // 29
const ITEMS_PER_PAGE = ROWS_PER_HALF * 2;                       // 58

// ─── Row-stream builder ──────────────────────────────────────────────────────
//
// Produces a flat array of "row items" that the pagination engine splits into
// left and right half-tables. Each item is one of:
//
//   { type: "place-header", label: "TARKAS — 42 CUSTOMERS" }
//   { type: "customer", customer: { ... } }
//
// This lets place headers flow naturally with customers without wasting paper.

function buildRowStream(places, activeCustomers) {
  // Group customers by place_id
  const byPlace = {};
  activeCustomers.forEach((c) => {
    const key = c.place_id != null ? c.place_id : "__unassigned__";
    if (!byPlace[key]) byPlace[key] = [];
    byPlace[key].push(c);
  });

  const stream = [];

  // 1. Assigned places in priority order
  places.forEach((place) => {
    const customers = byPlace[place.id] || [];
    if (customers.length === 0) return; // skip empty places on the sheet
    // Sort customers within place by customer_id ASC
    const sorted = [...customers].sort((a, b) => a.customer_id - b.customer_id);
    stream.push({
      type: "place-header",
      label: `${place.name.toUpperCase()} — ${sorted.length} CUSTOMER${sorted.length !== 1 ? "S" : ""}`,
    });
    sorted.forEach((c) => stream.push({ type: "customer", customer: c }));
  });

  // 2. Unassigned customers last
  const unassigned = (byPlace["__unassigned__"] || []).sort(
    (a, b) => a.customer_id - b.customer_id
  );
  if (unassigned.length > 0) {
    stream.push({
      type: "place-header",
      label: `UNASSIGNED — ${unassigned.length} CUSTOMER${unassigned.length !== 1 ? "S" : ""}`,
    });
    unassigned.forEach((c) => stream.push({ type: "customer", customer: c }));
  }

  return stream;
}

// ─── Pagination engine ───────────────────────────────────────────────────────
//
// Splits the row stream into A4 pages, each with a left and right half-table.
// Each half holds up to ROWS_PER_HALF row items (place-headers and customer rows).
// Proven chunk-and-slice pattern matching the working pre-regression implementation.

function paginateStream(stream) {
  const pages = [];
  for (let i = 0; i < stream.length; i += ITEMS_PER_PAGE) {
    const chunk = stream.slice(i, i + ITEMS_PER_PAGE);
    const mid   = Math.min(chunk.length, ROWS_PER_HALF);
    pages.push({
      left:  chunk.slice(0, mid),
      right: chunk.slice(mid),
    });
  }
  return pages;
}

// ─── Render a single half-table row ─────────────────────────────────────────

function formatBalance(val) {
  if (val == null) return "";
  const num = Number(val);
  if (isNaN(num)) return "";
  return num.toLocaleString("en-IN");
}

function PrintRow({ item }) {
  if (item.type === "place-header") {
    return (
      <tr className="print-place-header-row">
        <td colSpan={5} className="print-place-header-cell">
          {item.label}
        </td>
      </tr>
    );
  }
  const c = item.customer;
  return (
    <tr className="print-row">
      <td className="col-id">{c.customer_id}</td>
      <td className="col-name">{c.name}</td>
      <td className="col-amount">{getDailyAmount(c)}</td>
      <td className="col-extra"></td>
      <td className="col-balance">{formatBalance(c.balance)}</td>
    </tr>
  );
}

// ─── CollectionSheet component ───────────────────────────────────────────────

function CollectionSheet() {
  const { t } = useLanguage();
  const today = getIstTodayStr();
  const [selectedDate, setSelectedDate] = useState(today);
  const [selectedSession, setSelectedSession] = useState("all"); // "all" | "morning" | "evening"
  const [rawCustomers, setRawCustomers] = useState([]);
  const [places, setPlaces]             = useState([]);
  const [loading, setLoading]           = useState(true);
  const [error, setError]               = useState(null);

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const [allCustomers, allPlaces] = await Promise.all([
        getCustomers(),
        getPlaces(),
      ]);

      setRawCustomers(allCustomers);
      setPlaces(allPlaces);
    } catch (err) {
      console.error("[CollectionSheet] Error:", err);
      setError("Unable to load collection sheet data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadData(); }, []);

  // Place session lookup map
  const placeSessionMap = useMemo(() => {
    const map = {};
    places.forEach((p) => {
      map[p.id] = p.session || "morning";
    });
    return map;
  }, [places]);

  // Filter active customers for selected collection date:
  // 1. loan_given === true
  // 2. balance > 0
  // 3. not closed
  // 4. D+1 eligibility: loan_date must be strictly before selectedDate (matches Daily Collection)
  const customers = useMemo(() => {
    return rawCustomers.filter((c) => {
      if (!c.loan_given || c.is_closed || Number(c.balance) <= 0) return false;
      if (c.loan_date && c.loan_date.slice(0, 10) >= selectedDate) return false;
      return true;
    });
  }, [rawCustomers, selectedDate]);

  // Session-filtered places & customers
  const filteredPlaces = useMemo(() => {
    if (selectedSession === "all") return places;
    return places.filter((p) => (p.session || "morning") === selectedSession);
  }, [places, selectedSession]);

  const filteredCustomers = useMemo(() => {
    if (selectedSession === "all") return customers;
    return customers.filter((c) => {
      const sess = placeSessionMap[c.place_id] || "morning";
      return sess === selectedSession;
    });
  }, [customers, selectedSession, placeSessionMap]);

  // Build the row stream and paginate based on active session
  const rowStream = buildRowStream(filteredPlaces, filteredCustomers);
  const pages     = paginateStream(rowStream);

  const displayDate = toDisplayDate(selectedDate);

  function handlePrint() {
    const originalTitle = document.title;
    const dateFormatted = toDisplayDate(selectedDate);
    const sessionTag = selectedSession === "morning" ? " - Morning" : selectedSession === "evening" ? " - Evening" : "";
    document.title = dateFormatted
      ? `VEL Finance - Daily Collection${sessionTag} - ${dateFormatted}`
      : `VEL Finance - Daily Collection${sessionTag}`;

    const restoreTitle = () => {
      document.title = originalTitle;
      window.removeEventListener("afterprint", restoreTitle);
    };

    window.addEventListener("afterprint", restoreTitle);
    try {
      window.print();
    } finally {
      setTimeout(restoreTitle, 500);
    }
  }

  // Screen-side summary
  const assignedCount   = filteredCustomers.filter((c) => c.place_id != null).length;
  const unassignedCount = filteredCustomers.length - assignedCount;

  return (
    <>
      {/* SCREEN UI */}
      <div className="no-print max-w-xl mx-auto pb-10">
        <PageHeader
          eyebrow={t("fieldwork.operations", "Operations")}
          title={t("collection_sheet.title")}
          subtitle={t("collection_sheet.subtitle")}
        />

        <div className="fw-card p-5 sm:p-6 space-y-5">
          {/* Quick Entry Link */}
          <Link
            to="/daily-collection"
            className="fw-btn-secondary w-full flex items-center justify-center gap-2 rounded-xl py-3 px-4 text-sm text-[#F0C979]"
          >
            <FiCheckSquare size={17} />
            <span>{t("collection_sheet.quick_entry_mode")}</span>
          </Link>

          <div>
            <label className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5">
              <FiCalendar size={14} className="text-[#F0C979]" />
              {t("collection_sheet.date")}
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="fw-field w-full px-4 py-3 text-sm color-scheme-dark min-h-[44px]"
            />
          </div>

          {/* Session Selector Pills */}
          <div>
            <label className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5">
              {t("collection_sheet.session") || "Session"}
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setSelectedSession("all")}
                className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition text-center cursor-pointer ${
                  selectedSession === "all"
                    ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                    : "bg-[#172536] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
                }`}
              >
                {t("collection_sheet.all_sessions")}
              </button>
              <button
                type="button"
                onClick={() => setSelectedSession("morning")}
                className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition text-center cursor-pointer ${
                  selectedSession === "morning"
                    ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                    : "bg-[#172536] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
                }`}
              >
                {t("collection_sheet.morning")}
              </button>
              <button
                type="button"
                onClick={() => setSelectedSession("evening")}
                className={`py-2.5 px-3 rounded-xl text-xs font-semibold border transition text-center cursor-pointer ${
                  selectedSession === "evening"
                    ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                    : "bg-[#172536] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
                }`}
              >
                {t("collection_sheet.evening")}
              </button>
            </div>
          </div>

          {!loading && !error && (
            <div className="space-y-2 border-t border-[#2B3D52] pt-4">
              <div className="flex items-center gap-2 text-sm text-[#C1CCDC]">
                <FiUsers size={15} className="text-[#F0C979]" />
                <span className="tabular-nums">
                  <span className="text-[#F5F7FA] font-semibold">{filteredCustomers.length}</span>{" "}
                  {t("collection_sheet.total_active")} &middot;{" "}
                  <span className="text-[#F0C979] font-semibold">{pages.length}</span>{" "}
                  {t("collection_sheet.page")}
                </span>
              </div>
              {filteredPlaces.length > 0 && (
                <div className="flex items-center gap-2 text-sm text-[#C1CCDC]">
                  <FiMapPin size={15} className="text-[#92DDBA]" />
                  <span className="tabular-nums">
                    <span className="text-[#92DDBA] font-semibold">{filteredPlaces.length}</span> {t("collection_sheet.places_count")}
                    {unassignedCount > 0 && (
                      <span className="text-[#F5C478]"> &middot; {unassignedCount} unassigned</span>
                    )}
                  </span>
                </div>
              )}
            </div>
          )}

          {loading && (
            <div className="flex items-center gap-3 text-[#C1CCDC] text-sm py-2">
              <div className="w-5 h-5 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin" />
              {t("collection_sheet.loading")}
            </div>
          )}

          {error && (
            <div className="bg-[#3B2329] border border-[#F09B95]/50 rounded-xl p-4 flex items-start justify-between gap-4">
              <p className="text-[#F5C2BE] text-sm">{error}</p>
              <button type="button" onClick={loadData} className="flex items-center gap-1.5 text-xs text-[#F5C2BE] hover:text-[#F5F7FA] font-semibold shrink-0 transition cursor-pointer">
                <FiRefreshCw size={13} /> Retry
              </button>
            </div>
          )}

          {!loading && !error && customers.length === 0 && (
            <div className="bg-[#2E281B] border border-[#635C40]/60 rounded-xl p-4">
              <p className="text-[#F5C478] text-sm">No active customers available for this collection sheet.</p>
            </div>
          )}

          <button
            type="button"
            onClick={handlePrint}
            disabled={loading || !!error || customers.length === 0}
            className="fw-btn-gold w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl py-3.5 text-sm cursor-pointer"
          >
            <FiPrinter size={18} />
            {t("collection_sheet.print")}
          </button>
        </div>
      </div>

      {/* PRINT DOCUMENT — React Portal renders directly on <body>, outside #root */}
      {createPortal(
        <div className="print-document">
          {pages.map((page, pageIdx) => (
            <div key={pageIdx} className="print-page">

              {/* Centered background watermark */}
              <div className="print-watermark" aria-hidden="true">
                <img src={logoWatermark} alt="" className="print-watermark-img" />
              </div>

              <div className="print-header">
                <div className="print-title">
                  VEL FINANCE{selectedSession === "morning" ? " (MORNING / காலை)" : selectedSession === "evening" ? " (EVENING / மாலை)" : ""}
                </div>
                <div className="print-date">DATE: {displayDate.toUpperCase()}</div>
                <div className="print-page-num">{pageIdx + 1}</div>
              </div>

              <div className="print-tables-row">
                {/* LEFT TABLE */}
                <div className="print-table-wrap">
                  <table className="print-table">
                    <thead>
                      <tr>
                        <th className="col-id">ID</th>
                        <th className="col-name">Name</th>
                        <th className="col-amount">Amount</th>
                        <th className="col-extra">Extra</th>
                        <th className="col-balance">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.left.map((item, i) => (
                        <PrintRow key={i} item={item} />
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="print-center-gap" aria-hidden="true" />

                {/* RIGHT TABLE */}
                <div className="print-table-wrap">
                  {page.right.length > 0 && (
                    <table className="print-table">
                      <thead>
                        <tr>
                          <th className="col-id">ID</th>
                          <th className="col-name">Name</th>
                          <th className="col-amount">Amount</th>
                          <th className="col-extra">Extra</th>
                          <th className="col-balance">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {page.right.map((item, i) => (
                          <PrintRow key={i} item={item} />
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}

export default CollectionSheet;
