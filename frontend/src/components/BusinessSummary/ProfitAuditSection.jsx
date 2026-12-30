import { useState, useMemo } from "react";
import { FiAlertTriangle, FiCheckCircle, FiSearch, FiInfo } from "react-icons/fi";
import { useLanguage } from "../../context/LanguageContext";

function fmt(val) {
  return new Intl.NumberFormat("en-IN").format(val || 0);
}

export default function ProfitAuditSection({ audit, mode, onModeChange }) {
  const { t } = useLanguage();
  const [catFilter, setCatFilter] = useState("all");
  const [verifyFilter, setVerifyFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showTable, setShowTable] = useState(false);

  const filteredCustomers = useMemo(() => {
    const list = audit?.customers || [];
    const q = search.trim().toLowerCase();
    return list.filter((c) => {
      if (catFilter !== "all" && c.type !== catFilter) return false;
      if (verifyFilter === "verified" && !c.verified_for_profit) return false;
      if (verifyFilter === "pending" && c.verified_for_profit) return false;
      if (q) {
        const hit =
          (c.name || "").toLowerCase().includes(q) ||
          String(c.customer_id).includes(q) ||
          (c.verification_issues || []).some((i) => i.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [audit?.customers, catFilter, verifyFilter, search]);

  if (!audit || audit.error) {
    return null;
  }

  const p = audit.portfolio || {};
  const dl = audit.by_type?.DL || {};
  const furn = audit.by_type?.Furniture || {};
  const fee50 = audit.dl_fee_tiers?.book_50 || {};
  const fee100 = audit.dl_fee_tiers?.book_100 || {};
  const expensesVal =
    mode === "as_of" ? audit.expenses?.as_of || 0 : audit.expenses?.all_time || 0;
  const expensesCnt =
    mode === "as_of" ? audit.expenses?.count_as_of || 0 : audit.expenses?.count_all_time || 0;
  const recon = audit.ledger_reconciliation || {};
  const futureRec = audit.future_dated_receipts || {};

  return (
    <div className="pt-5 border-t border-[#2B3D52] space-y-5">
      {/* Section Header + Mode Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[#F5F7FA]">
            {t("business_summary.profit_audit_title")}
          </h2>
          <p className="text-xs text-[#92A5BD] mt-0.5">
            {t("business_summary.profit_audit_sub")} · {audit.as_of_date}
          </p>
        </div>

        <div className="inline-flex bg-[#142439] border border-[#2B3D52] rounded-full p-0.5 self-start sm:self-auto">
          {["all_time", "as_of"].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onModeChange(m)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                mode === m
                  ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/70"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA] border border-transparent"
              }`}
            >
              {m === "all_time"
                ? t("business_summary.mode_all_time")
                : t("business_summary.mode_as_of")}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit non-statutory disclaimer + Pending Verification Warning */}
      <div className="p-3.5 rounded-[14px] bg-[#182434] border border-[#40516A] text-xs text-[#C1CCDC] flex items-start gap-2.5">
        <FiInfo className="text-[#F0C979] shrink-0 mt-0.5" size={15} />
        <div className="space-y-1">
          <p>{t("business_summary.not_statutory_profit")}</p>
          {audit.pending_verification_count > 0 && (
            <p className="text-[#F5C478] font-medium">
              {audit.pending_verification_count} {t("business_summary.pending_verification")} — excluded from verified profit only; all legitimate collections and balances remain included.
            </p>
          )}
          {(futureRec.transaction_count || 0) > 0 && (
            <p className="text-[#F0C979] tabular-nums text-[11px]">
              Pending Nov 30 fix: {futureRec.transaction_count} future-dated receipt(s) totaling ₹{fmt(futureRec.total_amount)} create the All-Time vs As-Of difference.
            </p>
          )}
        </div>
      </div>

      {/* Top 4 Verified Margin KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="fw-card p-4 sm:p-5 border-[#40516A]">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-[#92A5BD]">
            {t("business_summary.gross_margin_recovered")}
          </span>
          <div className="text-2xl font-semibold text-[#92DDBA] mt-2 tabular-nums">
            ₹{fmt(p.gross_margin_recovered)}
          </div>
          <p className="text-[11px] text-[#92A5BD] mt-1 tabular-nums">
            {p.verified_count} verified / {p.total_loans} disbursed
          </p>
        </div>

        <div className="fw-card p-4 sm:p-5">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-[#92A5BD]">
            {t("business_summary.settled_loan_profit")}
          </span>
          <div className="text-2xl font-semibold text-[#F5F7FA] mt-2 tabular-nums">
            ₹{fmt(p.settled_loan_profit)}
          </div>
          <p className="text-[11px] text-[#92A5BD] mt-1 tabular-nums">
            {p.settled_verified_count} settled/closed verified
          </p>
        </div>

        <div className="fw-card p-4 sm:p-5">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-[#92A5BD]">
            {t("business_summary.active_recovered_margin")}
          </span>
          <div className="text-2xl font-semibold text-[#F5F7FA] mt-2 tabular-nums">
            ₹{fmt(p.active_recovered_margin)}
          </div>
          <p className="text-[11px] text-[#92A5BD] mt-1 tabular-nums">
            {p.active_verified_count} active verified
          </p>
        </div>

        <div className="fw-card p-4 sm:p-5 border-[#635C40]/60">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-[#92A5BD]">
            {t("business_summary.remaining_contractual_margin")}
          </span>
          <div className="text-2xl font-semibold text-[#F0C979] mt-2 tabular-nums">
            ₹{fmt(p.remaining_contractual_margin)}
          </div>
          <p className="text-[11px] text-[#92A5BD] mt-1 tabular-nums">
            Total contractual: ₹{fmt(p.contractual_margin)}
          </p>
        </div>
      </div>

      {/* Principal Recovery, Expenses & Overpayments Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
        <div className="bg-[#142439] border border-[#2B3D52] rounded-xl p-3.5">
          <span className="text-[#92A5BD] block">{t("business_summary.principal_recovered")}</span>
          <span className="text-base sm:text-lg font-semibold text-[#F5F7FA] tabular-nums">₹{fmt(p.principal_recovered)}</span>
          <span className="text-[10px] text-[#92A5BD] block tabular-nums">of ₹{fmt(p.principal_deployed)} deployed</span>
        </div>
        <div className="bg-[#142439] border border-[#2B3D52] rounded-xl p-3.5">
          <span className="text-[#92A5BD] block">{t("business_summary.principal_remaining")}</span>
          <span className="text-base sm:text-lg font-semibold text-[#F5C478] tabular-nums">₹{fmt(p.principal_remaining)}</span>
          <span className="text-[10px] text-[#92A5BD] block">verified loans only</span>
        </div>
        <div className="bg-[#142439] border border-[#2B3D52] rounded-xl p-3.5">
          <span className="text-[#92A5BD] block">{t("business_summary.recorded_expenses")}</span>
          <span className="text-base sm:text-lg font-semibold text-[#F09B95] tabular-nums">₹{fmt(expensesVal)}</span>
          <span className="text-[10px] text-[#92A5BD] block tabular-nums">{expensesCnt} entries (separate)</span>
        </div>
        <div className="bg-[#142439] border border-[#2B3D52] rounded-xl p-3.5">
          <span className="text-[#92A5BD] block">{t("business_summary.overpayments_excluded")}</span>
          <span className="text-base sm:text-lg font-semibold text-[#F0C979] tabular-nums">₹{fmt(p.overpaid_amount)}</span>
          <span className="text-[10px] text-[#92A5BD] block tabular-nums">{t("business_summary.pending_verification")}: {audit.pending_verification_count}</span>
        </div>
      </div>

      {/* Category Breakdown: DL & Furniture */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="fw-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[#F5F7FA] flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#2D3A4A] text-[#92DDBA] border border-[#40516A]">
                DL
              </span>
              <span>{t("business_summary.dl_profit")}</span>
            </h3>
            <span className="text-[11px] tabular-nums text-[#92A5BD]">
              {dl.verified_count}/{dl.total_loans} verified ({dl.unverified_count} pending)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">Principal Deployed</span>
              <span className="text-[#F5F7FA] font-semibold">₹{fmt(dl.principal_deployed)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">Gross Margin Recovered</span>
              <span className="text-[#92DDBA] font-semibold">₹{fmt(dl.gross_margin_recovered)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">{t("business_summary.settled_loan_profit")}</span>
              <span className="text-[#F5F7FA] font-semibold">₹{fmt(dl.settled_loan_profit)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">{t("business_summary.remaining_contractual_margin")}</span>
              <span className="text-[#F0C979] font-semibold">₹{fmt(dl.remaining_contractual_margin)}</span>
            </div>
          </div>

          <div className="pt-2 border-t border-[#2B3D52] space-y-1.5 text-[11px] tabular-nums text-[#C1CCDC]">
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">{t("business_summary.dl_interest_12")} / {t("business_summary.dl_book_charge")}:</span>
              <span>₹{fmt(dl.contractual_interest)} + ₹{fmt(dl.book_charge)} = ₹{fmt(dl.contractual_margin)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">{t("business_summary.dl_fee_50")}:</span>
              <span>{fee50.verified_count || 0} loans · book ₹{fmt(fee50.book_charge)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">{t("business_summary.dl_fee_100")}:</span>
              <span>{fee100.verified_count || 0} loans · book ₹{fmt(fee100.book_charge)}</span>
            </div>
          </div>
        </div>

        <div className="fw-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[#F5F7FA] flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#352B1E] text-[#F5C478] border border-[#635C40]/50">
                Furniture
              </span>
              <span>{t("business_summary.furniture_profit")}</span>
            </h3>
            <span className="text-[11px] tabular-nums text-[#F5C478]">
              {furn.verified_count}/{furn.total_loans} verified ({furn.unverified_count} pending)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">{t("business_summary.furn_cost")}</span>
              <span className="text-[#F5F7FA] font-semibold">₹{fmt(furn.principal_deployed)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">Gross Margin Recovered</span>
              <span className="text-[#92DDBA] font-semibold">₹{fmt(furn.gross_margin_recovered)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">{t("business_summary.settled_loan_profit")}</span>
              <span className="text-[#F5F7FA] font-semibold">₹{fmt(furn.settled_loan_profit)}</span>
            </div>
            <div className="bg-[#142439] border border-[#2B3D52] p-2.5 rounded-xl">
              <span className="text-[#92A5BD] block text-[10px]">{t("business_summary.remaining_contractual_margin")}</span>
              <span className="text-[#F0C979] font-semibold">₹{fmt(furn.remaining_contractual_margin)}</span>
            </div>
          </div>

          <div className="pt-2 border-t border-[#2B3D52] space-y-1.5 text-[11px] tabular-nums text-[#C1CCDC]">
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">{t("business_summary.furn_advance")} (verified):</span>
              <span>₹{fmt(furn.advance_total)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">All Furniture Outstanding (incl. unverified):</span>
              <span className="text-[#F0C979]">₹{fmt(furn.all_outstanding)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#92A5BD]">All Furniture Instalments Collected:</span>
              <span className="text-[#92DDBA]">₹{fmt(furn.all_collections_recorded)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Transparent Ledger Differences & Preserved Deleted History */}
      <div className="fw-card p-4 text-xs space-y-2.5">
        <div className="font-semibold text-[#F5F7FA] flex items-center gap-2">
          <FiAlertTriangle className="text-[#F5C478]" size={14} />
          <span>{t("business_summary.ledger_diff_title")}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 tabular-nums text-[11px] text-[#C1CCDC]">
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Deleted-customer CB collections:</span>
            <span className="text-[#F5C478]">{recon.deleted_customer_collections?.count || 0} / ₹{fmt(recon.deleted_customer_collections?.amount)}</span>
          </div>
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Deleted-customer CB loans:</span>
            <span className="text-[#F5C478]">{recon.deleted_customer_loans?.count || 0} / ₹{fmt(recon.deleted_customer_loans?.amount)}</span>
          </div>
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Suspected dup loan debits:</span>
            <span className="text-[#F09B95]">{recon.duplicate_loan_debits?.count || 0} / +₹{fmt(recon.duplicate_loan_debits?.excess_amount)}</span>
          </div>
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Existing CB-only collections:</span>
            <span>{recon.existing_cb_only_collections?.count || 0} / ₹{fmt(recon.existing_cb_only_collections?.amount)}</span>
          </div>
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Existing Txn-only collections:</span>
            <span>{recon.existing_tx_only_collections?.count || 0} / ₹{fmt(recon.existing_tx_only_collections?.amount)}</span>
          </div>
          <div className="bg-[#142439] border border-[#2B3D52] rounded-lg px-3 py-2 flex justify-between">
            <span>Orphan closed_loan settings:</span>
            <span>{recon.orphan_closed_settings_count || 0}</span>
          </div>
        </div>
      </div>

      {/* Customer-Wise Profit Audit Table (Expandable) */}
      <div className="fw-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTable((v) => !v)}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-[#223347]/60 transition cursor-pointer"
        >
          <span className="font-semibold text-[#F5F7FA] text-sm">
            {t("business_summary.customer_audit_title")} ({audit.customers?.length || 0})
          </span>
          <span className="text-xs text-[#F0C979] font-semibold">
            {showTable ? "Hide ▲" : "Show ▼"}
          </span>
        </button>

        {showTable && (
          <div className="border-t border-[#2B3D52] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-[#92A5BD]" size={14} />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search ID, name, issue..."
                  className="fw-field w-full pl-9 pr-3 py-2 text-xs"
                />
              </div>
              <select
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
                className="fw-field px-3 py-2 text-xs"
              >
                <option value="all">{t("business_summary.filter_all")} Types</option>
                <option value="DL">DL</option>
                <option value="Furniture">Furniture</option>
              </select>
              <select
                value={verifyFilter}
                onChange={(e) => setVerifyFilter(e.target.value)}
                className="fw-field px-3 py-2 text-xs"
              >
                <option value="all">{t("business_summary.filter_all")}</option>
                <option value="pending">{t("business_summary.filter_pending")}</option>
                <option value="verified">{t("business_summary.filter_verified")}</option>
              </select>
            </div>

            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-left text-[11px] border-collapse">
                <thead className="bg-[#142439] text-[#92A5BD] uppercase tracking-wider sticky top-0 text-[10px]">
                  <tr>
                    <th className="px-3 py-2.5">Customer</th>
                    <th className="px-2 py-2.5">Type</th>
                    <th className="px-2 py-2.5 text-right">Deployed</th>
                    <th className="px-2 py-2.5 text-right">Paid</th>
                    <th className="px-2 py-2.5 text-right">Prin. Rec.</th>
                    <th className="px-2 py-2.5 text-right">Margin Rec.</th>
                    <th className="px-2 py-2.5 text-right">Rem. Margin</th>
                    <th className="px-3 py-2.5">Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2B3D52] tabular-nums text-[#C1CCDC]">
                  {filteredCustomers.map((c) => (
                    <tr key={c.customer_id} className="hover:bg-[#223347]/50">
                      <td className="px-3 py-2">
                        <span className="text-[#F0C979] mr-1.5 font-semibold">#{c.customer_id}</span>
                        <span className="font-medium text-[#F5F7FA]">{c.name}</span>
                      </td>
                      <td className="px-2 py-2">
                        {c.type}
                        {c.fee_tier === "book_50" ? " (₹50)" : c.fee_tier === "book_100" ? " (₹100)" : ""}
                      </td>
                      <td className="px-2 py-2 text-right">₹{fmt(c.principal_deployed)}</td>
                      <td className="px-2 py-2 text-right">₹{fmt(c.paid_amount)}</td>
                      <td className="px-2 py-2 text-right">₹{fmt(c.principal_recovered)}</td>
                      <td className="px-2 py-2 text-right text-[#92DDBA]">₹{fmt(c.gross_margin_recovered)}</td>
                      <td className="px-2 py-2 text-right text-[#F0C979]">₹{fmt(c.remaining_contractual_margin)}</td>
                      <td className="px-3 py-2">
                        {c.verified_for_profit ? (
                          <span className="inline-flex items-center gap-1 text-[#92DDBA]">
                            <FiCheckCircle size={12} /> Verified
                          </span>
                        ) : (
                          <span className="text-[#F5C478]">
                            {(c.verification_issues || []).join(", ")}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
