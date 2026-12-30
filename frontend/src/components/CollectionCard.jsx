function CollectionCard({ payment }) {
  return (
    <div
      className="grid gap-2 items-center border-b border-[#2B3D52] py-3 text-sm"
      style={{ gridTemplateColumns: "55px 1fr 1fr 84px" }}
    >
      <div className="text-[#C1CCDC] tabular-nums">{payment.customer_id}</div>

      <div
        className="font-semibold text-[#F5F7FA] truncate"
        title={payment.customer_name}
      >
        {payment.customer_name}
      </div>

      <div
        className="text-xs text-[#92A5BD] truncate"
        title={payment.address}
      >
        {payment.address}
      </div>

      <div className="text-right text-[#92DDBA] font-semibold tabular-nums">
        ₹{payment.amount}
      </div>
    </div>
  );
}

export default CollectionCard;