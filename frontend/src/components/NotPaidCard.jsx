function NotPaidCard({ customer }) {
  return (
    <div className="px-3 py-3 hover:bg-[#182434]/45 transition">
      <div
        className="grid gap-2 items-center text-[13px]"
        style={{ gridTemplateColumns: "56px 1fr 1fr" }}
      >
        <div className="text-[#F0C979] font-semibold tabular-nums truncate">
          #{customer.customer_id}
        </div>

        <div className="font-medium text-[#F5F7FA] truncate">
          {customer.name}
        </div>

        <div className="text-xs text-[#92A5BD] truncate">
          {customer.place_name || customer.address}
        </div>
      </div>
    </div>
  );
}

export default NotPaidCard;