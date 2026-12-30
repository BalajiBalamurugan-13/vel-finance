import { useState, useRef } from "react";
import { addInvestment } from "../../services/dashboardService";
import { toast } from "react-toastify";
import { getIstTodayStr } from "../../utils/dateUtils";
import { getOrCreateOperationKey, clearOperationKey } from "../../utils/idempotency";

function InvestmentDrawer({ open, onClose, onSuccess }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(() => getIstTodayStr());
  const [loading, setLoading] = useState(false);
  const pendingOpKeysRef = useRef({});

  if (!open) return null;

  const inputStyles = "fw-field w-full px-4 py-3 text-[15px] min-h-[44px]";
  const labelStyles = "block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5";

  async function handleSubmit() {
    if (loading) return;
    if (!amount || Number(amount) <= 0) {
      toast.error("Enter a valid investment amount");
      return;
    }
    if (!date) {
      toast.error("Investment date is required");
      return;
    }
    if (date > getIstTodayStr()) {
      toast.error("Future-dated investments are not allowed");
      return;
    }

    const payloadBase = {
      amount: Number(amount),
      note: note.trim(),
      date: date,
    };
    const invSlot = "investment_add";
    const invKey = getOrCreateOperationKey(
      pendingOpKeysRef,
      invSlot,
      JSON.stringify(payloadBase),
      "inv"
    );

    setLoading(true);
    try {
      await addInvestment({
        ...payloadBase,
        operation_key: invKey,
      });

      clearOperationKey(pendingOpKeysRef, invSlot);

      toast.success(
        `Investment of ₹${Number(amount).toLocaleString("en-IN")} recorded`
      );

      setAmount("");
      setNote("");
      setDate(getIstTodayStr());

      if (onSuccess) onSuccess();
      onClose();
    } catch (error) {
      const message =
        error.response?.data?.detail || error.response?.data?.error || "Failed to record investment";
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-black/60 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md bg-[#101A2A] border-l border-[#40516A] h-full p-5 sm:p-6 overflow-y-auto text-[#F5F7FA] shadow-2xl">
        <div className="flex justify-between items-start pb-4 mb-5 border-b border-[#2B3D52]">
          <div>
            <h2 className="text-xl font-semibold text-[#F5F7FA]">Add Investment</h2>
            <p className="text-[#92A5BD] text-xs mt-1">Record business investment</p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="h-9 w-9 grid place-items-center rounded-full border border-[#40516A] bg-[#182434] hover:bg-[#2D3A4A] text-[#C1CCDC] hover:text-[#F5F7FA] transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="bg-[#182434] border border-[#40516A] rounded-xl p-4 mb-5">
          <p className="text-xs text-[#C1CCDC] leading-relaxed">
            Investment records actual money introduced into the business and increases Available Cash.
          </p>
        </div>

        <div className="space-y-4">
          <div>
            <label className={labelStyles}>
              Amount <span className="text-[#F09B95]">*</span>
            </label>
            <input
              type="number"
              inputMode="numeric"
              placeholder="Enter investment amount"
              value={amount}
              onWheel={(e) => e.target.blur()}
              onChange={(e) => setAmount(e.target.value)}
              className={`${inputStyles} tabular-nums font-semibold`}
            />
          </div>

          <div>
            <label className={labelStyles}>Note (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Business capital"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputStyles}
            />
          </div>

          <div>
            <label className={labelStyles}>Date</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={`${inputStyles} color-scheme-dark`}
            />
          </div>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="fw-btn-gold w-full min-h-[48px] rounded-xl py-3.5 text-sm cursor-pointer flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <span className="h-4 w-4 border-2 border-[#22190B] border-t-transparent rounded-full animate-spin" />
                Recording...
              </>
            ) : (
              "Add Investment"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default InvestmentDrawer;
