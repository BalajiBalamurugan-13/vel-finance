import os
import sys
import unittest
from datetime import date
from unittest.mock import patch

import httpx
from fastapi import HTTPException

os.environ.setdefault("SUPABASE_URL", "https://example-dl.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "sb_secret_test_placeholder")
os.environ.setdefault("DL_ALLOWED_EMAILS", "me@family.test")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.routes import transactions as tx


# 100% synthetic fixtures (zero production IDs, zero production amounts)
SYN_CHECKPOINT = {
    "checkpoint_date": "2026-12-20",
    "verified_amount": 5000,
    "baseline_max_cashbook_id": 900,
    "baseline_raw_ledger_sum": 7000,
    "checkpoint_adjustment": -2000,
    "unresolved_excluded_cashbook_ids": [501, 502, 503],
    "unresolved_excluded_amount": 2250,
}

SYN_CASHBOOK = [
    # Historical baseline net = 7000
    {"id": 100, "date": "2026-11-01", "source": "investment", "type": "credit", "amount": 7000, "reference_id": None},
    # Unresolved historical entries dated 2026-12-21 (excluded from cash flow & KPIs)
    {"id": 501, "date": "2026-12-21", "source": "loan", "type": "debit", "amount": 1200, "reference_id": "204"},
    {"id": 502, "date": "2026-12-21", "source": "loan", "type": "debit", "amount": 800, "reference_id": "205"},
    {"id": 503, "date": "2026-12-21", "source": "expense", "type": "debit", "amount": 250, "reference_id": None},
]

SYN_EXPENSES = [
    # Single unique pre-checkpoint expense matching unresolved unlinked cb 503 (amount 250)
    {"id": 71, "date": "2026-12-21", "amount": 250, "note": "Unresolved legacy", "created_at": "2026-12-01T10:00:00Z"},
]

SYN_CUSTOMERS = [
    # DL #201: paid 9960 of 10000 -> current_balance 40 (< daily 100)
    {
        "customer_id": 201, "name": "Alpha", "type": "DL", "loan_amount": 10000,
        "net_given": 8700, "loan_given": True, "loan_date": "2026-10-01",
        "due_date": "2027-01-09", "ready_to_close": False, "place_id": 1,
        "places": {"id": 1, "name": "North", "priority": 1},
    },
    # DL #202: owed 4000 as of 2026-11-15, later settled & closed in Dec
    {
        "customer_id": 202, "name": "Beta", "type": "DL", "loan_amount": 5000,
        "net_given": 4300, "loan_given": True, "loan_date": "2026-10-01",
        "due_date": "2027-01-09", "ready_to_close": True, "place_id": 1,
        "places": {"id": 1, "name": "North", "priority": 1},
    },
    # Furniture #203: 18-day payment gap but due date in future -> manual input only, stays Current
    {
        "customer_id": 203, "name": "Gamma", "type": "Furniture", "loan_amount": 6000,
        "net_given": 4000, "loan_given": True, "loan_date": "2026-11-01",
        "due_date": "2027-03-01", "ready_to_close": False, "place_id": 1,
        "places": {"id": 1, "name": "North", "priority": 1},
    },
    # Unresolved historical loan ref #204 dated 2026-12-21
    {
        "customer_id": 204, "name": "Delta", "type": "DL", "loan_amount": 1500,
        "net_given": 1200, "loan_given": True, "loan_date": "2026-12-21",
        "due_date": "2027-03-31", "ready_to_close": False, "place_id": 1,
        "places": {"id": 1, "name": "North", "priority": 1},
    },
]

SYN_TXNS = [
    {"id": 1001, "customer_id": 201, "amount_paid": 4000, "payment_date": "2026-11-10", "created_at": "2026-11-10T09:00:00Z"},
    {"id": 1002, "customer_id": 201, "amount_paid": 5960, "payment_date": "2026-12-10", "created_at": "2026-12-10T09:00:00Z"},
    {"id": 1003, "customer_id": 202, "amount_paid": 1000, "payment_date": "2026-11-05", "created_at": "2026-11-05T09:00:00Z"},
    {"id": 1004, "customer_id": 202, "amount_paid": 4000, "payment_date": "2026-12-05", "created_at": "2026-12-05T09:00:00Z"},
    {"id": 1005, "customer_id": 203, "amount_paid": 1000, "payment_date": "2026-12-03", "created_at": "2026-12-03T09:00:00Z"},
]


class TestPostReleaseFixes(unittest.TestCase):
    def _patches(self, cashbook=None, expenses=None, customers=None, txns=None, closed=None, today="2026-12-21"):
        return [
            patch.object(tx, "get_cash_checkpoint", return_value=SYN_CHECKPOINT),
            patch.object(tx, "get_cached_cashbook", return_value=list(cashbook if cashbook is not None else SYN_CASHBOOK)),
            patch.object(tx, "get_cached_expenses", return_value=list(expenses if expenses is not None else SYN_EXPENSES)),
            patch.object(tx, "get_cached_customers", return_value=[dict(c) for c in (customers if customers is not None else SYN_CUSTOMERS)]),
            patch.object(tx, "get_cached_transactions", return_value=[dict(t) for t in (txns if txns is not None else SYN_TXNS)]),
            patch.object(tx, "get_cached_places", return_value=[{"id": 1, "name": "North", "priority": 1}]),
            patch.object(tx, "get_place_sessions", return_value={}),
            patch.object(tx, "get_closed_customer_ids", return_value=set(closed or set())),
            patch.object(tx, "get_ist_today_str", return_value=today),
        ]

    def test_no_new_activity_kpis_derived_from_cash_flow(self):
        ps = self._patches()
        for p in ps: p.start()
        try:
            dash = tx.get_dashboard("2026-12-21")
            hist = tx.summary_by_date("2026-12-21")
            cf = tx.calculate_cash_flow("2026-12-21")
            loans = tx.get_loans_by_date_logic("2026-12-21")

            self.assertEqual(cf["opening_cash"], 5000)
            self.assertEqual(cf["closing_cash"], 5000)
            self.assertEqual(cf["net_cash_movement"], 0)
            self.assertEqual(dash["cash"]["cash_balance"], 5000)
            self.assertEqual(dash["summary"]["total_collected"], 0)
            self.assertEqual(dash["summary"]["total_expense"], 0)
            self.assertEqual(dash["summary"]["net_amount"], 0)
            self.assertEqual(dash["summary"]["net_cash_movement"], 0)
            self.assertEqual(dash["today_expenses"], [])
            self.assertEqual(loans["loans"], [])
            self.assertEqual(hist["expense"], 0)
            self.assertEqual(hist["collection"], 0)
            self.assertEqual(hist["net"], 0)
        finally:
            for p in ps: p.stop()

    def test_exact_expense_id_linkage_and_ambiguous_legacy_never_guesses(self):
        # A. Exact linkage excludes linked row 88 even when another identical-amount row 89 exists
        cb_linked = [
            {"id": 100, "date": "2026-11-01", "source": "investment", "type": "credit", "amount": 7000, "reference_id": None},
            {"id": 503, "date": "2026-12-21", "source": "expense", "type": "debit", "amount": 250, "reference_id": "88", "expense_id": 88},
        ]
        exps_linked = [
            {"id": 88, "date": "2026-12-21", "amount": 250, "note": "Linked old", "created_at": "2026-12-01T08:00:00Z"},
            {"id": 89, "date": "2026-12-21", "amount": 250, "note": "Keep visible", "created_at": "2026-12-01T09:00:00Z"},
        ]
        ps = self._patches(cashbook=cb_linked, expenses=exps_linked)
        for p in ps: p.start()
        try:
            ctx = tx._get_excluded_historical_context("2026-12-21")
            self.assertEqual(ctx["excluded_expense_ids"], {88})
            self.assertFalse(ctx["expense_detail_ambiguous"])
        finally:
            for p in ps: p.stop()

        # B. Two identical pre-checkpoint unlinked candidates -> AMBIGUOUS: never pick oldest, keep visible & flag
        exps_ambig = [
            {"id": 71, "date": "2026-12-21", "amount": 250, "note": "Candidate A", "created_at": "2026-12-01T08:00:00Z"},
            {"id": 72, "date": "2026-12-21", "amount": 250, "note": "Candidate B", "created_at": "2026-12-02T08:00:00Z"},
        ]
        ps2 = self._patches(expenses=exps_ambig)
        for p in ps2: p.start()
        try:
            dash = tx.get_dashboard("2026-12-21")
            hist = tx.summary_by_date("2026-12-21")
            self.assertTrue(dash.get("expense_detail_ambiguous"))
            self.assertTrue(hist.get("expense_detail_ambiguous"))
            # Cash KPI still cleanly 0 from checkpoint-aware cash flow (unaffected by ambiguous detail)
            self.assertEqual(dash["summary"]["total_expense"], 0)
            self.assertEqual(dash["cash"]["cash_balance"], 5000)
            # Both ambiguous candidates kept visible rather than guessing oldest
            self.assertEqual(len(dash["today_expenses"]), 2)
        finally:
            for p in ps2: p.stop()

    def test_genuine_new_loan_furniture_collection_investment_and_identical_expense(self):
        new_cust = {
            "customer_id": 206, "name": "New Furn", "type": "Furniture", "loan_amount": 7000,
            "net_given": 5000, "loan_given": True, "loan_date": "2026-12-21",
            "due_date": "2027-04-01", "ready_to_close": False, "place_id": 1,
            "places": {"id": 1, "name": "North", "priority": 1},
        }
        cb = list(SYN_CASHBOOK) + [
            {"id": 901, "date": "2026-12-21", "source": "investment", "type": "credit", "amount": 1000, "reference_id": None},
            {"id": 902, "date": "2026-12-21", "source": "collection", "type": "credit", "amount": 40, "reference_id": "201"},
            {"id": 903, "date": "2026-12-21", "source": "advance", "type": "credit", "amount": 3000, "reference_id": "206"},
            {"id": 904, "date": "2026-12-21", "source": "purchase", "type": "debit", "amount": 8000, "reference_id": "206"},
            # Same-day genuine new loan for customer #204 (must NOT be hidden by excluded row 501!)
            {"id": 905, "date": "2026-12-21", "source": "loan", "type": "debit", "amount": 600, "reference_id": "204"},
            # Genuine new expense matching unresolved amount 250
            {"id": 906, "date": "2026-12-21", "source": "expense", "type": "debit", "amount": 250, "reference_id": None},
        ]
        exps = list(SYN_EXPENSES) + [
            {"id": 79, "date": "2026-12-21", "amount": 250, "note": "New genuine tea", "created_at": "2026-12-21T08:00:00Z"},
        ]
        txns = list(SYN_TXNS) + [
            {"id": 1099, "customer_id": 201, "amount_paid": 40, "payment_date": "2026-12-21", "created_at": "2026-12-21T09:00:00Z"},
        ]
        ps = self._patches(cashbook=cb, expenses=exps, customers=list(SYN_CUSTOMERS) + [new_cust], txns=txns)
        for p in ps: p.start()
        try:
            cf = tx.calculate_cash_flow("2026-12-21")
            dash = tx.get_dashboard("2026-12-21")
            loans = tx.get_loans_by_date_logic("2026-12-21")
            hist = tx.summary_by_date("2026-12-21")

            self.assertEqual(cf["investments"], 1000)
            self.assertEqual(cf["collections"], 40)
            self.assertEqual(cf["advances"], 3000)
            self.assertEqual(cf["purchases"], 8000)
            self.assertEqual(cf["loans"], 600)
            self.assertEqual(cf["expenses"], 250)
            expected_close = 5000 + 1000 + 40 + 3000 - 8000 - 600 - 250
            self.assertEqual(cf["closing_cash"], expected_close)
            self.assertEqual(cf["net_cash_movement"], expected_close - 5000)
            # Net collection (40 - 250 = -210) stays distinct from net cash movement (-4810)
            self.assertEqual(dash["summary"]["net_amount"], -210)
            self.assertEqual(dash["summary"]["net_cash_movement"], expected_close - 5000)
            # Both new loan (#204 genuine) and Furniture purchase (#206) visible
            loan_ids = {l["customer_id"] for l in loans["loans"]}
            self.assertEqual(loan_ids, {204, 206})
            # Only genuine new expense #79 visible
            self.assertEqual([e["id"] for e in hist["expenses"]], [79])
        finally:
            for p in ps: p.stop()

    def test_furniture_manual_input_dl_cap_and_historical_switch(self):
        ps = self._patches(closed={202})
        for p in ps: p.start()
        try:
            # Today view (2026-12-21)
            cur = tx.get_daily_sheet("2026-12-21")
            self.assertFalse(cur["is_historical_view"])
            by_id = {c["customer_id"]: c for c in cur["customers"]}
            # DL #201 remaining 40 (< daily 100) -> suggested & expected BOTH capped at 40!
            self.assertEqual(by_id[201]["suggested_amount"], 40)
            self.assertEqual(cur["summary"]["total_expected_daily"], 40)
            # Furniture #203 -> manual input (suggested_amount is None, NOT full balance 5000!)
            self.assertEqual(by_id[203]["daily_installment"], 0)
            self.assertIsNone(by_id[203]["suggested_amount"])
            self.assertNotIn(202, by_id)  # closed & settled today

            # Historical view (2026-11-15)
            hist = tx.get_daily_sheet("2026-11-15")
            self.assertTrue(hist["is_historical_view"])
            h_by_id = {c["customer_id"]: c for c in hist["customers"]}
            self.assertEqual(h_by_id[201]["as_of_balance"], 6000)
            self.assertEqual(h_by_id[201]["current_balance"], 40)
            self.assertEqual(h_by_id[201]["suggested_amount"], 40)
            self.assertIn(202, h_by_id)
            self.assertEqual(h_by_id[202]["as_of_balance"], 4000)
            self.assertEqual(h_by_id[202]["current_balance"], 0)
            self.assertEqual(h_by_id[202]["suggested_amount"], 0)
            self.assertTrue(h_by_id[202]["historical_closed_flag"])
        finally:
            for p in ps: p.stop()

    def test_expected_daily_uses_opening_obligation_before_final_and_partial_receipts(self):
        # Customer #201 entered 2026-12-21 owing 40 (< daily 100) and pays final 40 today.
        # Expected MUST remain 40 and received 40 (NOT expected 0!), then 0 on next-day rollover.
        txns_final = list(SYN_TXNS) + [
            {"id": 4001, "customer_id": 201, "amount_paid": 40, "payment_date": "2026-12-21", "created_at": "2026-12-21T09:00:00Z"},
        ]
        ps = self._patches(txns=txns_final, today="2026-12-21")
        for p in ps: p.start()
        try:
            dec21 = tx.get_daily_sheet("2026-12-21")
            by_id = {c["customer_id"]: c for c in dec21["customers"]}
            self.assertEqual(by_id[201]["today_paid"], 40)
            self.assertEqual(by_id[201]["as_of_balance"], 0)
            self.assertEqual(dec21["summary"]["total_collected"], 40)
            self.assertEqual(dec21["summary"]["total_expected_daily"], 40)

            # Next-day rollover (2026-12-22): settled #201 drops out (0 expected),
            # while D+1 newly eligible DL #204 (1500 -> ₹50/day) enters repayment!
            dec22 = tx.get_daily_sheet("2026-12-22")
            dec22_ids = {c["customer_id"]: c for c in dec22["customers"]}
            self.assertNotIn(201, dec22_ids)
            self.assertIn(204, dec22_ids)
            self.assertEqual(dec22["summary"]["total_expected_daily"], 50)
        finally:
            for p in ps: p.stop()

    def test_multiple_same_day_receipts_return_exact_list_never_guesses(self):
        txns = list(SYN_TXNS) + [
            {"id": 2001, "customer_id": 201, "amount_paid": 15, "payment_date": "2026-12-21", "created_at": "2026-12-21T08:00:00Z"},
            {"id": 2002, "customer_id": 201, "amount_paid": 25, "payment_date": "2026-12-21", "created_at": "2026-12-21T11:00:00Z"},
        ]
        ps = self._patches(txns=txns)
        for p in ps: p.start()
        try:
            sheet = tx.get_daily_sheet("2026-12-21")
            alpha = next(c for c in sheet["customers"] if c["customer_id"] == 201)
            self.assertEqual(alpha["today_paid"], 40)
            self.assertIsNone(alpha["today_tx_id"])
            self.assertEqual([r["id"] for r in alpha["today_receipts"]], [2001, 2002])
            self.assertEqual([r["amount_paid"] for r in alpha["today_receipts"]], [15, 25])
        finally:
            for p in ps: p.stop()

    def test_furniture_gap_not_overdue_and_sameday_gap_zero(self):
        rep = tx.compute_loan_risk_report(SYN_CUSTOMERS[:3], SYN_TXNS, set(), date(2026, 12, 21))
        by_id = {c["customer_id"]: c for c in rep["customers"]}
        self.assertEqual(by_id[203]["gap_days"], 18)
        self.assertEqual(by_id[203]["risk_status"], "Current")

        txns_today = list(SYN_TXNS) + [
            {"id": 3001, "customer_id": 203, "amount_paid": 100, "payment_date": "2026-12-21", "created_at": "2026-12-21T10:00:00Z"},
        ]
        rep2 = tx.compute_loan_risk_report(SYN_CUSTOMERS[:3], txns_today, set(), date(2026, 12, 21))
        by_id2 = {c["customer_id"]: c for c in rep2["customers"]}
        self.assertEqual(by_id2[203]["gap_days"], 0)
        self.assertEqual(by_id2[203]["risk_status"], "Current")

    def test_fail_closed_503_in_dashboard_and_loan_drilldowns(self):
        with (
            patch.object(tx, "get_cash_checkpoint", return_value=None),
            patch.object(tx, "get_cached_customers", side_effect=httpx.RemoteProtocolError("Server disconnected")),
            patch.object(tx, "get_cached_transactions", side_effect=httpx.RemoteProtocolError("Server disconnected")),
            patch.object(tx, "get_cached_expenses", side_effect=httpx.RemoteProtocolError("Server disconnected")),
            patch.object(tx, "get_cached_cashbook", side_effect=httpx.RemoteProtocolError("Server disconnected")),
        ):
            for fn in (
                lambda: tx.get_daily_summary("2026-12-21"),
                lambda: tx.get_collections_by_date("2026-12-21"),
                lambda: tx.get_today_expenses("2026-12-21"),
                lambda: tx.summary_by_date("2026-12-21"),
                lambda: tx.get_loans_by_date_logic("2026-12-21"),
                lambda: tx.get_dashboard("2026-12-21"),
            ):
                with self.assertRaises(HTTPException) as ctx:
                    fn()
                self.assertEqual(ctx.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
