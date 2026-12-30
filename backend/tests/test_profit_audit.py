import os
import sys
import unittest
from datetime import date, datetime, timezone

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.routes.transactions import compute_profit_audit_report, IST


def dl_cust(cid, loan_amount, book_fee=100, net_given=None, loan_given=True, ready_to_close=False, loan_date="2026-10-01"):
    interest = int(loan_amount * 12 / 100) + book_fee
    if net_given is None:
        net_given = loan_amount - interest
    return {
        "customer_id": cid,
        "name": f"DL {cid}",
        "type": "DL",
        "loan_amount": loan_amount,
        "selling_price": None,
        "advance_amount": 0,
        "interest": interest,
        "net_given": net_given,
        "loan_date": loan_date,
        "due_date": "2027-01-09",
        "loan_given": loan_given,
        "ready_to_close": ready_to_close,
    }


def furn_cust(cid, sp, adv, la, interest, ng=None, loan_given=True, ready_to_close=False):
    if ng is None:
        ng = la - interest
    return {
        "customer_id": cid,
        "name": f"Furn {cid}",
        "type": "Furniture",
        "loan_amount": la,
        "selling_price": sp,
        "advance_amount": adv,
        "interest": interest,
        "net_given": ng,
        "loan_date": "2026-10-01",
        "due_date": "2026-12-31",
        "loan_given": loan_given,
        "ready_to_close": ready_to_close,
    }


class TestProfitAuditRules(unittest.TestCase):
    TODAY = date(2026, 12, 29)

    def test_dl_both_fee_tiers_preserved_and_principal_first(self):
        customers = [
            # Historical ₹50 tier, settled
            dl_cust(1, 10000, book_fee=50, ready_to_close=True),  # int=1250 (1200+50), ng=8750
            # Current ₹100 tier, active, partial below principal
            dl_cust(2, 10000, book_fee=100),                       # int=1300 (1200+100), ng=8700
            # Current ₹100 tier, active, partial above principal (into margin)
            dl_cust(3, 10000, book_fee=100),                       # int=1300, ng=8700
            # Settled with ₹500 overpayment -> overpayment excluded from profit!
            dl_cust(4, 10000, book_fee=50, ready_to_close=True),   # int=1250, ng=8750
        ]
        txns = [
            {"id": 1, "customer_id": 1, "amount_paid": 10000, "payment_date": "2026-11-01"},
            {"id": 2, "customer_id": 2, "amount_paid": 5000, "payment_date": "2026-11-05"},   # < 8700 -> 0 margin
            {"id": 3, "customer_id": 3, "amount_paid": 9200, "payment_date": "2026-12-10"},   # 500 margin recovered
            {"id": 4, "customer_id": 4, "amount_paid": 10500, "payment_date": "2026-10-30"},  # 500 overpaid!
        ]
        report = compute_profit_audit_report(customers, txns, [], [], {1}, self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        # Fee tiers preserved independently
        self.assertEqual(by_id[1]["fee_tier"], "book_50")
        self.assertEqual(by_id[1]["contractual_interest"], 1200)
        self.assertEqual(by_id[1]["book_charge"], 50)
        self.assertEqual(by_id[1]["gross_margin_recovered"], 1250)
        self.assertEqual(by_id[1]["settled_loan_profit"], 1250)

        self.assertEqual(by_id[2]["fee_tier"], "book_100")
        self.assertEqual(by_id[2]["principal_recovered"], 5000)
        self.assertEqual(by_id[2]["principal_remaining"], 3700)
        self.assertEqual(by_id[2]["gross_margin_recovered"], 0)
        self.assertEqual(by_id[2]["remaining_contractual_margin"], 1300)

        self.assertEqual(by_id[3]["principal_recovered"], 8700)
        self.assertEqual(by_id[3]["principal_remaining"], 0)
        self.assertEqual(by_id[3]["gross_margin_recovered"], 500)
        self.assertEqual(by_id[3]["active_recovered_margin"], 500)
        self.assertEqual(by_id[3]["remaining_contractual_margin"], 800)

        # Overpayment excluded from profit
        self.assertEqual(by_id[4]["overpaid_amount"], 500)
        self.assertEqual(by_id[4]["gross_margin_recovered"], 1250)
        self.assertEqual(by_id[4]["settled_loan_profit"], 1250)

        # Exact algebraic identities
        p = report["portfolio"]
        self.assertEqual(p["settled_loan_profit"] + p["active_recovered_margin"], p["gross_margin_recovered"])
        self.assertEqual(p["gross_margin_recovered"] + p["remaining_contractual_margin"], p["contractual_margin"])
        self.assertEqual(p["overpaid_amount"], 500)
        self.assertEqual(p["contractual_interest"], 4800)
        self.assertEqual(p["book_charge"], 300)
        self.assertEqual(report["dl_fee_tiers"]["book_50"]["verified_count"], 2)
        self.assertEqual(report["dl_fee_tiers"]["book_100"]["verified_count"], 2)

    def test_furniture_advances_and_excluded_inconsistent_cases(self):
        customers = [
            # Clean: sp=10500, adv=6000, la=4500, int=4000, cost=6500, ng=500 -> settled
            furn_cust(10, 10500, 6000, 4500, 4000, 500, ready_to_close=True),
            # Clean: active with advance exceeding cost (sp=10000, adv=7000, la=3000, int=4000, cost=6000, ng=-1000 -> flagged negative_net_given)
            furn_cust(11, 10000, 7000, 3000, 4000, -1000),
            # Clean: sp=6800, adv=500, la=6300, int=2200, cost=4600, ng=4100 -> paid=4750 -> proceeds=5250 -> margin=650
            furn_cust(12, 6800, 500, 6300, 2200, 4100),
            # Zero selling price legacy -> excluded from verified profit, kept in collections/outstanding
            furn_cust(13, 0, 0, 100000, 0, 0),
            # SP - adv != LA -> excluded
            furn_cust(14, 3800, 500, 3800, 1500, 2300),
            # Suspicious <1% margin (₹4 on ₹10,500) -> excluded
            furn_cust(15, 10500, 5000, 5500, 4, 5496),
        ]
        txns = [
            {"id": 1, "customer_id": 10, "amount_paid": 4500, "payment_date": "2026-11-01"},
            {"id": 2, "customer_id": 12, "amount_paid": 4750, "payment_date": "2026-12-20"},
            {"id": 3, "customer_id": 13, "amount_paid": 36200, "payment_date": "2026-12-20"},
        ]
        report = compute_profit_audit_report(customers, txns, [], [], set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        # Advance NOT double-counted on #10
        self.assertTrue(by_id[10]["verified_for_profit"])
        self.assertEqual(by_id[10]["purchase_cost"], 6500)
        self.assertEqual(by_id[10]["gross_margin_recovered"], 4000)

        # Partial proceeds on #12
        self.assertTrue(by_id[12]["verified_for_profit"])
        self.assertEqual(by_id[12]["principal_recovered"], 4600)
        self.assertEqual(by_id[12]["gross_margin_recovered"], 650)
        self.assertEqual(by_id[12]["remaining_contractual_margin"], 1550)

        # Excluded from verified profit ONLY; collections & outstanding preserved!
        for bad_id in (11, 13, 14, 15):
            self.assertFalse(by_id[bad_id]["verified_for_profit"])
        self.assertIn("missing_selling_price", by_id[13]["verification_issues"])
        self.assertIn("selling_price_minus_advance_mismatch", by_id[14]["verification_issues"])
        self.assertIn("suspicious_low_margin", by_id[15]["verification_issues"])

        furn = report["by_type"]["Furniture"]
        self.assertEqual(furn["verified_count"], 2)
        self.assertEqual(furn["unverified_count"], 4)
        self.assertEqual(furn["gross_margin_recovered"], 4650)
        # Legitimate #13 collection (36,200) and outstanding (63,800) still included!
        self.assertEqual(furn["all_collections_recorded"], 4500 + 4750 + 36200)
        self.assertEqual(furn["all_outstanding"], 3000 + 1550 + 63800 + 3800 + 5500)

    def test_missing_dl_net_given_and_deleted_customers_and_expenses(self):
        customers = [
            dl_cust(20, 10000, book_fee=50, net_given=0, ready_to_close=True),  # Legacy zero ng
            dl_cust(21, 5000, book_fee=100),                                     # Clean
        ]
        txns = [
            {"id": 1, "customer_id": 20, "amount_paid": 10000, "payment_date": "2026-10-01"},
            {"id": 2, "customer_id": 21, "amount_paid": 2000, "payment_date": "2026-12-20"},
            {"id": 3, "customer_id": 21, "amount_paid": 500, "payment_date": "2026-12-30"},  # Future!
        ]
        cashbook = [
            {"id": 1, "date": "2026-10-01", "source": "collection", "type": "credit", "amount": 10000, "reference_id": "20"},
            {"id": 2, "date": "2026-12-20", "source": "collection", "type": "credit", "amount": 2000, "reference_id": "21"},
            # Deleted customer preserved history
            {"id": 3, "date": "2026-10-05", "source": "collection", "type": "credit", "amount": 750, "reference_id": "999"},
            {"id": 4, "date": "2026-10-01", "source": "loan", "type": "debit", "amount": 4300, "reference_id": "999"},
            # Duplicate loan debit on existing customer #21
            {"id": 5, "date": "2026-10-01", "source": "loan", "type": "debit", "amount": 4300, "reference_id": "21"},
            {"id": 6, "date": "2026-10-02", "source": "loan", "type": "debit", "amount": 4300, "reference_id": "21"},
        ]
        expenses = [
            {"id": 1, "date": "2026-12-28", "amount": 500, "note": "Tea"},
            {"id": 2, "date": "2026-12-30", "amount": 200, "note": "Future"},
        ]
        report = compute_profit_audit_report(customers, txns, cashbook, expenses, {999}, self.TODAY, mode="as_of")

        # Expenses kept separate
        self.assertEqual(report["expenses"]["as_of"], 500)
        self.assertEqual(report["expenses"]["all_time"], 700)
        # Future receipt separated between as_of and all_time
        self.assertEqual(report["future_dated_receipts"]["transaction_count"], 1)
        self.assertEqual(report["future_dated_receipts"]["total_amount"], 500)
        self.assertEqual(report["comparison"]["as_of"]["portfolio"]["all_collections_recorded"], 12000)
        self.assertEqual(report["comparison"]["all_time"]["portfolio"]["all_collections_recorded"], 12500)
        # Deleted customer + duplicate loan + orphan closed setting surfaced transparently
        recon = report["ledger_reconciliation"]
        self.assertEqual(recon["deleted_customer_collections"]["amount"], 750)
        self.assertEqual(recon["deleted_customer_loans"]["amount"], 4300)
        self.assertEqual(recon["duplicate_loan_debits"]["count"], 1)
        self.assertEqual(recon["duplicate_loan_debits"]["excess_amount"], 4300)
        self.assertEqual(recon["orphan_closed_settings_count"], 1)
        self.assertEqual(recon["existing_tx_only_collections"]["amount"], 500)

    def test_ist_midnight_rollover_date_boundary(self):
        # 2026-12-28 20:00 UTC == 2026-12-29 01:30 IST (next business day in Kolkata!)
        utc_dt = datetime(2026, 12, 28, 20, 0, 0, tzinfo=timezone.utc)
        ist_date = utc_dt.astimezone(IST).date()
        self.assertEqual(ist_date, date(2026, 12, 29))


if __name__ == "__main__":
    unittest.main()
