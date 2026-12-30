import { useState } from "react";
import NotPaidCard from "../NotPaidCard";
import DetailDrawer from "../DetailDrawer";
import { useLanguage } from "../../context/LanguageContext";

function NotPaidSection({ customers }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const sortedCustomers = [...customers].sort(
    (a, b) => a.customer_id - b.customer_id
  );
  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <div>
          <h2 className="text-[16px] font-semibold text-[#F5F7FA] tracking-tight">
            {t("dashboard.not_paid_today")}
          </h2>
          <p className="text-[11px] text-[#92A5BD] mt-0.5">
            {t("dashboard.not_paid_desc")}
          </p>
        </div>

        <span className="bg-[#352B1E] border border-[#635C40]/60 text-[#F5C478] text-xs px-2.5 py-1 rounded-full font-bold tabular-nums">
          {customers.length}
        </span>
      </div>

      <div
        className="grid gap-2 px-3 pb-2 text-[10px] font-semibold text-[#92A5BD] uppercase tracking-wider border-b border-[#2B3D52]"
        style={{ gridTemplateColumns: "56px 1fr 1fr" }}
      >
        <div className="truncate">{t("dashboard.customer_id")}</div>
        <div className="truncate">{t("dashboard.name")}</div>
        <div className="truncate">{t("customers.place")}</div>
      </div>

      {customers.length === 0 ? (
        <div className="fw-card p-6 text-center text-[#92DDBA] text-sm mt-2">
          {t("dashboard.all_paid")}
        </div>
      ) : (
        <div className="divide-y divide-[#2B3D52] border-b border-[#2B3D52]">
          {sortedCustomers.slice(0, 8).map((customer) => (
            <NotPaidCard key={customer.customer_id} customer={customer} />
          ))}
        </div>
      )}
      {customers.length > 8 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fw-btn-secondary w-full mt-3 py-2.5 rounded-xl text-xs text-[#F0C979] cursor-pointer"
        >
          {t("business_summary.view_details")} ({customers.length}) →
        </button>
      )}
      <DetailDrawer
        open={open}
        onClose={() => setOpen(false)}
        title={t("dashboard.not_paid_today")}
        subtitle={`${customers.length} ${t("dashboard.not_paid_desc")}`}
      >
        <div className="divide-y divide-[#2B3D52]">
          {sortedCustomers.map((customer) => (
            <NotPaidCard key={customer.customer_id} customer={customer} />
          ))}
        </div>
      </DetailDrawer>
    </section>
  );
}

export default NotPaidSection;