import { FiRefreshCw } from "react-icons/fi";
import { useLanguage } from "../context/LanguageContext";
import { formatVerifiedTimeIst } from "../utils/clientCache";

/**
 * Compact, honest Fieldwork data-freshness indicator showing the actual
 * backend verification time (IST) and a circular one-tap DB refresh button.
 */
export default function DataFreshnessBadge({
  verifiedAt,
  refreshing = false,
  onRefresh,
}) {
  const { t } = useLanguage();
  const timeLabel = formatVerifiedTimeIst(verifiedAt);

  return (
    <div className="inline-flex items-center gap-2 text-[11px] text-[#C1CCDC] whitespace-nowrap">
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          refreshing ? "bg-[#F0C979] animate-pulse" : "bg-[#92DDBA]"
        }`}
        aria-hidden="true"
      />
      <span className="tabular-nums">
        {refreshing
          ? timeLabel
            ? `${t("freshness.refreshing_saved", "Refreshing… (saved")} ${timeLabel} IST)`
            : t("freshness.refreshing", "Refreshing…")
          : timeLabel
          ? `${t("freshness.verified", "Verified")} ${timeLabel} IST`
          : t("freshness.not_verified", "Syncing…")}
      </span>
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label={t("freshness.refresh_btn", "Refresh")}
          title={t("freshness.refresh_btn", "Refresh")}
          className="h-8 w-8 rounded-full border border-[#40516A] bg-[#142439] hover:bg-[#2D3A4A] hover:border-[#F0C979] text-[#C1CCDC] hover:text-[#F0C979] disabled:opacity-50 inline-flex items-center justify-center transition cursor-pointer shrink-0"
        >
          <FiRefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
        </button>
      )}
    </div>
  );
}
