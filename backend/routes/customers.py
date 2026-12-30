from fastapi import APIRouter, HTTPException
from typing import Optional
import httpx
from backend.db import supabase
from backend.schemas import CustomerCreate, CustomerUpdate, CustomerActivate
from backend.services.write_safety import (
    WriteSafetyError,
    validate_operation_key,
    validate_positive_int,
    validate_business_date,
    validate_dl_terms,
    validate_furniture_terms,
    raise_http_from_rpc_error,
)
from backend.services.perf_cache import (
    get_cached_app_settings,
    get_cached_customers,
    get_cached_transactions,
    invalidate_financial_caches,
)
from datetime import datetime, timedelta, timezone
import json

IST = timezone(timedelta(hours=5, minutes=30))

router = APIRouter(prefix="/customers", tags=["Customers"])

def get_closed_customer_ids() -> set:
    try:
        rows = get_cached_app_settings(supabase)
    except Exception as exc:
        print(f"[customers] Error loading closed_loan_* settings: {type(exc).__name__}: {exc}")
        raise HTTPException(
            status_code=503,
            detail="Loan closure settings are temporarily unavailable. Please retry.",
        )

    ids = set()
    for r in rows:
        k = r.get("key", "")
        if k.startswith("closed_loan_"):
            try:
                ids.add(int(k.replace("closed_loan_", "")))
            except ValueError:
                pass
    return ids


@router.post("/add")
def add_customer(data: CustomerCreate):
    today_ist = datetime.now(IST).date()
    try:
        op_key = validate_operation_key(data.operation_key)
        validate_positive_int(data.customer_id, "Customer ID")
        if not (data.name or "").strip():
            raise WriteSafetyError("Customer name is required.", 400)
        if len(str(data.phone or "").strip()) < 10:
            raise WriteSafetyError("Valid phone number is required.", 400)

        payload = data.model_dump(exclude={"operation_key"})
        if data.type == "Furniture":
            terms = validate_furniture_terms(
                selling_price=data.selling_price,
                advance_amount=data.advance_amount,
                interest=data.interest,
                loan_date=data.loan_date,
                due_date=data.due_date,
                loan_given=data.loan_given,
                today_ist=today_ist,
            )
            payload.update(terms)
        else:
            terms = validate_dl_terms(
                loan_amount=data.loan_amount,
                loan_date=data.loan_date,
                loan_given=data.loan_given,
                today_ist=today_ist,
            )
            payload.update(terms)
            payload["selling_price"] = None
            payload["advance_amount"] = 0
            if data.loan_given and terms["loan_date"]:
                payload["due_date"] = (
                    datetime.strptime(terms["loan_date"], "%Y-%m-%d") + timedelta(days=100)
                ).strftime("%Y-%m-%d")
            else:
                payload["due_date"] = None
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_add_customer",
            {
                "p_payload": payload,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Customer creation returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)

@router.get("/")
def get_customers():
    try:
        raw_customers = get_cached_customers(supabase)
        all_txns = get_cached_transactions(supabase)
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as exc:
        print(f"[customers] Transient upstream error loading customers: {type(exc).__name__}: {exc}")
        raise HTTPException(
            status_code=503,
            detail="Database connection was briefly interrupted. Please retry.",
        )

    paid_map = {}
    for t in all_txns:
        cid = t.get("customer_id")
        if cid is not None:
            paid_map[cid] = paid_map.get(cid, 0) + (t.get("amount_paid", 0) or 0)

    closed_ids = get_closed_customer_ids()

    customers = []
    for raw in raw_customers:
        place_info = raw.get("places") or {}
        cid = raw.get("customer_id")
        paid = paid_map.get(cid, 0)
        bal = (raw.get("loan_amount") or 0) - paid
        is_closed = cid in closed_ids
        if is_closed:
            status = "CLOSED"
        elif not raw.get("loan_given", True):
            status = "PENDING"
        elif bal <= 0:
            status = "COMPLETED"
        else:
            status = "ACTIVE"
        customers.append({
            "customer_id": cid,
            "name": raw.get("name"),
            "address": raw.get("address"),
            "loan_given": raw.get("loan_given"),
            "loan_date": raw.get("loan_date"),
            "ready_to_close": raw.get("ready_to_close"),
            "loan_amount": raw.get("loan_amount"),
            "type": raw.get("type"),
            "place_id": raw.get("place_id"),
            "place_name": place_info.get("name"),
            "place_priority": place_info.get("priority"),
            "total_paid": paid,
            "balance": bal,
            "is_closed": is_closed,
            "status": status,
        })

    return customers

@router.delete("/delete/{customer_id}")
def delete_customer(customer_id: int):
    try:
        # Never silently delete customer financial history!
        tx_check = (
            supabase.table("transactions")
            .select("id")
            .eq("customer_id", customer_id)
            .limit(1)
            .execute()
        )
        cb_check = (
            supabase.table("cashbook")
            .select("id")
            .eq("reference_id", str(customer_id))
            .limit(1)
            .execute()
        )
        if tx_check.data or cb_check.data:
            raise HTTPException(
                status_code=409,
                detail="Cannot delete customer with existing financial history. Settle and manually close the loan instead.",
            )

        res = (
            supabase.table("customers")
            .delete()
            .eq("customer_id", customer_id)
            .execute()
        )

        if not res.data:
            raise HTTPException(status_code=404, detail="Customer not found or already deleted")

        invalidate_financial_caches()
        return {"message": "Customer deleted successfully"}

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    
@router.put("/activate-loan/{customer_id}")
def activate_loan(customer_id: int, data: CustomerActivate):
    today_ist = datetime.now(IST).date()
    try:
        op_key = validate_operation_key(data.operation_key)
        ld_str = validate_business_date(data.loan_date, today_ist, "Loan given date")
        dd_str = None
        if data.due_date and str(data.due_date).strip():
            dd_s = str(data.due_date).strip()[:10]
            try:
                datetime.strptime(dd_s, "%Y-%m-%d")
            except ValueError:
                raise WriteSafetyError("Invalid due date format. Use YYYY-MM-DD.", 400)
            dd_str = dd_s
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_activate_loan",
            {
                "p_customer_id": customer_id,
                "p_loan_date": ld_str,
                "p_due_date": dd_str,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Loan activation returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)
    

@router.put("/close-loan/{customer_id}")
def close_loan(customer_id: int, operation_key: Optional[str] = None):
    today_ist = datetime.now(IST).date()
    try:
        op_key = validate_operation_key(operation_key)
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)
    try:
        rpc_res = supabase.rpc(
            "r3_close_loan",
            {
                "p_customer_id": customer_id,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Loan closure returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)

@router.put("/reopen-loan/{customer_id}")
def reopen_loan(customer_id: int, operation_key: Optional[str] = None):
    today_ist = datetime.now(IST).date()
    try:
        op_key = validate_operation_key(operation_key)
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)
    try:
        rpc_res = supabase.rpc(
            "r3_reopen_loan",
            {
                "p_customer_id": customer_id,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Loan reopen returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)

@router.put("/update/{customer_id}")
def update_customer(customer_id: int, data: CustomerUpdate):
    today_ist = datetime.now(IST).date()
    patch = data.model_dump(exclude_unset=True, exclude={"operation_key"})

    if not patch:
        raise HTTPException(status_code=400, detail="No fields to update.")

    try:
        op_key = validate_operation_key(data.operation_key)
        if "loan_amount" in patch and patch["loan_amount"] is not None:
            validate_positive_int(patch["loan_amount"], "Loan amount")
        if "loan_date" in patch and patch["loan_date"] is not None:
            patch["loan_date"] = validate_business_date(patch["loan_date"], today_ist, "Loan date")
        if "due_date" in patch and patch["due_date"] is not None and str(patch["due_date"]).strip():
            dd_s = str(patch["due_date"]).strip()[:10]
            try:
                datetime.strptime(dd_s, "%Y-%m-%d")
            except ValueError:
                raise WriteSafetyError("Invalid due date format. Use YYYY-MM-DD.", 400)
            patch["due_date"] = dd_s
    except WriteSafetyError as err:
        raise HTTPException(status_code=err.status_code, detail=err.message)

    try:
        rpc_res = supabase.rpc(
            "r3_update_customer",
            {
                "p_customer_id": customer_id,
                "p_patch": patch,
                "p_operation_key": op_key,
                "p_today_ist": today_ist.isoformat(),
            },
        ).execute()
        if not rpc_res.data:
            raise HTTPException(status_code=500, detail="Customer update returned empty result.")
        invalidate_financial_caches()
        return rpc_res.data
    except HTTPException:
        raise
    except Exception as exc:
        raise_http_from_rpc_error(exc)