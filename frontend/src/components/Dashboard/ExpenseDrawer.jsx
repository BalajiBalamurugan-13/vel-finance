import { useMemo, useState } from "react";
import DetailDrawer from "../DetailDrawer";
import ExpenseCard from "../ExpenseCard";
import { useLanguage } from "../../context/LanguageContext";

function ExpenseDrawer({
    open,
    onClose,
    expenses
}) {
    const { t } = useLanguage();
    const today = new Date().toLocaleDateString("en-IN", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
    });
    const [search, setSearch] = useState("");
    const totalExpense = (expenses || []).reduce(
        (sum, expense) => sum + (expense.amount || 0),
        0
    );
    const subtitle = `${today} • 🧾 ${(expenses || []).length} ${t("dashboard.expenses")} • 💸 ₹${totalExpense.toLocaleString("en-IN")}`;


    const filteredExpenses = useMemo(() => {
        const query = search.toLowerCase().trim();
        if (!query) return expenses || [];

        return (expenses || []).filter((expense) =>
            (expense.note || "").toLowerCase().includes(query)
        );

    }, [expenses, search]);

    return (
        <DetailDrawer
            open={open}
            onClose={onClose}
            title={t("expenses.today_expenses")}
            subtitle={subtitle}
            headers={[]}
        >

      <div className="mb-4">
        <input
          type="text"
          placeholder="Search by note..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="fw-field w-full px-4 py-2.5 text-sm"
        />
      </div>
      <div
        className="grid gap-2 px-1 pb-2 border-b border-[#2B3D52] text-[10px] font-semibold text-[#92A5BD] uppercase tracking-wider"
        style={{ gridTemplateColumns: "50px 1fr 78px 80px" }}
      >
        <div>ID</div>
        <div>{t("dashboard.note")}</div>
        <div>{t("dashboard.time")}</div>
        <div className="text-right">{t("dashboard.amount")}</div>
      </div>

      {filteredExpenses.length === 0 ? (
        <div className="text-center text-[#92A5BD] py-10 text-sm">
          {t("dashboard.no_expenses_yet")}
        </div>
      ) : (
        filteredExpenses.map((expense) => (
          <ExpenseCard key={expense.id} expense={expense} />
        ))
      )}

        </DetailDrawer>
    );
}

export default ExpenseDrawer;