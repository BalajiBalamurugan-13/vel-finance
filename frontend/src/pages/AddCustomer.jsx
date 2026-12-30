import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { addCustomer } from "../services/customerService";
import { getPlaces } from "../services/placeService";
import { toast } from "react-toastify";
import { useLanguage } from "../context/LanguageContext";
import { calculateDLDailyInstallment } from "../utils/loanCalculations";
import { getIstTodayStr } from "../utils/dateUtils";
import { getOrCreateOperationKey, clearOperationKey } from "../utils/idempotency";

function AddCustomer() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const inputStyles = "fw-field w-full px-3.5 py-3 text-[14px] min-h-[44px]";
  const labelStyles = "block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5";

  const [formData, setFormData] = useState({
    customer_id: "",
    name: "",
    phone: "",
    address: "",
    place_id: "",
    selling_price: "",
    advance_amount: "",
    interest: "",
    loan_amount: "",
    loan_date: "",
    due_date: "",
    type: "DL",
    loan_given: true,
  });
  const pendingOpKeysRef = useRef({});

  const [loading, setLoading] = useState(false);
  const [places, setPlaces] = useState([]);
  const [placesLoading, setPlacesLoading] = useState(true);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState("");

  useEffect(() => {
    getPlaces()
      .then((data) => setPlaces(data))
      .catch(() => setPlaces([]))
      .finally(() => setPlacesLoading(false));
  }, []);

  function calculateLoanDetails(loanAmount, manualInterest, advanceAmount, loanDate, type) {
    const amount = Number(loanAmount) || 0;

    let interest = 0;
    let dailyCollection = 0;
    let dueDate = "";

    if (type === "DL") {
      if (amount > 0) {
        interest = Math.round((amount * 12) / 100 + 100);
      }

      dailyCollection = calculateDLDailyInstallment(amount);

      if (loanDate) {
        const date = new Date(loanDate);
        date.setDate(date.getDate() + 100);
        dueDate = date.toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        });
      }
    } else {
      const sellingPrice = Number(loanAmount) || 0;
      const advance = Number(advanceAmount) || 0;

      interest = Number(manualInterest) || 0;

      const purchaseCost = sellingPrice > 0 ? sellingPrice - interest : 0;
      const remainingAmount = sellingPrice > 0 ? sellingPrice - advance : 0;

      return {
        interest,
        purchaseCost,
        remainingAmount,
        dailyCollection,
        dueDate,
      };
    }

    const netGiven = amount > 0 ? amount - interest : 0;

    return {
      interest,
      netGiven,
      dailyCollection,
      dueDate,
    };
  }

  const loan = calculateLoanDetails(
    formData.type === "Furniture" ? formData.selling_price : formData.loan_amount,
    formData.interest,
    formData.advance_amount,
    formData.loan_date,
    formData.type
  );

  function handleChange(e) {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
    setErrors((prev) => ({
      ...prev,
      [name]: "",
    }));
  }

  async function handleSubmit() {
    if (loading) return;
    const newErrors = {};

    // Customer ID
    if (Number(formData.customer_id) <= 0) {
      newErrors.customer_id = "Enter a valid Customer ID";
    }

    // Name
    if (!formData.name.trim()) {
      newErrors.name = "Customer Name is required";
    }

    // Phone
    if (!formData.phone.trim()) {
      newErrors.phone = "Phone Number is required";
    } else if (formData.phone.length < 10) {
      newErrors.phone = "Enter a valid 10-digit Phone Number";
    }

    // Loan Amount / Selling Price
    const enteredAmount =
      formData.type === "Furniture"
        ? Number(formData.selling_price)
        : Number(formData.loan_amount);

    if (enteredAmount <= 0) {
      if (formData.type === "Furniture") {
        newErrors.selling_price = "Selling Price must be greater than zero";
      } else {
        newErrors.loan_amount = "Loan Amount must be greater than zero";
      }
    }

    // Loan Date / Delivery Date
    if (formData.loan_given && !formData.loan_date) {
      newErrors.loan_date =
        formData.type === "DL" ? "Loan Date is required" : "Delivery Date is required";
    } else if (formData.loan_given && formData.loan_date > getIstTodayStr()) {
      newErrors.loan_date = "Future-dated disbursement is not allowed";
    }

    // Furniture Validation
    if (formData.type === "Furniture") {
      if (Number(formData.interest) <= 0) {
        newErrors.interest = "Profit must be greater than zero";
      } else if (Number(formData.interest) >= Number(formData.selling_price)) {
        newErrors.interest = "Profit cannot be greater than Selling Price";
      }

      if (formData.loan_given && !formData.due_date) {
        newErrors.due_date = "Expected Completion date is required";
      }
    }

    // Place
    if (!formData.place_id) {
      newErrors.place_id = "Place is required";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      toast.error("Please fix all form validation errors before saving");
      return;
    }

    setErrors({});
    setSubmitError("");
    setLoading(true);

    const payloadBase = {
      customer_id: Number(formData.customer_id),
      name: formData.name,
      phone: formData.phone,
      address: formData.address,
      place_id: Number(formData.place_id),
      interest: loan.interest,
      selling_price:
        formData.type === "Furniture" ? Number(formData.selling_price) : null,
      advance_amount:
        formData.type === "Furniture" ? Number(formData.advance_amount) : 0,
      loan_amount:
        formData.type === "Furniture"
          ? Number(formData.selling_price) - Number(formData.advance_amount)
          : Number(formData.loan_amount),
      loan_date: formData.loan_given ? formData.loan_date : null,
      due_date: formData.loan_given ? formData.due_date : null,
      type: formData.type,
      loan_given: formData.loan_given,
    };
    const opSlot = "customer_add";
    const opSig = JSON.stringify(payloadBase);
    const opKey = getOrCreateOperationKey(
      pendingOpKeysRef,
      opSlot,
      opSig,
      `cust_${formData.customer_id}`
    );

    try {
      await addCustomer({
        ...payloadBase,
        operation_key: opKey,
      });

      clearOperationKey(pendingOpKeysRef, opSlot);
      toast.success("Customer added successfully");
      navigate("/customers");
    } catch (error) {
      console.error(error);

      const message =
        error.response?.data?.detail ||
        error.response?.data?.error ||
        "Failed to add customer";

      setSubmitError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  const payoutAmount =
    formData.type === "Furniture"
      ? Math.max(0, (Number(loan.purchaseCost) || 0) - (Number(formData.advance_amount) || 0))
      : Number(loan.netGiven) || 0;

  return (
    <div className="max-w-[1040px] mx-auto pb-10">
      <div className="mb-5">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#92A5BD] mb-1">
          {formData.type === "Furniture"
            ? t("add_customer.type_furniture")
            : t("add_customer.type_dl")}
        </p>
        <h1 className="text-[26px] sm:text-[29px] font-semibold text-[#F5F7FA] tracking-[-0.03em] leading-tight">
          {t("add_customer.title")}
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-6 items-start">
        {/* Left: Two Clean Fieldwork Sections */}
        <div className="min-w-0 space-y-3.5">
          {/* 01 · Customer Details */}
          <section className="bg-[#182434] border border-[#2B3D52] rounded-[13px] p-4 sm:p-5">
            <h2 className="text-[14px] font-bold text-[#F5F7FA] mb-4">
              {t("fieldwork.customer_details_step", "01 · Customer details")}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelStyles}>
                  {t("add_customer.customer_id")} <span className="text-[#F09B95]">*</span>
                </label>
                <input
                  type="number"
                  onWheel={(e) => e.target.blur()}
                  inputMode="numeric"
                  name="customer_id"
                  placeholder={t("add_customer.customer_id")}
                  value={formData.customer_id}
                  onChange={handleChange}
                  className={inputStyles}
                />
                {errors.customer_id && (
                  <p className="mt-1.5 text-xs text-[#F09B95]">{errors.customer_id}</p>
                )}
              </div>

              <div>
                <label className={labelStyles}>
                  {t("add_customer.phone")} <span className="text-[#F09B95]">*</span>
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  name="phone"
                  placeholder={t("add_customer.phone")}
                  value={formData.phone}
                  onChange={(e) => {
                    const value = e.target.value.replace(/\D/g, "");
                    if (value.length <= 10) {
                      setFormData((prev) => ({ ...prev, phone: value }));
                      setErrors((prev) => ({ ...prev, phone: "" }));
                    }
                  }}
                  className={inputStyles}
                />
                {errors.phone && (
                  <p className="mt-1.5 text-xs text-[#F09B95]">{errors.phone}</p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className={labelStyles}>
                  {t("add_customer.name")} <span className="text-[#F09B95]">*</span>
                </label>
                <input
                  type="text"
                  name="name"
                  placeholder={t("add_customer.name")}
                  value={formData.name}
                  onChange={handleChange}
                  className={inputStyles}
                />
                {errors.name && (
                  <p className="mt-1.5 text-xs text-[#F09B95]">{errors.name}</p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className={labelStyles}>
                  {t("add_customer.place")} <span className="text-[#F09B95]">*</span>
                </label>
                <select
                  name="place_id"
                  value={formData.place_id}
                  onChange={handleChange}
                  disabled={placesLoading}
                  className={inputStyles}
                >
                  <option value="">
                    {placesLoading ? t("common.loading") : t("add_customer.select_place")}
                  </option>
                  {places.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {!placesLoading && places.length === 0 && (
                  <p className="mt-1.5 text-xs text-[#F5C478]">
                    No places found. Please add a place first from Manage Places.
                  </p>
                )}
                {errors.place_id && (
                  <p className="mt-1.5 text-xs text-[#F09B95]">{errors.place_id}</p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className={labelStyles}>{t("add_customer.address")}</label>
                <textarea
                  rows={2}
                  name="address"
                  placeholder={t("add_customer.address")}
                  value={formData.address}
                  onChange={handleChange}
                  className={`${inputStyles} resize-none`}
                />
              </div>
            </div>
          </section>

          {/* 02 · Loan Terms */}
          <section className="bg-[#182434] border border-[#2B3D52] rounded-[13px] p-4 sm:p-5">
            <h2 className="text-[14px] font-bold text-[#F5F7FA] mb-4">
              {t("fieldwork.loan_terms_step", "02 · Loan terms")}
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelStyles}>{t("add_customer.loan_type")}</label>
                <select
                  name="type"
                  value={formData.type}
                  onChange={handleChange}
                  className={inputStyles}
                >
                  <option value="DL">DL ({t("add_customer.type_dl")})</option>
                  <option value="Furniture">Furniture ({t("add_customer.type_furniture")})</option>
                </select>
              </div>

              {/* Loan Active Switch */}
              <div className="bg-[#182434] border border-[#2B3D52] rounded-xl px-4 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[#F5F7FA] flex items-center gap-2">
                    <span>Loan Active</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                        formData.loan_given
                          ? "bg-[#2D3A4A] text-[#92DDBA] border-[#40516A]"
                          : "bg-[#172536] text-[#92A5BD] border-[#2B3D52]"
                      }`}
                    >
                      {formData.loan_given ? "ON" : "OFF"}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#92A5BD] truncate">
                    {formData.loan_given ? "Loan is active" : "Loan not given yet"}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={formData.loan_given}
                  onClick={() =>
                    setFormData((prev) => ({ ...prev, loan_given: !prev.loan_given }))
                  }
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    formData.loan_given ? "bg-[#C49A47]" : "bg-[#2B3D52]"
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-[#F5F7FA] shadow transition ${
                      formData.loan_given ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {formData.type === "Furniture" ? (
                <>
                  <div>
                    <label className={labelStyles}>
                      {t("add_customer.selling_price", "Selling Price")} <span className="text-[#F09B95]">*</span>
                    </label>
                    <input
                      type="number"
                      onWheel={(e) => e.target.blur()}
                      inputMode="numeric"
                      name="selling_price"
                      placeholder={t("add_customer.enter_selling_price", "Enter selling price")}
                      value={formData.selling_price}
                      onChange={handleChange}
                      className={inputStyles}
                    />
                    {errors.selling_price && (
                      <p className="mt-1.5 text-xs text-[#F09B95]">{errors.selling_price}</p>
                    )}
                  </div>

                  <div>
                    <label className={labelStyles}>
                      {t("add_customer.profit_label", "Profit Margin")} <span className="text-[#F09B95]">*</span>
                    </label>
                    <input
                      type="number"
                      onWheel={(e) => e.target.blur()}
                      inputMode="numeric"
                      name="interest"
                      placeholder={t("add_customer.enter_profit", "Enter profit")}
                      value={formData.interest}
                      onChange={handleChange}
                      className={inputStyles}
                    />
                    {errors.interest && (
                      <p className="mt-1.5 text-xs text-[#F09B95]">{errors.interest}</p>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label className={labelStyles}>{t("add_customer.advance_amount", "Advance Amount")}</label>
                    <input
                      type="number"
                      onWheel={(e) => e.target.blur()}
                      inputMode="numeric"
                      name="advance_amount"
                      placeholder={t("add_customer.enter_advance", "Enter advance amount")}
                      value={formData.advance_amount}
                      onChange={handleChange}
                      className={inputStyles}
                    />
                  </div>
                </>
              ) : (
                <div className={formData.loan_given ? "" : "sm:col-span-2"}>
                  <label className={labelStyles}>
                    {t("add_customer.loan_amount")} <span className="text-[#F09B95]">*</span>
                  </label>
                  <input
                    type="number"
                    onWheel={(e) => e.target.blur()}
                    inputMode="numeric"
                    name="loan_amount"
                    placeholder="Enter loan amount"
                    value={formData.loan_amount}
                    onChange={handleChange}
                    className={inputStyles}
                  />
                  {errors.loan_amount && (
                    <p className="mt-1.5 text-xs text-[#F09B95]">{errors.loan_amount}</p>
                  )}
                </div>
              )}

              {formData.loan_given && (
                <div>
                  <label className={labelStyles}>
                    {t("add_customer.loan_date")} <span className="text-[#F09B95]">*</span>
                  </label>
                  <input
                    type="date"
                    name="loan_date"
                    value={formData.loan_date}
                    onChange={handleChange}
                    className={`${inputStyles} color-scheme-dark`}
                  />
                  {errors.loan_date && (
                    <p className="mt-1.5 text-xs text-[#F09B95]">{errors.loan_date}</p>
                  )}
                </div>
              )}

              {formData.type === "Furniture" && formData.loan_given && (
                <div className="sm:col-span-2">
                  <label className={labelStyles}>
                    {t("add_customer.due_date")} <span className="text-[#F09B95]">*</span>
                  </label>
                  <input
                    type="date"
                    name="due_date"
                    value={formData.due_date}
                    onChange={handleChange}
                    className={`${inputStyles} color-scheme-dark`}
                  />
                  {errors.due_date && (
                    <p className="mt-1.5 text-xs text-[#F09B95]">{errors.due_date}</p>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right: Fieldwork Navy & Gold Payout Summary Card */}
        <aside className="fw-review p-5 text-[#FFF5E6] lg:sticky lg:top-[88px]">
          <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#DFE9E9]">
            {formData.type === "Furniture"
              ? t("fieldwork.payout_summary", "Payout summary")
              : t("fieldwork.cash_to_disburse", "Cash to disburse")}
          </div>

          <div className="text-[34px] font-semibold text-[#F2CF86] tracking-[-0.04em] leading-tight tabular-nums mt-2 mb-5">
            ₹{Number(payoutAmount || 0).toLocaleString("en-IN")}
          </div>

          {formData.type === "DL" ? (
            <div className="divide-y divide-white/15 border-t border-white/15 text-[13px]">
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.loan_amount")}</span>
                <b className="text-[#FFF8ED] tabular-nums">
                  ₹{Number(formData.loan_amount || 0).toLocaleString("en-IN")}
                </b>
              </div>
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.interest")} (12% + ₹100)</span>
                <b className="text-[#F5C478] tabular-nums">
                  -₹{Number(loan.interest || 0).toLocaleString("en-IN")}
                </b>
              </div>
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.daily_collection")}</span>
                <b className="text-[#92DDBA] tabular-nums">
                  ₹{Number(loan.dailyCollection || 0).toLocaleString("en-IN")}/day
                </b>
              </div>
              {formData.loan_given && (
                <div className="flex justify-between py-2.5 gap-2">
                  <span className="text-[#DFE9E9]">{t("add_customer.due_date")}</span>
                  <b className="text-[#FFF8ED] tabular-nums">{loan.dueDate || "-"}</b>
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-white/15 border-t border-white/15 text-[13px]">
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.purchase_cost", "Purchase Cost")}</span>
                <b className="text-[#FFF8ED] tabular-nums">
                  ₹{Number(loan.purchaseCost || 0).toLocaleString("en-IN")}
                </b>
              </div>
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.advance_amount", "Advance Amount")}</span>
                <b className="text-[#92DDBA] tabular-nums">
                  ₹{Number(formData.advance_amount || 0).toLocaleString("en-IN")}
                </b>
              </div>
              <div className="flex justify-between py-2.5 gap-2">
                <span className="text-[#DFE9E9]">{t("add_customer.remaining_amount", "Remaining Balance")}</span>
                <b className="text-[#F2CF86] tabular-nums">
                  ₹{Number(loan.remainingAmount || 0).toLocaleString("en-IN")}
                </b>
              </div>
              {formData.loan_given && (
                <div className="flex justify-between py-2.5 gap-2">
                  <span className="text-[#DFE9E9]">{t("add_customer.due_date")}</span>
                  <b className="text-[#FFF8ED] tabular-nums">{formData.due_date || "-"}</b>
                </div>
              )}
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-[#F09B95]/50 bg-[#3B2329] p-3 text-xs text-[#F5C2BE]"
            >
              {submitError}
            </div>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading}
            className="fw-btn-gold w-full min-h-[48px] rounded-xl mt-5 px-4 py-3 text-[14px] cursor-pointer flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <span className="h-4 w-4 border-2 border-[#22190B] border-t-transparent rounded-full animate-spin" />
                {t("add_customer.saving")}
              </>
            ) : (
              t("add_customer.submit")
            )}
          </button>
        </aside>
      </div>
    </div>
  );
}

export default AddCustomer;