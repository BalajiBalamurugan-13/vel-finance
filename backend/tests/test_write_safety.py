import os
import re
import sys
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend.services.write_safety import (
    WriteSafetyError,
    validate_operation_key,
    validate_positive_int,
    validate_business_date,
    validate_payment_not_before_disbursement,
    validate_payment_against_balance,
    validate_manual_close_eligibility,
    preserve_dl_book_charge,
    validate_dl_terms,
    validate_furniture_terms,
    find_unambiguous_cashbook_match,
    verify_disbursement_cashbook_match,
    raise_http_from_rpc_error,
)
from backend.schemas import (
    CustomerCreate,
    CustomerActivate,
    CustomerUpdate,
    TransactionCreate,
    TransactionUpdate,
    ExpenseCreate,
    InvestmentCreate,
)
from backend.routes import transactions as tx_routes
from backend.routes import expenses as exp_routes
from backend.routes import customers as cust_routes


class TestWriteSafetyPureRules(unittest.TestCase):
    TODAY = date(2026, 12, 29)

    def test_operation_key_required_and_bounded(self):
        self.assertEqual(validate_operation_key("  pay_10_abc  "), "pay_10_abc")
        for bad in (None, "", "   ", "x" * 201):
            with self.assertRaises(WriteSafetyError) as ctx:
                validate_operation_key(bad)
            self.assertEqual(ctx.exception.status_code, 400)

    def test_verify_disbursement_cashbook_match_rejects_date_and_field_mismatches(self):
        cb_rows = [
            {"id": 1, "source": "loan", "type": "debit", "reference_id": "10", "amount": 8700, "date": "2026-10-06T09:15:00"},
            {"id": 2, "source": "purchase", "type": "debit", "reference_id": "20", "amount": 8000, "date": "2026-10-06T00:00:00"},
            {"id": 3, "source": "advance", "type": "credit", "reference_id": "20", "amount": 3000, "date": "2026-10-06T00:00:00"},
            # Mismatched date on historical loan
            {"id": 4, "source": "loan", "type": "debit", "reference_id": "30", "amount": 8700, "date": "2026-10-05T00:00:00"},
            # Mismatched date on historical Furniture advance
            {"id": 5, "source": "purchase", "type": "debit", "reference_id": "40", "amount": 8000, "date": "2026-10-06T00:00:00"},
            {"id": 6, "source": "advance", "type": "credit", "reference_id": "40", "amount": 3000, "date": "2026-10-04T00:00:00"},
            # Duplicate loan entries
            {"id": 7, "source": "loan", "type": "debit", "reference_id": "50", "amount": 8700, "date": "2026-10-06T00:00:00"},
            {"id": 8, "source": "loan", "type": "debit", "reference_id": "50", "amount": 8700, "date": "2026-10-06T00:00:00"},
            # NULL cashbook.date rows (live schema allows NULL!)
            {"id": 9, "source": "loan", "type": "debit", "reference_id": "60", "amount": 8700, "date": None},
            {"id": 10, "source": "purchase", "type": "debit", "reference_id": "70", "amount": 8000, "date": None},
            {"id": 11, "source": "advance", "type": "credit", "reference_id": "70", "amount": 3000, "date": None},
        ]
        # Valid exact matches pass
        self.assertEqual(verify_disbursement_cashbook_match(cb_rows, 10, "loan", "debit", 8700, "2026-10-06")["id"], 1)
        self.assertEqual(verify_disbursement_cashbook_match(cb_rows, 20, "purchase", "debit", 8000, "2026-10-06")["id"], 2)
        self.assertEqual(verify_disbursement_cashbook_match(cb_rows, 20, "advance", "credit", 3000, "2026-10-06")["id"], 3)

        # Mismatched date/amount/type/missing date/duplicate MUST reject with 409
        for args in [
            (cb_rows, 30, "loan", "debit", 8700, "2026-10-06"),       # date mismatch
            (cb_rows, 40, "advance", "credit", 3000, "2026-10-06"),   # advance date mismatch
            (cb_rows, 10, "loan", "debit", 9000, "2026-10-06"),       # amount mismatch
            (cb_rows, 10, "loan", "credit", 8700, "2026-10-06"),      # type mismatch
            (cb_rows, 10, "loan", "debit", 8700, None),               # missing loan_date
            (cb_rows, 50, "loan", "debit", 8700, "2026-10-06"),       # duplicate rows
            (cb_rows, 99, "loan", "debit", 8700, "2026-10-06"),       # missing row
            (cb_rows, 60, "loan", "debit", 8700, "2026-10-06"),       # NULL loan cashbook.date
            (cb_rows, 70, "purchase", "debit", 8000, "2026-10-06"),   # NULL purchase cashbook.date
            (cb_rows, 70, "advance", "credit", 3000, "2026-10-06"),   # NULL advance cashbook.date
        ]:
            with self.assertRaises(WriteSafetyError) as ctx:
                verify_disbursement_cashbook_match(*args)
            self.assertEqual(ctx.exception.status_code, 409)

    def test_positive_int_validation(self):
        self.assertEqual(validate_positive_int(500, "Amount"), 500)
        for bad in (0, -100, None, True, 12.5, "abc"):
            with self.assertRaises(WriteSafetyError):
                validate_positive_int(bad, "Amount")

    def test_business_date_allows_backdating_and_rejects_future(self):
        self.assertEqual(validate_business_date("2026-12-29", self.TODAY), "2026-12-29")
        self.assertEqual(validate_business_date("2026-11-30", self.TODAY), "2026-11-30")
        with self.assertRaises(WriteSafetyError):
            validate_business_date("2026-12-30", self.TODAY)
        with self.assertRaises(WriteSafetyError):
            validate_business_date("", self.TODAY)
        with self.assertRaises(WriteSafetyError):
            validate_business_date("invalid", self.TODAY)

    def test_payment_validation_partial_exact_final_overpayment_and_before_disbursement(self):
        # Partial allowed
        self.assertEqual(
            validate_payment_against_balance(200, 1000, 300, payment_date="2026-12-20", loan_date="2026-12-01"),
            500,
        )
        # Same-day payment as disbursement allowed
        self.assertEqual(
            validate_payment_against_balance(100, 1000, 0, payment_date="2026-12-01", loan_date="2026-12-01"),
            900,
        )
        # Payment BEFORE disbursement rejected
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_payment_against_balance(100, 1000, 0, payment_date="2026-11-30", loan_date="2026-12-01")
        self.assertEqual(ctx.exception.status_code, 400)
        with self.assertRaises(WriteSafetyError):
            validate_payment_not_before_disbursement("2026-11-30", None)

        # Exact final payment allowed (leaves 0)
        self.assertEqual(validate_payment_against_balance(500, 1000, 500), 0)
        # Overpayment rejected
        with self.assertRaises(WriteSafetyError):
            validate_payment_against_balance(501, 1000, 500)
        # Already settled rejected
        with self.assertRaises(WriteSafetyError):
            validate_payment_against_balance(50, 1000, 1000)
        # Closed rejected (409)
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_payment_against_balance(50, 1000, 200, is_closed=True)
        self.assertEqual(ctx.exception.status_code, 409)
        # Pending rejected (409)
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_payment_against_balance(50, 1000, 0, loan_given=False)
        self.assertEqual(ctx.exception.status_code, 409)

    def test_manual_close_only_when_genuinely_settled_as_of_today(self):
        validate_manual_close_eligibility(True, 5000, 5000, loan_date="2026-10-01", today_ist=self.TODAY)
        # Unpaid as-of balance even if future receipt exists -> rejected 409
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_manual_close_eligibility(
                True, 5000, 4000, loan_date="2026-10-01", today_ist=self.TODAY, future_paid=1000
            )
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertIn("future-dated", ctx.exception.message)
        # Future disbursement date -> rejected 409
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_manual_close_eligibility(True, 5000, 5000, loan_date="2026-12-30", today_ist=self.TODAY)
        self.assertEqual(ctx.exception.status_code, 409)
        # Missing disbursement date -> rejected 409
        with self.assertRaises(WriteSafetyError) as ctx:
            validate_manual_close_eligibility(True, 5000, 5000, loan_date=None, today_ist=self.TODAY)
        self.assertEqual(ctx.exception.status_code, 409)
        # Pending loan -> rejected 409
        with self.assertRaises(WriteSafetyError):
            validate_manual_close_eligibility(False, 5000, 5000, loan_date="2026-10-01", today_ist=self.TODAY)

    def test_dl_book_charge_preservation(self):
        self.assertEqual(preserve_dl_book_charge(5000, 650), 50)
        self.assertEqual(preserve_dl_book_charge(5000, 700), 100)
        self.assertEqual(preserve_dl_book_charge(10000, 1300), 100)
        with self.assertRaises(WriteSafetyError) as ctx:
            preserve_dl_book_charge(5000, 999)
        self.assertEqual(ctx.exception.status_code, 409)

    def test_furniture_exact_scenario_no_advance_double_count_and_profit_alignment(self):
        # Exact approved scenario: SP=10000, advance=3000, margin=2000
        furn = validate_furniture_terms(
            selling_price=10000,
            advance_amount=3000,
            interest=2000,
            loan_date="2026-12-29",
            due_date="2027-02-01",
            loan_given=True,
            today_ist=self.TODAY,
        )
        self.assertEqual(furn["loan_amount"], 7000)      # customer remaining repayment
        self.assertEqual(furn["purchase_cost"], 8000)    # cashbook debit 'purchase'
        self.assertEqual(furn["advance_amount"], 3000)   # cashbook credit 'advance'
        self.assertEqual(furn["net_given"], 5000)        # net capital deployed (8000 - 3000)
        # Cashbook net effect = +advance - purchase_cost = +3000 - 8000 = -5000
        net_cash_effect = furn["advance_amount"] - furn["purchase_cost"]
        self.assertEqual(net_cash_effect, -5000)
        self.assertEqual(net_cash_effect, -furn["net_given"])

        # Confirm R2 profit audit agrees identically when fully settled
        cust = {
            "customer_id": 999,
            "name": "Furn Test",
            "type": "Furniture",
            "selling_price": 10000,
            "advance_amount": 3000,
            "interest": 2000,
            "loan_amount": 7000,
            "net_given": 5000,
            "loan_date": "2026-12-01",
            "due_date": "2027-02-01",
            "loan_given": True,
        }
        txns = [{"customer_id": 999, "amount_paid": 7000, "payment_date": "2026-12-29"}]
        cashbook = [
            {"id": 1, "source": "advance", "type": "credit", "amount": 3000, "reference_id": "999", "date": "2026-12-01"},
            {"id": 2, "source": "purchase", "type": "debit", "amount": 8000, "reference_id": "999", "date": "2026-12-01"},
            {"id": 3, "source": "collection", "type": "credit", "amount": 7000, "reference_id": "999", "date": "2026-12-29"},
        ]
        report = tx_routes.compute_profit_audit_report([cust], txns, cashbook, [], set(), self.TODAY, mode="all_time")
        item = report["audit_rows"][0] if "audit_rows" in report else report["customers"][0]
        self.assertTrue(item["verified_for_profit"])
        self.assertEqual(item["purchase_cost"], 8000)
        self.assertEqual(item["gross_margin_recovered"], 2000)
        self.assertEqual(item["principal_recovered"], 8000)

        # Reject negative net_given and due_date < delivery date
        with self.assertRaises(WriteSafetyError):
            validate_furniture_terms(6000, 1000, 5000, "2026-12-29", "2027-02-01", True, self.TODAY)
        with self.assertRaises(WriteSafetyError):
            validate_furniture_terms(10000, 2000, 3000, "2026-12-29", "2026-12-20", True, self.TODAY)

    def test_dl_terms_validation(self):
        dl = validate_dl_terms(10000, "2026-12-29", True, self.TODAY)
        self.assertEqual(dl["interest"], 1300)
        self.assertEqual(dl["net_given"], 8700)
        with self.assertRaises(WriteSafetyError):
            validate_dl_terms(10000, "2026-12-30", True, self.TODAY)

    def test_two_sided_legacy_match_and_linked_row_verification(self):
        cb_rows = [
            # Exact valid linked match
            {"id": 1, "transaction_id": 100, "type": "credit", "source": "collection", "reference_id": "10", "date": "2026-12-20T00:00:00", "amount": 500},
            # Corrupted linked match (amount mismatch)
            {"id": 2, "transaction_id": 101, "type": "credit", "source": "collection", "reference_id": "10", "date": "2026-12-20T00:00:00", "amount": 499},
            # Corrupted linked match (wrong source)
            {"id": 3, "transaction_id": 102, "type": "credit", "source": "advance", "reference_id": "10", "date": "2026-12-20T00:00:00", "amount": 500},
            # Corrupted linked match (wrong customer)
            {"id": 4, "transaction_id": 103, "type": "credit", "source": "collection", "reference_id": "11", "date": "2026-12-20T00:00:00", "amount": 500},
            # Corrupted linked match (wrong date)
            {"id": 5, "transaction_id": 104, "type": "credit", "source": "collection", "reference_id": "10", "date": "2026-12-21T00:00:00", "amount": 500},
            # Corrupted linked match (NULL cashbook.date — live schema allows NULL!)
            {"id": 11, "transaction_id": 105, "type": "credit", "source": "collection", "reference_id": "10", "date": None, "amount": 500},
            # 1 legacy cashbook row for 2 identical legacy txns (2 txn / 1 ledger ambiguity!)
            {"id": 6, "transaction_id": None, "type": "credit", "source": "collection", "reference_id": "20", "date": "2026-12-22T00:00:00", "amount": 300},
            # 2 ambiguous legacy cashbook rows for 1 txn
            {"id": 7, "transaction_id": None, "type": "credit", "source": "collection", "reference_id": "30", "date": "2026-12-22T00:00:00", "amount": 100},
            {"id": 8, "transaction_id": None, "type": "credit", "source": "collection", "reference_id": "30", "date": "2026-12-22T00:00:00", "amount": 100},
            # Clean 1:1 legacy pair even when another identical txn is already linked
            {"id": 9, "transaction_id": 500, "type": "credit", "source": "collection", "reference_id": "40", "date": "2026-12-23T00:00:00", "amount": 250},
            {"id": 10, "transaction_id": None, "type": "credit", "source": "collection", "reference_id": "40", "date": "2026-12-23T00:00:00", "amount": 250},
        ]
        tx_rows = [
            # 2 identical unlinked txns sharing 1 cashbook row (#6)
            {"id": 201, "customer_id": 20, "payment_date": "2026-12-22", "amount_paid": 300},
            {"id": 202, "customer_id": 20, "payment_date": "2026-12-22", "amount_paid": 300},
            # 1 unlinked txn with 2 cashbook rows (#7, #8)
            {"id": 301, "customer_id": 30, "payment_date": "2026-12-22", "amount_paid": 100},
            # 1 linked (#500 -> #9) + 1 unlinked (#501 -> #10)
            {"id": 500, "customer_id": 40, "payment_date": "2026-12-23", "amount_paid": 250},
            {"id": 501, "customer_id": 40, "payment_date": "2026-12-23", "amount_paid": 250},
        ]

        # Valid linked match passes
        self.assertEqual(find_unambiguous_cashbook_match(cb_rows, 100, 10, "2026-12-20", 500)["id"], 1)

        # Every mismatched linked field (including NULL date) MUST reject with 409
        for bad_tx_id in (101, 102, 103, 104, 105):
            with self.assertRaises(WriteSafetyError) as ctx:
                find_unambiguous_cashbook_match(cb_rows, bad_tx_id, 10, "2026-12-20", 500)
            self.assertEqual(ctx.exception.status_code, 409)

        # 2 identical legacy transactions with only 1 cashbook row MUST reject with 409
        with self.assertRaises(WriteSafetyError) as ctx:
            find_unambiguous_cashbook_match(cb_rows, 201, 20, "2026-12-22", 300, transaction_rows=tx_rows)
        self.assertEqual(ctx.exception.status_code, 409)
        self.assertIn("2 unlinked matching transactions", ctx.exception.message)

        # 1 legacy transaction with 2 cashbook rows MUST reject with 409
        with self.assertRaises(WriteSafetyError) as ctx:
            find_unambiguous_cashbook_match(cb_rows, 301, 30, "2026-12-22", 100, transaction_rows=tx_rows)
        self.assertEqual(ctx.exception.status_code, 409)

        # Clean 1 unlinked txn + 1 unlinked cb (sibling is already linked) succeeds
        self.assertEqual(
            find_unambiguous_cashbook_match(cb_rows, 501, 40, "2026-12-23", 250, transaction_rows=tx_rows)["id"],
            10,
        )

    def test_rpc_error_mapping(self):
        for msg, code in [
            ("VALIDATION: bad amount", 400),
            ("NOT_FOUND: missing row", 404),
            ("CONFLICT: Operation key already used with a different request", 409),
            ("unexpected database error", 500),
        ]:
            with self.assertRaises(HTTPException) as ctx:
                raise_http_from_rpc_error(Exception(msg))
            self.assertEqual(ctx.exception.status_code, code)


class TestRouteAtomicOrchestration(unittest.TestCase):
    def _mock_rpc_return(self, payload):
        m = MagicMock()
        m.execute.return_value.data = payload
        return m

    @patch.object(tx_routes, "get_ist_today", return_value=date(2026, 12, 29))
    @patch.object(tx_routes, "supabase")
    def test_add_payment_idempotent_conflict_and_distinct_same_day(self, mock_sb, _today):
        mock_sb.rpc.return_value = self._mock_rpc_return({"id": 500, "balance": 900, "idempotent_replay": False})
        res1 = tx_routes.add_transaction(
            TransactionCreate(customer_id=10, amount_paid=100, payment_date="2026-12-29", operation_key="k1")
        )
        self.assertEqual(res1["id"], 500)

        # Same key with DIFFERENT payload surfaces 409 conflict (never false success)
        mock_sb.rpc.side_effect = Exception('CONFLICT: Operation key "k1" was already used with a different request.')
        with self.assertRaises(HTTPException) as ctx:
            tx_routes.add_transaction(
                TransactionCreate(customer_id=10, amount_paid=200, payment_date="2026-12-29", operation_key="k1")
            )
        self.assertEqual(ctx.exception.status_code, 409)

        # Second genuine identical payment on same day with distinct key succeeds
        mock_sb.rpc.side_effect = None
        mock_sb.rpc.return_value = self._mock_rpc_return({"id": 501, "balance": 800, "idempotent_replay": False})
        res2 = tx_routes.add_transaction(
            TransactionCreate(customer_id=10, amount_paid=100, payment_date="2026-12-29", operation_key="k2")
        )
        self.assertEqual(res2["id"], 501)

    @patch.object(tx_routes, "get_ist_today", return_value=date(2026, 12, 29))
    @patch.object(tx_routes, "supabase")
    def test_delete_payment_passes_today_ist_and_raises_on_conflict(self, mock_sb, _today):
        mock_sb.rpc.return_value = self._mock_rpc_return({"id": 999, "balance": 500})
        tx_routes.delete_transaction(999, operation_key="undo_999")
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_delete_payment")
        self.assertEqual(params["p_today_ist"], "2026-12-29")

        mock_sb.rpc.side_effect = Exception("CONFLICT: Ambiguous legacy match")
        with self.assertRaises(HTTPException) as ctx:
            tx_routes.delete_transaction(999, operation_key="undo_999")
        self.assertEqual(ctx.exception.status_code, 409)

    @patch.object(exp_routes, "supabase")
    def test_add_expense_validation_and_atomic_rpc(self, mock_sb):
        with self.assertRaises(HTTPException) as ctx:
            exp_routes.add_expense(ExpenseCreate(amount=100, note="Tea", date="2099-01-01", operation_key="e1"))
        self.assertEqual(ctx.exception.status_code, 400)
        with self.assertRaises(HTTPException):
            exp_routes.add_expense(ExpenseCreate(amount=100, note="   ", date="2026-12-29", operation_key="e2"))
        mock_sb.rpc.return_value = self._mock_rpc_return({"id": 300, "cashbook_id": 19000})
        res = exp_routes.add_expense(ExpenseCreate(amount=100, note="Tea", date="2026-12-29", operation_key="e3"))
        self.assertEqual(res["id"], 300)
        self.assertEqual(mock_sb.rpc.call_args[0][0], "r3_add_expense")

    @patch.object(cust_routes, "supabase")
    def test_furniture_add_customer_and_activate_pass_exact_terms(self, mock_sb):
        mock_sb.rpc.return_value = self._mock_rpc_return({"customer_id": 900, "loan_amount": 7000, "net_given": 5000})
        cust_routes.add_customer(
            CustomerCreate(
                customer_id=900,
                name="Test Furniture",
                phone="9876543210",
                address="Addr",
                selling_price=10000,
                advance_amount=3000,
                interest=2000,
                loan_amount=7000,
                loan_date="2026-12-20",
                due_date="2027-02-01",
                type="Furniture",
                loan_given=True,
                place_id=1,
                operation_key="cust_900",
            )
        )
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_add_customer")
        self.assertEqual(params["p_payload"]["purchase_cost"], 8000)
        self.assertEqual(params["p_payload"]["loan_amount"], 7000)
        self.assertEqual(params["p_payload"]["net_given"], 5000)
        self.assertEqual(params["p_payload"]["advance_amount"], 3000)

        mock_sb.rpc.return_value = self._mock_rpc_return({"customer_id": 901, "net_given": 5000, "purchase_cost": 8000})
        cust_routes.activate_loan(901, CustomerActivate(loan_date="2026-12-20", due_date="2027-02-01", operation_key="act_901"))
        fn2, params2 = mock_sb.rpc.call_args[0]
        self.assertEqual(fn2, "r3_activate_loan")
        self.assertEqual(params2["p_operation_key"], "act_901")

    @patch.object(cust_routes, "supabase")
    def test_close_reopen_and_update_customer_delegate_atomically(self, mock_sb):
        mock_sb.rpc.return_value = self._mock_rpc_return({"customer_id": 10, "is_closed": True})
        cust_routes.close_loan(10, operation_key="cl_10")
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_close_loan")
        self.assertIn("p_today_ist", params)

        mock_sb.rpc.return_value = self._mock_rpc_return({"customer_id": 10, "is_closed": False})
        cust_routes.reopen_loan(10, operation_key="ro_10")
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_reopen_loan")
        self.assertEqual(params["p_operation_key"], "ro_10")
        self.assertIn("p_today_ist", params)

        mock_sb.rpc.return_value = self._mock_rpc_return({"customer": {"customer_id": 10}})
        cust_routes.update_customer(10, CustomerUpdate(name="Updated", loan_amount=5000, operation_key="up_10"))
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_update_customer")
        self.assertEqual(params["p_operation_key"], "up_10")
        self.assertEqual(params["p_patch"], {"name": "Updated", "loan_amount": 5000})

        # Future loan_date rejected before RPC
        mock_sb.rpc.reset_mock()
        with self.assertRaises(HTTPException) as ctx:
            cust_routes.update_customer(10, CustomerUpdate(loan_date="2099-01-01", operation_key="up_bad_date"))
        self.assertEqual(ctx.exception.status_code, 400)
        mock_sb.rpc.assert_not_called()

    @patch.object(tx_routes, "get_ist_today", return_value=date(2026, 12, 29))
    @patch.object(tx_routes, "supabase")
    @patch.object(exp_routes, "supabase")
    @patch.object(cust_routes, "supabase")
    def test_all_ten_routes_reject_missing_or_blank_operation_key(self, mock_cust_sb, mock_exp_sb, mock_tx_sb, _today):
        for bad_key in (None, "", "   "):
            calls = [
                lambda k=bad_key: tx_routes.add_transaction(TransactionCreate(customer_id=10, amount_paid=100, payment_date="2026-12-29", operation_key=k)),
                lambda k=bad_key: tx_routes.update_transaction(1, TransactionUpdate(amount_paid=100, payment_date="2026-12-29", operation_key=k)),
                lambda k=bad_key: tx_routes.delete_transaction(1, operation_key=k),
                lambda k=bad_key: tx_routes.add_investment(InvestmentCreate(amount=500, note="Cap", date="2026-12-29", operation_key=k)),
                lambda k=bad_key: exp_routes.add_expense(ExpenseCreate(amount=100, note="Tea", date="2026-12-29", operation_key=k)),
                lambda k=bad_key: cust_routes.add_customer(CustomerCreate(customer_id=900, name="A", phone="9876543210", address="X", interest=1300, loan_amount=10000, loan_date="2026-12-29", type="DL", loan_given=True, place_id=1, operation_key=k)),
                lambda k=bad_key: cust_routes.activate_loan(10, CustomerActivate(loan_date="2026-12-29", operation_key=k)),
                lambda k=bad_key: cust_routes.close_loan(10, operation_key=k),
                lambda k=bad_key: cust_routes.reopen_loan(10, operation_key=k),
                lambda k=bad_key: cust_routes.update_customer(10, CustomerUpdate(name="New Name", operation_key=k)),
            ]
            for fn in calls:
                with self.assertRaises(HTTPException) as ctx:
                    fn()
                self.assertEqual(ctx.exception.status_code, 400)
        mock_tx_sb.rpc.assert_not_called()
        mock_exp_sb.rpc.assert_not_called()
        mock_cust_sb.rpc.assert_not_called()

    @patch.object(tx_routes, "get_ist_today", return_value=date(2026, 12, 29))
    @patch.object(tx_routes, "supabase")
    def test_add_investment_and_complete_migration_guards(self, mock_sb, _today):
        # Future investment rejected before RPC
        with self.assertRaises(HTTPException) as ctx:
            tx_routes.add_investment(InvestmentCreate(amount=5000, note="Cap", date="2026-12-30", operation_key="inv1"))
        self.assertEqual(ctx.exception.status_code, 400)
        mock_sb.rpc.assert_not_called()

        mock_sb.rpc.return_value = self._mock_rpc_return({"cashbook_id": 19001, "amount": 5000})
        tx_routes.add_investment(InvestmentCreate(amount=5000, note="Cap", date="2026-12-29", operation_key="inv2"))
        fn, params = mock_sb.rpc.call_args[0]
        self.assertEqual(fn, "r3_add_investment")
        self.assertEqual(params["p_operation_key"], "inv2")

        # complete_migration blocked once migration_completed exists
        mock_sb.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [
            {"key": "migration_completed", "value": "2026-09-24T04:49:21Z"}
        ]
        with self.assertRaises(HTTPException) as ctx:
            tx_routes.complete_migration()
        self.assertEqual(ctx.exception.status_code, 409)

    @patch.object(cust_routes, "supabase")
    def test_delete_customer_refuses_with_history(self, mock_sb):
        mock_table = MagicMock()
        mock_table.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [{"id": 1}]
        mock_sb.table.return_value = mock_table
        with self.assertRaises(HTTPException) as ctx:
            cust_routes.delete_customer(10)
        self.assertEqual(ctx.exception.status_code, 409)

    def test_checkpoint_preserved_with_new_transactions(self):
        cp = {
            "version": 1,
            "checkpoint_date": "2026-12-29",
            "verified_amount": 3441,
            "checkpoint_adjustment": -31250,
            "unresolved_excluded_cashbook_ids": [13259, 13260, 13263],
        }
        rows = [
            {"id": 13076, "date": "2026-11-30", "source": "collection", "type": "credit", "amount": 34691, "reference_id": "1"},
            {"id": 13259, "date": "2026-12-30", "source": "loan", "type": "debit", "amount": 4300, "reference_id": "828"},
            {"id": 18143, "date": "2026-12-29", "source": "collection", "type": "credit", "amount": 500, "reference_id": "10"},
            {"id": 18144, "date": "2026-12-29", "source": "expense", "type": "debit", "amount": 100, "reference_id": None},
        ]
        bal = tx_routes.compute_cash_balance_from_rows(rows, "2026-12-29", cp)
        self.assertEqual(bal["cash_balance"], 3441 + 500 - 100)


class TestR3MigrationSqlStaticChecks(unittest.TestCase):
    MIGRATION_PATH = Path(ROOT_DIR) / "backend" / "migrations" / "r3_financial_write_safety_apply.sql"
    ROLLBACK_PATH = Path(ROOT_DIR) / "backend" / "migrations" / "r3_financial_write_safety_rollback.sql"

    def test_migration_v2_security_timeouts_and_all_six_fixes(self):
        sql = self.MIGRATION_PATH.read_text(encoding="utf-8")
        rollback = self.ROLLBACK_PATH.read_text(encoding="utf-8")

        # Bounded locks and timeouts on both apply and rollback
        for label, doc in [("apply", sql), ("rollback", rollback)]:
            self.assertIn("BEGIN;", doc, label)
            self.assertIn("COMMIT;", doc, label)
            self.assertIn("SET LOCAL lock_timeout = '5s';", doc, label)
            self.assertIn("SET LOCAL statement_timeout = '30s';", doc, label)

        expected_fns = [
            "r3_add_payment",
            "r3_update_payment",
            "r3_delete_payment",
            "r3_add_expense",
            "r3_add_customer",
            "r3_activate_loan",
            "r3_close_loan",
            "r3_update_customer",
            "r3_reopen_loan",
            "r3_add_investment",
        ]
        for fn in expected_fns:
            self.assertIn(f"CREATE OR REPLACE FUNCTION public.{fn}", sql)
            self.assertRegex(sql, rf"REVOKE ALL ON FUNCTION public\.{fn}\(.*\) FROM PUBLIC, anon, authenticated;")
            self.assertRegex(sql, rf"GRANT EXECUTE ON FUNCTION public\.{fn}\(.*\) TO service_role;")
            self.assertIn(f"DROP FUNCTION IF EXISTS public.{fn}", rollback)

        self.assertEqual(len(re.findall(r"SECURITY DEFINER", sql)), len(expected_fns))
        self.assertEqual(len(re.findall(r"SET search_path = public, pg_temp", sql)), len(expected_fns))
        self.assertEqual(len(re.findall(r"v_op_row\.request_fingerprint <> v_fp", sql)), len(expected_fns))

        # Defect 1: Furniture debits v_purchase_cost in BOTH create AND activate
        self.assertEqual(
            len(re.findall(r"VALUES\s*\(v_purchase_cost,\s*'debit',\s*'purchase'", sql)),
            2,
        )
        # Ensure old buggy net_given purchase debit is gone
        self.assertNotRegex(sql, r"VALUES\s*\(v_net_given,\s*'debit',\s*'purchase'")

        # Defect 2: request_fingerprint column present and locked down
        self.assertIn("request_fingerprint jsonb       NOT NULL", sql)
        self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("REVOKE ALL ON TABLE public.financial_operation_keys FROM PUBLIC, anon, authenticated, service_role;", sql)
        self.assertIn("GRANT SELECT, INSERT ON TABLE public.financial_operation_keys TO service_role;", sql)
        self.assertIn("service_role must NOT have % on public.financial_operation_keys", sql)
        self.assertIn("ARRAY['UPDATE', 'DELETE', 'TRUNCATE']", sql)

        # Defect 3: manual close excludes future-dated receipts & drops old overload
        self.assertIn("DROP FUNCTION IF EXISTS public.r3_close_loan(bigint, text);", sql)
        self.assertIn("DROP FUNCTION IF EXISTS public.r3_delete_payment(bigint, text);", sql)
        self.assertIn("payment_date <= v_today", sql)
        self.assertIn("v_cust.loan_date > v_today", sql)
        self.assertIn("p_payment_date < v_cust.loan_date", sql)

        # Defect 4: two-sided legacy match count in BOTH update and delete payment
        self.assertEqual(
            len(re.findall(r"IF v_tx_match_count <> 1 OR v_cb_match_count <> 1 THEN", sql)),
            2,
        )
        self.assertEqual(
            len(re.findall(r"v_cb\.reference_id IS DISTINCT FROM v_tx\.customer_id::text", sql)),
            2,
        )

        # Defect 5: DL fee tier preservation
        self.assertIn("v_old_book_charge NOT IN (50, 100)", sql)

        # v3 Fix 1: r3_add_customer fingerprint includes ALL persisted fields
        add_cust_block = sql.split("CREATE OR REPLACE FUNCTION public.r3_add_customer")[1].split("CREATE OR REPLACE FUNCTION public.r3_activate_loan")[0]
        for field in ("'customer_id'", "'name'", "'phone'", "'address'", "'place_id'", "'type'", "'loan_given'", "'selling_price'", "'advance_amount'", "'loan_amount'", "'interest'", "'loan_date'", "'due_date'"):
            self.assertIn(field, add_cust_block)

        # v3 Fix 2: ALL 10 RPCs require non-blank operation_key & unconditionally log to financial_operation_keys
        self.assertEqual(
            len(re.findall(r"IF v_op_key IS NULL OR length\(v_op_key\) > 200 THEN", sql)),
            len(expected_fns),
        )
        # No conditional "IF v_op_key IS NOT NULL THEN" skipping audit history remains
        self.assertNotIn("IF v_op_key IS NOT NULL THEN", sql)

        # v3 Fix 3: r3_update_customer preserves NULL legacy financial columns on profile edits
        upd_cust_block = sql.split("CREATE OR REPLACE FUNCTION public.r3_update_customer")[1].split("CREATE OR REPLACE FUNCTION public.r3_reopen_loan")[0]
        self.assertNotIn("v_new_interest := COALESCE(v_cust.interest, 0)", upd_cust_block)
        self.assertNotIn("v_new_net_given := COALESCE(v_cust.net_given, 0)", upd_cust_block)
        self.assertNotIn("v_new_loan_amount := COALESCE(v_cust.loan_amount, 0)", upd_cust_block)
        self.assertIn("IF NOT (v_amount_changed OR v_date_changed OR v_due_date_changed) THEN", upd_cust_block)
        self.assertIn("interest = CASE WHEN v_amount_changed THEN v_new_interest ELSE interest END", upd_cust_block)
        self.assertIn("net_given = CASE WHEN v_amount_changed THEN v_new_net_given ELSE net_given END", upd_cust_block)

        # v3 Fix 4: r3_update_customer verifies date on loan/purchase/advance and never rewrites date on amount-only edits
        self.assertIn("Historical loan cashbook row", upd_cust_block)
        self.assertIn("Historical purchase cashbook row", upd_cust_block)
        self.assertIn("Historical advance cashbook row", upd_cust_block)
        self.assertEqual(
            len(re.findall(r"date\s*=\s*CASE WHEN v_date_changed\s+THEN v_new_loan_date::timestamp without time zone ELSE date END", upd_cust_block)),
            2,
        )
        self.assertIn("IF v_date_changed THEN", upd_cust_block)
        # Ensure update_payment also preserves existing timestamp when date unchanged
        self.assertIn("WHEN p_payment_date IS DISTINCT FROM v_tx.payment_date THEN p_payment_date::timestamp without time zone", sql)

        # Live catalog confirmed cashbook.date is nullable: ALL 5 matched-row checks MUST reject IS NULL explicitly
        self.assertEqual(len(re.findall(r"OR v_cb\.date IS NULL", sql)), 2)
        self.assertEqual(len(re.findall(r"OR v_cb_row\.date IS NULL", upd_cust_block)), 2)
        self.assertEqual(len(re.findall(r"OR v_adv_row\.date IS NULL", upd_cust_block)), 1)

        # Defect 6 & v3 Rollback Lock Safety: acquires ACCESS EXCLUSIVE locks BEFORE count checks
        self.assertIn("ROLLBACK_BLOCKED:", rollback)
        self.assertIn("v_tx_links > 0 OR v_exp_links > 0 OR v_op_keys > 0", rollback)
        lock_pos_cb = rollback.index("LOCK TABLE public.cashbook IN ACCESS EXCLUSIVE MODE;")
        lock_pos_ok = rollback.index("LOCK TABLE public.financial_operation_keys IN ACCESS EXCLUSIVE MODE;")
        check_pos = rollback.index("SELECT COUNT(*) FROM public.cashbook WHERE transaction_id IS NOT NULL")
        self.assertLess(lock_pos_cb, check_pos)
        self.assertLess(lock_pos_ok, check_pos)
        self.assertNotIn("DELETE FROM public.customers", sql)


if __name__ == "__main__":
    unittest.main()
