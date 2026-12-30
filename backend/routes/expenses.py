from fastapi import APIRouter, HTTPException, Query
from typing import Optional
from backend.db import supabase
from backend.schemas import ExpenseCreate
from backend.services.write_safety import (
    WriteSafetyError,
    validate_operation_key,
    validate_positive_int,
    validate_business_date,
    raise_http_from_rpc_error,
)
from backend.services.perf_cache import (
    get_cached_expenses,
    invalidate_financial_caches,
)
from datetime import datetime, timezone, timedelta

IST = timezone(timedelta(hours=5, minutes=30))

router = APIRouter(prefix="/expenses", tags=["Expenses"])


@router.post("/add")
def add_expense(data: ExpenseCreate):
    today_ist = datetime.now(IST).date()
    try:
        op_key = validate_operation_key(data.operation_key)
        amt = validate_positive_int(data.amount, "Expense amount")
        exp_date = validate_business_date(data.date, today_ist, "Expense date")
        note = (data.note or "").strip()
        if not note:
            raise WriteSafetyError("Expense note is required.", 400)
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_add_expense",
            {
                "p_amount": amt,
                "p_note": note,
                "p_date": exp_date,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Expense recording returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)


@router.get("/today")
def get_today_expense(date: Optional[str] = Query(None)):

    today = date.strip() if (isinstance(date, str) and len(date.strip()) == 10) else datetime.now(IST).strftime("%Y-%m-%d")

    expenses = [e for e in get_cached_expenses(supabase) if str(e.get("date") or "")[:10] == today]
    total_expense = sum(e.get("amount", 0) or 0 for e in expenses)

    return {
        "date": today,
        "total_expense": total_expense,
        "expenses": expenses
    }