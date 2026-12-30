import { useState, useRef } from "react";
import { toast } from "react-toastify";
import { addExpense } from "../services/expenseService";
import { useLanguage } from "../context/LanguageContext";
import { getIstTodayStr } from "../utils/dateUtils";
import { getOrCreateOperationKey, clearOperationKey } from "../utils/idempotency";

function AddExpense() {
  const { t } = useLanguage();
  const inputStyles = "fw-field w-full px-4 py-3 text-[15px] min-h-[44px]";
  const labelStyles = "block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5";
  const today = getIstTodayStr();
  const [formData, setFormData] = useState({
    amount: "",
    note: "",
    date: today,
  });
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const pendingOpKeysRef = useRef({});

  function handleChange(e) {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
    setErrors((prev) => ({
      ...prev,
      [name]: "",
    }));
  }

  async function handleSubmit() {
    if (submitting) return;
    const newErrors = {};

    if (Number(formData.amount) <= 0) {
      newErrors.amount = "Please enter a valid expense amount";
    }

    if (!formData.note.trim()) {
      newErrors.note = "Expense description note is required";
    }

    if (formData.date > getIstTodayStr()) {
      newErrors.date = "Future-dated expenses are not allowed";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      toast.error("Please fill in all required fields correctly");
      return;
    }

    setErrors({});
    setSubmitting(true);

    const payloadBase = {
      amount: Number(formData.amount),
      note: formData.note.trim(),
      date: formData.date,
    };
    const opSlot = "expense_add";
    const opSig = JSON.stringify(payloadBase);
    const opKey = getOrCreateOperationKey(pendingOpKeysRef, opSlot, opSig, "exp");

    try {
      await addExpense({
        ...payloadBase,
        operation_key: opKey,
      });

      clearOperationKey(pendingOpKeysRef, opSlot);
      toast.success(`Expense added ₹${formData.amount}`);

      setFormData({
        amount: "",
        note: "",
        date: getIstTodayStr(),
      });
    } catch (error) {
      console.error(error);
      const msg = error?.response?.data?.detail || error?.response?.data?.error || "Failed to add expense";
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-xl mx-auto pb-10">
      <div className="mb-6">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD] mb-1">
          {t("fieldwork.management", "Management")}
        </p>
        <h1 className="text-[26px] sm:text-[29px] font-semibold text-[#F5F7FA] tracking-[-0.03em]">
          {t("expenses.title")}
        </h1>
        <p className="text-[#C1CCDC] mt-1 text-xs sm:text-[13px]">
          {t("expenses.subtitle")}
        </p>
      </div>

      <div className="fw-card p-5 sm:p-6 space-y-5">
        <div>
          <label className={labelStyles}>
            {t("expenses.expense_date")} <span className="text-[#F09B95]">*</span>
          </label>
          <input
            type="date"
            value={formData.date}
            onChange={(e) =>
              setFormData({
                ...formData,
                date: e.target.value,
              })
            }
            className={`${inputStyles} color-scheme-dark`}
          />
          {errors.date && (
            <p className="mt-1.5 text-xs font-medium text-[#F09B95]">{errors.date}</p>
          )}
        </div>

        <div>
          <label className={labelStyles}>
            {t("expenses.expense_amount")} <span className="text-[#F09B95]">*</span>
          </label>
          <input
            type="number"
            inputMode="numeric"
            onWheel={(e) => e.target.blur()}
            name="amount"
            placeholder={t("expenses.expense_amount")}
            value={formData.amount}
            onChange={handleChange}
            className={`${inputStyles} tabular-nums font-semibold`}
          />
          {errors.amount && (
            <p className="mt-1.5 text-xs font-medium text-[#F09B95]">{errors.amount}</p>
          )}
        </div>

        <div>
          <label className={labelStyles}>
            {t("expenses.expense_note")} <span className="text-[#F09B95]">*</span>
          </label>
          <textarea
            rows={3}
            name="note"
            placeholder={t("expenses.expense_note")}
            value={formData.note}
            onChange={handleChange}
            className={`${inputStyles} resize-none`}
          />
          {errors.note && (
            <p className="mt-1.5 text-xs font-medium text-[#F09B95]">{errors.note}</p>
          )}
        </div>

        <button
          type="button"
          onClick={handleSubmit}
          disabled={submitting}
          className="fw-btn-gold w-full min-h-[48px] rounded-xl py-3.5 text-[14px] cursor-pointer"
        >
          {submitting ? t("common.loading") : t("expenses.add_btn")}
        </button>
      </div>
    </div>
  );
}

export default AddExpense;