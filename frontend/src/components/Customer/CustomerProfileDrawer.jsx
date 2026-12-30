import { useEffect, useState, useMemo, useRef } from "react";
import DetailDrawer from "../DetailDrawer";
import { addPayment, updatePayment } from "../../services/transactionService";
import { toast } from "react-toastify";
import ConfirmDialog from "../ConfirmDialog";
import {
    deleteCustomer,
    activateLoan,
    updateCustomer,
    closeLoan,
    reopenLoan
} from "../../services/customerService";
import { getPlaces } from "../../services/placeService";
import { useLanguage } from "../../context/LanguageContext";
import { calculateDLDailyInstallment } from "../../utils/loanCalculations";
import { getIstTodayStr } from "../../utils/dateUtils";
import { getOrCreateOperationKey, clearOperationKey } from "../../utils/idempotency";


function CustomerProfileDrawer({
    open,
    onClose,
    customer,
    refreshCustomer,
    refreshCustomers,
    hasPrevCustomer,
    hasNextCustomer,
    onPrevCustomer,
    onNextCustomer
})  {
    const { t } = useLanguage();
    const [amount, setAmount] = useState("");
    const [paymentDate, setPaymentDate] = useState(() => getIstTodayStr());
    const [submittingPayment, setSubmittingPayment] = useState(false);
    const [closingLoan, setClosingLoan] = useState(false);
    const [showDeleteDialog, setShowDeleteDialog] = useState(false);
    const [showCloseLoanDialog, setShowCloseLoanDialog] = useState(false);
    const [showActivateModal, setShowActivateModal] = useState(false);
    const [activateLoanDate, setActivateLoanDate] = useState(() => getIstTodayStr());
    const [activateDueDate, setActivateDueDate] = useState("");
    const [activating, setActivating] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [places, setPlaces] = useState([]);

    const [editForm, setEditForm] = useState({
        name: "",
        phone: "",
        address: "",
        due_date: "",
        place_id: "",
        loan_amount: "",
        loan_date: ""
    });

    // Recent Payments Date Sorting & Editing State (Newest collections first by default)
    const [sortNewestFirst, setSortNewestFirst] = useState(true);
    const [editingTxId, setEditingTxId] = useState(null);
    const [editTxAmount, setEditTxAmount] = useState("");
    const [editTxDate, setEditTxDate] = useState("");
    const [savingTx, setSavingTx] = useState(false);
    const pendingOpKeysRef = useRef({});

    const sortedTransactions = useMemo(() => {
        const list = [...(customer?.transactions || [])];
        return list.sort((a, b) => {
            const dateA = a.payment_date || "";
            const dateB = b.payment_date || "";
            const cmp = dateB.localeCompare(dateA); // Positive = dateB (newer) comes before dateA (older)
            if (cmp !== 0) return sortNewestFirst ? cmp : -cmp;
            const idCmp = (b.id || 0) - (a.id || 0);
            return sortNewestFirst ? idCmp : -idCmp;
        });
    }, [customer?.transactions, sortNewestFirst]);

    function startEditTx(txn) {
        setEditingTxId(txn.id);
        setEditTxAmount(String(txn.amount_paid));
        setEditTxDate(txn.payment_date || "");
    }

    function cancelEditTx() {
        setEditingTxId(null);
        setEditTxAmount("");
        setEditTxDate("");
    }

    async function handleSaveTx(transactionId) {
        const numAmt = Number(editTxAmount);
        if (!numAmt || numAmt <= 0) {
            toast.warning("Please enter a valid payment amount.");
            return;
        }
        if (!editTxDate) {
            toast.warning("Please select a payment date.");
            return;
        }

        const updSlot = `upd_${transactionId}`;
        const updSig = JSON.stringify({ t: transactionId, a: numAmt, d: editTxDate });
        const updKey = getOrCreateOperationKey(pendingOpKeysRef, updSlot, updSig, updSlot);

        setSavingTx(true);
        try {
            await updatePayment(transactionId, {
                amount_paid: numAmt,
                payment_date: editTxDate,
                operation_key: updKey,
            });
            clearOperationKey(pendingOpKeysRef, updSlot);
            toast.success("Payment updated successfully!");
            setEditingTxId(null);
            await refreshCustomer(customer.customer_id, false);
            if (refreshCustomers) {
                await refreshCustomers();
            }
        } catch (err) {
            console.error(err);
            toast.error(err.response?.data?.detail || err.response?.data?.error || "Failed to update payment.");
        } finally {
            setSavingTx(false);
        }
    }

    useEffect(() => {
        getPlaces()
            .then((data) => {
                setPlaces(Array.isArray(data) ? data : []);
            })
            .catch((err) => {
                console.error("[CustomerProfileDrawer] getPlaces failed:", err);
                setPlaces([]);
            });
    }, []);

    useEffect(() => {

        if (customer) {

            setEditForm({
                name: customer.name || "",
                phone: customer.phone || "",
                address: customer.address || "",
                due_date: customer.due_date || "",
                place_id: customer.place_id ?? "",
                loan_amount: customer.loan_amount ?? "",
                loan_date: customer.loan_date || ""
            });

        }

    }, [customer]);

    if (!customer) {
        console.log(customer);
        console.log("Reached Quick Payment");
        return (

            <DetailDrawer
                open={open}
                onClose={onClose}
                title="Loading..."
                subtitle="Fetching customer details..."
                headers={[]}
            >

                <div className="py-20 text-center text-[#92A5BD]">

                    Loading customer...

                </div>

            </DetailDrawer>

        );

    }
    async function handlePayment() {
        if (submittingPayment) return;
        const numAmt = Number(amount);

        if (!numAmt || numAmt <= 0) {
            toast.warning("Please enter a valid amount.");
            return;
        }
        if (paymentDate > getIstTodayStr()) {
            toast.warning("Future-dated payments are not allowed.");
            return;
        }

        const paySlot = `pay_${customer.customer_id}`;
        const paySig = JSON.stringify({ c: customer.customer_id, a: numAmt, d: paymentDate });
        const payKey = getOrCreateOperationKey(pendingOpKeysRef, paySlot, paySig, paySlot);

        setSubmittingPayment(true);
        try {
            await addPayment({
                customer_id: customer.customer_id,
                amount_paid: numAmt,
                payment_date: paymentDate,
                operation_key: payKey,
            });
            clearOperationKey(pendingOpKeysRef, paySlot);

            // Reload latest customer details & background list strictly after confirmation
            await refreshCustomer(customer.customer_id, false);
            if (refreshCustomers) {
                await refreshCustomers();
            }

            setAmount("");
            setPaymentDate(getIstTodayStr());
            toast.success("Payment collected successfully!");
        } catch (error) {
            console.error(error);
            toast.error(
                error.response?.data?.detail ||
                error.response?.data?.error ||
                "Failed to collect payment."
            );
        } finally {
            setSubmittingPayment(false);
        }
    }
    async function handleDelete() {

        try {

            await deleteCustomer(customer.customer_id);

            toast.success("Customer deleted successfully!");

            await refreshCustomers();

            setShowDeleteDialog(false);

            onClose();

        } catch (error) {

            console.error(error);

            toast.error("Failed to delete customer.");

        }

    }
    async function handleCloseLoan() {
        if (closingLoan) return;
        const closeSlot = `close_${customer.customer_id}`;
        const closeKey = getOrCreateOperationKey(pendingOpKeysRef, closeSlot, String(customer.customer_id), closeSlot);
        setClosingLoan(true);
        try {
            await closeLoan(customer.customer_id, closeKey);
            clearOperationKey(pendingOpKeysRef, closeSlot);

            toast.success("Loan closed successfully!");

            setShowCloseLoanDialog(false);

            if (refreshCustomer) {
                await refreshCustomer(customer.customer_id, false);
            }

            if (refreshCustomers) {
                await refreshCustomers();
            }
        } catch (error) {
            console.error(error);
            toast.error(
                error.response?.data?.detail ||
                error.response?.data?.error ||
                "Failed to close loan."
            );
        } finally {
            setClosingLoan(false);
        }
    }

    async function handleReopenLoan() {

        const reopenSlot = `reopen_${customer.customer_id}`;
        const reopenKey = getOrCreateOperationKey(pendingOpKeysRef, reopenSlot, String(customer.customer_id), reopenSlot);
        try {

            await reopenLoan(customer.customer_id, reopenKey);
            clearOperationKey(pendingOpKeysRef, reopenSlot);

            toast.success("Loan reopened successfully!");

            if (refreshCustomer) {
                await refreshCustomer(customer.customer_id, false);
            }

            if (refreshCustomers) {
                await refreshCustomers();
            }

        } catch (error) {

            console.error(error);

            toast.error(
                error.response?.data?.detail ||
                error.response?.data?.error ||
                "Failed to reopen loan."
            );

        }

    }
    async function handleConfirmActivateLoan() {

        if (!activateLoanDate) {
            toast.warning("Please select a valid Loan Given Date.");
            return;
        }

        if (customer.type === "Furniture" && !activateDueDate) {
            toast.warning("Please select a valid Due Date.");
            return;
        }

        setActivating(true);
        try {

            const actSlot = `act_${customer.customer_id}`;
            const actBase = {
                loan_date: activateLoanDate,
                ...(customer.type === "Furniture" ? { due_date: activateDueDate } : {})
            };
            const actKey = getOrCreateOperationKey(
                pendingOpKeysRef,
                actSlot,
                JSON.stringify({ c: customer.customer_id, ...actBase }),
                actSlot
            );
            const payload = {
                ...actBase,
                operation_key: actKey,
            };

            await activateLoan(customer.customer_id, payload);
            clearOperationKey(pendingOpKeysRef, actSlot);

            toast.success("Loan activated successfully!");

            setShowActivateModal(false);

            await refreshCustomer(customer.customer_id, false);
            if (refreshCustomers) {
                await refreshCustomers();
            }

        } catch (error) {

            console.error(error);

            toast.error(
                error.response?.data?.detail ||
                error.response?.data?.error ||
                "Failed to activate loan."
            );

        } finally {
            setActivating(false);
        }

    }
    async function handleUpdateCustomer() {

        try {

            // Build explicit payload so place_id (even null) is sent to backend
            const updatePayload = {
                name:        editForm.name,
                phone:       editForm.phone,
                address:     editForm.address,
                due_date:    editForm.due_date || undefined,
                place_id:    editForm.place_id !== "" && editForm.place_id !== null && editForm.place_id !== undefined
                    ? Number(editForm.place_id)
                    : null,
                loan_amount: editForm.loan_amount !== "" && editForm.loan_amount !== null && editForm.loan_amount !== undefined
                    ? Number(editForm.loan_amount)
                    : undefined,
                loan_date:   editForm.loan_date || undefined,
            };
            const updCustSlot = `custupd_${customer.customer_id}`;
            const updCustKey = getOrCreateOperationKey(
                pendingOpKeysRef,
                updCustSlot,
                JSON.stringify({ c: customer.customer_id, ...updatePayload }),
                updCustSlot
            );
            await updateCustomer(
                customer.customer_id,
                { ...updatePayload, operation_key: updCustKey }
            );
            clearOperationKey(pendingOpKeysRef, updCustSlot);

            toast.success("Customer updated successfully!");

            setIsEditing(false);

            await refreshCustomer(customer.customer_id, false);
            if (refreshCustomers) {
                await refreshCustomers();
            }

        } catch (error) {

            console.error(error);

            toast.error(
                error.response?.data?.detail ||
                error.response?.data?.error ||
                "Failed to update customer."
            );

        }

}
    const loanAmount = customer.loan_amount || 0;

    const totalPaid = customer.total_paid || 0;

    const balance = customer.balance || 0;

    const progress =
        loanAmount > 0
            ? Math.min((totalPaid / loanAmount) * 100, 100)
            : 0;

    return (

        <DetailDrawer
            open={open}
            onClose={onClose}
            title=""
            subtitle=""
            headers={[]}
        >
    <div className="space-y-4">
        <div className="
            relative
            bg-[#182434]
            border
            border-[#2B3D52]
            rounded-2xl
            p-5
            shadow-lg
            overflow-hidden
        ">
            <div className="relative z-10 space-y-4">

            {/* Next / Previous Customer Navigation Bar */}
            {(hasPrevCustomer || hasNextCustomer) && (
                <div className="flex items-center justify-between pb-3 border-b border-[#40516A] text-xs">
                    <button
                        type="button"
                        disabled={!hasPrevCustomer}
                        onClick={onPrevCustomer}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#223347] hover:bg-[#2D3A4A] disabled:opacity-30 disabled:cursor-not-allowed text-[#C1CCDC] font-semibold transition"
                    >
                        <span>{t("customers.prev_customer")}</span>
                    </button>
                    <span className="text-[#92A5BD] font-bold text-xs bg-[#142439] px-2 py-1 rounded">
                        #{customer.customer_id}
                    </span>
                    <button
                        type="button"
                        disabled={!hasNextCustomer}
                        onClick={onNextCustomer}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#223347] hover:bg-[#2D3A4A] disabled:opacity-30 disabled:cursor-not-allowed text-[#C1CCDC] font-semibold transition"
                    >
                        <span>{t("customers.next_customer")}</span>
                    </button>
                </div>
            )}

            {/* Customer Details Header with Quick Edit button */}
            <div className="flex items-center justify-between pb-2 border-b border-[#40516A]">
                <span className="text-xs font-bold text-[#C1CCDC] uppercase tracking-wider flex items-center gap-1.5">
                    <span>👤</span>
                    <span>{t("customers.details") || "விவரங்கள்"}</span>
                </span>

                {isEditing ? (
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={handleUpdateCustomer}
                            className="flex items-center gap-1 px-3 py-1 fw-btn-gold rounded-lg text-xs font-bold shadow-md active:scale-95 transition-all cursor-pointer"
                        >
                            <span>✓</span>
                            <span>{t("customers.save") || "Save"}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setIsEditing(false);
                                setEditForm({
                                    name: customer.name || "",
                                    phone: customer.phone || "",
                                    address: customer.address || "",
                                    due_date: customer.due_date || "",
                                    place_id: customer.place_id ?? "",
                                    loan_amount: customer.loan_amount ?? "",
                                    loan_date: customer.loan_date || ""
                                });
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 bg-[#223347] hover:bg-[#2D3A4A] text-[#C1CCDC] border border-[#40516A] rounded-lg text-xs font-semibold active:scale-95 transition-all cursor-pointer"
                        >
                            <span>✕</span>
                            <span>{t("customers.cancel") || "Cancel"}</span>
                        </button>
                    </div>
                ) : (
                    <button
                        type="button"
                        onClick={() => setIsEditing(true)}
                        className="flex items-center gap-1.5 px-3 py-1 bg-[#2D3A4A] hover:bg-[#31465E] text-[#F0C979] hover:text-[#F5F7FA] border border-[#635C40]/60 rounded-lg text-xs font-bold shadow-sm active:scale-95 transition-all cursor-pointer"
                        title="Edit Customer"
                    >
                        <span>✏️</span>
                        <span>{t("customers.edit_customer") || "Edit"}</span>
                    </button>
                )}
            </div>

    {isEditing ? (

        <div className="space-y-4">

            <div>
                <label className="text-sm text-[#C1CCDC]">
                    Name
                </label>

                <input
                    type="text"
                    value={editForm.name}
                    onChange={(e) =>
                        setEditForm({
                            ...editForm,
                            name: e.target.value
                        })
                    }
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                />
            </div>

            <div>
                <label className="text-sm text-[#92A5BD]">
                    Phone
                </label>

                <input
                    type="text"
                    value={editForm.phone}
                    onChange={(e) =>
                        setEditForm({
                            ...editForm,
                            phone: e.target.value
                        })
                    }
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                />
            </div>

            <div>
                <label className="text-sm text-[#92A5BD]">
                    Address
                </label>

                <textarea
                    rows={2}
                    value={editForm.address}
                    onChange={(e) =>
                        setEditForm({
                            ...editForm,
                            address: e.target.value
                        })
                    }
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] resize-none focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                />
            </div>

            <div>
                <label className="text-sm text-[#C1CCDC]">
                    {t("customers.loan_amount")} (₹)
                </label>
                <input
                    type="number"
                    value={editForm.loan_amount}
                    onChange={(e) => {
                        setEditForm({
                            ...editForm,
                            loan_amount: e.target.value
                        });
                    }}
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all font-bold"
                    placeholder="10000"
                />
                {customer.type === "DL" && Number(editForm.loan_amount) > 0 && (
                    <div className="mt-2 text-xs bg-[#142439] border border-[#40516A] rounded-xl p-3 space-y-1.5 shadow-inner">
                        <div className="flex justify-between text-[#92A5BD]">
                            <span>தினசரி தவணை:</span>
                            <strong className="text-[#F0C979] font-semibold">₹{calculateDLDailyInstallment(editForm.loan_amount)}/நாள்</strong>
                        </div>
                        <div className="flex justify-between text-[#92A5BD]">
                            <span>கையில் கொடுப்பது:</span>
                            <strong className="text-[#92DDBA] font-semibold">
                                ₹{Number(editForm.loan_amount) - Math.round((Number(editForm.loan_amount) * 12) / 100 + 100)}
                            </strong>
                        </div>
                        <div className="flex justify-between text-[#92A5BD]">
                            <span>புதிய நிலுவை:</span>
                            <strong className="text-[#F5C478] font-semibold">
                                ₹{Math.max(0, Number(editForm.loan_amount) - (customer.total_paid || 0))}
                            </strong>
                        </div>
                    </div>
                )}
            </div>

            <div>
                <label className="text-sm text-[#C1CCDC]">
                    {t("customers.loan_date")}
                </label>
                <input
                    type="date"
                    value={editForm.loan_date}
                    onChange={(e) => {
                        const newDate = e.target.value;
                        let newDueDate = editForm.due_date;
                        if (customer.type === "DL" && newDate) {
                            try {
                                const d = new Date(newDate);
                                d.setDate(d.getDate() + 100);
                                newDueDate = d.toISOString().split("T")[0];
                            } catch {}
                        }
                        setEditForm({
                            ...editForm,
                            loan_date: newDate,
                            due_date: newDueDate
                        });
                    }}
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] color-scheme-dark focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                />
            </div>

            <div>
                <label className="text-sm text-[#92A5BD]">
                    {t("customers.due_date")}
                </label>

                <input
                    type="date"
                    value={editForm.due_date}
                    onChange={(e) =>
                        setEditForm({
                            ...editForm,
                            due_date: e.target.value
                        })
                    }
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] color-scheme-dark focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                />
            </div>

            <div>
                <label className="text-sm text-[#92A5BD]">{t("customers.place")}</label>
                <select
                    value={editForm.place_id ?? ""}
                    onChange={(e) => setEditForm({ ...editForm, place_id: e.target.value ? Number(e.target.value) : "" })}
                    className="w-full mt-1 bg-[#172536] border border-[#40516A] rounded-xl px-3.5 py-3 text-[#F5F7FA] focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                >
                    <option value="">Not Assigned</option>
                    {places.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}
                </select>
            </div>

        </div>

    ) : (

        <div className="space-y-4">

            <div className="flex justify-between items-center">
                <span className="text-[#92A5BD]">{t("customers.name")}</span>
                <span className="font-semibold text-[#F5F7FA] text-lg">{customer.name}</span>
            </div>

            <div className="flex justify-between items-center">
                <span className="text-[#92A5BD]">{t("customers.id")}</span>
                <span className="font-semibold text-[#F5F7FA] text-lg">{customer.customer_id}</span>
            </div>

            <div className="flex justify-between items-center">
                <span className="text-[#92A5BD]">{t("customers.phone")}</span>
                <span className="font-semibold text-[#F5F7FA] text-lg">{customer.phone || "-"}</span>
            </div>

            <div className="flex justify-between items-start gap-6">
                <span className="text-[#92A5BD] shrink-0">
                    {t("customers.address")}
                </span>

                <span className="text-right text-[#C1CCDC] break-words max-w-[65%]">
                    {customer.address || "-"}
                </span>
            </div>

            {customer.loan_date && (
                <div className="flex justify-between items-center">
                    <span className="text-[#92A5BD]">{t("customers.loan_date")}</span>
                    <span className="text-[#C1CCDC]">{customer.loan_date}</span>
                </div>
            )}

            <div className="flex justify-between items-center">
                <span className="text-[#92A5BD]">{t("customers.due_date")}</span>
                <span>{customer.due_date || "-"}</span>
            </div>

            <div className="flex justify-between items-center">
                <span className="text-[#92A5BD]">{t("customers.place")}</span>
                <span className="font-medium text-[#C1CCDC]">{customer.place_name || "Not Assigned"}</span>
            </div>

        </div>

    )}

    </div>
</div>

        <div className="grid grid-cols-3 gap-3">

            <div className="bg-[#142439] border border-[#2B3D52] rounded-xl py-3 px-4 text-center">
                <p className="text-xs text-[#92A5BD] font-medium">
                    {t("customers.loan_amount")}
                </p>

                <p className="text-lg lg:text-xl font-bold text-[#F5F7FA] mt-1">
                    ₹{customer.loan_amount}
                </p>
            </div>

            <div className="bg-[#142439] border border-[#2B3D52] rounded-xl py-3 px-4 text-center">
                <p className="text-xs text-[#92A5BD] font-medium">
                    {t("customers.total_paid")}
                </p>

                <p className="text-lg lg:text-xl font-bold text-[#92DDBA] mt-1">
                    ₹{customer.total_paid}
                </p>
            </div>

            <div className="bg-[#142439] border border-[#2B3D52] rounded-xl py-3 px-4 text-center">
                <p className="text-xs text-[#92A5BD] font-medium">
                    {t("customers.balance")}
                </p>

                <p className="text-lg lg:text-xl font-bold text-[#F5C478] mt-1">
                    ₹{customer.balance}
                </p>
            </div>

        </div>

        <div className="flex justify-center">

            <span
                className={`
                    inline-flex
                    items-center
                    gap-2
                    px-4
                    py-2
                    rounded-full
                    text-sm
                    font-semibold
                    ${
                        customer.is_closed
                            ? "bg-[#2D3A4A] text-[#C1CCDC] border border-[#40516A] shadow-sm"
                            : !customer.loan_given
                            ? "bg-[#352B1E] text-[#F5C478] border border-[#635C40]/60"
                            : customer.status === "OVERDUE"
                            ? "bg-[#3B2329] text-[#F09B95] border border-[#F09B95]/50"
                            : (customer.balance <= 0 || customer.ready_to_close)
                            ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/60"
                            : "bg-[#2D3A4A] text-[#92DDBA] border border-[#40516A]"
                    }
                `}
            >
                {customer.is_closed
                    ? `🔒 ${t("customers.closed")}`
                    : !customer.loan_given
                    ? `🟡 ${t("customers.pending")}`
                    : customer.status === "OVERDUE"
                    ? `🔴 ${customer.overdue_days} Days Overdue`
                    : (customer.balance <= 0 || customer.ready_to_close)
                    ? `🎉 ${t("customers.completed")}`
                    : `🟢 ${t("customers.active")}`}
            </span>

        </div>
        
        {customer.loan_given && !customer.ready_to_close && !customer.is_closed && Number(customer.balance) > 0 && (
        <div className="
            bg-[#182434]
            border
            border-[#2B3D52]
            rounded-2xl
            p-5
            shadow-lg
            space-y-4
        ">

            <h3 className="text-lg font-semibold text-[#F5F7FA]">
                💸 {t("customers.collect_payment")}
            </h3>

            {/* Amount */}

            <div>

                <label className="block text-[#C1CCDC] text-sm font-medium mb-2">
                    {t("dashboard.amount")}
                </label>

                {/* Quick Amount Buttons */}
                <div className="flex flex-wrap gap-2 mb-2.5">
                    {[50, 100, 150, 200, 250].map((amt) => (
                        <button
                            key={amt}
                            type="button"
                            onClick={() => setAmount(String(amt))}
                            className={`
                                flex-1 min-w-[52px] py-2 px-2 rounded-xl text-xs font-bold border transition-all text-center
                                ${Number(amount) === amt
                                    ? "bg-[#C49A47] text-[#22190B] border-[#40516A] shadow-md "
                                    : "bg-[#172536] text-[#C1CCDC] border-[#40516A] hover:bg-[#223347] hover:text-[#F5F7FA] active:scale-95"
                                }
                            `}
                        >
                            ₹{amt}
                        </button>
                    ))}
                </div>

                <input
                    type="number"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder={t("customers.enter_amount")}
                    className="
                        w-full
                        bg-[#172536]
                        border
                        border-[#40516A]
                        rounded-xl
                        px-4
                        py-3.5
                        text-[#F5F7FA]
                        placeholder:text-[#92A5BD]
                        focus:outline-none
                        focus:ring-2
                        focus:ring-[#F0C979]
                        focus:border-transparent
                        transition-all
                    "
                />

            </div>

            {/* Payment Date */}

            <div>

                <label className="block text-[#C1CCDC] text-sm font-medium mb-2">
                    {t("customers.payment_date")}
                </label>

                <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="
                        w-full
                        bg-[#172536]
                        border
                        border-[#40516A]
                        rounded-xl
                        px-4
                        py-3.5
                        text-[#F5F7FA]
                        color-scheme-dark
                        focus:outline-none
                        focus:ring-2
                        focus:ring-[#F0C979]
                        focus:border-transparent
                        transition-all
                    "
                />

            </div>

            {/* Button */}

            <button
                onClick={handlePayment}
                className="w-full fw-btn-gold rounded-xl py-3.5 text-sm shadow-lg cursor-pointer"
            >
                {t("customers.submit_payment")}
            </button>

        </div>
        )}

        <div className="
            bg-[#182434]
            border
            border-[#2B3D52]
            rounded-2xl
            p-5
            shadow-lg
        ">

            <h3 className="text-lg font-semibold text-[#F5F7FA] mb-3">
                📊 {t("customers.loan_progress")}
            </h3>

            <div className="flex justify-between text-sm mb-2">

                <span className="text-[#C1CCDC] font-medium">
                    ₹{totalPaid} {t("customers.paid")}
                </span>

                <span className="text-[#92DDBA] font-semibold">
                    {progress.toFixed(0)}%
                </span>

            </div>

            <div className="w-full bg-[#172536] rounded-full h-3 overflow-hidden border border-[#2B3D52]">

                <div
                    className="bg-[#F0C979] h-3 rounded-full transition-all duration-500"
                    style={{
                        width: `${progress}%`
                    }}
                />

            </div>

            <div className="flex justify-between mt-3 text-xs text-[#92A5BD]">

                <span>
                    {t("customers.loan_amount")} ₹{loanAmount}
                </span>

                <span>
                    {t("customers.balance")} ₹{balance}
                </span>

            </div>

        </div>


        {!customer.loan_given && (
        <div className="bg-[#F5C478]/10 border border-[#635C40]/60 rounded-xl py-3.5 px-4">

            <p className="text-[#F5C478] font-semibold mb-2 text-sm">
                ⚠️ Loan has not been activated yet.
            </p>

            <button
                onClick={() => {
                    setActivateLoanDate(new Date().toISOString().split("T")[0]);
                    setActivateDueDate(customer.due_date || "");
                    setShowActivateModal(true);
                }}
                className="w-full fw-btn-gold rounded-xl py-3 font-semibold text-sm cursor-pointer"
            >
                💰 Activate Loan
            </button>

        </div>

    )}
        
        {customer.loan_given && (
        <div className="
            bg-[#182434]
            border
            border-[#2B3D52]
            rounded-2xl
            p-5
            shadow-lg
        ">

            <div className="flex items-center justify-between mb-3">
                <h3 className="text-base font-semibold text-[#F5F7FA] flex items-center gap-2">
                    <span>💳</span>
                    <span>{t("customers.recent_payments")}</span>
                    <span className="text-xs bg-[#223347] text-[#C1CCDC] font-bold px-2 py-0.5 rounded-full border border-[#40516A]">
                        {sortedTransactions.length}
                    </span>
                </h3>

                {sortedTransactions.length > 1 && (
                    <button
                        type="button"
                        onClick={() => setSortNewestFirst(!sortNewestFirst)}
                        className="flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-[#223347] hover:bg-[#2D3A4A] text-[#C1CCDC] hover:text-[#F5F7FA] border border-[#40516A] transition cursor-pointer"
                        title={sortNewestFirst ? "Currently Newest First (Click for Oldest First)" : "Currently Oldest First (Click for Newest First)"}
                    >
                        <span>{sortNewestFirst ? "📅 Newest First ↓" : "📅 Oldest First ↑"}</span>
                    </button>
                )}
            </div>

            {sortedTransactions.length === 0 ? (
                <div className="text-[#92A5BD] text-sm py-2">
                    {t("customers.no_payments")}
                </div>
            ) : (
                <div className="space-y-2">
                    {sortedTransactions.map((txn, index) => {
                        const isEditingThis = editingTxId === txn.id;

                        if (isEditingThis) {
                            return (
                                <div
                                    key={txn.id || index}
                                    className="p-3 bg-[#142439] border border-[#40516A]/50 rounded-xl space-y-2.5 shadow-inner"
                                >
                                    <div className="flex items-center justify-between text-xs text-[#92DDBA] font-semibold">
                                        <span>✏️ Edit Payment</span>
                                        <span className="text-[#92A5BD] font-mono text-[10px]">#{txn.id}</span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="text-[11px] font-medium text-[#92A5BD] block mb-1">
                                                Amount (₹)
                                            </label>
                                            <input
                                                type="number"
                                                value={editTxAmount}
                                                onChange={(e) => setEditTxAmount(e.target.value)}
                                                className="w-full bg-[#172536] border border-[#40516A] rounded-lg px-2.5 py-1.5 text-[#F5F7FA] text-sm font-bold focus:outline-none focus:ring-1 focus:ring-[#F0C979]"
                                                autoFocus
                                            />
                                        </div>
                                        <div>
                                            <label className="text-[11px] font-medium text-[#92A5BD] block mb-1">
                                                Payment Date
                                            </label>
                                            <input
                                                type="date"
                                                value={editTxDate}
                                                onChange={(e) => setEditTxDate(e.target.value)}
                                                className="w-full bg-[#172536] border border-[#40516A] rounded-lg px-2.5 py-1.5 text-[#F5F7FA] text-xs color-scheme-dark focus:outline-none focus:ring-1 focus:ring-[#F0C979]"
                                            />
                                        </div>
                                    </div>
                                    <div className="flex justify-end gap-2 pt-1">
                                        <button
                                            type="button"
                                            onClick={cancelEditTx}
                                            disabled={savingTx}
                                            className="px-3 py-1 bg-[#223347] hover:bg-[#2D3A4A] text-[#C1CCDC] rounded-lg text-xs font-semibold transition cursor-pointer"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleSaveTx(txn.id)}
                                            disabled={savingTx}
                                            className="px-3.5 py-1 fw-btn-gold disabled:opacity-50 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                                        >
                                            {savingTx ? (
                                                <span className="h-3 w-3 border-2 border-[#22190B] border-t-transparent rounded-full animate-spin"></span>
                                            ) : (
                                                "✓ Save"
                                            )}
                                        </button>
                                    </div>
                                </div>
                            );
                        }

                        return (
                            <div
                                key={txn.id || index}
                                className="flex justify-between items-center py-2.5 px-3 rounded-xl bg-[#142439]/40 border border-[#2B3D52] hover:border-[#40516A] transition group"
                            >
                                <div className="flex items-center gap-3">
                                    <span className="font-bold text-[#92DDBA] text-base">
                                        ₹{txn.amount_paid}
                                    </span>
                                    <span className="text-xs text-[#92A5BD] font-medium">
                                        {txn.payment_date
                                            ? new Date(txn.payment_date).toLocaleDateString("en-IN", {
                                                  day: "2-digit",
                                                  month: "2-digit",
                                                  year: "numeric",
                                              })
                                            : "-"}
                                    </span>
                                </div>

                                {txn.id && (
                                    <button
                                        type="button"
                                        onClick={() => startEditTx(txn)}
                                        className="text-xs text-[#92A5BD] hover:text-[#F5F7FA] px-2 py-1 rounded-lg bg-[#223347] hover:bg-[#2D3A4A] border border-[#40516A] transition flex items-center gap-1 opacity-75 group-hover:opacity-100 cursor-pointer"
                                        title="Edit this payment"
                                    >
                                        <span>✏️</span>
                                        <span>Edit</span>
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
        )}
        <div className="mt-2 space-y-2">

            {customer.is_closed ? (

                <>
                    <button
                        onClick={handleReopenLoan}
                        className="w-full fw-btn-secondary rounded-xl py-3.5 text-sm font-semibold text-[#F5C478] cursor-pointer"
                    >
                        🔓 {t("customers.reopen_loan")}
                    </button>

                    <button
                        onClick={() => setShowDeleteDialog(true)}
                        className="
                            w-full
                            bg-[#223347]
                            hover:bg-rose-900/40
                            border
                            border-[#40516A]
                            hover:border-rose-700/50
                            py-2.5
                            font-medium
                            text-[#92A5BD]
                            hover:text-[#F09B95]
                            rounded-xl
                            transition-all
                            text-xs
                        "
                    >
                        🗑 {t("customers.delete_customer")}
                    </button>
                </>

            ) : (customer.ready_to_close || Number(customer.balance) <= 0) ? (

                <>
                    <button
                        onClick={() => setShowCloseLoanDialog(true)}
                        className="
                            w-full
                            bg-[#C49A47] text-[#22190B]
                            hover:bg-[#C49A47] text-[#22190B]
                            active:scale-[0.98]
                            rounded-xl
                            py-3.5
                            font-semibold
                            text-[#F5F7FA]
                            shadow-lg
                            
                            transition-all
                        "
                    >
                        ✅ {t("customers.close_loan")}
                    </button>

                    <button
                        onClick={() => setShowDeleteDialog(true)}
                        className="
                            w-full
                            bg-[#223347]
                            hover:bg-rose-900/40
                            border
                            border-[#40516A]
                            hover:border-rose-700/50
                            py-2.5
                            font-medium
                            text-[#92A5BD]
                            hover:text-[#F09B95]
                            rounded-xl
                            transition-all
                            text-xs
                        "
                    >
                        🗑 {t("customers.delete_customer")}
                    </button>
                </>

            ) : (

                <button
                    onClick={() => setShowDeleteDialog(true)}
                    className="w-full bg-[#8F3A38] hover:bg-[#A64643] border border-[#F09B95]/40 active:scale-[0.98] rounded-xl py-3.5 font-semibold text-[#F5F7FA] transition cursor-pointer"
                >
                    🗑 {t("customers.delete_customer")}
                </button>

            )}

        </div>
        <div className="mt-3">

        {isEditing ? (

            <div className="flex gap-2">

                <button
                    onClick={handleUpdateCustomer}
                    className="flex-1 fw-btn-gold py-3 rounded-xl font-semibold cursor-pointer"
                >
                    Save
                </button>

                <button
                    onClick={() => {
                        setIsEditing(false);

                        setEditForm({
                            name: customer.name || "",
                            phone: customer.phone || "",
                            address: customer.address || "",
                            due_date: customer.due_date || "",
                            place_id: customer.place_id ?? "",
                            loan_amount: customer.loan_amount ?? "",
                            loan_date: customer.loan_date || ""
                        });
                    }}
                    className="flex-1 bg-[#223347] hover:bg-[#2D3A4A] py-3 rounded-xl text-[#C1CCDC] font-semibold active:scale-[0.98] transition-all"
                >
                    Cancel
                </button>

            </div>

        ) : (

            <button
                onClick={() => setIsEditing(true)}
                className="w-full fw-btn-secondary rounded-xl py-3.5 font-semibold text-[#F0C979] cursor-pointer"
            >
                ✏️ Edit
            </button>

        )}

    </div>
    </div>
    <ConfirmDialog
        open={showDeleteDialog}
        title="Delete Customer?"
        message={
    `Deleting this customer will permanently remove:

    • Customer profile
    • Payment history
    • Transaction records

    This action cannot be undone.`
        }
        confirmText="Delete"
        cancelText="Cancel"
        onCancel={() => setShowDeleteDialog(false)}
        onConfirm={handleDelete}
    />
    <ConfirmDialog
        open={showCloseLoanDialog}
        title="Close Completed Loan?"
        message={`This customer has completed all loan payments.

Closing this loan will:
• Change status to CLOSED
• Remove customer from daily collection sheets
• KEEP all payment history and transaction records 100% safe
• KEEP all collection totals and cashbook entries accurate

Do you want to close this loan?`}
        confirmText="Yes, Close Loan"
        cancelText="Cancel"
        onCancel={() => setShowCloseLoanDialog(false)}
        onConfirm={handleCloseLoan}
    />

    {showActivateModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[100] p-4">
            <div className="relative bg-[#101A2A] rounded-2xl p-6 w-full max-w-sm mx-auto border border-[#40516A] shadow-2xl overflow-hidden">
                {/* Modal Content */}
                <div className="relative z-10 space-y-4">
                    <h2 className="text-xl font-bold text-[#F5F7FA] flex items-center gap-2">
                        💰 Activate Loan
                    </h2>

                    <p className="text-[#C1CCDC] text-sm leading-relaxed">
                        {customer.type === "Furniture"
                            ? "Enter the loan dates before activation."
                            : "Enter the date on which the loan was actually given."}
                    </p>

                    <div>
                        <label className="block text-sm font-medium text-[#C1CCDC] mb-2">
                            Loan Given Date <span className="text-[#F09B95]">*</span>
                        </label>
                        <input
                            type="date"
                            value={activateLoanDate}
                            onChange={(e) => setActivateLoanDate(e.target.value)}
                            className="w-full bg-[#172536] border border-[#40516A] rounded-xl px-4 py-3.5 text-[#F5F7FA] color-scheme-dark focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                        />
                    </div>

                    {customer.type === "Furniture" && (
                        <div>
                            <label className="block text-sm font-medium text-[#C1CCDC] mb-2">
                                Due Date <span className="text-[#F09B95]">*</span>
                            </label>
                            <input
                                type="date"
                                value={activateDueDate}
                                onChange={(e) => setActivateDueDate(e.target.value)}
                                className="w-full bg-[#172536] border border-[#40516A] rounded-xl px-4 py-3.5 text-[#F5F7FA] color-scheme-dark focus:outline-none focus:ring-2 focus:ring-[#F0C979] focus:border-transparent transition-all"
                            />
                        </div>
                    )}

                    <div className="flex justify-end gap-3 pt-4 border-t border-[#2B3D52]">
                        <button
                            type="button"
                            disabled={activating}
                            onClick={() => setShowActivateModal(false)}
                            className="px-5 py-3 rounded-xl bg-[#223347] hover:bg-[#2D3A4A] text-[#C1CCDC] font-semibold transition active:scale-[0.98] disabled:opacity-50"
                        >
                            Cancel
                        </button>

                        <button
                            type="button"
                            disabled={activating || !activateLoanDate || (customer.type === "Furniture" && !activateDueDate)}
                            onClick={handleConfirmActivateLoan}
                            className="fw-btn-gold px-5 py-3 rounded-xl text-sm font-semibold disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                        >
                            {activating ? (
                                <>
                                    <span className="h-4 w-4 border-2 border-[#22190B] border-t-transparent rounded-full animate-spin"></span>
                                    Activating...
                                </>
                            ) : (
                                "Activate Loan"
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )}
</DetailDrawer>

    );
}

export default CustomerProfileDrawer;
