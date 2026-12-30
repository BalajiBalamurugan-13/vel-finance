import { useLanguage } from "../context/LanguageContext";

export default function LanguageToggle({ className = "" }) {
  const { language, setLanguage } = useLanguage();

  return (
    <div
      className={`inline-flex items-center rounded-full bg-[#142439] border border-[#40516A] p-0.5 text-[11px] font-semibold shrink-0 ${className}`}
      role="group"
      aria-label="Language selection"
    >
      <button
        type="button"
        onClick={() => setLanguage("ta")}
        className={`px-2.5 py-1 rounded-full transition-colors cursor-pointer whitespace-nowrap ${
          language === "ta"
            ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/70 font-bold"
            : "text-[#C1CCDC] hover:text-[#F5F7FA] border border-transparent"
        }`}
      >
        தமிழ்
      </button>
      <button
        type="button"
        onClick={() => setLanguage("en")}
        className={`px-2.5 py-1 rounded-full transition-colors cursor-pointer whitespace-nowrap ${
          language === "en"
            ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/70 font-bold"
            : "text-[#C1CCDC] hover:text-[#F5F7FA] border border-transparent"
        }`}
      >
        EN
      </button>
    </div>
  );
}
