import { FiCheckCircle, FiClock, FiAlertTriangle, FiShield } from "react-icons/fi";
import { useLanguage } from "../../context/LanguageContext";

function formatCurrency(val) {
  return new Intl.NumberFormat("en-IN").format(val || 0);
}

export default function RiskSummaryCards({ summary, activeStatus, onSelectStatus }) {
  const { t } = useLanguage();

  if (!summary) return null;

  const currentCount = summary.current_count || 0;
  const overdueCount = summary.overdue_count || 0;
  const atRiskCount = summary.at_risk_count || 0;
  const pastDueCount = summary.past_due_maturity_count || 0;
  const totalOverdue = summary.total_overdue_amount || 0;
  const totalOutstanding = summary.total_outstanding || 0;
  const futureDiff = summary.future_receipt_outstanding_diff || 0;
  const collectedToday = summary.total_collected_today || 0;
  const collected7d = summary.total_collected_7d || 0;

  const cards = [
    {
      id: "current",
      title: t("loan_risk.current"),
      desc: t("loan_risk.current_desc"),
      count: currentCount,
      icon: FiCheckCircle,
      textColor: "text-[#92DDBA]",
      borderColor: "border-[#2B3D52] hover:border-[#92DDBA]/60",
      activeRing: "border-[#92DDBA] bg-[#2D3A4A]",
      extra: `${t("loan_risk.today_collections")}: ₹${formatCurrency(collectedToday)}`,
    },
    {
      id: "overdue",
      title: t("loan_risk.overdue"),
      desc: t("loan_risk.overdue_desc"),
      count: overdueCount,
      icon: FiClock,
      textColor: "text-[#F5C478]",
      borderColor: "border-[#2B3D52] hover:border-[#635C40]",
      activeRing: "border-[#F0C979] bg-[#2E281B]",
      extra: `${t("loan_risk.week_collections")}: ₹${formatCurrency(collected7d)}`,
    },
    {
      id: "at_risk",
      title: t("loan_risk.at_risk"),
      desc: t("loan_risk.at_risk_desc"),
      count: atRiskCount,
      icon: FiAlertTriangle,
      textColor: "text-[#F09B95]",
      borderColor: "border-[#2B3D52] hover:border-[#F09B95]/60",
      activeRing: "border-[#F09B95] bg-[#3B2329]",
      extra: pastDueCount > 0 ? `${pastDueCount} ${t("loan_risk.past_due")}` : null,
    },
    {
      id: "all",
      title: t("loan_risk.total_overdue"),
      desc: t("loan_risk.overdue_hint"),
      count: `₹${formatCurrency(totalOverdue)}`,
      icon: FiShield,
      textColor: "text-[#F0C979]",
      borderColor: "border-[#2B3D52] hover:border-[#635C40]",
      activeRing: "border-[#F0C979] bg-[#2D3A4A]",
      extra:
        futureDiff > 0
          ? `${t("loan_risk.outstanding")}: ₹${formatCurrency(totalOutstanding)} (+₹${formatCurrency(futureDiff)} future)`
          : `${t("loan_risk.outstanding")}: ₹${formatCurrency(totalOutstanding)}`,
      isAmount: true,
    },
  ];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
      {cards.map((card) => {
        const Icon = card.icon;
        const isActive = activeStatus === card.id;

        return (
          <div
            key={card.id}
            onClick={() => onSelectStatus && onSelectStatus(card.id)}
            className={`relative p-4 sm:p-5 rounded-[18px] border transition cursor-pointer select-none ${
              isActive
                ? card.activeRing
                : `bg-[#182434] ${card.borderColor}`
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#92A5BD] truncate">
                {card.title}
              </span>
              <div className={`p-2 rounded-xl bg-[#142439] ${card.textColor} shrink-0`}>
                <Icon size={17} />
              </div>
            </div>

            <div className="mt-2.5 flex items-baseline gap-2">
              <span className={`text-3xl font-semibold tracking-tight tabular-nums ${card.textColor}`}>
                {card.count}
              </span>
              {!card.isAmount && (
                <span className="text-xs text-[#92A5BD] font-medium tabular-nums">
                  / {summary.total_active_customers}
                </span>
              )}
            </div>

            <p className="mt-1 text-xs text-[#C1CCDC] line-clamp-1">
              {card.desc}
            </p>

            {card.extra && (
              <div className="mt-3 pt-2.5 border-t border-[#2B3D52] flex items-center justify-between gap-2 text-[11px] text-[#92A5BD]">
                <span className="tabular-nums truncate">{card.extra}</span>
                <span className="text-[#F0C979] text-[10px] shrink-0">
                  {t("loan_risk.filter_hint")}
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
