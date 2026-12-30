"""
Pure validation, unambiguous legacy matching, and RPC error-mapping helpers
for VEL Finance DL financial write safety (Requirement 3).
"""
from datetime import date
from typing import Optional
from fastapi import HTTPException


class WriteSafetyError(ValueError):
    """Domain validation or safety conflict error."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def validate_operation_key(operation_key: Optional[str]) -> str:
    """Require a non-blank idempotency key (<= 200 chars) for every R3 mutation."""
    key = (operation_key or "").strip() if isinstance(operation_key, str) else ""
    if not key:
        raise WriteSafetyError("A non-blank operation_key is required for this financial operation.", 400)
    if len(key) > 200:
        raise WriteSafetyError("operation_key must not exceed 200 characters.", 400)
    return key


def validate_positive_int(value, field_name: str = "Amount") -> int:
    if value is None or isinstance(value, bool):
        raise WriteSafetyError(f"{field_name} must be a positive integer.", 400)
    try:
        num = int(value)
        if float(value) != num:
            raise WriteSafetyError(f"{field_name} must be a whole number.", 400)
    except (ValueError, TypeError):
        raise WriteSafetyError(f"{field_name} must be a valid number.", 400)
    if num <= 0:
        raise WriteSafetyError(f"{field_name} must be greater than zero.", 400)
    return num


def validate_business_date(raw_date: Optional[str], today_ist: date, field_name: str = "Date") -> str:
    if not raw_date or not str(raw_date).strip():
        raise WriteSafetyError(f"{field_name} is required.", 400)
    s = str(raw_date).strip()[:10]
    try:
        parsed = date.fromisoformat(s)
    except ValueError:
        raise WriteSafetyError(f"Invalid {field_name} format. Use YYYY-MM-DD.", 400)
    if parsed > today_ist:
        raise WriteSafetyError(
            f"Future-dated {field_name.lower()} ({parsed.isoformat()}) is not allowed (IST today: {today_ist.isoformat()}).",
            400,
        )
    return parsed.isoformat()


def validate_payment_not_before_disbursement(payment_date: str, loan_date: Optional[str]) -> None:
    if not loan_date or not str(loan_date).strip():
        raise WriteSafetyError("Loan disbursement date is missing.", 409)
    pdate = date.fromisoformat(str(payment_date).strip()[:10])
    ldate = date.fromisoformat(str(loan_date).strip()[:10])
    if pdate < ldate:
        raise WriteSafetyError(
            f"Payment date ({pdate.isoformat()}) cannot be earlier than disbursement date ({ldate.isoformat()}).",
            400,
        )


def validate_payment_against_balance(
    amount_paid: int,
    loan_amount: int,
    existing_paid: int,
    is_closed: bool = False,
    loan_given: bool = True,
    payment_date: Optional[str] = None,
    loan_date: Optional[str] = None,
) -> int:
    validate_positive_int(amount_paid, "Payment amount")
    if not loan_given:
        raise WriteSafetyError("Loan is not activated yet.", 409)
    if payment_date is not None and loan_date is not None:
        validate_payment_not_before_disbursement(payment_date, loan_date)
    if is_closed:
        raise WriteSafetyError("Loan is closed. Reopen before recording or editing payments.", 409)
    remaining = int(loan_amount or 0) - int(existing_paid or 0)
    if remaining <= 0:
        raise WriteSafetyError("Loan is already fully repaid.", 409)
    if amount_paid > remaining:
        raise WriteSafetyError(
            f"Payment amount (₹{amount_paid}) exceeds remaining contractual balance (₹{remaining}).",
            400,
        )
    return remaining - amount_paid


def validate_manual_close_eligibility(
    loan_given: bool,
    loan_amount: int,
    as_of_paid: int,
    loan_date: Optional[str] = None,
    today_ist: Optional[date] = None,
    future_paid: int = 0,
) -> None:
    if not loan_given:
        raise WriteSafetyError("Pending loan cannot be closed before disbursement.", 409)
    if today_ist is not None:
        if not loan_date or not str(loan_date).strip():
            raise WriteSafetyError("Loan disbursement date is missing.", 409)
        ld = date.fromisoformat(str(loan_date).strip()[:10])
        if ld > today_ist:
            raise WriteSafetyError(
                f"Loan has a future disbursement date ({ld.isoformat()} > {today_ist.isoformat()}).",
                409,
            )
    if int(loan_amount or 0) <= 0:
        raise WriteSafetyError("Loan has an invalid contractual loan amount.", 409)
    balance = int(loan_amount or 0) - int(as_of_paid or 0)
    if balance > 0:
        if future_paid > 0:
            raise WriteSafetyError(
                f"Loan cannot be closed with unpaid as-of balance ₹{balance} (₹{future_paid} in future-dated receipts excluded).",
                409,
            )
        raise WriteSafetyError(
            f"Loan cannot be closed with unpaid balance ₹{balance}. Full repayment is required.",
            409,
        )


def preserve_dl_book_charge(old_loan_amount: int, old_interest: int) -> int:
    """Preserve a DL loan's original stored book charge tier (₹50 vs ₹100)."""
    old_amt = int(old_loan_amount or 0)
    old_intr = int(old_interest or 0)
    expected_12 = int((old_amt * 12) / 100)
    book_charge = old_intr - expected_12
    if book_charge not in (50, 100):
        raise WriteSafetyError(
            f"Cannot preserve DL book fee tier (stored interest={old_intr}, expected 12%={expected_12}).",
            409,
        )
    return book_charge


def validate_dl_terms(loan_amount: int, loan_date: Optional[str], loan_given: bool, today_ist: date) -> dict:
    validate_positive_int(loan_amount, "Loan amount")
    interest = int((loan_amount * 12) / 100) + 100
    net_given = loan_amount - interest
    if net_given <= 0:
        raise WriteSafetyError("Net disbursement must be greater than zero.", 400)
    if loan_given:
        ld_str = validate_business_date(loan_date, today_ist, "Loan date")
    else:
        ld_str = None
    return {"loan_amount": loan_amount, "interest": interest, "net_given": net_given, "loan_date": ld_str}


def validate_furniture_terms(
    selling_price: Optional[int],
    advance_amount: int,
    interest: int,
    loan_date: Optional[str],
    due_date: Optional[str],
    loan_given: bool,
    today_ist: date,
) -> dict:
    """
    Furniture accounting model:
      - loan_amount   = selling_price - advance_amount (customer remaining repayment)
      - purchase_cost = selling_price - interest       (cashbook 'purchase' debit)
      - advance_amount                                 (cashbook 'advance' credit when > 0)
      - net_given     = purchase_cost - advance_amount (= loan_amount - interest, net cash deployed)
    Example: SP=10000, advance=3000, margin=2000 =>
      loan_amount=7000, purchase_cost=8000, advance=3000, net_given=5000, net cash=-5000.
    """
    sp = validate_positive_int(selling_price, "Selling price")
    adv = int(advance_amount or 0)
    if adv < 0 or adv >= sp:
        raise WriteSafetyError("Advance amount must be >= 0 and less than selling price.", 400)
    loan_amount = sp - adv
    intr = validate_positive_int(interest, "Profit / margin")
    if intr >= loan_amount:
        raise WriteSafetyError("Profit cannot be greater than or equal to remaining amount (selling price - advance).", 400)
    purchase_cost = sp - intr
    net_given = purchase_cost - adv
    if purchase_cost <= 0 or net_given <= 0:
        raise WriteSafetyError("Purchase cost and net capital deployed must be greater than zero.", 400)
    ld_str = None
    dd_str = None
    if loan_given:
        ld_str = validate_business_date(loan_date, today_ist, "Delivery date")
        if not due_date or not str(due_date).strip():
            raise WriteSafetyError("Expected completion / due date is required for Furniture.", 400)
        dd_s = str(due_date).strip()[:10]
        try:
            dd_obj = date.fromisoformat(dd_s)
        except ValueError:
            raise WriteSafetyError("Invalid due date format. Use YYYY-MM-DD.", 400)
        if dd_obj < date.fromisoformat(ld_str):
            raise WriteSafetyError("Due date cannot be earlier than delivery date.", 400)
        dd_str = dd_obj.isoformat()
    return {
        "selling_price": sp,
        "advance_amount": adv,
        "loan_amount": loan_amount,
        "interest": intr,
        "purchase_cost": purchase_cost,
        "net_given": net_given,
        "loan_date": ld_str,
        "due_date": dd_str,
    }


def find_unambiguous_cashbook_match(
    cashbook_rows: list[dict],
    transaction_id: int,
    customer_id: int,
    old_date: str,
    old_amount: int,
    transaction_rows: Optional[list[dict]] = None,
) -> dict:
    """
    Match cashbook row strictly by exact `transaction_id` first AND verify that
    type, source, reference_id, date, and amount all match the transaction.

    For legacy rows where `transaction_id` is NULL, require EXACTLY 1 match on
    BOTH the unlinked cashbook side AND (when provided) the unlinked transactions
    side on (customer_id, payment_date[:10], amount_paid). Fail safely on 0 or >1
    matches on either side rather than modifying/deleting the wrong ledger row.
    """
    old_d = str(old_date or "")[:10]
    ref = str(customer_id)
    amt = int(old_amount)

    linked = [r for r in cashbook_rows if r.get("transaction_id") == transaction_id]
    if len(linked) > 1:
        raise WriteSafetyError(
            f"Ambiguous linked cashbook rows ({len(linked)}) for transaction #{transaction_id}.",
            409,
        )
    if len(linked) == 1:
        row = linked[0]
        if (
            row.get("type") != "credit"
            or row.get("source") != "collection"
            or str(row.get("reference_id")) != ref
            or str(row.get("date") or "")[:10] != old_d
            or int(row.get("amount") or 0) != amt
        ):
            raise WriteSafetyError(
                f"Linked cashbook row #{row.get('id')} does not match transaction #{transaction_id} (type/source/customer/amount/date mismatch).",
                409,
            )
        return row

    # Two-sided legacy ambiguity check
    if transaction_rows is not None:
        linked_tx_ids = {r.get("transaction_id") for r in cashbook_rows if r.get("transaction_id") is not None}
        matching_unlinked_txns = [
            t for t in transaction_rows
            if t.get("id") not in linked_tx_ids
            and int(t.get("customer_id") or 0) == int(customer_id)
            and str(t.get("payment_date") or "")[:10] == old_d
            and int(t.get("amount_paid") or 0) == amt
        ]
        if len(matching_unlinked_txns) != 1:
            raise WriteSafetyError(
                f"Ambiguous legacy match for transaction #{transaction_id} ({len(matching_unlinked_txns)} unlinked matching transactions); operation aborted safely.",
                409,
            )

    legacy = [
        r for r in cashbook_rows
        if r.get("transaction_id") is None
        and r.get("type") == "credit"
        and r.get("source") == "collection"
        and str(r.get("reference_id")) == ref
        and str(r.get("date") or "")[:10] == old_d
        and int(r.get("amount") or 0) == amt
    ]
    if len(legacy) == 0:
        raise WriteSafetyError(
            f"No matching cashbook entry found for legacy transaction #{transaction_id}; operation aborted safely.",
            409,
        )
    if len(legacy) > 1:
        raise WriteSafetyError(
            f"Ambiguous legacy cashbook match ({len(legacy)} rows) for transaction #{transaction_id}; operation aborted safely.",
            409,
        )
    return legacy[0]


def verify_disbursement_cashbook_match(
    cashbook_rows: list[dict],
    customer_id: int,
    expected_source: str,
    expected_type: str,
    expected_amount: int,
    expected_date: Optional[str],
) -> dict:
    """
    Strictly verify a historical disbursement/advance cashbook row on
    source, reference_id (customer), type, amount, AND date (YYYY-MM-DD).
    Reject missing, duplicate, or mismatched rows rather than silently rewriting.
    """
    if not expected_date or not str(expected_date).strip():
        raise WriteSafetyError(
            f"Stored loan_date is missing for customer #{customer_id}; historical {expected_source} entry cannot be verified safely.",
            409,
        )
    exp_d = str(expected_date).strip()[:10]
    ref = str(customer_id)
    matches = [
        r for r in cashbook_rows
        if r.get("source") == expected_source and str(r.get("reference_id")) == ref
    ]
    if len(matches) != 1:
        raise WriteSafetyError(
            f"Expected exactly 1 {expected_source} cashbook row for customer #{customer_id}, found {len(matches)}.",
            409,
        )
    row = matches[0]
    row_d = str(row.get("date") or "")[:10]
    if (
        row.get("type") != expected_type
        or row.get("source") != expected_source
        or str(row.get("reference_id")) != ref
        or int(row.get("amount") or 0) != int(expected_amount)
        or row_d != exp_d
    ):
        raise WriteSafetyError(
            f"Historical {expected_source} cashbook row #{row.get('id')} (type={row.get('type')}, amount={row.get('amount')}, date={row_d}) does not match customer #{customer_id} ({expected_type}, {expected_amount}, {exp_d}).",
            409,
        )
    return row


def raise_http_from_rpc_error(exc: Exception) -> None:
    msg = str(exc)
    upper = msg.upper()
    if "NOT_FOUND:" in upper:
        raise HTTPException(status_code=404, detail=msg)
    if "CONFLICT:" in upper:
        raise HTTPException(status_code=409, detail=msg)
    if "VALIDATION:" in upper:
        raise HTTPException(status_code=400, detail=msg)
    raise HTTPException(status_code=500, detail=msg)
