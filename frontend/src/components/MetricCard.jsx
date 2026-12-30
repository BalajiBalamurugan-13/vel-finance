function MetricCard({ title, value, icon, onClick }) {
  return (
    <div
      onClick={onClick}
      className="bg-[#182434] border border-[#2B3D52] hover:border-[#635C40] rounded-[16px] min-h-[96px] p-4 lg:p-5 cursor-pointer transition"
    >
      <div className="text-[#92A5BD] text-xs uppercase tracking-wider font-semibold mb-2">
        {icon} {title}
      </div>

      <div className="text-2xl lg:text-3xl font-semibold text-[#F5F7FA] tabular-nums whitespace-nowrap overflow-hidden text-ellipsis">
        {value}
      </div>
    </div>
  );
}

export default MetricCard;