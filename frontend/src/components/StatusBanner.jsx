function StatusBanner({ status }) {
  const online = status === "online";

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
        online
          ? "bg-[#2D3A4A] border-[#40516A] text-[#92DDBA]"
          : "bg-[#3B2329] border-[#F09B95]/40 text-[#F09B95]"
      }`}
    >
      <span
        className={`w-2 h-2 rounded-full ${online ? "bg-[#92DDBA]" : "bg-[#F09B95]"}`}
        aria-hidden="true"
      />
      <span>{online ? "Online" : "Offline"}</span>
    </div>
  );
}

export default StatusBanner;