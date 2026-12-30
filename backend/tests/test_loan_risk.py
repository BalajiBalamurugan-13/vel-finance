import os
import sys
import unittest
from datetime import date, timedelta

# Allow importing backend modules hermetically in CI without a real .env
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.routes.transactions import compute_loan_risk_report, calculate_dl_daily_installment


def make_dl_customer(
    cid,
    loan_amount=10000,
    loan_date="2026-12-20",
    due_date=None,
    name=None,
    place_id=1,
    place_name="Town",
    loan_given=True,
    ready_to_close=False,
):
    ld = date.fromisoformat(loan_date) if loan_date and len(loan_date) == 10 else None
    if due_date is None and ld is not None:
        try:
            due_date = (ld + timedelta(days=100)).isoformat()
        except Exception:
            due_date = None
    return {
        "customer_id": cid,
        "name": name or f"Customer {cid}",
        "phone": f"9000000{cid:03d}",
        "address": "Test Address",
        "type": "DL",
        "loan_amount": loan_amount,
        "loan_date": loan_date,
        "due_date": due_date,
        "loan_given": loan_given,
        "place_id": place_id,
        "ready_to_close": ready_to_close,
        "places": {"name": place_name, "priority": place_id or 999},
    }


def make_furniture_customer(
    cid,
    loan_amount=10000,
    loan_date="2026-10-01",
    due_date="2027-01-10",
    name=None,
    place_id=2,
    place_name="Market",
    loan_given=True,
    ready_to_close=False,
):
    return {
        "customer_id": cid,
        "name": name or f"Furniture {cid}",
        "phone": f"8000000{cid:03d}",
        "address": "Furniture Address",
        "type": "Furniture",
        "loan_amount": loan_amount,
        "loan_date": loan_date,
        "due_date": due_date,
        "loan_given": loan_given,
        "place_id": place_id,
        "ready_to_close": ready_to_close,
        "places": {"name": place_name, "priority": place_id or 999},
    }


def make_txn(tx_id, cid, amount, payment_date):
    return {
        "id": tx_id,
        "customer_id": cid,
        "amount_paid": amount,
        "payment_date": payment_date,
    }


class TestLoanRiskRules(unittest.TestCase):
    TODAY = date(2026, 12, 29)

    def test_newly_disbursed_d0_and_d1_not_at_risk(self):
        customers = [
            make_dl_customer(1, 10000, loan_date="2026-12-29"),  # D+0 (today)
            make_dl_customer(2, 5000, loan_date="2026-12-28"),   # D+1 (yesterday)
        ]
        report = compute_loan_risk_report(customers, [], set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        for cid in (1, 2):
            row = by_id[cid]
            self.assertEqual(row["risk_status"], "Current")
            self.assertEqual(row["expected_due_through_yesterday"], 0)
            self.assertEqual(row["arrears_amount"], 0)
            self.assertEqual(row["overdue_amount"], 0)
            self.assertEqual(row["missed_instalments"], 0)
            self.assertTrue(row["is_new_loan"])
            self.assertTrue(row["is_never_paid"])
            self.assertIsNone(row["gap_days"])

        self.assertEqual(report["summary"]["current_count"], 2)
        self.assertEqual(report["summary"]["overdue_count"], 0)
        self.assertEqual(report["summary"]["at_risk_count"], 0)
        self.assertEqual(report["summary"]["total_overdue_amount"], 0)

    def test_dl_never_paid_arrears_boundaries(self):
        # Repayment starts D+1; today's instalment is not overdue until tomorrow.
        # days_due_through_yesterday = max(0, (today - loan_date).days - 1)
        customers = [
            make_dl_customer(10, 10000, loan_date="2026-12-27"),  # D+2 -> 1 missed (Overdue)
            make_dl_customer(11, 10000, loan_date="2026-12-21"),  # D+8 -> 7 missed (Overdue)
            make_dl_customer(12, 10000, loan_date="2026-12-20"),  # D+9 -> 8 missed (At Risk)
        ]
        report = compute_loan_risk_report(customers, [], set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        self.assertEqual(by_id[10]["risk_status"], "Overdue")
        self.assertEqual(by_id[10]["missed_instalments"], 1)
        self.assertEqual(by_id[10]["arrears_amount"], 100)

        self.assertEqual(by_id[11]["risk_status"], "Overdue")
        self.assertEqual(by_id[11]["missed_instalments"], 7)
        self.assertEqual(by_id[11]["arrears_amount"], 700)

        self.assertEqual(by_id[12]["risk_status"], "At Risk")
        self.assertEqual(by_id[12]["missed_instalments"], 8)
        self.assertEqual(by_id[12]["arrears_amount"], 800)

    def test_partial_payments_and_rounding_up_missed_instalments(self):
        customers = [
            make_dl_customer(20, 10000, loan_date="2026-12-27"),  # 1 due (100), paid 40 -> arrears 60 -> ceil(0.6)=1 Overdue
            make_dl_customer(21, 5000, loan_date="2026-12-26"),   # 2 due (100), paid 20 -> arrears 80 -> ceil(1.6)=2 Overdue
            make_dl_customer(22, 10000, loan_date="2026-12-20"),  # 8 due (800), paid 80 -> arrears 720 -> ceil(7.2)=8 At Risk
            make_dl_customer(23, 5000, loan_date="2026-12-18"),   # 10 due (500), paid 10 TODAY -> gap 0, arrears 490 -> At Risk
        ]
        txns = [
            make_txn(1, 20, 40, "2026-12-29"),
            make_txn(2, 21, 20, "2026-12-28"),
            make_txn(3, 22, 80, "2026-12-27"),
            make_txn(4, 23, 10, "2026-12-29"),
        ]
        report = compute_loan_risk_report(customers, txns, set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        self.assertEqual(by_id[20]["arrears_amount"], 60)
        self.assertEqual(by_id[20]["missed_instalments"], 1)
        self.assertEqual(by_id[20]["risk_status"], "Overdue")
        self.assertEqual(by_id[20]["gap_days"], 0)

        self.assertEqual(by_id[21]["arrears_amount"], 80)
        self.assertEqual(by_id[21]["missed_instalments"], 2)
        self.assertEqual(by_id[21]["risk_status"], "Overdue")

        self.assertEqual(by_id[22]["arrears_amount"], 720)
        self.assertEqual(by_id[22]["missed_instalments"], 8)
        self.assertEqual(by_id[22]["risk_status"], "At Risk")

        # Gap is 0 (paid today), yet still At Risk due to arrears!
        self.assertEqual(by_id[23]["gap_days"], 0)
        self.assertEqual(by_id[23]["arrears_amount"], 490)
        self.assertEqual(by_id[23]["missed_instalments"], 10)
        self.assertEqual(by_id[23]["risk_status"], "At Risk")

    def test_lump_sum_catch_up_clears_arrears(self):
        customers = [
            make_dl_customer(30, 10000, loan_date="2026-12-23"),  # D+6 -> 5 due (500)
        ]
        txns = [
            make_txn(1, 30, 500, "2026-12-29"),  # Lump-sum catch-up today
        ]
        report = compute_loan_risk_report(customers, txns, set(), self.TODAY)
        row = report["customers"][0]
        self.assertEqual(row["risk_status"], "Current")
        self.assertEqual(row["arrears_amount"], 0)
        self.assertEqual(row["overdue_amount"], 0)
        self.assertEqual(row["missed_instalments"], 0)
        self.assertEqual(row["outstanding"], 9500)
        self.assertEqual(row["gap_days"], 0)

    def test_matured_dl_loan_past_due_even_with_recent_payment(self):
        customers = [
            make_dl_customer(40, 5000, loan_date="2026-09-10", due_date="2026-12-19"),  # 10 days past due
            make_dl_customer(41, 5000, loan_date="2026-11-10", due_date="2026-12-27"),  # Custom early due_date
        ]
        txns = [
            make_txn(1, 40, 4500, "2026-12-29"),  # Paid today, still owes 500 -> At Risk & past due
            make_txn(2, 41, 4950, "2026-12-29"),  # Paid today, still owes 50 -> Overdue & past due
        ]
        report = compute_loan_risk_report(customers, txns, set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        self.assertTrue(by_id[40]["is_past_due_maturity"])
        self.assertEqual(by_id[40]["days_past_due"], 10)
        self.assertEqual(by_id[40]["overdue_amount"], 500)
        self.assertEqual(by_id[40]["missed_instalments"], 10)
        self.assertEqual(by_id[40]["risk_status"], "At Risk")
        self.assertEqual(by_id[40]["gap_days"], 0)

        self.assertTrue(by_id[41]["is_past_due_maturity"])
        self.assertEqual(by_id[41]["days_past_due"], 2)
        self.assertEqual(by_id[41]["overdue_amount"], 50)
        self.assertEqual(by_id[41]["missed_instalments"], 1)
        self.assertEqual(by_id[41]["risk_status"], "Overdue")
        self.assertEqual(report["summary"]["past_due_maturity_count"], 2)

    def test_furniture_classified_strictly_by_due_date_and_missing_dates(self):
        customers = [
            make_furniture_customer(50, 100000, due_date="2026-12-31"),  # Before due -> Current
            make_furniture_customer(51, 20000, due_date="2026-12-29"),   # On due -> Current
            make_furniture_customer(52, 15000, due_date="2026-12-22"),   # 7 days past -> Overdue
            make_furniture_customer(53, 15000, due_date="2026-12-21"),   # 8 days past -> At Risk
            make_furniture_customer(54, 10000, due_date=None),           # Missing due_date -> Data Issue
            make_furniture_customer(55, 10000, due_date="not-a-date"),   # Invalid due_date -> Data Issue
        ]
        txns = [
            make_txn(1, 50, 36200, "2026-12-20"),  # Even with 9-day gap, before due_date -> Current!
            make_txn(2, 52, 5000, "2026-12-29"),   # Even with payment today, past due -> Overdue!
        ]
        report = compute_loan_risk_report(customers, txns, set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        self.assertEqual(by_id[50]["risk_status"], "Current")
        self.assertEqual(by_id[50]["daily_installment"], 0)
        self.assertEqual(by_id[50]["overdue_amount"], 0)

        self.assertEqual(by_id[51]["risk_status"], "Current")
        self.assertEqual(by_id[51]["overdue_amount"], 0)

        self.assertEqual(by_id[52]["risk_status"], "Overdue")
        self.assertEqual(by_id[52]["days_past_due"], 7)
        self.assertEqual(by_id[52]["overdue_amount"], 10000)

        self.assertEqual(by_id[53]["risk_status"], "At Risk")
        self.assertEqual(by_id[53]["days_past_due"], 8)
        self.assertEqual(by_id[53]["overdue_amount"], 15000)

        self.assertEqual(by_id[54]["risk_status"], "Data Issue")
        self.assertEqual(by_id[54]["data_issue"], "missing_due_date")
        self.assertEqual(by_id[54]["overdue_amount"], 0)

        self.assertEqual(by_id[55]["risk_status"], "Data Issue")
        self.assertEqual(by_id[55]["data_issue"], "invalid_due_date")
        self.assertEqual(by_id[55]["overdue_amount"], 0)

        self.assertEqual(report["summary"]["data_issue_count"], 2)

    def test_dl_missing_or_invalid_dates_flagged_as_data_issue(self):
        customers = [
            make_dl_customer(60, 5000, loan_date=None, due_date="2027-03-01"),
            make_dl_customer(61, 5000, loan_date="bad-date", due_date="2027-03-01"),
            make_dl_customer(62, 5000, loan_date="2026-12-01", due_date=""),
        ]
        report = compute_loan_risk_report(customers, [], set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        self.assertEqual(by_id[60]["risk_status"], "Data Issue")
        self.assertEqual(by_id[60]["data_issue"], "missing_loan_date")
        self.assertEqual(by_id[61]["risk_status"], "Data Issue")
        self.assertEqual(by_id[61]["data_issue"], "invalid_loan_date")
        self.assertEqual(by_id[62]["risk_status"], "Data Issue")
        self.assertEqual(by_id[62]["data_issue"], "missing_due_date")

    def test_future_dated_receipts_excluded_and_reconciled(self):
        customers = [
            make_dl_customer(70, 5000, loan_date="2026-12-20"),  # As-of paid 100, future paid 200
            make_dl_customer(71, 1000, loan_date="2026-12-20"),  # As-of paid 900, future paid 100 -> settled only by future!
        ]
        txns = [
            make_txn(1, 70, 100, "2026-12-21"),
            make_txn(2, 70, 200, "2026-12-30"),  # Future!
            make_txn(3, 71, 900, "2026-12-28"),
            make_txn(4, 71, 100, "2026-12-30"),  # Future settles loan all-time, NOT as-of!
            make_txn(5, 70, 50, "bad-date"),     # Invalid date
            make_txn(6, 70, 0, "2026-12-25"),    # Non-positive amount
        ]
        report = compute_loan_risk_report(customers, txns, set(), self.TODAY)
        by_id = {r["customer_id"]: r for r in report["customers"]}

        # No negative gap_days; future receipts excluded from as-of totals & recency
        self.assertEqual(by_id[70]["gap_days"], 8)
        self.assertEqual(by_id[70]["total_paid"], 100)
        self.assertEqual(by_id[70]["future_paid"], 200)
        self.assertEqual(by_id[70]["outstanding"], 4900)
        self.assertEqual(by_id[70]["all_time_outstanding"], 4700)
        self.assertEqual(by_id[70]["paid_today"], 0)
        self.assertTrue(by_id[70]["has_future_receipt"])

        # Customer 71 remains active as-of today despite future receipt
        self.assertIn(71, by_id)
        self.assertTrue(by_id[71]["settled_only_by_future_receipt"])
        self.assertEqual(by_id[71]["outstanding"], 100)
        self.assertEqual(by_id[71]["all_time_outstanding"], 0)

        # Reconciliation exact match
        recon = report["data_quality"]["reconciliation"]
        self.assertEqual(recon["portfolio_as_of_outstanding"], 5000)
        self.assertEqual(recon["portfolio_all_time_outstanding"], 4700)
        self.assertEqual(recon["future_receipt_diff"], 300)
        self.assertEqual(recon["future_applied_to_active"], 300)
        self.assertEqual(recon["future_on_inactive_or_excess"], 0)
        self.assertEqual(report["data_quality"]["future_dated_receipts"]["transaction_count"], 2)
        self.assertEqual(report["data_quality"]["future_dated_receipts"]["total_amount"], 300)
        self.assertEqual(report["data_quality"]["invalid_transactions"]["invalid_date_count"], 1)
        self.assertEqual(report["data_quality"]["invalid_transactions"]["non_positive_count"], 1)

    def test_multiple_payments_same_day_deterministic_last_payment(self):
        customers = [make_dl_customer(80, 10000, loan_date="2026-12-25")]
        txns_a = [
            make_txn(101, 80, 50, "2026-12-29"),
            make_txn(105, 80, 150, "2026-12-29"),
            make_txn(103, 80, 100, "2026-12-29"),
        ]
        txns_b = list(reversed(txns_a))

        ra = compute_loan_risk_report(customers, txns_a, set(), self.TODAY)["customers"][0]
        rb = compute_loan_risk_report(customers, txns_b, set(), self.TODAY)["customers"][0]

        self.assertEqual(ra["paid_today"], 300)
        self.assertEqual(ra["total_paid"], 300)
        self.assertEqual(ra["last_payment_amount"], 150)  # id=105 wins deterministically
        self.assertEqual(rb["last_payment_amount"], 150)
        self.assertEqual(ra["gap_days"], 0)

    def test_lifecycle_exclusions_and_anomalies_reported(self):
        customers = [
            make_dl_customer(90, 5000, loan_given=False),                              # Pending with payment
            make_dl_customer(91, 5000, ready_to_close=True),                           # Valid closed & settled
            make_dl_customer(92, 5000, ready_to_close=True),                           # Closed with balance anomaly
            make_dl_customer(93, 5000, ready_to_close=True),                           # Overpayment anomaly
            make_dl_customer(94, 5000, ready_to_close=True, loan_date="2026-12-25"),   # Stale ready_to_close!
            make_dl_customer(95, 5000, ready_to_close=False),                          # Settled not marked ready
        ]
        txns = [
            make_txn(1, 90, 100, "2026-12-28"),
            make_txn(2, 91, 5000, "2026-12-20"),
            make_txn(3, 92, 4000, "2026-12-20"),
            make_txn(4, 93, 5500, "2026-12-20"),
            make_txn(5, 94, 1000, "2026-12-26"),
            make_txn(6, 95, 5000, "2026-12-20"),
        ]
        report = compute_loan_risk_report(customers, txns, {91, 92}, self.TODAY)
        active_ids = [r["customer_id"] for r in report["customers"]]

        # Only stale ready_to_close (#94) remains in active risk
        self.assertEqual(active_ids, [94])
        self.assertTrue(report["customers"][0]["ready_to_close_stale"])

        anomalies = report["data_quality"]["anomalies"]
        self.assertEqual([x["customer_id"] for x in anomalies["pending_with_payments"]], [90])
        self.assertEqual([x["customer_id"] for x in anomalies["closed_with_balance"]], [92])
        self.assertEqual([x["customer_id"] for x in anomalies["overpayments"]], [93])
        self.assertEqual(anomalies["overpayments"][0]["overpaid_amount"], 500)
        self.assertEqual([x["customer_id"] for x in anomalies["stale_ready_to_close"]], [94])
        self.assertEqual([x["customer_id"] for x in anomalies["settled_not_marked_ready"]], [95])

    def test_summary_scoped_before_risk_status_filter(self):
        customers = [
            make_dl_customer(100, 10000, loan_date="2026-12-29", place_id=1, place_name="Alpha", name="Ravi"),     # Current
            make_dl_customer(101, 10000, loan_date="2026-12-27", place_id=1, place_name="Alpha", name="Rani"),     # Overdue
            make_dl_customer(102, 10000, loan_date="2026-12-15", place_id=1, place_name="Alpha", name="Suresh"),   # At Risk
            make_furniture_customer(103, 15000, due_date="2027-01-10", place_id=2, place_name="Beta", name="Ravi Furn"),
        ]
        # Scope to place_id=1, loan_type="DL", then filter risk_status="overdue"
        report = compute_loan_risk_report(
            customers, [], set(), self.TODAY,
            place_id=1, loan_type="DL", risk_status="overdue"
        )
        # Rows show only overdue
        self.assertEqual([r["customer_id"] for r in report["customers"]], [101])
        # Summary KPIs reflect ALL 3 DL customers in place 1!
        s = report["summary"]
        self.assertEqual(s["total_active_customers"], 3)
        self.assertEqual(s["current_count"], 1)
        self.assertEqual(s["overdue_count"], 1)
        self.assertEqual(s["at_risk_count"], 1)
        self.assertEqual(s["total_outstanding"], 30000)

        # Search filter scopes summary too
        r_search = compute_loan_risk_report(
            customers, [], set(), self.TODAY, search="ravi", risk_status="all"
        )
        self.assertEqual(r_search["summary"]["total_active_customers"], 2)

    def test_agreed_principal_and_installment_unchanged(self):
        self.assertEqual(calculate_dl_daily_installment(5000), 50)
        self.assertEqual(calculate_dl_daily_installment(5001), 100)
        self.assertEqual(calculate_dl_daily_installment(10000), 100)
        self.assertEqual(calculate_dl_daily_installment(25000), 250)

        c = make_dl_customer(110, 7500, loan_date="2026-12-20")
        report = compute_loan_risk_report([c], [], set(), self.TODAY)
        self.assertEqual(c["loan_amount"], 7500)
        self.assertEqual(report["customers"][0]["loan_amount"], 7500)
        self.assertEqual(report["customers"][0]["daily_installment"], 100)


if __name__ == "__main__":
    unittest.main()
