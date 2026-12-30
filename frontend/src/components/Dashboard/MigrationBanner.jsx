import { useState } from "react";
import { completeMigration } from "../../services/dashboardService";
import { toast } from "react-toastify";
import ConfirmDialog from "../ConfirmDialog";

function MigrationBanner({ onMigrationComplete, currentBalance }) {
  const [showConfirm, setShowConfirm] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleConfirm() {
    setLoading(true);
    try {
      await completeMigration();
      toast.success("Initial migration completed successfully!");
      setShowConfirm(false);
      if (onMigrationComplete) onMigrationComplete();
    } catch (error) {
      const message =
        error.response?.data?.detail || "Migration failed. Please try again.";
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  const formattedBalance = currentBalance != null
    ? `₹${Math.abs(currentBalance).toLocaleString("en-IN")}`
    : "...";

  const confirmMessage =
    `This action will finalize the initial customer migration.\n\n` +
    `What happens:\n` +
    `• All existing customer data will be preserved as-is.\n` +
    `• Customer balances, IDs, and collection records remain unchanged.\n` +
    `• Available Cash will be reset to ₹0 as the operational starting point.\n` +
    `• Future loans, collections, and expenses will follow normal accounting.\n\n` +
    `Current distorted balance: ${currentBalance < 0 ? "-" : ""}${formattedBalance}\n\n` +
    `This action cannot be undone. Only proceed if all existing customers have been migrated and their balances verified.`;

  return (
    <>
      <div className="bg-[#2E281B] border border-[#635C40] rounded-[18px] p-5 mb-6">
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-[#F5C478]">
              Migration In Progress
            </h3>

            <p className="text-[#C1CCDC] text-sm mt-2 leading-relaxed">
              Existing customers are being migrated from the physical notebook.
              Available Cash is currently showing a distorted value because
              the system is counting historical loans as current cash outflows.
            </p>

            <button
              type="button"
              onClick={() => setShowConfirm(true)}
              disabled={loading}
              className="fw-btn-gold mt-4 px-5 py-2.5 rounded-xl text-sm cursor-pointer"
            >
              Complete Initial Migration
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={showConfirm}
        title="Complete Initial Migration"
        message={confirmMessage}
        confirmText={loading ? "Processing..." : "Yes, Complete Migration"}
        cancelText="Cancel"
        onConfirm={handleConfirm}
        onCancel={() => !loading && setShowConfirm(false)}
      />
    </>
  );
}

export default MigrationBanner;
