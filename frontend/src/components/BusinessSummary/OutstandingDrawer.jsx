import { useEffect, useState, useMemo } from "react";
import { getOutstandingDetails } from "../../services/transactionService";

function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN").format(value || 0);
}

function OutstandingDrawer({ open, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("outstanding"); // "outstanding" | "count" | "name"

  useEffect(() => {
    if (!open) return;

    let isMounted = true;
    async function fetchDetails() {
      setLoading(true);
      setError(null);
      try {
        const res = await getOutstandingDetails();
        if (isMounted) {
          setData(res);
        }
      } catch (err) {
        console.error("Failed to load outstanding details:", err);
        if (isMounted) {
          setError("Failed to load breakdown details. Please try again.");
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    fetchDetails();

    return () => {
      isMounted = false;
    };
  }, [open]);

  // Handle ESC key to close
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === "Escape" && open) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  // Filter and sort place data
  const filteredPlaces = useMemo(() => {
    if (!data?.by_place) return [];

    let list = data.by_place.filter((p) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        p.place_name.toLowerCase().includes(q) ||
        (p.place_id && p.place_id.toString().includes(q))
      );
    });

    list.sort((a, b) => {
      if (sortBy === "count") return b.count - a.count;
      if (sortBy === "name") return a.place_name.localeCompare(b.place_name);
      if (sortBy === "route") return (a.priority ?? 999) - (b.priority ?? 999);
      return b.outstanding - a.outstanding;
    });

    return list;
  }, [data, search, sortBy]);

  if (!open) return null;

  const total = data?.total || {};
  const byType = data?.by_type || [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Panel */}
      <div className="relative w-full sm:max-w-xl md:max-w-2xl bg-[#101A2A] h-full shadow-2xl flex flex-col border-l border-[#40516A] z-10 overflow-hidden text-[#F5F7FA]">
        {/* Header */}
        <div className="px-5 py-4 sm:px-6 border-b border-[#2B3D52] bg-[#0B111D] flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-xl font-semibold text-[#F5F7FA] tracking-tight">
              Outstanding Breakdown
            </h2>
            <p className="text-xs text-[#92A5BD] mt-0.5">
              Live breakdown by Loan Type &amp; Place
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 flex items-center justify-center rounded-full bg-[#182434] hover:bg-[#2D3A4A] text-[#C1CCDC] hover:text-[#F5F7FA] transition border border-[#40516A] cursor-pointer"
            aria-label="Close drawer"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          {loading && (
            <div className="flex flex-col items-center justify-center py-24 space-y-3">
              <div className="w-9 h-9 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin" />
              <p className="text-[#C1CCDC] text-sm">Calculating customer balances...</p>
            </div>
          )}

          {error && (
            <div className="p-4 rounded-xl bg-[#3B2329] border border-[#F09B95]/50 text-[#F5C2BE] text-sm">
              <p className="font-semibold">{error}</p>
              <button
                type="button"
                onClick={() => {
                  setData(null);
                  setLoading(true);
                }}
                className="mt-2 text-xs fw-btn-secondary px-3 py-1.5 rounded-lg cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {!loading && !error && data && (
            <>
              {/* Hero Total Outstanding */}
              <div className="fw-hero p-5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#F0C979]">
                    Total Active Outstanding
                  </span>
                  <span className="text-xs text-[#C1CCDC] tabular-nums">
                    {total.places_count} Places
                  </span>
                </div>

                <h1 className="text-3xl sm:text-4xl font-semibold text-[#F5F7FA] tracking-tight tabular-nums mt-2">
                  ₹{formatCurrency(total.outstanding)}
                </h1>

                <div className="grid grid-cols-2 gap-3 mt-4 pt-3.5 border-t border-[#40516A]/60 text-xs">
                  <div>
                    <span className="text-[#C1CCDC] block text-[11px]">Total Disbursed</span>
                    <span className="font-semibold text-[#F5F7FA] text-sm tabular-nums">
                      ₹{formatCurrency(total.loan_amount)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#C1CCDC] block text-[11px]">Total Collected</span>
                    <span className="font-semibold text-[#92DDBA] text-sm tabular-nums">
                      ₹{formatCurrency(total.paid_amount)}
                    </span>
                  </div>
                </div>

                <div className="mt-3">
                  <div className="flex justify-between text-[11px] text-[#C1CCDC] mb-1">
                    <span>Repaid Progress</span>
                    <span className="text-[#F0C979] font-semibold tabular-nums">
                      {total.loan_amount > 0
                        ? Math.round((total.paid_amount / total.loan_amount) * 100)
                        : 0}%
                    </span>
                  </div>
                  <div className="w-full bg-[#40516A] rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-[#F0C979] h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${
                          total.loan_amount > 0
                            ? Math.min((total.paid_amount / total.loan_amount) * 100, 100)
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Loan Type Summary */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-[#F5F7FA]">
                    Loan Type Summary
                  </h3>
                  <span className="text-xs text-[#92A5BD]">{byType.length} Types</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {byType.map((t) => (
                    <div
                      key={t.type}
                      className="fw-card p-4 flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="font-semibold text-[#F5F7FA] text-sm">
                            {t.icon} {t.name}
                          </span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/50 tabular-nums">
                            {t.count} {t.count === 1 ? "loan" : "loans"}
                          </span>
                        </div>

                        <div className="mt-2">
                          <span className="text-[10px] text-[#92A5BD] uppercase tracking-wider block">
                            Outstanding Balance
                          </span>
                          <div className="flex items-baseline gap-2">
                            <span className="text-xl font-semibold text-[#F0C979] tabular-nums">
                              ₹{formatCurrency(t.outstanding)}
                            </span>
                            <span className="text-xs text-[#92A5BD] tabular-nums">
                              ({t.percentage}%)
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 pt-3 border-t border-[#2B3D52] space-y-2">
                        <div className="w-full bg-[#40516A] rounded-full h-1.5 overflow-hidden">
                          <div
                            className="bg-[#92DDBA] h-full rounded-full"
                            style={{ width: `${Math.min(t.repaid_percentage || 0, 100)}%` }}
                          />
                        </div>

                        <div className="flex justify-between text-[11px] text-[#92A5BD] tabular-nums">
                          <span>Given: <strong className="text-[#F5F7FA]">₹{formatCurrency(t.loan_amount)}</strong></span>
                          <span>Paid: <strong className="text-[#92DDBA]">₹{formatCurrency(t.paid_amount)}</strong></span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Place-wise Breakdown */}
              <div className="space-y-3 pt-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[#F5F7FA]">
                    Place-wise Outstanding{" "}
                    <span className="text-xs font-normal text-[#92A5BD]">
                      ({filteredPlaces.length} of {data.by_place?.length})
                    </span>
                  </h3>

                  <div className="flex items-center gap-1 bg-[#182434] border border-[#2B3D52] rounded-full p-0.5 self-start sm:self-auto text-[11px] overflow-x-auto max-w-full">
                    {[
                      { id: "outstanding", label: "Highest ₹" },
                      { id: "route", label: "Route" },
                      { id: "count", label: "Count" },
                      { id: "name", label: "Name" },
                    ].map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSortBy(s.id)}
                        className={`px-2.5 py-1 rounded-full transition whitespace-nowrap cursor-pointer font-semibold ${
                          sortBy === s.id
                            ? "bg-[#2D3A4A] text-[#F0C979]"
                            : "text-[#C1CCDC] hover:text-[#F5F7FA]"
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search place name..."
                  className="fw-field w-full px-4 py-2.5 text-sm"
                />

                <div className="space-y-2 mt-2">
                  {filteredPlaces.length === 0 ? (
                    <div className="text-center py-10 fw-card">
                      <p className="text-[#92A5BD] text-sm">No places match "{search}"</p>
                    </div>
                  ) : (
                    filteredPlaces.map((p, idx) => (
                      <div
                        key={p.place_name || idx}
                        className={`fw-card p-3.5 flex flex-col gap-2 ${
                          p.count === 0 ? "opacity-65" : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="w-5 h-5 flex-shrink-0 flex items-center justify-center rounded-full bg-[#31465E] text-[10px] font-bold text-[#F2C981] tabular-nums">
                              {idx + 1}
                            </span>
                            <span className="font-semibold text-[#F5F7FA] text-sm truncate">
                              {p.place_name}
                            </span>
                          </div>

                          <span className="text-[11px] bg-[#142439] text-[#C1CCDC] px-2 py-0.5 rounded-full border border-[#2B3D52] font-medium tabular-nums shrink-0">
                            {p.count} {p.count === 1 ? "loan" : "loans"}
                          </span>
                        </div>

                        <div className="flex items-baseline justify-between">
                          <span className="text-xs text-[#92A5BD]">Outstanding</span>
                          <div className="flex items-baseline gap-1.5 tabular-nums">
                            <span className={`text-base font-semibold ${p.outstanding > 0 ? "text-[#F0C979]" : "text-[#92A5BD]"}`}>
                              ₹{formatCurrency(p.outstanding)}
                            </span>
                            {p.percentage > 0 && (
                              <span className="text-[11px] text-[#92A5BD]">
                                ({p.percentage}%)
                              </span>
                            )}
                          </div>
                        </div>

                        {p.outstanding > 0 && (
                          <div className="w-full bg-[#40516A] rounded-full h-1.5 overflow-hidden">
                            <div
                              className="bg-[#F0C979] h-full rounded-full"
                              style={{ width: `${Math.min(p.percentage || 0, 100)}%` }}
                            />
                          </div>
                        )}

                        <div className="flex items-center justify-between text-[11px] text-[#92A5BD] tabular-nums">
                          {p.count === 0 ? (
                            <span className="italic">No active loans in this place</span>
                          ) : (
                            <>
                              <span>
                                Disbursed: <strong className="text-[#F5F7FA]">₹{formatCurrency(p.loan_amount)}</strong>
                              </span>
                              <span>
                                Paid: <strong className="text-[#92DDBA]">₹{formatCurrency(p.paid_amount)}</strong> ({p.repaid_percentage}%)
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-[#2B3D52] bg-[#0B111D] flex justify-between items-center text-xs text-[#92A5BD] flex-shrink-0">
          <span className="tabular-nums">{total.count || 0} active loans across {total.places_count || 0} places</span>
          <button
            type="button"
            onClick={onClose}
            className="fw-btn-secondary px-4 py-2 rounded-xl text-xs cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export default OutstandingDrawer;
