import { useLanguage } from "../../context/LanguageContext";

function CustomerCard({ customer, onClick }) {
  const { t } = useLanguage();

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full bg-[#182434] border border-[#2B3D52] hover:border-[#635C40] hover:bg-[#223347] rounded-[14px] px-4 py-3.5 active:scale-[0.995] transition text-left cursor-pointer"
    >
      <div
        className="grid items-center gap-2.5 text-sm"
        style={{ gridTemplateColumns: "44px minmax(90px, 1fr) 1fr 78px" }}
      >
        <div className="w-8 h-8 rounded-full bg-[#31465E] text-[#F2C981] text-[11px] font-bold grid place-items-center tabular-nums">
          {customer.customer_id}
        </div>

        <div
          className="font-semibold text-[#F5F7FA] truncate"
          title={customer.name}
        >
          {customer.name}
        </div>

        <div
          className="text-xs text-[#92A5BD] truncate"
          title={customer.address}
        >
          {customer.place_name || customer.address}
        </div>

        <div
          className={`text-[11px] font-semibold text-right truncate ${
            customer.is_closed
              ? "text-[#92A5BD]"
              : !customer.loan_given
              ? "text-[#F5C478]"
              : Number(customer.balance) <= 0 || customer.ready_to_close
              ? "text-[#F0C979]"
              : "text-[#92DDBA]"
          }`}
        >
          {customer.is_closed
            ? t("customers.closed")
            : !customer.loan_given
            ? t("customers.pending")
            : Number(customer.balance) <= 0 || customer.ready_to_close
            ? t("customers.completed")
            : t("customers.active")}
        </div>
      </div>
    </button>
  );
}

export default CustomerCard;