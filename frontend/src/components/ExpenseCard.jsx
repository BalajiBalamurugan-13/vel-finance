function ExpenseCard({ expense }) {
  return (
    <div
      className="grid gap-2 items-center border-b border-[#2B3D52] py-3 text-sm"
      style={{ gridTemplateColumns: "50px 1fr 78px 80px" }}
    >
      <div className="text-[#C1CCDC] tabular-nums">{expense.id}</div>

      <div className="font-semibold text-[#F5F7FA] truncate" title={expense.note}>
        {expense.note}
      </div>

      <div className="text-[#92A5BD] text-xs tabular-nums">
        {new Date(expense.created_at).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        })}
      </div>

      <div className="text-right text-[#F5C478] font-semibold tabular-nums">
        ₹{expense.amount}
      </div>
    </div>
  );
}

export default ExpenseCard;