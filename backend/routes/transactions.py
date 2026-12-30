from fastapi import APIRouter, HTTPException, Query
from typing import Optional
import httpx
import json
import math
from backend.db import supabase
from backend.schemas import TransactionCreate, InvestmentCreate, TransactionUpdate
from datetime import date, datetime, timedelta, timezone
from time import perf_counter
from backend.routes.customers import get_closed_customer_ids
from backend.routes.places import get_place_sessions
from backend.services.write_safety import (
    WriteSafetyError,
    validate_operation_key,
    validate_positive_int,
    validate_business_date,
    raise_http_from_rpc_error,
)
from backend.services.perf_cache import (
    get_cached_app_settings,
    get_cached_cashbook,
    get_cached_customers,
    get_cached_expenses,
    get_cached_places,
    get_cached_transactions,
    invalidate_financial_caches,
)


# Indian Standard Time (IST, UTC+5:30) for accurate midnight rollover in production
IST = timezone(timedelta(hours=5, minutes=30))


def get_ist_today() -> date:
    """Returns today's date in Indian Standard Time (IST, UTC+5:30)."""
    return datetime.now(IST).date()


def get_ist_today_str() -> str:
    """Returns today's date string YYYY-MM-DD in Indian Standard Time (IST)."""
    return datetime.now(IST).strftime("%Y-%m-%d")


def resolve_date_str(d: Optional[str] = None) -> str:
    """Safely validates and extracts YYYY-MM-DD date string, defaulting to IST today."""
    if isinstance(d, str) and len(d.strip()) == 10:
        return d.strip()
    return get_ist_today_str()


router = APIRouter(prefix="/transactions", tags=["Transactions"])


def calculate_dl_daily_installment(loan_amount) -> int:
    """
    Tiered DL Daily Collection Rule:
    - <= 0: 0
    - ₹1 to ₹5,000: Flat ₹50 / day
    - ₹5,001 to ₹10,000: Flat ₹100 / day
    - > ₹10,000: round(amount / 100)
    """
    try:
        amt = float(loan_amount or 0)
    except (ValueError, TypeError):
        return 0
    if amt <= 0:
        return 0
    if amt <= 5000:
        return 50
    elif amt <= 10000:
        return 100
    else:
        return round(amt / 100)


@router.post("/add")
def add_transaction(data: TransactionCreate):
    today_ist = get_ist_today()
    try:
        op_key = validate_operation_key(data.operation_key)
        amt = validate_positive_int(data.amount_paid, "Payment amount")
        pdate = validate_business_date(data.payment_date, today_ist, "Payment date")
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_add_payment",
            {
                "p_customer_id": data.customer_id,
                "p_amount_paid": amt,
                "p_payment_date": pdate,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Payment transaction returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)


@router.get("/customer/{customer_id}")
def get_customer_balance(customer_id: int):
    # 1. Get customer from shared snapshot (invalidated on every write)
    customer = next(
        (c for c in get_cached_customers(supabase) if c.get("customer_id") == customer_id),
        None,
    )
    if not customer:
        return {"error": "Customer not found"}

    place_info = customer.get("places") or {}

    # 2. Get customer's transactions (newest first)
    transactions = [
        {
            "id": t.get("id"),
            "amount_paid": t.get("amount_paid"),
            "payment_date": t.get("payment_date"),
            "created_at": t.get("created_at"),
        }
        for t in get_cached_transactions(supabase)
        if t.get("customer_id") == customer_id
    ]
    transactions.sort(key=lambda t: (t.get("payment_date") or "", t.get("id") or 0), reverse=True)

    # 3. Total paid (SAFE)
    total_paid = sum(t.get("amount_paid", 0) or 0 for t in transactions)

    # 4. Balance
    balance = (customer.get("loan_amount") or 0) - total_paid

    # 5. Overdue calculation
    today = get_ist_today()

    due_date_raw = customer.get("due_date")

    if due_date_raw:
        try:
            if isinstance(due_date_raw, str):
                due_date = date.fromisoformat(due_date_raw)
            else:
                due_date = due_date_raw
        except:
            due_date = None
    else:
        due_date = None

    closed_ids = get_closed_customer_ids()
    is_closed = customer_id in closed_ids

    if is_closed:
        overdue_days = 0
        status = "CLOSED"
    elif not customer.get("loan_given", True):
        overdue_days = 0
        status = "PENDING"
    elif balance <= 0 or customer.get("ready_to_close"):
        overdue_days = 0
        status = "COMPLETED"
    elif due_date and today > due_date:
        overdue_days = (today - due_date).days
        status = "OVERDUE"
    else:
        overdue_days = 0
        status = "ON TIME"

    return {
    "customer_id": customer_id,
    "name": customer.get("name"),
    "phone": customer.get("phone"),
    "address": customer.get("address"),
    "interest": customer.get("interest"),
    "type": customer.get("type"),
    "loan_given": customer.get("loan_given"),
    "ready_to_close": customer.get("ready_to_close") or is_closed or (balance <= 0),
    "is_closed": is_closed,
    "loan_amount": customer.get("loan_amount"),
    "net_given": customer.get("net_given"),
    "loan_date": customer.get("loan_date"),
    "due_date": customer.get("due_date"),
    "place_id": customer.get("place_id"),
    "place_name": place_info.get("name"),
    "place_priority": place_info.get("priority"),
    "total_paid": total_paid,
    "balance": balance,
    "status": status,
    "overdue_days": overdue_days,
    "transactions": transactions
}

def _get_excluded_historical_context(selected_date: str) -> dict:
    """
    Identify exact unresolved historical entries excluded by the active cash checkpoint
    on `selected_date` without hardcoding IDs/amounts, without ever guessing among
    ambiguous candidates, and without hiding genuine new entries.

    - Cashbook IDs come strictly from `checkpoint["unresolved_excluded_cashbook_ids"]`.
    - For expense detail matching:
        1. Prefer exact linkage (`expense_id` or numeric `reference_id` matching `expenses.id`).
        2. For legacy unlinked expense rows, exclude ONLY when there is a single unique
           pre-checkpoint candidate (`created_at[:10] <= checkpoint_date`) with matching
           `(date, amount)`. If 0 or >1 candidates match, do NOT guess; flag
           `expense_detail_ambiguous=True` while leaving cash totals unchanged.
    - For loan/purchase detail matching: exclude only when matched by exact `reference_id`
      AND no non-excluded `loan`/`purchase` cashbook row exists for that same customer on
      `selected_date`.
    """
    empty = {
        "excluded_cb_ids": set(),
        "excluded_expense_ids": set(),
        "excluded_loan_refs": set(),
        "expense_detail_ambiguous": False,
        "expense_detail_warning": None,
    }
    checkpoint = get_cash_checkpoint()
    if not checkpoint:
        return empty

    cp_date = str(checkpoint.get("checkpoint_date") or "")[:10]
    if not cp_date or selected_date < cp_date:
        return empty

    excluded_cb_ids = {int(x) for x in (checkpoint.get("unresolved_excluded_cashbook_ids") or [])}
    if not excluded_cb_ids:
        return empty

    cb_rows = get_cached_cashbook(supabase)
    exp_rows = get_cached_expenses(supabase)
    exp_by_id = {e.get("id"): e for e in exp_rows if e.get("id") is not None}

    unlinked_exp_targets = []
    excluded_expense_ids = set()
    excluded_loan_refs_raw = set()
    active_loan_refs_on_date = set()

    for r in cb_rows:
        rdate = str(r.get("date") or "")[:10]
        if rdate != selected_date:
            continue
        src = r.get("source")
        is_excluded = r.get("id") in excluded_cb_ids

        if src in ("loan", "purchase") and r.get("reference_id"):
            ref = str(r.get("reference_id"))
            if is_excluded:
                excluded_loan_refs_raw.add(ref)
            else:
                active_loan_refs_on_date.add(ref)
        elif src == "expense" and is_excluded:
            linked_id = r.get("expense_id")
            if linked_id is None and str(r.get("reference_id") or "").isdigit():
                linked_id = int(r["reference_id"])
            if linked_id is not None and linked_id in exp_by_id:
                excluded_expense_ids.add(linked_id)
            else:
                unlinked_exp_targets.append(int(r.get("amount") or 0))

    # Do NOT hide a customer's genuine new loan/purchase if one exists on the same date
    excluded_loan_refs = excluded_loan_refs_raw - active_loan_refs_on_date

    expense_detail_ambiguous = False
    expense_detail_warning = None
    if unlinked_exp_targets:
        pre_cp_candidates = [
            e for e in exp_rows
            if e.get("id") not in excluded_expense_ids
            and str(e.get("date") or "")[:10] == selected_date
            and (not e.get("created_at") or str(e.get("created_at"))[:10] <= cp_date)
        ]
        # Group targets by amount to detect ambiguity strictly without guessing oldest
        from collections import Counter
        target_counts = Counter(unlinked_exp_targets)
        for target_amt, needed in target_counts.items():
            matching = [
                e for e in pre_cp_candidates
                if int(e.get("amount") or 0) == target_amt
            ]
            if len(matching) == needed:
                for e in matching:
                    excluded_expense_ids.add(e.get("id"))
            else:
                expense_detail_ambiguous = True
                expense_detail_warning = (
                    "One or more legacy expense detail rows could not be uniquely matched; "
                    "cash totals are unaffected."
                )

    return {
        "excluded_cb_ids": excluded_cb_ids,
        "excluded_expense_ids": excluded_expense_ids,
        "excluded_loan_refs": excluded_loan_refs,
        "expense_detail_ambiguous": expense_detail_ambiguous,
        "expense_detail_warning": expense_detail_warning,
    }


@router.get("/daily-summary")
def get_daily_summary(selected_date: Optional[str] = None):
    today = resolve_date_str(selected_date)

    try:
        # Derive cash KPIs directly from checkpoint-aware cash flow (never guessed matches)
        flow = calculate_cash_flow(today)
        total_collected = int(flow.get("collections") or 0)
        total_expense = int(flow.get("expenses") or 0)
        return {
            "date": today,
            "total_collected": total_collected,
            "total_expense": total_expense,
            "net_amount": total_collected - total_expense,
            "net_cash_movement": int(flow.get("net_cash_movement") or 0),
        }

    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[daily_summary] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Daily summary is temporarily unavailable. Please retry.",
        )


def get_collections_by_date(selected_date: str):
    today = selected_date

    try:
        cust_map = {c.get("customer_id"): c for c in get_cached_customers(supabase)}
        matching = [
            t for t in get_cached_transactions(supabase)
            if str(t.get("payment_date") or "")[:10] == today
        ]
        matching.sort(key=lambda t: str(t.get("created_at") or ""), reverse=True)

        collections = []
        for item in matching:
            cid = item.get("customer_id")
            cust = cust_map.get(cid) or {}
            collections.append({
                "customer_id": cid,
                "customer_name": cust.get("name") or f"Customer #{cid}",
                "address": cust.get("address") or "-",
                "amount": item.get("amount_paid"),
                "created_at": item.get("created_at"),
            })

        return collections

    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[collections_by_date] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Collections are temporarily unavailable. Please retry.",
        )


@router.get("/summary-by-date/{selected_date}")
def summary_by_date(selected_date: str):
    try:
        ctx = _get_excluded_historical_context(selected_date)
        flow = calculate_cash_flow(selected_date)
        transactions = get_collections_by_date(selected_date)
        total_collection = sum(
            t.get("amount", 0)
            for t in transactions
        ) if isinstance(transactions, list) else 0

        expenses = [
            {
                "id": item.get("id"),
                "amount": item.get("amount"),
                "note": item.get("note"),
                "created_at": item.get("created_at"),
            }
            for item in get_cached_expenses(supabase)
            if str(item.get("date") or "")[:10] == selected_date
            and item.get("id") not in ctx["excluded_expense_ids"]
        ]
        # Authoritative cash KPI from checkpoint-aware cash flow (not guessed detail sums)
        total_expense = int(flow.get("expenses") or 0)
        cb_collection_total = int(flow.get("collections") or 0)

        result = {
            "date": selected_date,
            "collection": total_collection,
            "cashbook_collection": cb_collection_total,
            "collection_ledger_diff": cb_collection_total - total_collection,
            "expense": total_expense,
            "net": total_collection - total_expense,
            "net_cash_movement": int(flow.get("net_cash_movement") or 0),
            "transactions": transactions,
            "expenses": expenses,
        }
        if ctx["expense_detail_ambiguous"]:
            result["expense_detail_ambiguous"] = True
            result["expense_detail_warning"] = ctx["expense_detail_warning"]
        return result

    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[summary_by_date] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="History summary is temporarily unavailable. Please retry.",
        )

@router.get("/daily-sheet/{selected_date}")
def get_daily_sheet(selected_date: str):
    try:
        cur_date_obj = datetime.strptime(selected_date, "%Y-%m-%d")
        yesterday_date = (cur_date_obj - timedelta(days=1)).strftime("%Y-%m-%d")
        today_ist_str = get_ist_today_str()
        is_historical_view = selected_date < today_ist_str

        # 1. Fetch places ordered by priority (copy dicts before enriching)
        sessions = get_place_sessions()
        places = [
            {**p, "session": sessions.get(str(p["id"]), "morning")}
            for p in get_cached_places(supabase)
        ]

        # 2. Fetch all customers & transactions from shared snapshot
        all_customers = get_cached_customers(supabase)
        all_txns = get_cached_transactions(supabase)

        as_of_paid_map = {}
        current_paid_map = {}
        today_paid_map = {}
        today_receipts_map = {}
        yesterday_paid_map = {}
        last_payment_map = {}

        for t in all_txns:
            cid = t.get("customer_id")
            amt = int(t.get("amount_paid", 0) or 0)
            pdate = str(t.get("payment_date") or "")[:10]
            tid = t.get("id")

            if cid is None:
                continue

            # Current payable balance uses receipts dated through IST today
            if not pdate or pdate <= today_ist_str:
                current_paid_map[cid] = current_paid_map.get(cid, 0) + amt

            # Historical balance & eligibility use receipts strictly through selected_date
            if pdate and pdate <= selected_date:
                as_of_paid_map[cid] = as_of_paid_map.get(cid, 0) + amt

            if pdate == selected_date:
                today_paid_map[cid] = today_paid_map.get(cid, 0) + amt
                today_receipts_map.setdefault(cid, []).append({
                    "id": tid,
                    "amount_paid": amt,
                    "payment_date": pdate,
                    "created_at": t.get("created_at"),
                })

            if pdate == yesterday_date:
                yesterday_paid_map[cid] = yesterday_paid_map.get(cid, 0) + amt

            # Most recent payment strictly before selected_date
            if pdate and pdate < selected_date:
                curr_last = last_payment_map.get(cid)
                if not curr_last or pdate > curr_last["date"]:
                    last_payment_map[cid] = {"date": pdate, "amount": amt}

        closed_ids = get_closed_customer_ids()

        active_sheet_customers = []
        total_collected = 0
        collected_count = 0
        total_expected_daily = 0

        for raw_c in all_customers:
            c = dict(raw_c)
            cid = c.get("customer_id")
            today_paid = today_paid_map.get(cid, 0)
            receipts = sorted(
                today_receipts_map.get(cid, []),
                key=lambda r: int(r.get("id") or 0),
            )
            is_closed = cid in closed_ids

            # On current/future view, omit genuinely closed loans unless they paid on selected_date.
            # On historical view, preserve loans that still owed money as of selected_date and flag them.
            if not is_historical_view and is_closed and today_paid == 0:
                continue

            if not c.get("loan_given", True) and today_paid == 0:
                continue

            # Must be disbursed before selected_date (repayment begins D+1) unless paid on selected_date
            loan_date = str(c.get("loan_date") or "")[:10]
            if loan_date and loan_date >= selected_date and today_paid == 0:
                continue

            place_info = c.pop("places", None) or {}
            c["place_name"] = place_info.get("name")
            c["place_priority"] = place_info.get("priority") if place_info.get("priority") is not None else 999
            c["place_session"] = sessions.get(str(c.get("place_id")), "morning")

            loan_amount = int(c.get("loan_amount") or 0)
            as_of_paid = as_of_paid_map.get(cid, 0)
            as_of_balance = loan_amount - as_of_paid
            current_paid = current_paid_map.get(cid, 0)
            current_balance = max(0, loan_amount - current_paid)

            yesterday_paid = yesterday_paid_map.get(cid, 0)
            last_prior = last_payment_map.get(cid)

            # Eligibility as of selected_date: include if as-of balance > 0 OR paid on selected_date
            if as_of_balance <= 0 and today_paid == 0:
                continue

            daily_installment = calculate_dl_daily_installment(loan_amount) if c.get("type") == "DL" else 0
            # Remaining obligation immediately BEFORE selected_date's receipts (so a final ₹40
            # payment keeps that day's expected at ₹40 and received at ₹40, not expected ₹0).
            opening_balance_for_date = max(0, loan_amount - (as_of_paid - today_paid))
            if c.get("type") == "DL":
                # Cap DL suggested payment at actual remaining payable balance
                suggested_amount = min(daily_installment, current_balance) if current_balance > 0 else 0
                expected_for_date = min(daily_installment, opening_balance_for_date)
            else:
                # Preserve manual payment input for Furniture (never default to full balance)
                suggested_amount = None
                expected_for_date = 0
            historical_closed_flag = bool(is_historical_view and is_closed and as_of_balance > 0)
            pre_loan_payment_flag = bool(loan_date and today_paid > 0 and selected_date < loan_date)

            c["balance"] = as_of_balance
            c["as_of_balance"] = as_of_balance
            c["current_balance"] = current_balance
            c["total_paid"] = as_of_paid
            c["current_total_paid"] = current_paid
            c["daily_installment"] = daily_installment
            c["suggested_amount"] = suggested_amount
            c["today_paid"] = today_paid
            c["today_tx_id"] = receipts[0]["id"] if len(receipts) == 1 else None
            c["today_receipts"] = receipts
            c["yesterday_paid"] = yesterday_paid
            c["last_payment_date"] = last_prior["date"] if last_prior else None
            c["last_payment_amount"] = last_prior["amount"] if last_prior else None
            c["is_closed"] = is_closed
            c["historical_closed_flag"] = historical_closed_flag
            c["pre_loan_payment_flag"] = pre_loan_payment_flag

            if today_paid > 0:
                collected_count += 1
                total_collected += today_paid
            total_expected_daily += expected_for_date

            active_sheet_customers.append(c)

        # Sort customers: by place priority ASC, then place_name, then customer_id ASC
        active_sheet_customers.sort(
            key=lambda x: (
                x.get("place_priority", 999),
                x.get("place_name") or "",
                x.get("customer_id", 0)
            )
        )

        return {
            "date": selected_date,
            "today_ist": today_ist_str,
            "is_historical_view": is_historical_view,
            "yesterday_date": yesterday_date,
            "places": places,
            "places_count": len(places),
            "customers": active_sheet_customers,
            "summary": {
                "total_customers": len(active_sheet_customers),
                "collected_count": collected_count,
                "total_collected": total_collected,
                "total_expected_daily": total_expected_daily,
                "places_count": len(places),
            }
        }
    except HTTPException:
        raise
    except Exception as e:
        return {"error": str(e)}

@router.delete("/delete/{transaction_id}")
def delete_transaction(transaction_id: int, operation_key: Optional[str] = Query(None)):
    today_ist = get_ist_today()
    try:
        op_key = validate_operation_key(operation_key)
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)
    try:
        rpc_res = supabase.rpc(
            "r3_delete_payment",
            {
                "p_transaction_id": transaction_id,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Payment reversal returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)


@router.put("/update/{transaction_id}")
def update_transaction(transaction_id: int, data: TransactionUpdate):
    today_ist = get_ist_today()
    try:
        op_key = validate_operation_key(data.operation_key)
        new_amt = validate_positive_int(data.amount_paid, "Payment amount")
        new_date = validate_business_date(data.payment_date, today_ist, "Payment date")
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_update_payment",
            {
                "p_transaction_id": transaction_id,
                "p_amount_paid": new_amt,
                "p_payment_date": new_date,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Payment update returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)


def get_not_paid_logic(selected_date: Optional[str] = None):
    today = resolve_date_str(selected_date)

    customers = get_cached_customers(supabase)
    closed_ids = get_closed_customer_ids()
    all_txns = get_cached_transactions(supabase)

    paid_today = set()
    total_paid_map = {}
    for t in all_txns:
        cid = t.get("customer_id")
        if cid is None:
            continue
        pdate = str(t.get("payment_date") or "")[:10]
        amt = t.get("amount_paid", 0) or 0
        total_paid_map[cid] = total_paid_map.get(cid, 0) + amt
        if pdate == today:
            paid_today.add(cid)

    not_paid = []

    for c in customers:
        cid = c.get("customer_id")
        if not c.get("loan_given", True):
            continue
        if cid in closed_ids:
            continue
        if c.get("ready_to_close"):
            continue
        # D+1 eligibility: same-day / future disbursements are not due today
        loan_date = str(c.get("loan_date") or "")[:10]
        if loan_date and loan_date >= today:
            continue
        # Exclude genuinely settled loans even if ready_to_close is unset
        balance = (c.get("loan_amount") or 0) - total_paid_map.get(cid, 0)
        if balance <= 0:
            continue

        if cid not in paid_today:
            not_paid.append({
                "customer_id": cid,
                "name": c["name"],
                "address": c.get("address", "")
            })

    return not_paid


def get_loans_by_date_logic(selected_date: str):
    try:
        ctx = _get_excluded_historical_context(selected_date)
        excluded_cb_ids = ctx["excluded_cb_ids"]
        excluded_loan_refs = ctx["excluded_loan_refs"]
        all_customers = get_cached_customers(supabase)
        cust_by_id = {c["customer_id"]: c for c in all_customers if c.get("customer_id") is not None}

        customers = {
            c["customer_id"]: dict(c)
            for c in all_customers
            if str(c.get("loan_date") or "")[:10] == selected_date
            and c.get("loan_given", False)
            and str(c.get("customer_id")) not in excluded_loan_refs
        }

        cb_map = {}
        for entry in get_cached_cashbook(supabase):
            if entry.get("id") in excluded_cb_ids:
                continue
            if entry.get("source") not in ("loan", "purchase"):
                continue
            entry_date = str(entry.get("date") or "")[:10]
            if entry_date == selected_date and entry.get("reference_id"):
                ref = str(entry["reference_id"])
                cb_map[ref] = entry.get("amount", 0)
                if ref.isdigit() and int(ref) not in customers:
                    extra = cust_by_id.get(int(ref))
                    if extra:
                        customers[int(ref)] = dict(extra)

        loans_list = []
        for cid, c in customers.items():
            cid_str = str(cid)
            actual_cash = cb_map.get(cid_str, c.get("net_given") or 0)
            place_info = c.pop("places", None) or {}
            c["place_name"] = place_info.get("name") or "-"
            c["cash_deducted"] = actual_cash
            daily_installment = calculate_dl_daily_installment(c.get("loan_amount")) if c.get("type") == "DL" else 0
            c["daily_installment"] = daily_installment
            loans_list.append(c)

        # Sort by customer_id descending
        loans_list.sort(key=lambda x: x.get("customer_id", 0), reverse=True)

        total_loan_amount = sum(l.get("loan_amount", 0) or 0 for l in loans_list)
        total_cash_deducted = sum(l.get("cash_deducted", 0) or 0 for l in loans_list)

        return {
            "date": selected_date,
            "count": len(loans_list),
            "total_loan_amount": total_loan_amount,
            "total_cash_deducted": total_cash_deducted,
            "loans": loans_list
        }
    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[loans_by_date] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Loans list is temporarily unavailable. Please retry.",
        )


def get_gaps_logic():
    today = get_ist_today()

    customers = supabase.table("customers") \
        .select("customer_id,name,loan_given,ready_to_close") \
        .execute().data or []

    closed_ids = get_closed_customer_ids()

    all_txns = supabase.table("transactions") \
        .select("customer_id,payment_date") \
        .execute().data or []

    txn_map = {}
    for t in all_txns:
        cid = t["customer_id"]
        txn_map.setdefault(cid, []).append(t)

    gaps = []

    for c in customers:
        cid = c.get("customer_id")
        if not c.get("loan_given", True):
            continue
        if cid in closed_ids:
            continue
        if c.get("ready_to_close"):
            continue

        transactions = txn_map.get(cid, [])

        if not transactions:
            gaps.append({
                "customer_id": cid,
                "name": c["name"],
                "last_paid": "Never"
            })
            continue

        last_payment = max(
            date.fromisoformat(t["payment_date"]) for t in transactions
        )

        gap_days = (today - last_payment).days

        if gap_days > 1:
            gaps.append({
                "customer_id": cid,
                "name": c["name"],
                "gap_days": gap_days,
                "last_paid": str(last_payment)
            })

    return gaps
@router.get("/dashboard")
def get_dashboard(date: Optional[str] = Query(None)):
    target_date = resolve_date_str(date)

    ctx = _get_excluded_historical_context(target_date)
    today_collections = get_collections_by_date(target_date)
    today_expenses = get_today_expenses(target_date)
    cash = get_cash_balance(target_date)
    flow = calculate_cash_flow(target_date)
    not_paid = get_not_paid_logic(target_date)
    today_loans = get_loans_by_date_logic(target_date)

    # Derive cash KPIs directly from checkpoint-aware cash flow (never guessed detail matches)
    flow_collected = int(flow.get("collections") or 0)
    flow_expense = int(flow.get("expenses") or 0)
    summary = {
        "date": target_date,
        "total_collected": flow_collected,
        "total_expense": flow_expense,
        "net_amount": flow_collected - flow_expense,
        "net_cash_movement": int(flow.get("net_cash_movement") or 0),
    }

    payload = {
        "summary": summary,
        "cash": cash,
        "cash_flow": flow,
        "not_paid": not_paid,
        "today_collections": today_collections,
        "today_expenses": today_expenses,
        "today_loans": today_loans,
    }
    if ctx["expense_detail_ambiguous"]:
        payload["expense_detail_ambiguous"] = True
        payload["expense_detail_warning"] = ctx["expense_detail_warning"]
    return payload


@router.get("/outstanding-by-type")
def outstanding_by_type():

    try:

        PAGE_SIZE = 1000
        customers = []
        page = 0
        while True:
            batch = (
                supabase.table("customers")
                .select("customer_id,loan_amount,type,loan_given")
                .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
                .execute()
                .data or []
            )
            customers.extend(batch)
            if len(batch) < PAGE_SIZE:
                break
            page += 1

        transactions = []
        page = 0
        while True:
            batch = (
                supabase.table("transactions")
                .select("customer_id,amount_paid")
                .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
                .execute()
                .data or []
            )
            transactions.extend(batch)
            if len(batch) < PAGE_SIZE:
                break
            page += 1

        paid_map = {}

        for t in transactions:
            cid = t.get("customer_id")

            paid_map[cid] = (
                paid_map.get(cid, 0)
                + (t.get("amount_paid", 0) or 0)
            )

        result = {
            "Furniture": 0,
            "DL": 0,
            "DPL": 0,
            "Total": 0
        }

        closed_ids = get_closed_customer_ids()

        for c in customers:
            cid = c.get("customer_id")
            if not c.get("loan_given", True) or cid in closed_ids:
                continue

            customer_type = c.get("type") or "DL"

            paid = paid_map.get(cid, 0)

            balance = max((c.get("loan_amount") or 0) - paid, 0)

            result[customer_type] += balance
            result["Total"] += balance

        return result

    except HTTPException:
        raise
    except Exception as e:
        return {"error": str(e)}

@router.get("/outstanding-details")
def get_outstanding_details():
    try:
        customers = get_cached_customers(supabase)
        transactions = get_cached_transactions(supabase)
        places = get_cached_places(supabase)
        place_map = {p["id"]: p for p in places}

        # Initialize place_summary with all registered places from places table
        place_summary = {}
        for p in places:
            pname = p.get("name") or "மற்றவை"
            place_summary[pname] = {
                "place_id": p.get("id"),
                "place_name": pname,
                "priority": p.get("priority", 999),
                "count": 0,
                "loan_amount": 0,
                "paid_amount": 0,
                "outstanding": 0
            }

        # 4. Map collected payments per customer
        paid_map = {}
        for t in transactions:
            cid = t.get("customer_id")
            if cid is not None:
                paid_map[cid] = paid_map.get(cid, 0) + (t.get("amount_paid", 0) or 0)

        # 5. Type metadata
        type_labels = {
            "DL": {"name": "Daily Loan (DL)", "icon": "📅", "color": "amber"},
            "Furniture": {"name": "Furniture Loan", "icon": "🛋️", "color": "blue"},
            "DPL": {"name": "Daily Period Loan (DPL)", "icon": "⏳", "color": "purple"}
        }

        type_summary = {}

        total_active_loans = 0
        total_loan_amount = 0
        total_paid_amount = 0
        total_outstanding = 0

        closed_ids = get_closed_customer_ids()

        for c in customers:
            cid = c.get("customer_id")
            if not c.get("loan_given", True) or cid in closed_ids:
                continue

            loan_amt = c.get("loan_amount", 0) or 0
            paid = paid_map.get(cid, 0)
            bal = max(loan_amt - paid, 0)

            if bal <= 0:
                continue

            c_type = c.get("type") or "DL"
            pid = c.get("place_id")
            p_obj = place_map.get(pid, {})
            pname = p_obj.get("name") or "மற்றவை"
            priority = p_obj.get("priority", 999)

            total_active_loans += 1
            total_loan_amount += loan_amt
            total_paid_amount += paid
            total_outstanding += bal

            # Group by type
            if c_type not in type_summary:
                meta = type_labels.get(c_type, {"name": c_type, "icon": "📁", "color": "slate"})
                type_summary[c_type] = {
                    "type": c_type,
                    "name": meta["name"],
                    "icon": meta["icon"],
                    "color": meta["color"],
                    "count": 0,
                    "loan_amount": 0,
                    "paid_amount": 0,
                    "outstanding": 0
                }
            type_summary[c_type]["count"] += 1
            type_summary[c_type]["loan_amount"] += loan_amt
            type_summary[c_type]["paid_amount"] += paid
            type_summary[c_type]["outstanding"] += bal

            # Group by place
            if pname not in place_summary:
                place_summary[pname] = {
                    "place_id": pid,
                    "place_name": pname,
                    "priority": priority,
                    "count": 0,
                    "loan_amount": 0,
                    "paid_amount": 0,
                    "outstanding": 0
                }
            place_summary[pname]["count"] += 1
            place_summary[pname]["loan_amount"] += loan_amt
            place_summary[pname]["paid_amount"] += paid
            place_summary[pname]["outstanding"] += bal

        # Calculate percentages
        for item in type_summary.values():
            item["percentage"] = round((item["outstanding"] / total_outstanding * 100), 1) if total_outstanding > 0 else 0
            item["repaid_percentage"] = round((item["paid_amount"] / item["loan_amount"] * 100), 1) if item["loan_amount"] > 0 else 0

        for item in place_summary.values():
            item["percentage"] = round((item["outstanding"] / total_outstanding * 100), 1) if total_outstanding > 0 else 0
            item["repaid_percentage"] = round((item["paid_amount"] / item["loan_amount"] * 100), 1) if item["loan_amount"] > 0 else 0

        by_type = sorted(type_summary.values(), key=lambda x: x["outstanding"], reverse=True)
        by_place = sorted(place_summary.values(), key=lambda x: x["outstanding"], reverse=True)

        return {
            "total": {
                "count": total_active_loans,
                "loan_amount": total_loan_amount,
                "paid_amount": total_paid_amount,
                "outstanding": total_outstanding,
                "places_count": len(by_place)
            },
            "by_type": by_type,
            "by_place": by_place
        }

    except HTTPException:
        raise
    except Exception as e:
        return {"error": str(e)}


def _parse_iso_date(raw) -> tuple[Optional[date], str]:
    """Parse an ISO YYYY-MM-DD date (or timestamp prefix). Returns (date|None, 'ok'|'missing'|'invalid')."""
    if raw is None:
        return None, "missing"
    s = str(raw).strip()
    if not s:
        return None, "missing"
    date_part = s[:10]
    try:
        return date.fromisoformat(date_part), "ok"
    except ValueError:
        return None, "invalid"


def compute_loan_risk_report(
    customers: list[dict],
    transactions: list[dict],
    closed_ids: set,
    today_date: date,
    place_id: Optional[int] = None,
    risk_status: Optional[str] = None,
    loan_type: Optional[str] = None,
    search: Optional[str] = None,
) -> dict:
    """
    Pure Loan Risk & Overdue calculation engine for VEL Finance DL.

    Business Rules:
    - Evaluated as of `today_date` (Asia/Kolkata IST business date).
    - Future-dated receipts (`payment_date > today_date`) are excluded from as-of paid totals,
      recency windows, payment gap, and arrears; they are reconciled explicitly in `data_quality`.
    - DL (Daily Loan):
        * Repayment starts D+1; today's scheduled instalment is NOT overdue until tomorrow.
        * Expected cumulative due through yesterday = min(loan_amount, max(0, (today - loan_date).days - 1) * daily_installment).
        * Arrears = min(as_of_balance, max(0, expected_due_through_yesterday - paid_as_of_today)).
        * Once contractual `due_date` has passed (`today > due_date`), unpaid balance is past due
          even when recent payments were made.
        * Missed equivalent daily instalments = ceil(arrears / daily_installment) when arrears > 0.
        * Current: arrears == 0; Overdue: 1..7; At Risk: 8+.
        * Missing/invalid `loan_date`, `due_date`, or `daily_installment` -> Data Issue (no invented schedule).
    - Furniture:
        * No assumed daily instalment.
        * Classified strictly by contractual `due_date`:
          - Missing/invalid `due_date` -> Data Issue (no invented schedule).
          - today <= due_date -> Current (overdue_amount = 0).
          - 1..7 days past due -> Overdue (overdue_amount = as_of_balance).
          - 8+ days past due -> At Risk (overdue_amount = as_of_balance).
    - Lifecycle exclusions: pending (`loan_given == False`), valid closed (`cid in closed_ids`),
      and genuinely settled (`all_time_balance <= 0` and `as_of_balance <= 0`).
      Inconsistent statuses (stale `ready_to_close`, closed with balance, pending with payments,
      overpayments) are reported separately in `anomalies` without modifying records.
    - Summary KPIs are scoped to `place_id`, `loan_type`, and `search` BEFORE applying `risk_status`.
    """
    seven_days_ago = today_date - timedelta(days=6)
    thirty_days_ago = today_date - timedelta(days=29)

    # Partition transactions into valid as-of (<= today), future (> today), and invalid
    as_of_txns_by_cid: dict[int, list[tuple[date, int, float, str]]] = {}
    future_txns_by_cid: dict[int, list[tuple[date, int, float, str]]] = {}

    future_tx_count = 0
    future_tx_amount = 0
    future_customers: set = set()
    future_dates_map: dict[str, dict] = {}

    invalid_date_count = 0
    invalid_date_amount = 0
    non_positive_count = 0
    non_positive_amount = 0

    for t in transactions:
        cid = t.get("customer_id")
        if cid is None:
            continue
        tx_id = int(t.get("id") or 0)
        amt = t.get("amount_paid") or 0

        if amt <= 0:
            non_positive_count += 1
            non_positive_amount += amt
            continue

        p_date, p_state = _parse_iso_date(t.get("payment_date"))
        if p_state != "ok" or p_date is None:
            invalid_date_count += 1
            invalid_date_amount += amt
            continue

        p_date_str = p_date.isoformat()
        if p_date > today_date:
            future_txns_by_cid.setdefault(cid, []).append((p_date, tx_id, amt, p_date_str))
            future_tx_count += 1
            future_tx_amount += amt
            future_customers.add(cid)
            d_entry = future_dates_map.setdefault(
                p_date_str, {"payment_date": p_date_str, "count": 0, "amount": 0}
            )
            d_entry["count"] += 1
            d_entry["amount"] += amt
        else:
            as_of_txns_by_cid.setdefault(cid, []).append((p_date, tx_id, amt, p_date_str))

    anomalies = {
        "overpayments": [],
        "stale_ready_to_close": [],
        "closed_with_balance": [],
        "pending_with_payments": [],
        "settled_not_marked_ready": [],
        "data_issue_customers": [],
    }

    portfolio_as_of_outstanding = 0
    portfolio_all_time_outstanding = 0
    portfolio_future_applied_to_active = 0
    portfolio_future_on_inactive = 0

    scoped_items: list[dict] = []
    search_q = search.strip().lower() if search and search.strip() else ""
    loan_type_q = loan_type.strip().lower() if loan_type and loan_type.strip() else "all"

    for c in customers:
        cid = c.get("customer_id")
        if cid is None:
            continue

        loan_amount = c.get("loan_amount") or 0
        cust_type = c.get("type") or "DL"
        loan_given = c.get("loan_given", True)
        ready_to_close = bool(c.get("ready_to_close"))
        is_closed = cid in closed_ids

        as_of_txns = as_of_txns_by_cid.get(cid, [])
        future_txns = future_txns_by_cid.get(cid, [])

        paid_as_of_today = sum(x[2] for x in as_of_txns)
        future_paid = sum(x[2] for x in future_txns)
        total_paid_all_time = paid_as_of_today + future_paid

        raw_balance_as_of = loan_amount - paid_as_of_today
        raw_balance_all_time = loan_amount - total_paid_all_time
        as_of_balance = max(raw_balance_as_of, 0)
        all_time_balance = max(raw_balance_all_time, 0)

        if raw_balance_all_time < 0:
            anomalies["overpayments"].append({
                "customer_id": cid,
                "name": c.get("name") or "",
                "type": cust_type,
                "loan_amount": loan_amount,
                "total_paid": total_paid_all_time,
                "overpaid_amount": abs(raw_balance_all_time),
                "is_closed": is_closed,
                "ready_to_close": ready_to_close,
            })

        # 1. Pending (loan not disbursed yet)
        if not loan_given:
            if as_of_txns or future_txns:
                anomalies["pending_with_payments"].append({
                    "customer_id": cid,
                    "name": c.get("name") or "",
                    "type": cust_type,
                    "total_paid": total_paid_all_time,
                })
            if future_paid:
                portfolio_future_on_inactive += future_paid
            continue

        # 2. Closed
        if is_closed:
            if raw_balance_all_time > 0:
                anomalies["closed_with_balance"].append({
                    "customer_id": cid,
                    "name": c.get("name") or "",
                    "type": cust_type,
                    "loan_amount": loan_amount,
                    "total_paid": total_paid_all_time,
                    "balance": raw_balance_all_time,
                })
            if future_paid:
                portfolio_future_on_inactive += future_paid
            continue

        # 3. Genuinely settled (both all-time and as-of balance <= 0, and loan_amount > 0)
        if loan_amount > 0 and raw_balance_all_time <= 0 and raw_balance_as_of <= 0:
            if not ready_to_close:
                anomalies["settled_not_marked_ready"].append({
                    "customer_id": cid,
                    "name": c.get("name") or "",
                    "type": cust_type,
                    "loan_amount": loan_amount,
                    "total_paid": total_paid_all_time,
                })
            if future_paid:
                portfolio_future_on_inactive += future_paid
            continue

        # 4. Stale ready_to_close with positive balance -> report & keep active
        ready_to_close_stale = False
        if ready_to_close and raw_balance_all_time > 0:
            ready_to_close_stale = True
            anomalies["stale_ready_to_close"].append({
                "customer_id": cid,
                "name": c.get("name") or "",
                "type": cust_type,
                "loan_amount": loan_amount,
                "total_paid": total_paid_all_time,
                "balance": raw_balance_all_time,
            })

        # Portfolio-wide reconciliation totals for active population
        portfolio_as_of_outstanding += as_of_balance
        portfolio_all_time_outstanding += all_time_balance
        portfolio_future_applied_to_active += (as_of_balance - all_time_balance)

        # Recency & payment gap strictly from as-of transactions (<= today_date)
        paid_today = 0
        paid_7d = 0
        paid_30d = 0
        for p_date, _, amt, _ in as_of_txns:
            if p_date == today_date:
                paid_today += amt
            if seven_days_ago <= p_date <= today_date:
                paid_7d += amt
            if thirty_days_ago <= p_date <= today_date:
                paid_30d += amt

        if as_of_txns:
            as_of_txns_sorted = sorted(as_of_txns, key=lambda x: (x[0], x[1]), reverse=True)
            last_payment_date = as_of_txns_sorted[0][3]
            last_payment_amount = as_of_txns_sorted[0][2]
            gap_days = max(0, (today_date - as_of_txns_sorted[0][0]).days)
            is_never_paid = False
        else:
            last_payment_date = None
            last_payment_amount = 0
            gap_days = None
            is_never_paid = True

        # Parse contractual dates
        loan_date_obj, loan_date_state = _parse_iso_date(c.get("loan_date"))
        due_date_obj, due_date_state = _parse_iso_date(c.get("due_date"))

        daily_installment = 0
        expected_due_through_yesterday = 0
        arrears_amount = 0
        overdue_amount = 0
        missed_instalments = 0
        days_past_due = 0
        is_past_due_maturity = False
        is_new_loan = False
        data_issue = None
        status = "Current"

        if loan_amount <= 0:
            status = "Data Issue"
            data_issue = "invalid_loan_amount"
        elif cust_type == "Furniture":
            # Furniture: NO assumed daily instalment; classify strictly by contractual due_date
            if due_date_state != "ok" or due_date_obj is None:
                status = "Data Issue"
                data_issue = "missing_due_date" if due_date_state == "missing" else "invalid_due_date"
            elif today_date <= due_date_obj:
                status = "Current"
            else:
                days_past_due = (today_date - due_date_obj).days
                is_past_due_maturity = True
                arrears_amount = as_of_balance
                overdue_amount = as_of_balance
                status = "Overdue" if days_past_due <= 7 else "At Risk"
        else:
            # DL (Daily Loan): repayment starts D+1; today's instalment is NOT overdue until tomorrow
            daily_installment = calculate_dl_daily_installment(loan_amount)
            if loan_date_state != "ok" or loan_date_obj is None:
                status = "Data Issue"
                data_issue = "missing_loan_date" if loan_date_state == "missing" else "invalid_loan_date"
            elif due_date_state != "ok" or due_date_obj is None:
                status = "Data Issue"
                data_issue = "missing_due_date" if due_date_state == "missing" else "invalid_due_date"
            elif daily_installment <= 0:
                status = "Data Issue"
                data_issue = "invalid_daily_installment"
            else:
                days_since_loan = (today_date - loan_date_obj).days
                days_elapsed_through_yesterday = max(0, days_since_loan - 1)
                is_new_loan = days_since_loan <= 1

                if today_date > due_date_obj:
                    is_past_due_maturity = True
                    days_past_due = (today_date - due_date_obj).days
                    expected_due_through_yesterday = loan_amount
                    arrears_amount = as_of_balance
                else:
                    expected_due_through_yesterday = min(
                        loan_amount,
                        days_elapsed_through_yesterday * daily_installment,
                    )
                    arrears_amount = min(
                        as_of_balance,
                        max(0, expected_due_through_yesterday - paid_as_of_today),
                    )

                overdue_amount = arrears_amount
                if arrears_amount <= 0:
                    missed_instalments = 0
                    status = "Current"
                else:
                    missed_instalments = math.ceil(arrears_amount / daily_installment)
                    status = "Overdue" if missed_instalments <= 7 else "At Risk"

        if data_issue:
            anomalies["data_issue_customers"].append({
                "customer_id": cid,
                "name": c.get("name") or "",
                "type": cust_type,
                "issue": data_issue,
                "loan_date": c.get("loan_date"),
                "due_date": c.get("due_date"),
                "outstanding": as_of_balance,
            })

        place_obj = c.get("places") or {}
        place_name = place_obj.get("name") or "மற்றவை"
        place_priority = place_obj.get("priority") if place_obj.get("priority") is not None else 999

        # Scope filters (BEFORE summary calculation and risk_status filter)
        if place_id is not None and c.get("place_id") != place_id:
            continue
        if loan_type_q != "all" and cust_type.lower() != loan_type_q:
            continue
        if search_q:
            c_name = (c.get("name") or "").lower()
            c_id_str = str(cid)
            c_phone = (c.get("phone") or "").lower()
            c_place = place_name.lower()
            if (
                search_q not in c_name
                and search_q not in c_id_str
                and search_q not in c_phone
                and search_q not in c_place
            ):
                continue

        item = {
            "customer_id": cid,
            "name": c.get("name") or "",
            "phone": c.get("phone") or "",
            "address": c.get("address") or "",
            "place_id": c.get("place_id"),
            "place_name": place_name,
            "place_priority": place_priority,
            "type": cust_type,
            "loan_amount": loan_amount,
            "loan_date": c.get("loan_date"),
            "due_date": c.get("due_date"),
            "daily_installment": daily_installment,
            "expected_due_through_yesterday": expected_due_through_yesterday,
            "total_paid": paid_as_of_today,
            "total_paid_all_time": total_paid_all_time,
            "future_paid": future_paid,
            "has_future_receipt": future_paid > 0,
            "settled_only_by_future_receipt": (raw_balance_all_time <= 0 and raw_balance_as_of > 0),
            "outstanding": as_of_balance,
            "all_time_outstanding": all_time_balance,
            "paid_today": paid_today,
            "paid_last_7d": paid_7d,
            "paid_last_30d": paid_30d,
            "last_payment_date": last_payment_date,
            "last_payment_amount": last_payment_amount,
            "gap_days": gap_days,
            "is_never_paid": is_never_paid,
            "is_new_loan": is_new_loan,
            "is_past_due_maturity": is_past_due_maturity,
            "days_past_due": days_past_due,
            "arrears_amount": arrears_amount,
            "missed_instalments": missed_instalments,
            "risk_status": status,
            "overdue_amount": overdue_amount,
            "data_issue": data_issue,
            "ready_to_close_stale": ready_to_close_stale,
        }
        scoped_items.append(item)

    # Compute summary KPIs from scoped items BEFORE applying risk_status filter
    current_count = 0
    overdue_count = 0
    at_risk_count = 0
    data_issue_count = 0
    never_paid_count = 0
    past_due_maturity_count = 0
    total_outstanding = 0
    all_time_outstanding = 0
    total_overdue_amount = 0
    total_collected_today = 0
    total_collected_7d = 0
    total_collected_30d = 0

    for item in scoped_items:
        st = item["risk_status"]
        if st == "Current":
            current_count += 1
        elif st == "Overdue":
            overdue_count += 1
        elif st == "At Risk":
            at_risk_count += 1
        elif st == "Data Issue":
            data_issue_count += 1

        if item["is_never_paid"]:
            never_paid_count += 1
        if item["is_past_due_maturity"]:
            past_due_maturity_count += 1

        total_outstanding += item["outstanding"]
        all_time_outstanding += item["all_time_outstanding"]
        total_overdue_amount += item["overdue_amount"]
        total_collected_today += item["paid_today"]
        total_collected_7d += item["paid_last_7d"]
        total_collected_30d += item["paid_last_30d"]

    # Apply risk_status filter to customer rows only
    rs = risk_status.strip().lower() if risk_status and risk_status.strip() else "all"
    filtered_rows = []
    for item in scoped_items:
        if rs != "all":
            if rs == "current" and item["risk_status"] != "Current":
                continue
            elif rs == "overdue" and item["risk_status"] != "Overdue":
                continue
            elif rs == "at_risk" and item["risk_status"] != "At Risk":
                continue
            elif rs == "data_issue" and item["risk_status"] != "Data Issue":
                continue
            elif rs == "past_due" and not item["is_past_due_maturity"]:
                continue
            elif rs == "never_paid" and not item["is_never_paid"]:
                continue
        filtered_rows.append(item)

    # Sort: At Risk -> Overdue -> Data Issue -> Current; within group highest overdue/days_past_due/gap first
    def sort_key(x):
        priority = {"At Risk": 0, "Overdue": 1, "Data Issue": 2, "Current": 3}.get(x["risk_status"], 9)
        gap_val = -1 if x["gap_days"] is None else x["gap_days"]
        return (
            priority,
            -x["overdue_amount"],
            -x["days_past_due"],
            -x["missed_instalments"],
            -gap_val,
            x["customer_id"],
        )

    filtered_rows.sort(key=sort_key)

    future_dates_list = sorted(future_dates_map.values(), key=lambda d: d["payment_date"])

    return {
        "as_of_date": today_date.isoformat(),
        "summary": {
            "total_active_customers": len(scoped_items),
            "current_count": current_count,
            "overdue_count": overdue_count,
            "at_risk_count": at_risk_count,
            "data_issue_count": data_issue_count,
            "never_paid_count": never_paid_count,
            "past_due_maturity_count": past_due_maturity_count,
            "total_outstanding": total_outstanding,
            "all_time_outstanding": all_time_outstanding,
            "future_receipt_outstanding_diff": total_outstanding - all_time_outstanding,
            "total_overdue_amount": total_overdue_amount,
            "total_collected_today": total_collected_today,
            "total_collected_7d": total_collected_7d,
            "total_collected_30d": total_collected_30d,
        },
        "data_quality": {
            "future_dated_receipts": {
                "transaction_count": future_tx_count,
                "customer_count": len(future_customers),
                "total_amount": future_tx_amount,
                "dates": future_dates_list,
            },
            "invalid_transactions": {
                "invalid_date_count": invalid_date_count,
                "invalid_date_amount": invalid_date_amount,
                "non_positive_count": non_positive_count,
                "non_positive_amount": non_positive_amount,
            },
            "reconciliation": {
                "portfolio_as_of_outstanding": portfolio_as_of_outstanding,
                "portfolio_all_time_outstanding": portfolio_all_time_outstanding,
                "future_receipt_diff": portfolio_as_of_outstanding - portfolio_all_time_outstanding,
                "future_applied_to_active": portfolio_future_applied_to_active,
                "future_on_inactive_or_excess": future_tx_amount - portfolio_future_applied_to_active,
                "future_receipt_total_amount": future_tx_amount,
            },
            "anomalies": anomalies,
        },
        "customers": filtered_rows,
    }


@router.get("/loan-risk")
def get_loan_risk_analysis(
    place_id: Optional[int] = None,
    risk_status: Optional[str] = None,
    loan_type: Optional[str] = None,
    search: Optional[str] = None,
):
    try:
        today_date = get_ist_today()
        customers = get_cached_customers(supabase)
        transactions = get_cached_transactions(supabase)
        closed_ids = get_closed_customer_ids()

        return compute_loan_risk_report(
            customers=customers,
            transactions=transactions,
            closed_ids=closed_ids,
            today_date=today_date,
            place_id=place_id,
            risk_status=risk_status,
            loan_type=loan_type,
            search=search,
        )
    except HTTPException:
        raise
    except Exception as e:
        return {"error": str(e)}


def _empty_profit_bucket() -> dict:
    return {
        "total_loans": 0,
        "verified_count": 0,
        "unverified_count": 0,
        "settled_verified_count": 0,
        "active_verified_count": 0,
        "contractual_repayment": 0,
        "principal_deployed": 0,
        "contractual_margin": 0,
        "contractual_interest": 0,
        "book_charge": 0,
        "advance_total": 0,
        "verified_receipts_capped": 0,
        "principal_recovered": 0,
        "principal_remaining": 0,
        "gross_margin_recovered": 0,
        "settled_loan_profit": 0,
        "active_recovered_margin": 0,
        "remaining_contractual_margin": 0,
        "all_collections_recorded": 0,
        "all_outstanding": 0,
        "overpaid_amount": 0,
    }


def _add_to_profit_bucket(bucket: dict, row: dict):
    bucket["total_loans"] += 1
    bucket["all_collections_recorded"] += row["paid_amount"]
    bucket["all_outstanding"] += row["outstanding"]
    bucket["overpaid_amount"] += row["overpaid_amount"]

    if not row["verified_for_profit"]:
        bucket["unverified_count"] += 1
        return

    bucket["verified_count"] += 1
    if row["status"] in ("COMPLETED", "CLOSED"):
        bucket["settled_verified_count"] += 1
    elif row["status"] == "ACTIVE":
        bucket["active_verified_count"] += 1

    bucket["contractual_repayment"] += row["contractual_repayment"]
    bucket["principal_deployed"] += row["principal_deployed"]
    bucket["contractual_margin"] += row["contractual_margin"]
    bucket["contractual_interest"] += row["contractual_interest"]
    bucket["book_charge"] += row["book_charge"]
    bucket["advance_total"] += row["advance_amount"]
    bucket["verified_receipts_capped"] += row["capped_proceeds"]
    bucket["principal_recovered"] += row["principal_recovered"]
    bucket["principal_remaining"] += row["principal_remaining"]
    bucket["gross_margin_recovered"] += row["gross_margin_recovered"]
    bucket["settled_loan_profit"] += row["settled_loan_profit"]
    bucket["active_recovered_margin"] += row["active_recovered_margin"]
    bucket["remaining_contractual_margin"] += row["remaining_contractual_margin"]


def compute_profit_audit_report(
    customers: list[dict],
    transactions: list[dict],
    cashbook: list[dict],
    expenses: list[dict],
    closed_ids: set,
    today_date: date,
    mode: str = "all_time",
) -> dict:
    """
    Pure, principal-first financial accuracy & profit audit engine for VEL Finance DL.

    Approved Accounting Rules:
    - DL (Daily Loan):
        * Original stored `interest` and `net_given` are ALWAYS preserved (never retroactively
          recalculated using today's fee tier).
        * Agreed `loan_amount` includes 12% interest + book charge (historical ₹50 or current ₹100).
        * Principal-first cash recovery per verified loan, capped at `loan_amount`.
        * Overpayments are excluded from profit and reported separately.
    - Furniture:
        * Reconciles `selling_price`, `purchase_cost = selling_price - interest`,
          `advance_amount`, and `loan_amount = selling_price - advance_amount`.
        * Actual proceeds capped at `selling_price` = `advance_amount + min(paid, loan_amount)`.
        * Profit = `max(total_proceeds_capped - purchase_cost, 0)` (capped at `interest`;
          advance is NEVER double-counted).
        * Rows with missing/contradictory/unverifiable cost terms (including suspicious <1%
          margin) are excluded from verified profit ONLY and flagged in `pending_verification`.
    - Expenses & ledger differences are reported separately and transparently; historical
      deleted-customer ledger history is preserved and never silently altered.
    """
    from collections import Counter, defaultdict

    selected_mode = "as_of" if (mode or "").strip().lower() == "as_of" else "all_time"
    today_str = today_date.isoformat()

    cust_id_strs = {str(c.get("customer_id")) for c in customers if c.get("customer_id") is not None}

    tx_all_by_cid = defaultdict(int)
    tx_as_of_by_cid = defaultdict(int)
    future_tx_count = 0
    future_tx_amount = 0
    future_dates_map = {}

    for t in transactions:
        cid = t.get("customer_id")
        if cid is None:
            continue
        amt = int(t.get("amount_paid") or 0)
        pdate_obj, p_state = _parse_iso_date(t.get("payment_date"))
        tx_all_by_cid[cid] += amt
        if p_state == "ok" and pdate_obj is not None:
            if pdate_obj <= today_date:
                tx_as_of_by_cid[cid] += amt
            else:
                future_tx_count += 1
                future_tx_amount += amt
                d_str = pdate_obj.isoformat()
                entry = future_dates_map.setdefault(d_str, {"payment_date": d_str, "count": 0, "amount": 0})
                entry["count"] += 1
                entry["amount"] += amt

    def evaluate_for_mode(eval_mode: str) -> dict:
        paid_source = tx_as_of_by_cid if eval_mode == "as_of" else tx_all_by_cid
        portfolio = _empty_profit_bucket()
        by_type = {
            "DL": _empty_profit_bucket(),
            "Furniture": _empty_profit_bucket(),
        }
        dl_fee_tiers = {
            "book_50": _empty_profit_bucket(),
            "book_100": _empty_profit_bucket(),
            "other": _empty_profit_bucket(),
        }
        status_counts = {"active": 0, "completed_unclosed": 0, "closed": 0, "pending": 0}
        rows = []
        pending_verification = []

        for c in customers:
            cid = c.get("customer_id")
            if cid is None:
                continue
            cust_type = c.get("type") or "DL"
            loan_given = bool(c.get("loan_given", True))
            is_closed = cid in closed_ids
            loan_amount = int(c.get("loan_amount") or 0)
            interest = int(c.get("interest") or 0)
            net_given = int(c.get("net_given") or 0)
            selling_price = int(c.get("selling_price") or 0)
            advance_amount = int(c.get("advance_amount") or 0)
            paid = int(paid_source.get(cid, 0))
            raw_balance = loan_amount - paid
            outstanding = max(raw_balance, 0)
            overpaid_amount = max(-raw_balance, 0)

            if is_closed:
                status = "CLOSED"
                status_counts["closed"] += 1
            elif not loan_given:
                status = "PENDING"
                status_counts["pending"] += 1
            elif raw_balance <= 0:
                status = "COMPLETED"
                status_counts["completed_unclosed"] += 1
            else:
                status = "ACTIVE"
                status_counts["active"] += 1

            issues = []
            fee_tier = None
            contractual_interest = 0
            book_charge = 0
            purchase_cost = 0
            principal_deployed = 0
            contractual_repayment = 0
            contractual_margin = 0
            capped_proceeds = 0
            principal_recovered = 0
            principal_remaining = 0
            gross_margin_recovered = 0
            settled_loan_profit = 0
            active_recovered_margin = 0
            remaining_contractual_margin = 0
            verified = False

            if not loan_given:
                issues.append("loan_not_disbursed")
            elif cust_type == "Furniture":
                if selling_price <= 0:
                    issues.append("missing_selling_price")
                if advance_amount < 0 or (selling_price > 0 and advance_amount > selling_price):
                    issues.append("invalid_advance_amount")
                if selling_price > 0 and selling_price - advance_amount != loan_amount:
                    issues.append("selling_price_minus_advance_mismatch")
                if interest <= 0:
                    issues.append("missing_or_zero_margin")
                elif selling_price > 0 and interest >= selling_price:
                    issues.append("margin_exceeds_selling_price")
                if loan_amount - interest != net_given:
                    issues.append("loan_amount_minus_margin_mismatch")
                if net_given < 0:
                    issues.append("negative_net_given")
                if selling_price > 0 and interest > 0 and interest * 100 < selling_price:
                    issues.append("suspicious_low_margin")

                if not issues:
                    verified = True
                    purchase_cost = selling_price - interest
                    principal_deployed = purchase_cost
                    contractual_repayment = selling_price
                    contractual_margin = interest
                    contractual_interest = interest
                    capped_proceeds = advance_amount + min(paid, loan_amount)
                    principal_recovered = min(capped_proceeds, purchase_cost)
                    principal_remaining = max(purchase_cost - capped_proceeds, 0)
                    gross_margin_recovered = max(capped_proceeds - purchase_cost, 0)
                    remaining_contractual_margin = max(contractual_margin - gross_margin_recovered, 0)
                    if status in ("COMPLETED", "CLOSED"):
                        settled_loan_profit = gross_margin_recovered
                    elif status == "ACTIVE":
                        active_recovered_margin = gross_margin_recovered
            else:
                # DL (Daily Loan)
                if loan_amount <= 0:
                    issues.append("invalid_loan_amount")
                if net_given <= 0:
                    issues.append("missing_or_zero_net_given")
                if interest < 0:
                    issues.append("negative_interest")
                if loan_amount > 0 and loan_amount - interest != net_given:
                    issues.append("loan_amount_minus_interest_mismatch")

                expected_12 = int((loan_amount * 12) / 100) if loan_amount > 0 else 0
                raw_book = interest - expected_12
                if raw_book == 50:
                    fee_tier = "book_50"
                elif raw_book == 100:
                    fee_tier = "book_100"
                else:
                    fee_tier = "other"

                if not issues:
                    verified = True
                    contractual_interest = expected_12
                    book_charge = raw_book
                    principal_deployed = net_given
                    contractual_repayment = loan_amount
                    contractual_margin = interest
                    capped_proceeds = min(paid, loan_amount)
                    principal_recovered = min(capped_proceeds, net_given)
                    principal_remaining = max(net_given - capped_proceeds, 0)
                    gross_margin_recovered = max(capped_proceeds - net_given, 0)
                    remaining_contractual_margin = max(contractual_margin - gross_margin_recovered, 0)
                    if status in ("COMPLETED", "CLOSED"):
                        settled_loan_profit = gross_margin_recovered
                    elif status == "ACTIVE":
                        active_recovered_margin = gross_margin_recovered

            row = {
                "customer_id": cid,
                "name": c.get("name") or "",
                "type": cust_type,
                "status": status,
                "fee_tier": fee_tier,
                "loan_date": c.get("loan_date"),
                "due_date": c.get("due_date"),
                "selling_price": selling_price,
                "advance_amount": advance_amount,
                "purchase_cost": purchase_cost,
                "loan_amount": loan_amount,
                "net_given": net_given,
                "interest": interest,
                "contractual_interest": contractual_interest,
                "book_charge": book_charge,
                "paid_amount": paid,
                "outstanding": outstanding,
                "overpaid_amount": overpaid_amount,
                "verified_for_profit": verified,
                "verification_issues": issues,
                "contractual_repayment": contractual_repayment,
                "principal_deployed": principal_deployed,
                "contractual_margin": contractual_margin,
                "capped_proceeds": capped_proceeds,
                "principal_recovered": principal_recovered,
                "principal_remaining": principal_remaining,
                "gross_margin_recovered": gross_margin_recovered,
                "settled_loan_profit": settled_loan_profit,
                "active_recovered_margin": active_recovered_margin,
                "remaining_contractual_margin": remaining_contractual_margin,
            }

            if loan_given:
                _add_to_profit_bucket(portfolio, row)
                by_type.setdefault(cust_type, _empty_profit_bucket())
                _add_to_profit_bucket(by_type[cust_type], row)
                if cust_type == "DL":
                    _add_to_profit_bucket(dl_fee_tiers[fee_tier or "other"], row)

            if not verified and loan_given:
                pending_verification.append(row)

            rows.append(row)

        rows.sort(key=lambda r: (0 if not r["verified_for_profit"] else 1, r["type"], -r["gross_margin_recovered"], r["customer_id"]))

        return {
            "mode": eval_mode,
            "status_counts": status_counts,
            "portfolio": portfolio,
            "by_type": by_type,
            "dl_fee_tiers": dl_fee_tiers,
            "pending_verification_count": len(pending_verification),
            "customers": rows,
        }

    all_time_res = evaluate_for_mode("all_time")
    as_of_res = evaluate_for_mode("as_of")
    active_res = as_of_res if selected_mode == "as_of" else all_time_res

    expenses_all_time = sum(int(x.get("amount") or 0) for x in expenses)
    expenses_as_of = sum(
        int(x.get("amount") or 0)
        for x in expenses
        if not x.get("date") or str(x.get("date"))[:10] <= today_str
    )

    cb_col_by_ref_date = defaultdict(list)
    tx_by_ref_date = defaultdict(list)
    for e in cashbook:
        if e.get("source") == "collection":
            cb_col_by_ref_date[(str(e.get("reference_id")), str(e.get("date") or "")[:10])].append(e)
    for t in transactions:
        tx_by_ref_date[(str(t.get("customer_id")), str(t.get("payment_date") or "")[:10])].append(t)

    del_col_count = 0
    del_col_amount = 0
    del_col_refs = set()
    exist_cb_only_count = 0
    exist_cb_only_amount = 0
    exist_tx_only_count = 0
    exist_tx_only_amount = 0

    for (ref, d) in set(cb_col_by_ref_date.keys()) | set(tx_by_ref_date.keys()):
        c_cnt = Counter(int(x.get("amount") or 0) for x in cb_col_by_ref_date[(ref, d)])
        t_cnt = Counter(int(x.get("amount_paid") or 0) for x in tx_by_ref_date[(ref, d)])
        for amt, cnt in (c_cnt - t_cnt).items():
            if ref not in cust_id_strs:
                del_col_count += cnt
                del_col_amount += amt * cnt
                del_col_refs.add(ref)
            else:
                exist_cb_only_count += cnt
                exist_cb_only_amount += amt * cnt
        for amt, cnt in (t_cnt - c_cnt).items():
            exist_tx_only_count += cnt
            exist_tx_only_amount += amt * cnt

    loan_cb_by_ref = defaultdict(list)
    for e in cashbook:
        if e.get("source") == "loan":
            loan_cb_by_ref[str(e.get("reference_id"))].append(e)

    cust_map = {str(c.get("customer_id")): c for c in customers if c.get("customer_id") is not None}
    dup_loan_refs = []
    dup_loan_excess = 0
    for ref, entries in sorted(loan_cb_by_ref.items()):
        if len(entries) > 1 and ref in cust_map:
            total_cb = sum(int(x.get("amount") or 0) for x in entries)
            expected_ng = int(cust_map[ref].get("net_given") or 0)
            excess = total_cb - expected_ng
            dup_loan_excess += max(excess, 0)
            dup_loan_refs.append({
                "customer_id": int(ref) if ref.isdigit() else ref,
                "name": cust_map[ref].get("name") or "",
                "entry_count": len(entries),
                "cashbook_total": total_cb,
                "expected_net_given": expected_ng,
                "excess_amount": excess,
            })

    del_loan_rows = [e for e in cashbook if e.get("source") == "loan" and str(e.get("reference_id")) not in cust_id_strs]
    del_pur_rows = [e for e in cashbook if e.get("source") == "purchase" and str(e.get("reference_id")) not in cust_id_strs]
    del_adv_rows = [e for e in cashbook if e.get("source") == "advance" and str(e.get("reference_id")) not in cust_id_strs]
    orphan_closed_ids = sorted(cid for cid in closed_ids if str(cid) not in cust_id_strs)

    return {
        "as_of_date": today_str,
        "mode": selected_mode,
        "status_counts": active_res["status_counts"],
        "portfolio": active_res["portfolio"],
        "by_type": active_res["by_type"],
        "dl_fee_tiers": active_res["dl_fee_tiers"],
        "pending_verification_count": active_res["pending_verification_count"],
        "comparison": {
            "as_of": {
                "status_counts": as_of_res["status_counts"],
                "portfolio": as_of_res["portfolio"],
                "by_type": as_of_res["by_type"],
                "expenses": expenses_as_of,
            },
            "all_time": {
                "status_counts": all_time_res["status_counts"],
                "portfolio": all_time_res["portfolio"],
                "by_type": all_time_res["by_type"],
                "expenses": expenses_all_time,
            },
        },
        "expenses": {
            "as_of": expenses_as_of,
            "all_time": expenses_all_time,
            "count_all_time": len(expenses),
            "count_as_of": sum(1 for x in expenses if not x.get("date") or str(x.get("date"))[:10] <= today_str),
        },
        "future_dated_receipts": {
            "transaction_count": future_tx_count,
            "total_amount": future_tx_amount,
            "dates": sorted(future_dates_map.values(), key=lambda x: x["payment_date"]),
        },
        "ledger_reconciliation": {
            "transactions_count": len(transactions),
            "transactions_sum": sum(int(t.get("amount_paid") or 0) for t in transactions),
            "cashbook_collections_count": sum(1 for e in cashbook if e.get("source") == "collection"),
            "cashbook_collections_sum": sum(int(e.get("amount") or 0) for e in cashbook if e.get("source") == "collection"),
            "deleted_customer_collections": {
                "count": del_col_count,
                "amount": del_col_amount,
                "customer_refs": sorted(del_col_refs),
            },
            "deleted_customer_loans": {
                "count": len(del_loan_rows),
                "amount": sum(int(e.get("amount") or 0) for e in del_loan_rows),
                "customer_refs": sorted({str(e.get("reference_id")) for e in del_loan_rows}),
            },
            "deleted_customer_purchases": {
                "count": len(del_pur_rows),
                "amount": sum(int(e.get("amount") or 0) for e in del_pur_rows),
            },
            "deleted_customer_advances": {
                "count": len(del_adv_rows),
                "amount": sum(int(e.get("amount") or 0) for e in del_adv_rows),
            },
            "existing_cb_only_collections": {
                "count": exist_cb_only_count,
                "amount": exist_cb_only_amount,
            },
            "existing_tx_only_collections": {
                "count": exist_tx_only_count,
                "amount": exist_tx_only_amount,
            },
            "duplicate_loan_debits": {
                "count": len(dup_loan_refs),
                "excess_amount": dup_loan_excess,
                "items": dup_loan_refs,
            },
            "orphan_closed_settings_count": len(orphan_closed_ids),
            "cashbook_purchase_sum": sum(int(e.get("amount") or 0) for e in cashbook if e.get("source") == "purchase"),
            "furniture_net_given_sum": sum(int(c.get("net_given") or 0) for c in customers if (c.get("type") or "") == "Furniture"),
            "cashbook_advance_sum": sum(int(e.get("amount") or 0) for e in cashbook if e.get("source") == "advance"),
            "furniture_advance_sum": sum(int(c.get("advance_amount") or 0) for c in customers if (c.get("type") or "") == "Furniture"),
            "cashbook_loan_sum": sum(int(e.get("amount") or 0) for e in cashbook if e.get("source") == "loan"),
            "dl_net_given_sum": sum(int(c.get("net_given") or 0) for c in customers if (c.get("type") or "DL") == "DL"),
        },
        "customers": active_res["customers"],
    }


@router.get("/profit-audit")
def get_profit_audit(mode: str = Query("all_time")):
    """Authoritative principal-first profit & financial accuracy audit (read-only)."""
    try:
        customers = get_cached_customers(supabase)
        transactions = get_cached_transactions(supabase)
        cashbook = get_cached_cashbook(supabase)
        expenses = get_cached_expenses(supabase)
        closed_ids = get_closed_customer_ids()

        return compute_profit_audit_report(
            customers=customers,
            transactions=transactions,
            cashbook=cashbook,
            expenses=expenses,
            closed_ids=closed_ids,
            today_date=get_ist_today(),
            mode=mode,
        )
    except HTTPException:
        raise
    except Exception as e:
        return {"error": str(e)}


@router.get("/profit-summary")
def profit_summary():
    try:
        res = supabase.rpc("get_profit_summary").execute()

        if res.data:
            return res.data[0]

        return {
            "total_given": 0,
            "total_collected": 0,
            "profit": 0
        }

    except Exception as e:
        return {"error": str(e)}

@router.get("/profit-by-category")
def profit_by_category():
    try:
        res = supabase.rpc("get_profit_by_category").execute()

        if res.data:
            return res.data

        return []
    except Exception as e:
        return {"error": str(e)}
    
def get_cash_checkpoint() -> Optional[dict]:
    """
    Load the active dated Available Cash checkpoint from cached `app_settings`.

    Fail-closed contract:
    - Returns None ONLY when `app_settings` was fetched successfully and no
      `cash_checkpoint` key exists (preserving legacy behavior before activation).
    - Raises HTTP 503 if `app_settings` cannot be fetched (transient or persistent)
      or if an existing `cash_checkpoint` row is malformed/incomplete, so we NEVER
      treat a fetch failure as "checkpoint does not exist" or display misleading
      raw unadjusted Available Cash.
    """
    try:
        settings_rows = get_cached_app_settings(supabase)
    except Exception as e:
        print(f"[cash_checkpoint] Error loading app_settings: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Cash checkpoint settings are temporarily unavailable. Refusing to display unadjusted cash balance. Please retry.",
        )

    matched_row = None
    for row in settings_rows:
        if row.get("key") == "cash_checkpoint":
            matched_row = row
            break

    # Genuine missing key: safe to preserve pre-activation legacy behavior.
    if matched_row is None:
        return None

    raw = matched_row.get("value")
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        print("[cash_checkpoint] Key exists with empty value; failing closed.")
        raise HTTPException(
            status_code=503,
            detail="Cash checkpoint configuration is empty or incomplete. Refusing to display unadjusted cash balance.",
        )

    try:
        cp = json.loads(raw) if isinstance(raw, str) else raw
    except Exception as e:
        print(f"[cash_checkpoint] Invalid JSON in cash_checkpoint row: {e}")
        raise HTTPException(
            status_code=503,
            detail="Cash checkpoint configuration is invalid. Refusing to display unadjusted cash balance.",
        )

    if (
        isinstance(cp, dict)
        and cp.get("checkpoint_date")
        and cp.get("checkpoint_adjustment") is not None
    ):
        return cp

    print("[cash_checkpoint] Incomplete cash_checkpoint payload; failing closed.")
    raise HTTPException(
        status_code=503,
        detail="Cash checkpoint configuration is incomplete. Refusing to display unadjusted cash balance.",
    )


def _signed_cash_amount(entry: dict) -> int:
    amt = int(entry.get("amount") or 0)
    return amt if entry.get("type") == "credit" else -amt


def _build_reconciliation_meta(
    checkpoint: dict,
    rows: list[dict],
    raw_cash_balance: int,
) -> dict:
    excluded_ids = {int(x) for x in (checkpoint.get("unresolved_excluded_cashbook_ids") or [])}
    unresolved_items = [
        {
            "id": x.get("id"),
            "date": str(x.get("date") or "")[:10],
            "source": x.get("source"),
            "type": x.get("type"),
            "amount": int(x.get("amount") or 0),
            "reference_id": x.get("reference_id"),
        }
        for x in rows
        if x.get("id") in excluded_ids
    ]
    unresolved_items.sort(key=lambda item: (item["date"], item["id"] or 0))
    return {
        "checkpoint_active": True,
        "checkpoint_date": checkpoint.get("checkpoint_date"),
        "verified_amount": int(checkpoint.get("verified_amount") or 0),
        "baseline_max_cashbook_id": checkpoint.get("baseline_max_cashbook_id"),
        "checkpoint_adjustment": int(checkpoint.get("checkpoint_adjustment") or 0),
        "raw_cash_balance": raw_cash_balance,
        "redated_batch_count": checkpoint.get("redated_batch_count"),
        "redated_batch_amount": checkpoint.get("redated_batch_amount"),
        "unresolved_excluded_count": len(unresolved_items),
        "unresolved_excluded_amount": sum(u["amount"] for u in unresolved_items),
        "unresolved_items": unresolved_items,
        "note": checkpoint.get("note") or "",
    }


def compute_cash_balance_from_rows(
    data: list[dict],
    today_str: str,
    checkpoint: Optional[dict] = None,
) -> dict:
    """
    Pure cash balance calculation with optional dated physical-cash checkpoint.

    When `checkpoint` is active and `today_str >= checkpoint_date`:
    - Excludes ONLY the explicitly listed `unresolved_excluded_cashbook_ids` (never broadly
      excludes future or historical rows).
    - Applies `checkpoint_adjustment = verified_amount - baseline_raw_ledger_sum`, so:
        * The re-dated Nov 30 batch is never double-counted.
        * Genuine subsequent collections, loans, expenses, backdated additions, edits,
          and reversals all propagate automatically and consistently.
    """
    cp_active = bool(checkpoint and today_str >= checkpoint["checkpoint_date"])
    excluded_ids = (
        {int(x) for x in (checkpoint.get("unresolved_excluded_cashbook_ids") or [])}
        if cp_active
        else set()
    )
    cp_adjustment = int(checkpoint["checkpoint_adjustment"]) if cp_active else 0

    operational_data = [
        x for x in data
        if x.get("id") not in excluded_ids
        and (not x.get("date") or str(x.get("date"))[:10] <= today_str)
    ]

    total_investment = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "investment"
    )
    total_collection = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "collection"
    )
    total_advance = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "advance"
    )
    total_loan_given = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "loan"
    )
    total_purchase = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "purchase"
    )
    total_expense = sum(
        int(x.get("amount", 0))
        for x in operational_data
        if x.get("source") == "expense"
    )

    total_migration_offset = sum(
        _signed_cash_amount(x)
        for x in operational_data
        if x.get("source") == "migration_offset"
    )

    raw_cash_balance = (
        total_investment
        + total_collection
        + total_advance
        + total_migration_offset
        - total_loan_given
        - total_purchase
        - total_expense
    )

    cash_balance = raw_cash_balance + cp_adjustment

    result = {
        "cash_balance": cash_balance,
        "total_investment": total_investment,
        "total_collection": total_collection,
        "total_advance": total_advance,
        "total_loan_given": total_loan_given,
        "total_purchase": total_purchase,
        "total_expense": total_expense,
    }

    if cp_active:
        result["reconciliation"] = _build_reconciliation_meta(
            checkpoint, data, raw_cash_balance
        )

    return result


def compute_cash_flow_from_rows(
    data: list[dict],
    selected_date: str,
    checkpoint: Optional[dict] = None,
) -> dict:
    """
    Pure daily cash-flow calculation aligned with `compute_cash_balance_from_rows`.

    - For dates `< checkpoint_date`: pure historical ledger flow (zero adjustment).
    - For `selected_date == checkpoint_date`: applies `reconciliation_adjustment` explicitly
      between `opening_cash` and `closing_cash` so closing_cash == verified physical cash (+ any
      genuine entries on that date).
    - For dates `> checkpoint_date`: carries `checkpoint_adjustment` into `opening_cash` and
      excludes only `unresolved_excluded_cashbook_ids` while reporting them in `reconciliation`.
    """
    cp_date = checkpoint.get("checkpoint_date") if checkpoint else None
    cp_active = bool(checkpoint and cp_date and selected_date >= cp_date)
    excluded_ids = (
        {int(x) for x in (checkpoint.get("unresolved_excluded_cashbook_ids") or [])}
        if cp_active
        else set()
    )
    cp_adjustment = int(checkpoint["checkpoint_adjustment"]) if cp_active else 0

    today_entries = []
    previous_entries = []
    for entry in data:
        if entry.get("id") in excluded_ids:
            continue
        entry_date = str(entry.get("date") or "")[:10]
        if entry_date == selected_date:
            today_entries.append(entry)
        elif entry_date < selected_date:
            previous_entries.append(entry)

    raw_opening = sum(_signed_cash_amount(item) for item in previous_entries)
    if cp_active and selected_date > cp_date:
        opening_cash = raw_opening + cp_adjustment
        reconciliation_adjustment = 0
    elif cp_active and selected_date == cp_date:
        opening_cash = raw_opening
        reconciliation_adjustment = cp_adjustment
    else:
        opening_cash = raw_opening
        reconciliation_adjustment = 0

    investments = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "investment")
    collections = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "collection")
    advances = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "advance")
    purchases = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "purchase")
    loans = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "loan")
    expenses = sum(int(x.get("amount") or 0) for x in today_entries if x.get("source") == "expense")
    migration_offset = sum(
        _signed_cash_amount(x)
        for x in today_entries
        if x.get("source") == "migration_offset"
    )

    closing_cash = (
        opening_cash
        + investments
        + collections
        + advances
        + migration_offset
        + reconciliation_adjustment
        - purchases
        - loans
        - expenses
    )

    result = {
        "opening_cash": opening_cash,
        "investments": investments,
        "collections": collections,
        "advances": advances,
        "purchases": purchases,
        "loans": loans,
        "expenses": expenses,
        "net_cash_movement": closing_cash - opening_cash,
        "closing_cash": closing_cash,
        "reconciliation_adjustment": reconciliation_adjustment,
    }

    if cp_active:
        result["reconciliation"] = _build_reconciliation_meta(
            checkpoint,
            data,
            raw_opening + investments + collections + advances + migration_offset - purchases - loans - expenses,
        )

    return result


@router.get("/cash-balance")
def get_cash_balance(target_date: Optional[str] = None):
    try:
        data = get_cached_cashbook(supabase)
        today_str = target_date or get_ist_today_str()
        checkpoint = get_cash_checkpoint()
        return compute_cash_balance_from_rows(data, today_str, checkpoint)
    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[cash_balance] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Cash balance is temporarily unavailable. Please retry.",
        )
    except Exception as e:
        return {"error": str(e)}


@router.get("/cashbook")
def get_cashbook():
    try:
        all_rows = list(get_cached_cashbook(supabase))
        all_rows.sort(key=lambda r: str(r.get("date") or ""), reverse=True)
        return all_rows
    except Exception as e:
        return {"error": str(e)}


@router.get("/expected-profit")
def expected_profit():
    try:
        total_profit = sum(
            c.get("interest", 0) or 0
            for c in get_cached_customers(supabase)
            if c.get("loan_given", True)
        )
        return {"expected_profit": total_profit}
    except Exception as e:
        return {"error": str(e)}


def get_today_expenses(selected_date: Optional[str] = None):
    today = resolve_date_str(selected_date)
    try:
        ctx = _get_excluded_historical_context(today)
        excluded_expense_ids = ctx["excluded_expense_ids"]
        rows = [
            {
                "id": e.get("id"),
                "amount": e.get("amount"),
                "note": e.get("note"),
                "created_at": e.get("created_at"),
            }
            for e in get_cached_expenses(supabase)
            if str(e.get("date") or "")[:10] == today
            and e.get("id") not in excluded_expense_ids
        ]
        rows.sort(key=lambda e: str(e.get("created_at") or ""), reverse=True)
        return rows
    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[today_expenses] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Expenses are temporarily unavailable. Please retry.",
        )

@router.get("/business-summary")
def business_summary():
    try:
        customers = get_cached_customers(supabase)
        txns = get_cached_transactions(supabase)
        cash = get_cash_balance()
        if isinstance(cash, dict) and "error" in cash:
            raise HTTPException(
                status_code=503,
                detail="Cash balance is temporarily unavailable. Please retry.",
            )
        today = get_daily_summary()
        expected_total = sum(
            c.get("interest", 0) or 0
            for c in customers
            if c.get("loan_given", True)
        )
        expected = {"expected_profit": expected_total}
        total_customers = len(customers)

        today_str = get_ist_today_str()
        paid_map = {}
        paid_as_of_map = {}
        future_receipt_count = 0
        future_receipt_amount = 0

        for txn in txns:
            cid = txn["customer_id"]
            amt = txn.get("amount_paid", 0) or 0
            pdate = str(txn.get("payment_date") or "")[:10]
            paid_map[cid] = paid_map.get(cid, 0) + amt
            if pdate and pdate > today_str:
                future_receipt_count += 1
                future_receipt_amount += amt
            else:
                paid_as_of_map[cid] = paid_as_of_map.get(cid, 0) + amt

        closed_ids = get_closed_customer_ids()
        outstanding = 0
        as_of_outstanding = 0
        active_loans = 0
        active_loans_as_of = 0
        completed_unclosed = 0
        closed_count = 0
        pending_count = 0

        for customer in customers:
            cid = customer.get("customer_id")
            if cid in closed_ids:
                closed_count += 1
                continue
            if not customer.get("loan_given", True):
                pending_count += 1
                continue

            loan_amount = customer.get("loan_amount", 0) or 0
            collected = paid_map.get(cid, 0)
            collected_as_of = paid_as_of_map.get(cid, 0)
            bal = max(loan_amount - collected, 0)
            bal_as_of = max(loan_amount - collected_as_of, 0)

            if bal_as_of > 0:
                as_of_outstanding += bal_as_of
                active_loans_as_of += 1

            if bal <= 0:
                completed_unclosed += 1
                continue

            outstanding += bal
            active_loans += 1

        return {
            "available_cash": cash.get("cash_balance", 0),
            "today_collection": today.get("total_collected", 0),
            "today_expense": today.get("total_expense", 0),
            "outstanding": outstanding,
            "all_time_outstanding": outstanding,
            "as_of_outstanding": as_of_outstanding,
            "future_receipt_count": future_receipt_count,
            "future_receipt_amount": future_receipt_amount,
            "expected_profit": expected.get("expected_profit", 0),
            "active_loans": active_loans,
            "active_loans_as_of": active_loans_as_of,
            "completed_unclosed": completed_unclosed,
            "closed_count": closed_count,
            "pending_count": pending_count,
            "total_customers": total_customers
        }

    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[business_summary] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Business summary is temporarily unavailable. Please retry.",
        )
    except Exception as e:
        return {"error": str(e)}

def calculate_cash_flow(selected_date: str):
    data = get_cached_cashbook(supabase)
    checkpoint = get_cash_checkpoint()
    return compute_cash_flow_from_rows(data, selected_date, checkpoint)

@router.get("/cash-flow/{selected_date}")
def cash_flow(selected_date: str):

    try:
        return calculate_cash_flow(selected_date)

    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[cash_flow] Transient upstream error: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Cash flow is temporarily unavailable. Please retry.",
        )
    except Exception as e:
        return {"error": str(e)}


@router.get("/cash-flow")
def get_today_cash_flow(date: Optional[str] = Query(None)):

    return calculate_cash_flow(resolve_date_str(date))


@router.get("/loans-by-date/{selected_date}")
def loans_by_date(selected_date: str):
    return get_loans_by_date_logic(selected_date)


@router.get("/loans-by-date")
def loans_today(date: Optional[str] = Query(None)):
    return get_loans_by_date_logic(resolve_date_str(date))


# ============================================================
# MIGRATION & INVESTMENT ENDPOINTS
# ============================================================

@router.get("/migration-status")
def get_migration_status():
    """Check whether the one-time initial migration has been completed."""
    try:
        res = (
            supabase.table("app_settings")
            .select("key,value")
            .in_("key", ["migration_completed", "migration_offset_amount"])
            .execute()
        )
        settings = {row["key"]: row["value"] for row in (res.data or [])}

        if "migration_completed" in settings:
            return {
                "completed": True,
                "completed_at": settings["migration_completed"],
                "offset_amount": int(settings.get("migration_offset_amount", 0)),
            }

        return {
            "completed": False,
            "completed_at": None,
            "offset_amount": None,
        }
    except Exception:
        # Table may not exist yet
        return {
            "completed": False,
            "completed_at": None,
            "offset_amount": None,
        }


@router.post("/complete-migration")
def complete_migration():
    """
    Finalize the one-time initial migration offset.
    Blocked once migration_completed is set or any migration_offset row exists,
    so historical migration offsets and the dated cash checkpoint cannot be overwritten.
    """
    try:
        settings_res = (
            supabase.table("app_settings")
            .select("key,value")
            .eq("key", "migration_completed")
            .limit(1)
            .execute()
        )
        if settings_res.data:
            raise HTTPException(
                status_code=409,
                detail="Initial migration is already completed. Historical migration offsets cannot be overwritten.",
            )

        existing_offset = (
            supabase.table("cashbook")
            .select("id")
            .eq("source", "migration_offset")
            .limit(1)
            .execute()
            .data or []
        )
        if existing_offset:
            raise HTTPException(
                status_code=409,
                detail="Existing migration_offset cashbook entry detected. Preserving historical offset; refusing to recalibrate.",
            )

        cash = get_cash_balance()
        if "error" in cash:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to calculate balance: {cash['error']}",
            )
        current_balance = cash["cash_balance"]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Failed to calculate balance: {e}",
        )

    now = datetime.now(timezone.utc).isoformat() + "Z"
    yesterday_str = (get_ist_today() - timedelta(days=1)).strftime("%Y-%m-%d")
    offset_date = f"{yesterday_str}T23:59:59"

    # If already exactly 0, nothing to offset
    if current_balance == 0:
        return {
            "message": "Available Cash is already ₹0. Migration is completely balanced.",
            "offset_amount": 0,
            "current_balance": 0
        }

    offset_amount = abs(current_balance)
    offset_type = "credit" if current_balance < 0 else "debit"

    supabase.table("cashbook").insert({
        "amount": offset_amount,
        "type": offset_type,
        "source": "migration_offset",
        "reference_id": f"migration_{now}",
        "date": offset_date
    }).execute()
    final_offset_amount = offset_amount

    supabase.table("app_settings").upsert({
        "key": "migration_completed",
        "value": now
    }).execute()

    supabase.table("app_settings").upsert({
        "key": "migration_offset_amount",
        "value": str(final_offset_amount)
    }).execute()
    invalidate_financial_caches()

    return {
        "message": "Initial migration completed successfully. Available Cash is now ₹0.",
        "offset_amount": final_offset_amount,
        "offset_type": offset_type,
        "completed_at": now,
    }


@router.post("/add-investment")
def add_investment(data: InvestmentCreate):
    """Add a permanent investment (cash inflow) atomically with idempotency & date guard."""
    today_ist = get_ist_today()
    try:
        op_key = validate_operation_key(data.operation_key)
        amt = validate_positive_int(data.amount, "Investment amount")
        inv_date = validate_business_date(data.date, today_ist, "Investment date")
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_add_investment",
            {
                "p_amount": amt,
                "p_note": (data.note or "").strip(),
                "p_date": inv_date,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Investment recording returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)