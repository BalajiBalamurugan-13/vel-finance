import os
import sys
import unittest
from datetime import date

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.routes.transactions import (
    compute_cash_balance_from_rows,
    compute_cash_flow_from_rows,
    compute_loan_risk_report,
)


def cb_row(row_id, dt, source, typ, amount, ref=None):
    return {
        "id": row_id,
        "date": f"{dt}T00:00:00" if len(dt) == 10 else dt,
        "source": source,
        "type": typ,
        "amount": amount,
        "reference_id": ref,
    }


class TestCashCheckpointReconciliation(unittest.TestCase):
    def setUp(self):
        # Synthetic mirror of live baseline structure:
        # - migration_offset (1544, 4135) preserved untouched
        # - historical collection/loan/expense yielding +3,441 BEFORE moving 31,250 batch
        # - 177-row batch collapsed to 2 representative rows totaling 31,250 (re-dated 2026-12-30 -> 2026-11-30)
        # - 3 exact unresolved rows totaling 22,300 still sitting on 2026-12-30
        self.base_rows = [
            cb_row(1544, "2026-09-23T23:59:59", "migration_offset", "credit", 10000, "migration_init"),
            cb_row(4135, "2026-10-06T23:59:59", "migration_offset", "credit", 2000, "reconciliation_deleted_customers"),
            cb_row(10000, "2026-11-29", "collection", "credit", 10000, "101"),
            cb_row(13071, "2026-11-30", "loan", "debit", 18559, "201"),
            # Re-dated Nov 30 batch (originally 2026-12-30, now corrected to 2026-11-30)
            cb_row(13076, "2026-11-30", "collection", "credit", 20000, "554"),
            cb_row(13261, "2026-11-30", "collection", "credit", 11250, "815"),
            # 3 exact unresolved historical rows untouched on 2026-12-30 (total = 22,300)
            cb_row(13259, "2026-12-30", "loan", "debit", 4300, "828"),
            cb_row(13260, "2026-12-30", "loan", "debit", 17500, "826"),
            cb_row(13263, "2026-12-30", "expense", "debit", 500, None),
        ]
        # Raw sum <= 2026-12-29 after re-dating = 10000 + 2000 + 10000 - 18559 + 31250 = 34,691
        # Confirmed physical cash on 2026-12-29 = 3,441 -> checkpoint_adjustment = -31,250
        self.checkpoint = {
            "version": 1,
            "checkpoint_date": "2026-12-29",
            "verified_amount": 3441,
            "baseline_max_cashbook_id": 18142,
            "baseline_raw_ledger_sum": 34691,
            "checkpoint_adjustment": -31250,
            "unresolved_excluded_cashbook_ids": [13259, 13260, 13263],
            "unresolved_excluded_amount": 22300,
            "redated_batch_count": 177,
            "redated_batch_amount": 31250,
        }

    def test_no_checkpoint_preserves_legacy_behavior(self):
        bal = compute_cash_balance_from_rows(self.base_rows, "2026-12-29", checkpoint=None)
        self.assertEqual(bal["cash_balance"], 34691)
        self.assertNotIn("reconciliation", bal)

        bal_30 = compute_cash_balance_from_rows(self.base_rows, "2026-12-30", checkpoint=None)
        self.assertEqual(bal_30["cash_balance"], 12391)

    def test_redated_batch_not_double_counted_and_historical_dates_intact(self):
        # Historical date BEFORE checkpoint uses pure ledger (includes Nov 30 collections!)
        b_nov30 = compute_cash_balance_from_rows(self.base_rows, "2026-11-30", self.checkpoint)
        self.assertEqual(b_nov30["cash_balance"], 34691)
        self.assertNotIn("reconciliation", b_nov30)

        f_nov30 = compute_cash_flow_from_rows(self.base_rows, "2026-11-30", self.checkpoint)
        self.assertEqual(f_nov30["collections"], 31250)
        self.assertEqual(f_nov30["reconciliation_adjustment"], 0)
        self.assertEqual(f_nov30["closing_cash"], 34691)

        # Checkpoint date 2026-12-29 preserves exact physical cash 3,441
        b_dec29 = compute_cash_balance_from_rows(self.base_rows, "2026-12-29", self.checkpoint)
        self.assertEqual(b_dec29["cash_balance"], 3441)
        self.assertTrue(b_dec29["reconciliation"]["checkpoint_active"])
        self.assertEqual(b_dec29["reconciliation"]["checkpoint_adjustment"], -31250)
        self.assertEqual(b_dec29["reconciliation"]["raw_cash_balance"], 34691)
        self.assertEqual(b_dec29["reconciliation"]["unresolved_excluded_count"], 3)
        self.assertEqual(b_dec29["reconciliation"]["unresolved_excluded_amount"], 22300)

        f_dec29 = compute_cash_flow_from_rows(self.base_rows, "2026-12-29", self.checkpoint)
        self.assertEqual(f_dec29["opening_cash"], 34691)
        self.assertEqual(f_dec29["reconciliation_adjustment"], -31250)
        self.assertEqual(f_dec29["closing_cash"], 3441)

    def test_next_day_rollover_unresolved_entries_do_not_reduce_cash(self):
        # On 2026-12-30 with NO new transactions, confirmed cash stays 3,441
        b_dec30 = compute_cash_balance_from_rows(self.base_rows, "2026-12-30", self.checkpoint)
        self.assertEqual(b_dec30["cash_balance"], 3441)
        self.assertEqual(
            [u["id"] for u in b_dec30["reconciliation"]["unresolved_items"]],
            [13259, 13260, 13263],
        )

        f_dec30 = compute_cash_flow_from_rows(self.base_rows, "2026-12-30", self.checkpoint)
        self.assertEqual(f_dec30["opening_cash"], 3441)
        self.assertEqual(f_dec30["loans"], 0)
        self.assertEqual(f_dec30["expenses"], 0)
        self.assertEqual(f_dec30["reconciliation_adjustment"], 0)
        self.assertEqual(f_dec30["closing_cash"], 3441)

    def test_subsequent_genuine_transactions_and_new_future_entries(self):
        rows = list(self.base_rows) + [
            cb_row(18143, "2026-12-29", "collection", "credit", 500, "301"),
            cb_row(18144, "2026-12-30", "loan", "debit", 8700, "901"),
            cb_row(18145, "2026-12-30", "expense", "debit", 200, None),
            cb_row(18146, "2026-12-30", "investment", "credit", 1000, None),
            # New genuine future-dated transaction MUST NOT be broadly excluded
            cb_row(18147, "2027-01-05", "collection", "credit", 1000, "302"),
        ]
        # On 2026-12-29: 3,441 + 500 = 3,941
        self.assertEqual(
            compute_cash_balance_from_rows(rows, "2026-12-29", self.checkpoint)["cash_balance"],
            3941,
        )
        # On 2026-12-30: 3,941 - 8,700 - 200 + 1,000 = -3,959 (unresolved 22,300 still excluded; 2027-01-05 not yet due)
        self.assertEqual(
            compute_cash_balance_from_rows(rows, "2026-12-30", self.checkpoint)["cash_balance"],
            -3959,
        )
        f_dec30 = compute_cash_flow_from_rows(rows, "2026-12-30", self.checkpoint)
        self.assertEqual(f_dec30["opening_cash"], 3941)
        self.assertEqual(f_dec30["loans"], 8700)
        self.assertEqual(f_dec30["expenses"], 200)
        self.assertEqual(f_dec30["investments"], 1000)
        self.assertEqual(f_dec30["closing_cash"], -3959)

        # On 2027-01-05: new genuine future entry IS included (-3,959 + 1,000 = -2,959)
        self.assertEqual(
            compute_cash_balance_from_rows(rows, "2027-01-05", self.checkpoint)["cash_balance"],
            -2959,
        )

    def test_edit_reversal_and_backdated_entries_propagate_consistently(self):
        # 1. Edit pre-checkpoint collection (#13076: 20,000 -> 19,900, delta -100)
        edited = [
            ({**r, "amount": 19900} if r["id"] == 13076 else r)
            for r in self.base_rows
        ]
        self.assertEqual(
            compute_cash_balance_from_rows(edited, "2026-12-29", self.checkpoint)["cash_balance"],
            3341,
        )
        self.assertEqual(
            compute_cash_balance_from_rows(edited, "2026-12-30", self.checkpoint)["cash_balance"],
            3341,
        )

        # 2. Reverse/delete pre-checkpoint collection (#13261: -11,250)
        reversed_rows = [r for r in self.base_rows if r["id"] != 13261]
        self.assertEqual(
            compute_cash_balance_from_rows(reversed_rows, "2026-12-29", self.checkpoint)["cash_balance"],
            3441 - 11250,
        )

        # 3. Backdated genuine addition (date = 2026-12-28, +300)
        backdated = list(self.base_rows) + [
            cb_row(18143, "2026-12-28", "collection", "credit", 300, "401"),
        ]
        self.assertEqual(
            compute_cash_balance_from_rows(backdated, "2026-12-29", self.checkpoint)["cash_balance"],
            3741,
        )
        f_dec29 = compute_cash_flow_from_rows(backdated, "2026-12-29", self.checkpoint)
        self.assertEqual(f_dec29["opening_cash"], 34991)
        self.assertEqual(f_dec29["closing_cash"], 3741)
        f_dec30 = compute_cash_flow_from_rows(backdated, "2026-12-30", self.checkpoint)
        self.assertEqual(f_dec30["opening_cash"], 3741)
        self.assertEqual(f_dec30["closing_cash"], 3741)

    def test_loan_risk_reconciliation_after_redate(self):
        customers = [
            {
                "customer_id": 554,
                "name": "Test Customer",
                "phone": "9000000554",
                "address": "Addr",
                "type": "DL",
                "loan_amount": 10000,
                "loan_date": "2026-10-01",
                "due_date": "2027-01-09",
                "loan_given": True,
                "place_id": 1,
                "ready_to_close": False,
                "places": {"name": "Town", "priority": 1},
            }
        ]
        tx_before = [{"id": 12387, "customer_id": 554, "amount_paid": 600, "payment_date": "2026-12-30"}]
        tx_after = [{"id": 12387, "customer_id": 554, "amount_paid": 600, "payment_date": "2026-11-30"}]

        r_before = compute_loan_risk_report(customers, tx_before, set(), date(2026, 12, 29))
        r_after = compute_loan_risk_report(customers, tx_after, set(), date(2026, 12, 29))

        self.assertEqual(r_before["data_quality"]["future_dated_receipts"]["transaction_count"], 1)
        self.assertEqual(r_after["data_quality"]["future_dated_receipts"]["transaction_count"], 0)
        self.assertEqual(r_after["summary"]["future_receipt_outstanding_diff"], 0)
        self.assertEqual(r_after["summary"]["total_outstanding"], r_after["summary"]["all_time_outstanding"])

    def test_app_settings_fetch_failure_fails_closed_503_never_raw_cash(self):
        import json
        import httpx
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.routes import transactions as tx_routes

        cp_json = json.dumps(self.checkpoint)
        active_settings = [{"key": "cash_checkpoint", "value": cp_json}]

        with (
            patch.object(tx_routes, "get_cached_cashbook", return_value=self.base_rows),
            patch.object(tx_routes, "get_cached_customers", return_value=[]),
            patch.object(tx_routes, "get_cached_transactions", return_value=[]),
            patch.object(tx_routes, "get_closed_customer_ids", return_value=set()),
            patch.object(tx_routes, "get_daily_summary", return_value={"total_collected": 0, "total_expense": 0}),
            patch.object(
                tx_routes,
                "get_cached_app_settings",
                side_effect=httpx.RemoteProtocolError("Server disconnected"),
            ),
        ):
            with self.assertRaises(HTTPException) as ctx_cp:
                tx_routes.get_cash_checkpoint()
            self.assertEqual(ctx_cp.exception.status_code, 503)

            with self.assertRaises(HTTPException) as ctx_bal:
                tx_routes.get_cash_balance("2026-12-29")
            self.assertEqual(ctx_bal.exception.status_code, 503)

            with self.assertRaises(HTTPException) as ctx_cf:
                tx_routes.cash_flow("2026-12-29")
            self.assertEqual(ctx_cf.exception.status_code, 503)

            with self.assertRaises(HTTPException) as ctx_bs:
                tx_routes.business_summary()
            self.assertEqual(ctx_bs.exception.status_code, 503)

        # Recovery: once app_settings succeeds again, exact checkpoint balance returns
        with (
            patch.object(tx_routes, "get_cached_cashbook", return_value=self.base_rows),
            patch.object(tx_routes, "get_cached_app_settings", return_value=active_settings),
        ):
            recovered = tx_routes.get_cash_balance("2026-12-29")
            self.assertEqual(recovered["cash_balance"], 3441)
            self.assertTrue(recovered["reconciliation"]["checkpoint_active"])

    def test_malformed_or_incomplete_checkpoint_row_fails_closed_503(self):
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.routes import transactions as tx_routes

        bad_values = ["", "   ", None, "{not-valid-json", '{"checkpoint_date":"2026-12-29"}', '[]']
        for bad in bad_values:
            with patch.object(
                tx_routes,
                "get_cached_app_settings",
                return_value=[{"key": "cash_checkpoint", "value": bad}],
            ):
                with self.assertRaises(HTTPException, msg=f"Should fail closed for {bad!r}") as ctx:
                    tx_routes.get_cash_checkpoint()
                self.assertEqual(ctx.exception.status_code, 503)

    def test_genuine_missing_checkpoint_key_returns_none(self):
        from unittest.mock import patch
        from backend.routes import transactions as tx_routes

        with patch.object(
            tx_routes,
            "get_cached_app_settings",
            return_value=[{"key": "some_other_setting", "value": "1"}],
        ):
            self.assertIsNone(tx_routes.get_cash_checkpoint())

    def test_transient_app_settings_disconnect_recovers_via_retry(self):
        import httpx
        from unittest.mock import MagicMock
        from backend.services.perf_cache import get_cached_app_settings, invalidate_financial_caches

        invalidate_financial_caches()
        calls = {"n": 0}

        class FlakySettingsQuery:
            def select(self, cols):
                return self

            def execute(self):
                calls["n"] += 1
                if calls["n"] == 1:
                    raise httpx.RemoteProtocolError("Server disconnected")
                resp = MagicMock()
                resp.data = [{"key": "cash_checkpoint", "value": '{"checkpoint_date":"2026-12-29","checkpoint_adjustment":-31250}'}]
                return resp

        fake_sb = MagicMock()
        fake_sb.table.return_value = FlakySettingsQuery()

        rows = get_cached_app_settings(fake_sb)
        self.assertEqual(calls["n"], 2)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["key"], "cash_checkpoint")
        invalidate_financial_caches()

    def test_closed_customer_ids_fails_closed_503_never_reopens_closed_loans(self):
        import httpx
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.routes import customers as cust_routes
        from backend.routes import transactions as tx_routes

        with (
            patch.object(cust_routes, "get_cached_customers", return_value=[]),
            patch.object(cust_routes, "get_cached_transactions", return_value=[]),
            patch.object(
                cust_routes,
                "get_cached_app_settings",
                side_effect=httpx.RemoteProtocolError("Server disconnected"),
            ),
        ):
            with self.assertRaises(HTTPException) as ctx_closed:
                cust_routes.get_closed_customer_ids()
            self.assertEqual(ctx_closed.exception.status_code, 503)

            with self.assertRaises(HTTPException) as ctx_list:
                cust_routes.get_customers()
            self.assertEqual(ctx_list.exception.status_code, 503)

        # Ensure transactions.py routes propagate HTTPException(503) instead of 200 {"error": ...}
        sample_customer = [{
            "customer_id": 1,
            "name": "Test",
            "type": "DL",
            "loan_amount": 1000,
            "loan_given": True,
            "loan_date": "2026-12-01",
            "due_date": "2027-03-11",
            "ready_to_close": False,
            "place_id": 1,
            "places": {"id": 1, "name": "Town", "priority": 1},
        }]
        with (
            patch.object(tx_routes, "get_cached_customers", return_value=sample_customer),
            patch.object(tx_routes, "get_cached_transactions", return_value=[]),
            patch.object(tx_routes, "get_cached_cashbook", return_value=[]),
            patch.object(tx_routes, "get_cached_expenses", return_value=[]),
            patch.object(tx_routes, "get_cached_places", return_value=[{"id": 1, "name": "Town", "priority": 1}]),
            patch.object(tx_routes, "get_place_sessions", return_value={}),
            patch.object(
                tx_routes,
                "get_closed_customer_ids",
                side_effect=HTTPException(status_code=503, detail="Loan closure settings unavailable"),
            ),
        ):
            for fn in (
                lambda: tx_routes.get_daily_sheet("2026-12-30"),
                lambda: tx_routes.get_loan_risk_analysis(),
                lambda: tx_routes.get_profit_audit(mode="all_time"),
            ):
                with self.assertRaises(HTTPException) as ctx_route:
                    fn()
                self.assertEqual(ctx_route.exception.status_code, 503)

        # Recovery: valid app_settings returns exact closed IDs and ignores non-int keys
        with patch.object(
            cust_routes,
            "get_cached_app_settings",
            return_value=[
                {"key": "closed_loan_50", "value": "true"},
                {"key": "closed_loan_bad", "value": "true"},
                {"key": "cash_checkpoint", "value": "{}"},
            ],
        ):
            self.assertEqual(cust_routes.get_closed_customer_ids(), {50})

    def test_places_fails_closed_503_and_recovers_with_sessions(self):
        import httpx
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.routes import places as place_routes

        with patch.object(
            place_routes,
            "get_cached_app_settings",
            side_effect=httpx.RemoteProtocolError("Server disconnected"),
        ):
            with self.assertRaises(HTTPException) as ctx_s:
                place_routes.get_place_sessions()
            self.assertEqual(ctx_s.exception.status_code, 503)

            with self.assertRaises(HTTPException) as ctx_p:
                place_routes.get_places()
            self.assertEqual(ctx_p.exception.status_code, 503)

        # Transient places table disconnect also returns 503
        with (
            patch.object(place_routes, "get_cached_app_settings", return_value=[]),
            patch.object(
                place_routes,
                "get_cached_places",
                side_effect=httpx.RemoteProtocolError("Server disconnected"),
            ),
        ):
            with self.assertRaises(HTTPException) as ctx_pt:
                place_routes.get_places()
            self.assertEqual(ctx_pt.exception.status_code, 503)

        # Recovery preserves evening route mapping
        with (
            patch.object(
                place_routes,
                "get_cached_app_settings",
                return_value=[{"key": "place_sessions", "value": '{"7":"evening"}'}],
            ),
            patch.object(
                place_routes,
                "get_cached_places",
                return_value=[{"id": 7, "name": "West", "priority": 0}, {"id": 8, "name": "East", "priority": 1}],
            ),
        ):
            res = place_routes.get_places()
            self.assertEqual(res[0]["session"], "evening")
            self.assertEqual(res[1]["session"], "morning")

    def test_daily_sheet_and_history_cash_flow_fail_503_and_recover(self):
        import httpx
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.routes import transactions as tx_routes

        with (
            patch.object(tx_routes, "get_cached_cashbook", side_effect=httpx.RemoteProtocolError("Server disconnected")),
        ):
            with self.assertRaises(HTTPException) as ctx_cf:
                tx_routes.cash_flow("2026-12-30")
            self.assertEqual(ctx_cf.exception.status_code, 503)

        with (
            patch.object(tx_routes, "get_cached_customers", return_value=[{
                "customer_id": 1, "name": "Test", "type": "DL", "loan_amount": 1000,
                "loan_given": True, "loan_date": "2026-12-01", "due_date": "2027-03-11",
                "ready_to_close": False, "place_id": 1, "places": {"id": 1, "name": "Town", "priority": 1},
            }]),
            patch.object(tx_routes, "get_cached_transactions", return_value=[]),
            patch.object(tx_routes, "get_cached_places", return_value=[{"id": 1, "name": "Town", "priority": 1}]),
            patch.object(tx_routes, "get_closed_customer_ids", return_value=set()),
            patch.object(
                tx_routes,
                "get_place_sessions",
                side_effect=HTTPException(status_code=503, detail="Place session settings unavailable"),
            ),
        ):
            with self.assertRaises(HTTPException) as ctx_ds:
                tx_routes.get_daily_sheet("2026-12-30")
            self.assertEqual(ctx_ds.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
