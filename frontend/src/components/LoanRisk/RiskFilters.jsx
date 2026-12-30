import { FiSearch, FiFilter, FiMapPin, FiX } from "react-icons/fi";
import { useLanguage } from "../../context/LanguageContext";

export default function RiskFilters({
  filters,
  onChange,
  places = [],
  counts = {},
}) {
  const { t } = useLanguage();

  const statusOptions = [
    { id: "all", label: t("loan_risk.all_status"), count: counts?.total_active_customers },
    { id: "current", label: t("loan_risk.current"), count: counts?.current_count },
    { id: "overdue", label: t("loan_risk.overdue"), count: counts?.overdue_count },
    { id: "at_risk", label: t("loan_risk.at_risk"), count: counts?.at_risk_count },
    { id: "past_due", label: t("loan_risk.past_due"), count: counts?.past_due_maturity_count },
    { id: "never_paid", label: t("loan_risk.never_paid"), count: counts?.never_paid_count },
    ...((counts?.data_issue_count || 0) > 0
      ? [{ id: "data_issue", label: t("loan_risk.data_issue"), count: counts?.data_issue_count }]
      : []),
  ];

  const typeOptions = [
    { id: "all", label: t("loan_risk.all_types") },
    { id: "DL", label: "DL (Daily)" },
    { id: "Furniture", label: "Furniture" },
  ];

  return (
    <div className="fw-card p-4 space-y-3.5">
      {/* Top Row: Search and Dropdowns */}
      <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between">
        {/* Search */}
        <div className="relative flex-1">
          <FiSearch className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#92A5BD]" size={16} />
          <input
            type="text"
            value={filters.search || ""}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            placeholder={t("loan_risk.search_placeholder")}
            className="fw-field w-full pl-10 pr-9 py-2.5 text-sm min-h-[42px]"
          />
          {filters.search && (
            <button
              type="button"
              onClick={() => onChange({ ...filters, search: "" })}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#92A5BD] hover:text-[#F5F7FA] cursor-pointer"
              aria-label="Clear search"
            >
              <FiX size={15} />
            </button>
          )}
        </div>

        {/* Place & Type Dropdowns */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1 md:flex-initial min-w-[160px]">
            <select
              value={filters.place_id ?? "all"}
              onChange={(e) =>
                onChange({
                  ...filters,
                  place_id: e.target.value === "all" ? null : Number(e.target.value),
                })
              }
              className="fw-field w-full appearance-none px-3.5 py-2.5 text-xs min-h-[42px] cursor-pointer pr-8"
            >
              <option value="all">{t("loan_risk.all_places")}</option>
              {places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <FiMapPin className="absolute right-3 top-1/2 -translate-y-1/2 text-[#92A5BD] pointer-events-none" size={14} />
          </div>

          <div className="relative flex-1 md:flex-initial min-w-[130px]">
            <select
              value={filters.loan_type ?? "all"}
              onChange={(e) => onChange({ ...filters, loan_type: e.target.value })}
              className="fw-field w-full appearance-none px-3.5 py-2.5 text-xs min-h-[42px] cursor-pointer pr-8"
            >
              {typeOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <FiFilter className="absolute right-3 top-1/2 -translate-y-1/2 text-[#92A5BD] pointer-events-none" size={14} />
          </div>
        </div>
      </div>

      {/* Status Filter Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
        {statusOptions.map((opt) => {
          const isActive = (filters.risk_status || "all") === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChange({ ...filters, risk_status: opt.id })}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition flex items-center gap-1.5 border cursor-pointer ${
                isActive
                  ? "bg-[#2D3A4A] text-[#F0C979] border-[#635C40]"
                  : "bg-[#172536] text-[#C1CCDC] hover:bg-[#2D3A4A]/60 border-[#2B3D52]"
              }`}
            >
              <span>{opt.label}</span>
              {opt.count !== undefined && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums ${
                    isActive ? "bg-[#142439] text-[#F0C979]" : "bg-[#142439] text-[#92A5BD]"
                  }`}
                >
                  {opt.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
