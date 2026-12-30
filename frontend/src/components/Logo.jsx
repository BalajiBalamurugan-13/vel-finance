import logoImg from "../assets/Vel finance logo white.png";

function Logo({ compact = false }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <img
        src={logoImg}
        alt="VEL Finance"
        className={`${compact ? "w-8 h-8" : "w-9 h-9"} object-contain shrink-0`}
      />
      <div className="min-w-0 leading-none">
        <span className={`block font-bold tracking-tight text-[#F5F7FA] truncate ${compact ? "text-[15px]" : "text-[17px]"}`}>
          VEL Finance
        </span>
        <span className="block text-[9px] font-semibold uppercase tracking-[0.2em] text-[#92A5BD] mt-1">
          DL · Daily
        </span>
      </div>
    </div>
  );
}

export default Logo;