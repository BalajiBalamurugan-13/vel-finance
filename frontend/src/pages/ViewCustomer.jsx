import PageHeader from "../components/PageHeader";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { toast } from "react-toastify";
import {
  getCustomers,
  getCustomerDetails,
} from "../services/customerService";
import { getPlaces } from "../services/placeService";
import { getCacheMeta, formatVerifiedTimeIst } from "../utils/clientCache";
import DataFreshnessBadge from "../components/DataFreshnessBadge";
import CustomerCard from "../components/Customer/CustomerCard";
import CustomerProfileDrawer from "../components/Customer/CustomerProfileDrawer";
import { useLanguage } from "../context/LanguageContext";

function ViewCustomer() {
  const { t } = useLanguage();
  const [customers, setCustomers] = useState([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [places, setPlaces] = useState([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedPlace, setSelectedPlace] = useState("all");
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerDetails, setCustomerDetails] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const hasLoadedRef = useRef(false);
  const listRequestIdRef = useRef(0);
  const profileRequestIdRef = useRef(0);

  const loadCustomers = useCallback(async (forceRefresh = false) => {
    const reqId = ++listRequestIdRef.current;
    if (!hasLoadedRef.current) {
      setLoading(true);
    }
    setRefreshing(true);
    setLoadError(null);
    try {
      const data = await getCustomers({ forceRefresh });
      if (reqId !== listRequestIdRef.current) return;
      setCustomers(Array.isArray(data) ? data : []);
      hasLoadedRef.current = true;
      setHasLoaded(true);
      setVerifiedAt(
        getCacheMeta("customers:list")?.verifiedAt || new Date().toISOString()
      );
    } catch (err) {
      if (reqId !== listRequestIdRef.current) return;
      console.error("Failed to load customers:", err);
      setLoadError("load_failed");
    } finally {
      if (reqId === listRequestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadCustomers(false);
    }, 0);
    getPlaces()
      .then((data) => {
        if (Array.isArray(data)) setPlaces(data);
      })
      .catch(() => {
        // Keep any already-loaded places rather than wiping dropdown on transient error
      });
    return () => clearTimeout(timer);
  }, [loadCustomers]);

  async function openCustomer(customerId, showLoading = true) {
    const reqId = ++profileRequestIdRef.current;
    setSelectedCustomer(customerId);

    if (showLoading) {
      setCustomerDetails(null);
    }

    try {
      const data = await getCustomerDetails(customerId);
      if (reqId !== profileRequestIdRef.current) return;
      setCustomerDetails(data);
    } catch (err) {
      if (reqId !== profileRequestIdRef.current) return;
      console.error("Failed to load customer details:", err);
      toast.error(
        t("customers.details_load_failed", "Failed to load customer details.")
      );
    }
  }

  const counts = {
    all: customers.length,
    active: customers.filter(
      (c) => c.loan_given && !c.is_closed && Number(c.balance) > 0
    ).length,
    completed: customers.filter(
      (c) => c.loan_given && !c.is_closed && Number(c.balance) <= 0
    ).length,
    closed: customers.filter((c) => c.is_closed).length,
    pending: customers.filter((c) => !c.loan_given).length,
  };
  const countsUnknown = !hasLoaded && Boolean(loadError);

  const filteredCustomers = useMemo(() => {
    return customers.filter((customer) => {
      // 1. Status Filter
      if (statusFilter === "active") {
        if (!customer.loan_given || customer.is_closed || Number(customer.balance) <= 0) {
          return false;
        }
      } else if (statusFilter === "completed") {
        if (!customer.loan_given || customer.is_closed || Number(customer.balance) > 0) {
          return false;
        }
      } else if (statusFilter === "closed") {
        if (!customer.is_closed) return false;
      } else if (statusFilter === "pending") {
        if (customer.loan_given) return false;
      }

      // 2. Place Filter
      if (selectedPlace !== "all") {
        if (selectedPlace === "unassigned") {
          if (customer.place_id != null) return false;
        } else if (customer.place_id !== Number(selectedPlace)) {
          return false;
        }
      }

      // 3. Search query filter
      const query = search.toLowerCase().trim();
      if (!query) return true;

      return (
        customer.name.toLowerCase().includes(query) ||
        customer.customer_id.toString().includes(query) ||
        (customer.address && customer.address.toLowerCase().includes(query)) ||
        (customer.phone && customer.phone.includes(query)) ||
        (customer.place_name && customer.place_name.toLowerCase().includes(query))
      );
    });
  }, [customers, statusFilter, selectedPlace, search]);

  const sortedCustomers = useMemo(() => {
    return filteredCustomers.slice().sort((a, b) => a.customer_id - b.customer_id);
  }, [filteredCustomers]);

  // Drawer Next / Prev Navigation
  const currentIdx = sortedCustomers.findIndex((c) => c.customer_id === selectedCustomer);
  const prevCustomer = currentIdx > 0 ? sortedCustomers[currentIdx - 1] : null;
  const nextCustomer = currentIdx >= 0 && currentIdx < sortedCustomers.length - 1 ? sortedCustomers[currentIdx + 1] : null;

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
        <PageHeader
          title={t("customers.title")}
          subtitle={t("customers.subtitle")}
        />
        <DataFreshnessBadge
          verifiedAt={verifiedAt}
          refreshing={refreshing}
          onRefresh={() => loadCustomers(true)}
        />
      </div>

      {/* Non-destructive stale data banner when a refresh fails after initial load */}
      {loadError && hasLoaded && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-[#635C40] bg-[#2E281B] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F5C478]"
        >
          <span>
            {t(
              "customers.stale_warning",
              "Could not refresh. Showing last loaded data."
            )}
            {verifiedAt ? ` (${formatVerifiedTimeIst(verifiedAt)})` : ""}
          </span>
          <button
            type="button"
            onClick={() => loadCustomers(true)}
            className="fw-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer"
          >
            {t("customers.retry", "Retry")}
          </button>
        </div>
      )}

      {/* Search & Place Filter */}
      <div className="mt-5 mb-4 flex flex-col sm:flex-row gap-2.5">
        <div className="flex-1 relative">
          <input
            type="text"
            placeholder={t("customers.search_placeholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="fw-field w-full px-4 py-3 text-sm min-h-[44px]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-[#92A5BD] hover:text-[#F5F7FA] cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {/* Place Dropdown Filter */}
        <div className="relative min-w-[180px]">
          <select
            value={selectedPlace}
            onChange={(e) => setSelectedPlace(e.target.value)}
            className="fw-field w-full px-4 py-3 font-medium text-sm min-h-[44px] cursor-pointer"
          >
            <option value="all">{t("customers.all_places")}</option>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="unassigned">Unassigned</option>
          </select>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-2 scrollbar-none mb-5">
        {[
          { key: "all", label: t("customers.all"), count: counts.all, color: "text-[#C1CCDC]" },
          { key: "active", label: t("customers.active"), count: counts.active, color: "text-[#92DDBA]" },
          { key: "completed", label: t("customers.completed"), count: counts.completed, color: "text-[#F0C979]" },
          { key: "closed", label: t("customers.closed"), count: counts.closed, color: "text-[#92A5BD]" },
          { key: "pending", label: t("customers.pending"), count: counts.pending, color: "text-[#F5C478]" },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition border cursor-pointer ${
              statusFilter === tab.key
                ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                : "bg-[#182434] text-[#C1CCDC] border-[#2B3D52] hover:border-[#40516A]"
            }`}
          >
            <span>{tab.label}</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                statusFilter === tab.key ? "bg-[#142439] text-[#F0C979]" : "bg-[#142439] " + tab.color
              }`}
              title={
                countsUnknown
                  ? t(
                      "customers.counts_unavailable",
                      "Counts are unavailable until data loads."
                    )
                  : undefined
              }
            >
              {loading && !hasLoaded ? "..." : countsUnknown ? "—" : tab.count}
            </span>
          </button>
        ))}
      </div>

      {/* Customer List */}
      <div className="space-y-2.5">
        {loading && !hasLoaded ? (
          <div className="flex flex-col items-center justify-center py-20 fw-card">
            <div className="w-9 h-9 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin mb-3" />
            <p className="text-[#C1CCDC] text-sm font-medium">
              {t("customers.loading_customers") || "Loading customers..."}
            </p>
          </div>
        ) : loadError && !hasLoaded ? (
          <div className="text-center py-16 fw-card space-y-3" role="alert">
            <p className="text-[#F09B95] font-medium text-sm">
              {t(
                "customers.load_failed",
                "Failed to load customers. Please check your connection and retry."
              )}
            </p>
            <p className="text-[#92A5BD] text-xs">
              {t(
                "customers.counts_unavailable",
                "Counts are unavailable until data loads."
              )}
            </p>
            <button
              type="button"
              onClick={() => loadCustomers(true)}
              className="fw-btn-secondary px-4 py-2 rounded-xl text-sm cursor-pointer"
            >
              {t("customers.retry", "Retry")}
            </button>
          </div>
        ) : sortedCustomers.length > 0 ? (
          sortedCustomers.map((customer) => (
            <CustomerCard
              key={customer.customer_id}
              customer={customer}
              onClick={() => openCustomer(customer.customer_id)}
            />
          ))
        ) : (
          <div className="text-center text-[#92A5BD] py-16 fw-card text-sm">
            {t("customers.no_customers")}
          </div>
        )}
      </div>

      {/* Customer Drawer with Prev/Next Navigation */}
      <CustomerProfileDrawer
        open={selectedCustomer !== null}
        onClose={() => {
          setSelectedCustomer(null);
          setCustomerDetails(null);
        }}
        customer={customerDetails}
        refreshCustomer={openCustomer}
        refreshCustomers={() => loadCustomers(true)}
        hasPrevCustomer={!!prevCustomer}
        hasNextCustomer={!!nextCustomer}
        onPrevCustomer={() => prevCustomer && openCustomer(prevCustomer.customer_id)}
        onNextCustomer={() => nextCustomer && openCustomer(nextCustomer.customer_id)}
      />
    </div>
  );
}

export default ViewCustomer;