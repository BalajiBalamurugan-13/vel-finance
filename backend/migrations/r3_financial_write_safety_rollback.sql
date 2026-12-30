-- =============================================================================
-- VEL Finance DL — R3 Financial Write Safety Migration (ROLLBACK, REVISED v3)
-- Status: DRAFT ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
-- Safety guarantee:
--   Acquires ACCESS EXCLUSIVE locks on cashbook & financial_operation_keys
--   BEFORE checking for R3 activity so no concurrent writer can sneak in
--   between the check and the DROP. Refuses rollback if ANY R3 financial
--   activity exists (linked cashbook rows or idempotency keys).
-- Release rollback order:
--   1. Roll back backend + frontend to pre-R3 code first.
--   2. Run this script only if ZERO R3 linkage/operation records exist.
--   3. Preserves ALL historical transactions, cashbook entries, expenses, customers.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
    v_tx_links  bigint := 0;
    v_exp_links bigint := 0;
    v_op_keys   bigint := 0;
BEGIN
    -- Take strict locks BEFORE the no-activity check to prevent TOCTOU races
    IF to_regclass('public.cashbook') IS NOT NULL THEN
        LOCK TABLE public.cashbook IN ACCESS EXCLUSIVE MODE;
    END IF;
    IF to_regclass('public.financial_operation_keys') IS NOT NULL THEN
        LOCK TABLE public.financial_operation_keys IN ACCESS EXCLUSIVE MODE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'cashbook'
           AND column_name = 'transaction_id'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.cashbook WHERE transaction_id IS NOT NULL'
           INTO v_tx_links;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'cashbook'
           AND column_name = 'expense_id'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.cashbook WHERE expense_id IS NOT NULL'
           INTO v_exp_links;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = 'financial_operation_keys'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.financial_operation_keys'
           INTO v_op_keys;
    END IF;

    IF v_tx_links > 0 OR v_exp_links > 0 OR v_op_keys > 0 THEN
        RAISE EXCEPTION 'ROLLBACK_BLOCKED: Refusing to drop R3 linkage columns or operation history while R3 financial activity exists (cashbook.transaction_id=%, cashbook.expense_id=%, financial_operation_keys=%). Keep R3 schema intact to preserve audit links.',
            v_tx_links, v_exp_links, v_op_keys
            USING ERRCODE = '23514';
    END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.r3_add_investment(bigint, text, date, text, date);
DROP FUNCTION IF EXISTS public.r3_reopen_loan(bigint, text, date);
DROP FUNCTION IF EXISTS public.r3_update_customer(bigint, jsonb, text, date);
DROP FUNCTION IF EXISTS public.r3_close_loan(bigint, text, date);
DROP FUNCTION IF EXISTS public.r3_close_loan(bigint, text);
DROP FUNCTION IF EXISTS public.r3_activate_loan(bigint, date, date, text, date);
DROP FUNCTION IF EXISTS public.r3_add_customer(jsonb, text, date);
DROP FUNCTION IF EXISTS public.r3_add_expense(bigint, text, date, text, date);
DROP FUNCTION IF EXISTS public.r3_delete_payment(bigint, text, date);
DROP FUNCTION IF EXISTS public.r3_delete_payment(bigint, text);
DROP FUNCTION IF EXISTS public.r3_update_payment(bigint, bigint, date, text, date);
DROP FUNCTION IF EXISTS public.r3_add_payment(bigint, bigint, date, text, date);

DROP TABLE IF EXISTS public.financial_operation_keys;

DROP INDEX IF EXISTS public.idx_cashbook_unique_expense_id;
DROP INDEX IF EXISTS public.idx_cashbook_unique_transaction_id;

ALTER TABLE public.cashbook
    DROP COLUMN IF EXISTS expense_id,
    DROP COLUMN IF EXISTS transaction_id;

COMMIT;
