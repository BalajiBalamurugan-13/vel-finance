function ConfirmDialog({
  open,
  title,
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  onConfirm,
  onCancel,
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-center justify-center z-[100] p-4">
      <div className="bg-[#101A2A] rounded-[20px] p-6 w-full max-w-sm mx-auto border border-[#40516A] shadow-2xl space-y-4">
        <h2 className="text-lg font-semibold text-[#F5F7FA] tracking-tight">
          {title}
        </h2>

        <p className="text-[#C1CCDC] text-sm leading-relaxed whitespace-pre-line">
          {message}
        </p>

        <div className="flex justify-end gap-2.5 pt-4 border-t border-[#2B3D52]">
          <button
            type="button"
            onClick={onCancel}
            className="fw-btn-secondary px-4 py-2.5 rounded-xl text-sm cursor-pointer"
          >
            {cancelText}
          </button>

          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2.5 rounded-xl bg-[#8F3A38] hover:bg-[#A64643] border border-[#F09B95]/40 text-[#F5F7FA] text-sm font-semibold transition active:scale-[0.98] cursor-pointer"
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmDialog;