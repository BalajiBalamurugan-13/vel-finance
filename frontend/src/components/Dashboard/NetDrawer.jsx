import DetailDrawer from "../DetailDrawer";
import { useLanguage } from "../../context/LanguageContext";

function NetDrawer({
    open,
    onClose,
    summary
}) {
    const { t } = useLanguage();
    const net = summary?.net_amount || 0;
    const today = new Date().toLocaleDateString("en-IN", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
    });
    return (
        <DetailDrawer
            open={open}
            onClose={onClose}
            title={t("dashboard.net_today")}
            subtitle={today}
        >

      <div className="space-y-4 mt-4">
        <div className="fw-card p-4 flex justify-between items-center">
          <span className="text-[#C1CCDC] text-sm">
            {t("dashboard.collected_today")}
          </span>
          <span className="text-2xl font-semibold text-[#92DDBA] tabular-nums">
            ₹{(summary?.total_collected || 0).toLocaleString("en-IN")}
          </span>
        </div>

        <div className="fw-card p-4 flex justify-between items-center">
          <span className="text-[#C1CCDC] text-sm">
            {t("dashboard.expense_today")}
          </span>
          <span className="text-2xl font-semibold text-[#F5C478] tabular-nums">
            ₹{(summary?.total_expense || 0).toLocaleString("en-IN")}
          </span>
        </div>

        <div
          className={`rounded-[18px] p-7 text-center border mt-4 ${
            net >= 0
              ? "border-[#635C40] bg-[#182434]"
              : "border-[#F09B95]/50 bg-[#3B2329]"
          }`}
        >
          <p className="text-[#C1CCDC] text-sm uppercase tracking-wider font-semibold">
            {net >= 0 ? t("dashboard.net_today") : "இன்றைய நஷ்டம்"}
          </p>

          <h1
            className={`text-4xl font-semibold mt-3 tabular-nums ${
              net >= 0 ? "text-[#F0C979]" : "text-[#F09B95]"
            }`}
          >
            ₹{Math.abs(net).toLocaleString("en-IN")}
          </h1>

          <p
            className={`mt-3 text-xs font-medium ${
              net >= 0 ? "text-[#92DDBA]" : "text-[#F5C2BE]"
            }`}
          >
            {net >= 0
              ? "நிகர வரவு சாதகமாக உள்ளது"
              : "நிகர வரவு குறைவில் உள்ளது"}
          </p>
        </div>
      </div>

        </DetailDrawer>

    );

}

export default NetDrawer;