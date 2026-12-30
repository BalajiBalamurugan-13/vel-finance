-- =============================================================================
-- VEL Finance DL — R3 Financial Write Safety Migration (APPLY, REVISED v3)
-- Status: DRAFT ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
-- Backward-compatible: adds nullable linkage columns, idempotency table with
--   canonical full-payload request fingerprinting, and 10 atomic
--   service_role-only RPCs. ZERO historical backfill, ZERO existing row edits.
-- Release order:
--   1. Apply this migration in Supabase SQL Editor (legacy app stays unaffected).
--   2. Deploy the combined R1+R2+R3 backend & frontend release.
--   3. Verify /health and test payment, edit, undo, expense, Furniture create &
--      activate, customer edit, close/reopen, and investment on staging.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Minimal nullable linkage columns on public.cashbook (no backfill)
ALTER TABLE public.cashbook
    ADD COLUMN IF NOT EXISTS transaction_id bigint NULL,
    ADD COLUMN IF NOT EXISTS expense_id bigint NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cashbook_unique_transaction_id
    ON public.cashbook (transaction_id)
    WHERE transaction_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_cashbook_unique_expense_id
    ON public.cashbook (expense_id)
    WHERE expense_id IS NOT NULL;

-- 2. Per-operation idempotency table with canonical request fingerprint
CREATE TABLE IF NOT EXISTS public.financial_operation_keys (
    operation_key       text        PRIMARY KEY,
    operation_type      text        NOT NULL,
    request_fingerprint jsonb       NOT NULL,
    entity_id           bigint      NULL,
    response_json       jsonb       NOT NULL,
    created_at          timestamptz NOT NULL DEFAULT now()
);

-- Safe upgrade if an earlier v1 draft table exists without request_fingerprint
ALTER TABLE public.financial_operation_keys
    ADD COLUMN IF NOT EXISTS request_fingerprint jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.financial_operation_keys ENABLE ROW LEVEL SECURITY;
-- Explicitly revoke service_role too because DL's default ACL grants extra privileges on creation
REVOKE ALL ON TABLE public.financial_operation_keys FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.financial_operation_keys TO service_role;

DO $$
DECLARE
    v_role text;
    v_priv text;
BEGIN
    IF NOT has_table_privilege('service_role', 'public.financial_operation_keys', 'SELECT')
       OR NOT has_table_privilege('service_role', 'public.financial_operation_keys', 'INSERT') THEN
        RAISE EXCEPTION 'VERIFY_FAILED: service_role must have SELECT and INSERT on public.financial_operation_keys';
    END IF;
    FOREACH v_priv IN ARRAY ARRAY['UPDATE', 'DELETE', 'TRUNCATE'] LOOP
        IF has_table_privilege('service_role', 'public.financial_operation_keys', v_priv) THEN
            RAISE EXCEPTION 'VERIFY_FAILED: service_role must NOT have % on public.financial_operation_keys', v_priv;
        END IF;
    END LOOP;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
            IF has_table_privilege(v_role, 'public.financial_operation_keys', v_priv) THEN
                RAISE EXCEPTION 'VERIFY_FAILED: Role % must NOT have % on public.financial_operation_keys', v_role, v_priv;
            END IF;
        END LOOP;
    END LOOP;
END;
$$;

-- Remove old v1 overloaded signatures if an earlier draft was applied on staging
DROP FUNCTION IF EXISTS public.r3_delete_payment(bigint, text);
DROP FUNCTION IF EXISTS public.r3_close_loan(bigint, text);

-- 3. Atomic Payment Creation
CREATE OR REPLACE FUNCTION public.r3_add_payment(
    p_customer_id   bigint,
    p_amount_paid   bigint,
    p_payment_date  date,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today      date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key     text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp         jsonb;
    v_op_row     record;
    v_cust       record;
    v_total_paid bigint;
    v_as_of_paid bigint;
    v_balance    bigint;
    v_as_of_bal  bigint;
    v_tx         record;
    v_cb_id      integer;
    v_new_total  bigint;
    v_new_as_of  bigint;
    v_result     jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'customer_id', p_customer_id,
        'amount_paid', p_amount_paid,
        'payment_date', p_payment_date::text
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'payment_add' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_amount_paid IS NULL OR p_amount_paid <= 0 THEN
        RAISE EXCEPTION 'VALIDATION: Payment amount must be greater than zero.' USING ERRCODE = '22023';
    END IF;
    IF p_payment_date IS NULL THEN
        RAISE EXCEPTION 'VALIDATION: Payment date is required.' USING ERRCODE = '22023';
    END IF;
    IF p_payment_date > v_today THEN
        RAISE EXCEPTION 'VALIDATION: Future-dated payment (%) is not allowed (IST today: %).', p_payment_date, v_today USING ERRCODE = '22023';
    END IF;

    SELECT customer_id, loan_amount, loan_given, loan_date, ready_to_close
      INTO v_cust
      FROM public.customers
     WHERE customer_id = p_customer_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', p_customer_id USING ERRCODE = 'P0002';
    END IF;
    IF NOT COALESCE(v_cust.loan_given, false) THEN
        RAISE EXCEPTION 'CONFLICT: Loan is not activated yet for customer #%.', p_customer_id USING ERRCODE = '23514';
    END IF;
    IF v_cust.loan_date IS NULL THEN
        RAISE EXCEPTION 'CONFLICT: Loan disbursement date is missing for customer #%.', p_customer_id USING ERRCODE = '23514';
    END IF;
    IF v_cust.loan_date > v_today THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% has a future disbursement date (% > %).', p_customer_id, v_cust.loan_date, v_today USING ERRCODE = '23514';
    END IF;
    IF p_payment_date < v_cust.loan_date THEN
        RAISE EXCEPTION 'VALIDATION: Payment date (%) cannot be earlier than disbursement date (%).', p_payment_date, v_cust.loan_date USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'closed_loan_' || p_customer_id::text) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is closed. Reopen before recording a payment.', p_customer_id USING ERRCODE = '23514';
    END IF;

    SELECT
        COALESCE(SUM(amount_paid), 0),
        COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0)
      INTO v_total_paid, v_as_of_paid
      FROM public.transactions
     WHERE customer_id = p_customer_id;

    v_balance := COALESCE(v_cust.loan_amount, 0) - v_total_paid;
    IF v_balance <= 0 THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is already fully repaid (balance: %).', p_customer_id, v_balance USING ERRCODE = '23514';
    END IF;
    IF p_amount_paid > v_balance THEN
        RAISE EXCEPTION 'VALIDATION: Payment amount (%) exceeds remaining balance (%).', p_amount_paid, v_balance USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.transactions (customer_id, amount_paid, payment_date)
    VALUES (p_customer_id, p_amount_paid, p_payment_date)
    RETURNING id, customer_id, amount_paid, payment_date, created_at INTO v_tx;

    INSERT INTO public.cashbook (amount, type, source, reference_id, date, transaction_id)
    VALUES (
        p_amount_paid,
        'credit',
        'collection',
        p_customer_id::text,
        p_payment_date::timestamp without time zone,
        v_tx.id
    )
    RETURNING id INTO v_cb_id;

    v_new_total := v_total_paid + p_amount_paid;
    v_new_as_of := v_as_of_paid + p_amount_paid; -- p_payment_date <= v_today verified above
    v_as_of_bal := COALESCE(v_cust.loan_amount, 0) - v_new_as_of;

    -- ready_to_close uses genuinely settled AS-OF payments (excludes future-dated receipts)
    UPDATE public.customers
       SET ready_to_close = (v_as_of_bal <= 0)
     WHERE customer_id = p_customer_id;

    v_result := jsonb_build_object(
        'id', v_tx.id,
        'customer_id', v_tx.customer_id,
        'amount_paid', v_tx.amount_paid,
        'payment_date', v_tx.payment_date,
        'created_at', v_tx.created_at,
        'cashbook_id', v_cb_id,
        'total_paid', v_new_total,
        'as_of_paid', v_new_as_of,
        'balance', COALESCE(v_cust.loan_amount, 0) - v_new_total,
        'as_of_balance', v_as_of_bal,
        'ready_to_close', (v_as_of_bal <= 0)
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'payment_add', v_fp, v_tx.id, v_result);

    RETURN v_result;
END;
$$;

-- 4. Atomic Payment Edit (verified linked ID first; two-sided unambiguous legacy fallback)
CREATE OR REPLACE FUNCTION public.r3_update_payment(
    p_transaction_id bigint,
    p_amount_paid    bigint,
    p_payment_date   date,
    p_operation_key  text DEFAULT NULL,
    p_today_ist      date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today          date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key         text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp             jsonb;
    v_op_row         record;
    v_tx             record;
    v_cust           record;
    v_cb             record;
    v_cb_id          integer;
    v_tx_match_count integer;
    v_cb_match_count integer;
    v_other_paid     bigint;
    v_other_as_of    bigint;
    v_new_total      bigint;
    v_new_as_of      bigint;
    v_result         jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'transaction_id', p_transaction_id,
        'amount_paid', p_amount_paid,
        'payment_date', p_payment_date::text
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'payment_update' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_amount_paid IS NULL OR p_amount_paid <= 0 THEN
        RAISE EXCEPTION 'VALIDATION: Payment amount must be greater than zero.' USING ERRCODE = '22023';
    END IF;
    IF p_payment_date IS NULL THEN
        RAISE EXCEPTION 'VALIDATION: Payment date is required.' USING ERRCODE = '22023';
    END IF;
    IF p_payment_date > v_today THEN
        RAISE EXCEPTION 'VALIDATION: Future-dated payment (%) is not allowed (IST today: %).', p_payment_date, v_today USING ERRCODE = '22023';
    END IF;

    SELECT id, customer_id, amount_paid, payment_date INTO v_tx
      FROM public.transactions
     WHERE id = p_transaction_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Transaction #% not found.', p_transaction_id USING ERRCODE = 'P0002';
    END IF;

    SELECT customer_id, loan_amount, loan_given, loan_date INTO v_cust
      FROM public.customers
     WHERE customer_id = v_tx.customer_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', v_tx.customer_id USING ERRCODE = 'P0002';
    END IF;
    IF v_cust.loan_date IS NULL THEN
        RAISE EXCEPTION 'CONFLICT: Loan disbursement date is missing for customer #%.', v_tx.customer_id USING ERRCODE = '23514';
    END IF;
    IF p_payment_date < v_cust.loan_date THEN
        RAISE EXCEPTION 'VALIDATION: Payment date (%) cannot be earlier than disbursement date (%).', p_payment_date, v_cust.loan_date USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'closed_loan_' || v_tx.customer_id::text) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is closed. Reopen before editing payments.', v_tx.customer_id USING ERRCODE = '23514';
    END IF;

    SELECT
        COALESCE(SUM(amount_paid), 0),
        COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0)
      INTO v_other_paid, v_other_as_of
      FROM public.transactions
     WHERE customer_id = v_tx.customer_id
       AND id <> p_transaction_id;

    v_new_total := v_other_paid + p_amount_paid;
    v_new_as_of := v_other_as_of + p_amount_paid; -- p_payment_date <= v_today
    IF v_new_total > COALESCE(v_cust.loan_amount, 0) THEN
        RAISE EXCEPTION 'VALIDATION: Edited payment would exceed loan amount (% > %).', v_new_total, COALESCE(v_cust.loan_amount, 0) USING ERRCODE = '22023';
    END IF;

    -- 1. Prefer exact transaction_id link and VERIFY all fields match before modifying
    SELECT * INTO v_cb FROM public.cashbook WHERE transaction_id = p_transaction_id FOR UPDATE;
    IF FOUND THEN
        IF v_cb.type IS DISTINCT FROM 'credit'
           OR v_cb.source IS DISTINCT FROM 'collection'
           OR v_cb.reference_id IS DISTINCT FROM v_tx.customer_id::text
           OR v_cb.amount IS DISTINCT FROM v_tx.amount_paid
           OR v_cb.date IS NULL
           OR v_cb.date < v_tx.payment_date::timestamp without time zone
           OR v_cb.date >= (v_tx.payment_date + 1)::timestamp without time zone THEN
            RAISE EXCEPTION 'CONFLICT: Linked cashbook row #% does not match transaction #% (edit aborted).', v_cb.id, p_transaction_id USING ERRCODE = '23514';
        END IF;
        v_cb_id := v_cb.id;
    ELSE
        -- 2. Legacy exact match ONLY if unambiguous on BOTH transactions AND cashbook sides
        SELECT COUNT(*) INTO v_tx_match_count
          FROM public.transactions t
         WHERE t.customer_id = v_tx.customer_id
           AND t.amount_paid = v_tx.amount_paid
           AND t.payment_date = v_tx.payment_date
           AND NOT EXISTS (
               SELECT 1 FROM public.cashbook c WHERE c.transaction_id = t.id
           );

        SELECT COUNT(*) INTO v_cb_match_count
          FROM public.cashbook
         WHERE type = 'credit'
           AND source = 'collection'
           AND transaction_id IS NULL
           AND reference_id = v_tx.customer_id::text
           AND amount = v_tx.amount_paid
           AND date >= v_tx.payment_date::timestamp without time zone
           AND date <  (v_tx.payment_date + 1)::timestamp without time zone;

        IF v_tx_match_count <> 1 OR v_cb_match_count <> 1 THEN
            RAISE EXCEPTION 'CONFLICT: Ambiguous legacy match for transaction #% (unlinked txns=%, unlinked cashbook=%; edit aborted).',
                p_transaction_id, v_tx_match_count, v_cb_match_count
                USING ERRCODE = '23514';
        END IF;

        SELECT id INTO v_cb_id
          FROM public.cashbook
         WHERE type = 'credit'
           AND source = 'collection'
           AND transaction_id IS NULL
           AND reference_id = v_tx.customer_id::text
           AND amount = v_tx.amount_paid
           AND date >= v_tx.payment_date::timestamp without time zone
           AND date <  (v_tx.payment_date + 1)::timestamp without time zone
           FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'CONFLICT: Legacy cashbook row disappeared during update for transaction #%.', p_transaction_id USING ERRCODE = '23514';
        END IF;
    END IF;

    UPDATE public.transactions
       SET amount_paid = p_amount_paid, payment_date = p_payment_date
     WHERE id = p_transaction_id;

    UPDATE public.cashbook
       SET amount = p_amount_paid,
           date = CASE
               WHEN p_payment_date IS DISTINCT FROM v_tx.payment_date THEN p_payment_date::timestamp without time zone
               ELSE date
           END,
           transaction_id = p_transaction_id
     WHERE id = v_cb_id;

    UPDATE public.customers
       SET ready_to_close = (v_new_as_of >= COALESCE(v_cust.loan_amount, 0))
     WHERE customer_id = v_tx.customer_id;

    v_result := jsonb_build_object(
        'message', 'Transaction updated successfully',
        'id', p_transaction_id,
        'customer_id', v_tx.customer_id,
        'amount_paid', p_amount_paid,
        'payment_date', p_payment_date,
        'cashbook_id', v_cb_id,
        'total_paid', v_new_total,
        'as_of_paid', v_new_as_of,
        'balance', COALESCE(v_cust.loan_amount, 0) - v_new_total,
        'as_of_balance', COALESCE(v_cust.loan_amount, 0) - v_new_as_of,
        'ready_to_close', (v_new_as_of >= COALESCE(v_cust.loan_amount, 0))
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'payment_update', v_fp, p_transaction_id, v_result);

    RETURN v_result;
END;
$$;

-- 5. Atomic Payment Undo / Reversal (verified link + two-sided legacy safety)
CREATE OR REPLACE FUNCTION public.r3_delete_payment(
    p_transaction_id bigint,
    p_operation_key  text DEFAULT NULL,
    p_today_ist      date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today          date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key         text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp             jsonb;
    v_op_row         record;
    v_tx             record;
    v_cust           record;
    v_cb             record;
    v_cb_id          integer;
    v_tx_match_count integer;
    v_cb_match_count integer;
    v_new_total      bigint;
    v_new_as_of      bigint;
    v_result         jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object('transaction_id', p_transaction_id);

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'payment_delete' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    SELECT id, customer_id, amount_paid, payment_date INTO v_tx
      FROM public.transactions
     WHERE id = p_transaction_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Transaction #% not found.', p_transaction_id USING ERRCODE = 'P0002';
    END IF;

    SELECT customer_id, loan_amount INTO v_cust
      FROM public.customers
     WHERE customer_id = v_tx.customer_id
       FOR UPDATE;
    IF FOUND AND EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'closed_loan_' || v_tx.customer_id::text) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is closed. Reopen before undoing payments.', v_tx.customer_id USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_cb FROM public.cashbook WHERE transaction_id = p_transaction_id FOR UPDATE;
    IF FOUND THEN
        IF v_cb.type IS DISTINCT FROM 'credit'
           OR v_cb.source IS DISTINCT FROM 'collection'
           OR v_cb.reference_id IS DISTINCT FROM v_tx.customer_id::text
           OR v_cb.amount IS DISTINCT FROM v_tx.amount_paid
           OR v_cb.date IS NULL
           OR v_cb.date < v_tx.payment_date::timestamp without time zone
           OR v_cb.date >= (v_tx.payment_date + 1)::timestamp without time zone THEN
            RAISE EXCEPTION 'CONFLICT: Linked cashbook row #% does not match transaction #% (undo aborted).', v_cb.id, p_transaction_id USING ERRCODE = '23514';
        END IF;
        v_cb_id := v_cb.id;
    ELSE
        SELECT COUNT(*) INTO v_tx_match_count
          FROM public.transactions t
         WHERE t.customer_id = v_tx.customer_id
           AND t.amount_paid = v_tx.amount_paid
           AND t.payment_date = v_tx.payment_date
           AND NOT EXISTS (
               SELECT 1 FROM public.cashbook c WHERE c.transaction_id = t.id
           );

        SELECT COUNT(*) INTO v_cb_match_count
          FROM public.cashbook
         WHERE type = 'credit'
           AND source = 'collection'
           AND transaction_id IS NULL
           AND reference_id = v_tx.customer_id::text
           AND amount = v_tx.amount_paid
           AND date >= v_tx.payment_date::timestamp without time zone
           AND date <  (v_tx.payment_date + 1)::timestamp without time zone;

        IF v_tx_match_count <> 1 OR v_cb_match_count <> 1 THEN
            RAISE EXCEPTION 'CONFLICT: Ambiguous legacy match for transaction #% (unlinked txns=%, unlinked cashbook=%; undo aborted).',
                p_transaction_id, v_tx_match_count, v_cb_match_count
                USING ERRCODE = '23514';
        END IF;

        SELECT id INTO v_cb_id
          FROM public.cashbook
         WHERE type = 'credit'
           AND source = 'collection'
           AND transaction_id IS NULL
           AND reference_id = v_tx.customer_id::text
           AND amount = v_tx.amount_paid
           AND date >= v_tx.payment_date::timestamp without time zone
           AND date <  (v_tx.payment_date + 1)::timestamp without time zone
           FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'CONFLICT: Legacy cashbook row disappeared during undo for transaction #%.', p_transaction_id USING ERRCODE = '23514';
        END IF;
    END IF;

    DELETE FROM public.cashbook WHERE id = v_cb_id;
    DELETE FROM public.transactions WHERE id = p_transaction_id;

    SELECT
        COALESCE(SUM(amount_paid), 0),
        COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0)
      INTO v_new_total, v_new_as_of
      FROM public.transactions
     WHERE customer_id = v_tx.customer_id;

    IF v_cust.customer_id IS NOT NULL THEN
        UPDATE public.customers
           SET ready_to_close = (v_new_as_of >= COALESCE(v_cust.loan_amount, 0))
         WHERE customer_id = v_tx.customer_id;
    END IF;

    v_result := jsonb_build_object(
        'message', 'Transaction deleted successfully',
        'id', p_transaction_id,
        'customer_id', v_tx.customer_id,
        'cashbook_id', v_cb_id,
        'total_paid', v_new_total,
        'as_of_paid', v_new_as_of,
        'balance', COALESCE(v_cust.loan_amount, 0) - v_new_total,
        'as_of_balance', COALESCE(v_cust.loan_amount, 0) - v_new_as_of
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'payment_delete', v_fp, p_transaction_id, v_result);

    RETURN v_result;
END;
$$;

-- 6. Atomic Expense Recording
CREATE OR REPLACE FUNCTION public.r3_add_expense(
    p_amount        bigint,
    p_note          text,
    p_date          date,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today  date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_note   text := btrim(COALESCE(p_note, ''));
    v_fp     jsonb;
    v_op_row record;
    v_exp    record;
    v_cb_id  integer;
    v_result jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'amount', p_amount,
        'note', v_note,
        'date', p_date::text
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'expense_add' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'VALIDATION: Expense amount must be greater than zero.' USING ERRCODE = '22023';
    END IF;
    IF v_note = '' THEN
        RAISE EXCEPTION 'VALIDATION: Expense note is required.' USING ERRCODE = '22023';
    END IF;
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'VALIDATION: Expense date is required.' USING ERRCODE = '22023';
    END IF;
    IF p_date > v_today THEN
        RAISE EXCEPTION 'VALIDATION: Future-dated expense (%) is not allowed (IST today: %).', p_date, v_today USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.expenses (amount, note, date)
    VALUES (p_amount, v_note, p_date)
    RETURNING id, amount, note, date, created_at INTO v_exp;

    INSERT INTO public.cashbook (amount, type, source, date, expense_id)
    VALUES (p_amount, 'debit', 'expense', p_date::timestamp without time zone, v_exp.id)
    RETURNING id INTO v_cb_id;

    v_result := jsonb_build_object(
        'id', v_exp.id,
        'amount', v_exp.amount,
        'note', v_exp.note,
        'date', v_exp.date,
        'created_at', v_exp.created_at,
        'cashbook_id', v_cb_id
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'expense_add', v_fp, v_exp.id, v_result);

    RETURN v_result;
END;
$$;

-- 7. Atomic Customer Creation & Optional Disbursement
-- Fingerprint includes ALL persisted fields: customer_id, name, phone, address,
--   place_id, type, loan_given, selling_price, advance_amount, loan_amount,
--   interest, loan_date, due_date.
-- Furniture: SP=10000, advance=3000, margin=2000 =>
--   purchase_cost = 8000 (debit 'purchase'), advance = 3000 (credit 'advance'), net cash = -5000,
--   customers.loan_amount = 7000, customers.net_given = 5000.
CREATE OR REPLACE FUNCTION public.r3_add_customer(
    p_payload       jsonb,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today         date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key        text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp            jsonb;
    v_op_row        record;
    v_cid           bigint;
    v_name          text;
    v_phone         text;
    v_address       text;
    v_place_id      bigint;
    v_type          text;
    v_loan_given    boolean;
    v_sp            bigint;
    v_adv           bigint;
    v_loan_amt      bigint;
    v_interest      bigint;
    v_purchase_cost bigint;
    v_net_given     bigint;
    v_loan_date     date;
    v_due_date      date;
    v_inserted      jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_cid := (p_payload->>'customer_id')::bigint;
    v_name := btrim(COALESCE(p_payload->>'name', ''));
    v_phone := NULLIF(btrim(COALESCE(p_payload->>'phone', '')), '');
    v_address := btrim(COALESCE(p_payload->>'address', ''));
    v_place_id := NULLIF(p_payload->>'place_id', '')::bigint;
    v_type := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'type', '')), ''), 'DL');
    v_loan_given := COALESCE((p_payload->>'loan_given')::boolean, true);
    v_sp := CASE WHEN v_type = 'Furniture' THEN NULLIF(p_payload->>'selling_price', '')::bigint ELSE NULL END;
    v_adv := CASE WHEN v_type = 'Furniture' THEN COALESCE(NULLIF(p_payload->>'advance_amount', '')::bigint, 0) ELSE 0 END;

    v_fp := jsonb_build_object(
        'customer_id', v_cid,
        'name', v_name,
        'phone', v_phone,
        'address', v_address,
        'place_id', v_place_id,
        'type', v_type,
        'loan_given', v_loan_given,
        'selling_price', v_sp,
        'advance_amount', v_adv,
        'loan_amount', NULLIF(p_payload->>'loan_amount', '')::bigint,
        'interest', NULLIF(p_payload->>'interest', '')::bigint,
        'loan_date', NULLIF(btrim(COALESCE(p_payload->>'loan_date', '')), ''),
        'due_date', NULLIF(btrim(COALESCE(p_payload->>'due_date', '')), '')
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'customer_add' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF v_cid IS NULL OR v_cid <= 0 THEN
        RAISE EXCEPTION 'VALIDATION: Valid Customer ID is required.' USING ERRCODE = '22023';
    END IF;
    IF v_name = '' THEN
        RAISE EXCEPTION 'VALIDATION: Customer name is required.' USING ERRCODE = '22023';
    END IF;
    IF v_type NOT IN ('DL', 'Furniture') THEN
        RAISE EXCEPTION 'VALIDATION: Unsupported loan type "%".', v_type USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.customers WHERE customer_id = v_cid) THEN
        RAISE EXCEPTION 'CONFLICT: Customer ID #% already exists.', v_cid USING ERRCODE = '23505';
    END IF;

    IF v_type = 'Furniture' THEN
        IF v_sp IS NULL OR v_sp <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Selling Price must be greater than 0.' USING ERRCODE = '22023';
        END IF;
        IF v_adv < 0 OR v_adv >= v_sp THEN
            RAISE EXCEPTION 'VALIDATION: Advance amount must be >= 0 and less than Selling Price.' USING ERRCODE = '22023';
        END IF;
        v_loan_amt := v_sp - v_adv;
        v_interest := COALESCE(NULLIF(p_payload->>'interest', '')::bigint, 0);
        IF v_interest <= 0 OR v_interest >= v_loan_amt THEN
            RAISE EXCEPTION 'VALIDATION: Profit must be > 0 and less than remaining amount (selling_price - advance).' USING ERRCODE = '22023';
        END IF;
        v_purchase_cost := v_sp - v_interest;
        v_net_given := v_purchase_cost - v_adv; -- equals v_loan_amt - v_interest > 0
        IF v_purchase_cost <= 0 OR v_net_given <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Purchase cost and net capital deployed must be positive.' USING ERRCODE = '22023';
        END IF;
    ELSE
        v_loan_amt := COALESCE(NULLIF(p_payload->>'loan_amount', '')::bigint, 0);
        IF v_loan_amt <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Loan Amount must be greater than 0.' USING ERRCODE = '22023';
        END IF;
        v_interest := trunc((v_loan_amt * 12)::numeric / 100)::bigint + 100;
        v_net_given := v_loan_amt - v_interest;
        IF v_net_given <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Net disbursement must be greater than 0.' USING ERRCODE = '22023';
        END IF;
        v_sp := NULL;
        v_adv := 0;
        v_purchase_cost := NULL;
    END IF;

    IF v_loan_given THEN
        v_loan_date := NULLIF(btrim(COALESCE(p_payload->>'loan_date', '')), '')::date;
        IF v_loan_date IS NULL THEN
            RAISE EXCEPTION 'VALIDATION: Loan/Delivery date is required.' USING ERRCODE = '22023';
        END IF;
        IF v_loan_date > v_today THEN
            RAISE EXCEPTION 'VALIDATION: Future-dated disbursement (%) is not allowed (IST today: %).', v_loan_date, v_today USING ERRCODE = '22023';
        END IF;
        IF v_type = 'Furniture' THEN
            v_due_date := NULLIF(btrim(COALESCE(p_payload->>'due_date', '')), '')::date;
            IF v_due_date IS NULL OR v_due_date < v_loan_date THEN
                RAISE EXCEPTION 'VALIDATION: Valid due date (>= delivery date) is required for Furniture.' USING ERRCODE = '22023';
            END IF;
        ELSE
            v_due_date := v_loan_date + 100;
        END IF;
    ELSE
        v_loan_date := NULL;
        v_due_date := NULL;
    END IF;

    INSERT INTO public.customers (
        customer_id, name, phone, address, selling_price, advance_amount,
        interest, loan_amount, net_given, loan_date, due_date, type, loan_given, place_id, ready_to_close
    ) VALUES (
        v_cid,
        v_name,
        v_phone,
        v_address,
        v_sp,
        v_adv,
        v_interest,
        v_loan_amt,
        v_net_given,
        v_loan_date,
        v_due_date,
        v_type,
        v_loan_given,
        v_place_id,
        false
    )
    RETURNING to_jsonb(customers.*) INTO v_inserted;

    IF v_loan_given THEN
        IF v_type = 'Furniture' THEN
            IF EXISTS (SELECT 1 FROM public.cashbook WHERE source IN ('purchase', 'advance') AND reference_id = v_cid::text) THEN
                RAISE EXCEPTION 'CONFLICT: Existing Furniture cashbook entries already found for customer #%.', v_cid USING ERRCODE = '23514';
            END IF;
            IF v_adv > 0 THEN
                INSERT INTO public.cashbook (amount, type, source, reference_id, date)
                VALUES (v_adv, 'credit', 'advance', v_cid::text, v_loan_date::timestamp without time zone);
            END IF;
            -- Debit actual purchase_cost (SP - margin), NOT net_given!
            -- Net cash effect = +advance - purchase_cost = -net_given.
            INSERT INTO public.cashbook (amount, type, source, reference_id, date)
            VALUES (v_purchase_cost, 'debit', 'purchase', v_cid::text, v_loan_date::timestamp without time zone);
        ELSE
            IF EXISTS (SELECT 1 FROM public.cashbook WHERE source = 'loan' AND reference_id = v_cid::text) THEN
                RAISE EXCEPTION 'CONFLICT: Existing loan disbursement entry already found for customer #%.', v_cid USING ERRCODE = '23514';
            END IF;
            INSERT INTO public.cashbook (amount, type, source, reference_id, date)
            VALUES (v_net_given, 'debit', 'loan', v_cid::text, v_loan_date::timestamp without time zone);
        END IF;
    END IF;

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'customer_add', v_fp, v_cid, v_inserted);

    RETURN v_inserted;
END;
$$;

-- 8. Atomic Loan Activation (Furniture records credit advance + debit purchase_cost)
CREATE OR REPLACE FUNCTION public.r3_activate_loan(
    p_customer_id   bigint,
    p_loan_date     date,
    p_due_date      date DEFAULT NULL,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today         date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key        text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp            jsonb;
    v_op_row        record;
    v_cust          record;
    v_due           date;
    v_sp            bigint;
    v_adv           bigint;
    v_interest      bigint;
    v_loan_amt      bigint;
    v_purchase_cost bigint;
    v_net_given     bigint;
    v_src           text;
    v_adv_row       record;
    v_adv_count     integer;
    v_result        jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'customer_id', p_customer_id,
        'loan_date', p_loan_date::text,
        'due_date', p_due_date::text
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'loan_activate' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_loan_date IS NULL THEN
        RAISE EXCEPTION 'VALIDATION: Loan given date is required.' USING ERRCODE = '22023';
    END IF;
    IF p_loan_date > v_today THEN
        RAISE EXCEPTION 'VALIDATION: Future-dated activation (%) is not allowed (IST today: %).', p_loan_date, v_today USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_cust FROM public.customers WHERE customer_id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', p_customer_id USING ERRCODE = 'P0002';
    END IF;
    IF COALESCE(v_cust.loan_given, false) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is already activated.', p_customer_id USING ERRCODE = '23514';
    END IF;

    v_src := CASE WHEN v_cust.type = 'Furniture' THEN 'purchase' ELSE 'loan' END;
    IF EXISTS (SELECT 1 FROM public.cashbook WHERE source = v_src AND reference_id = p_customer_id::text) THEN
        RAISE EXCEPTION 'CONFLICT: Existing % disbursement entry already found for customer #%.', v_src, p_customer_id USING ERRCODE = '23514';
    END IF;

    IF v_cust.type = 'Furniture' THEN
        v_sp := COALESCE(v_cust.selling_price, 0);
        v_adv := COALESCE(v_cust.advance_amount, 0);
        v_interest := COALESCE(v_cust.interest, 0);
        IF v_sp <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Valid selling price is required for Furniture activation.' USING ERRCODE = '22023';
        END IF;
        IF v_adv < 0 OR v_adv >= v_sp THEN
            RAISE EXCEPTION 'VALIDATION: Advance amount must be >= 0 and less than selling price.' USING ERRCODE = '22023';
        END IF;
        v_loan_amt := v_sp - v_adv;
        IF v_interest <= 0 OR v_interest >= v_loan_amt THEN
            RAISE EXCEPTION 'VALIDATION: Profit margin must be > 0 and less than remaining amount.' USING ERRCODE = '22023';
        END IF;
        IF COALESCE(v_cust.loan_amount, 0) <> v_loan_amt THEN
            RAISE EXCEPTION 'CONFLICT: Stored loan_amount (%) does not match selling_price - advance (%).', v_cust.loan_amount, v_loan_amt USING ERRCODE = '23514';
        END IF;
        v_purchase_cost := v_sp - v_interest;
        v_net_given := v_purchase_cost - v_adv;
        IF v_purchase_cost <= 0 OR v_net_given <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Purchase cost and net capital deployed must be positive.' USING ERRCODE = '22023';
        END IF;
        IF p_due_date IS NULL OR p_due_date < p_loan_date THEN
            RAISE EXCEPTION 'VALIDATION: Valid due date (>= delivery date) is required for Furniture activation.' USING ERRCODE = '22023';
        END IF;
        v_due := p_due_date;

        SELECT COUNT(*) INTO v_adv_count
          FROM public.cashbook
         WHERE source = 'advance' AND reference_id = p_customer_id::text;
        IF v_adv_count > 1 THEN
            RAISE EXCEPTION 'CONFLICT: Multiple existing advance entries (%) found for customer #%.', v_adv_count, p_customer_id USING ERRCODE = '23514';
        ELSIF v_adv_count = 1 THEN
            SELECT * INTO v_adv_row
              FROM public.cashbook
             WHERE source = 'advance' AND reference_id = p_customer_id::text;
            IF v_adv_row.type IS DISTINCT FROM 'credit' OR v_adv_row.amount IS DISTINCT FROM v_adv THEN
                RAISE EXCEPTION 'CONFLICT: Existing advance entry does not match stored advance (%) for customer #%.', v_adv, p_customer_id USING ERRCODE = '23514';
            END IF;
        ELSIF v_adv > 0 THEN
            INSERT INTO public.cashbook (amount, type, source, reference_id, date)
            VALUES (v_adv, 'credit', 'advance', p_customer_id::text, p_loan_date::timestamp without time zone);
        END IF;

        -- Debit actual purchase_cost (SP - margin), NOT net_given!
        INSERT INTO public.cashbook (amount, type, source, reference_id, date)
        VALUES (v_purchase_cost, 'debit', 'purchase', p_customer_id::text, p_loan_date::timestamp without time zone);
    ELSE
        v_purchase_cost := NULL;
        v_net_given := COALESCE(v_cust.loan_amount, 0) - COALESCE(v_cust.interest, 0);
        IF COALESCE(v_cust.loan_amount, 0) <= 0 OR v_net_given <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Net disbursement must be positive (got %).', v_net_given USING ERRCODE = '22023';
        END IF;
        v_due := p_loan_date + 100;

        INSERT INTO public.cashbook (amount, type, source, reference_id, date)
        VALUES (v_net_given, 'debit', 'loan', p_customer_id::text, p_loan_date::timestamp without time zone);
    END IF;

    UPDATE public.customers
       SET loan_given = true, loan_date = p_loan_date, due_date = v_due, net_given = v_net_given
     WHERE customer_id = p_customer_id;

    v_result := jsonb_build_object(
        'message', 'Loan activated successfully',
        'customer_id', p_customer_id,
        'loan_date', p_loan_date,
        'due_date', v_due,
        'net_given', v_net_given,
        'purchase_cost', v_purchase_cost
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'loan_activate', v_fp, p_customer_id, v_result);

    RETURN v_result;
END;
$$;

-- 9. Atomic Manual Loan Closure (ONLY when genuinely settled AS-OF IST today!)
CREATE OR REPLACE FUNCTION public.r3_close_loan(
    p_customer_id   bigint,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today       date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key      text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp          jsonb;
    v_op_row      record;
    v_cust        record;
    v_as_of_paid  bigint;
    v_future_paid bigint;
    v_balance     bigint;
    v_result      jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object('customer_id', p_customer_id);

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'loan_close' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    SELECT customer_id, loan_amount, loan_given, loan_date INTO v_cust
      FROM public.customers
     WHERE customer_id = p_customer_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', p_customer_id USING ERRCODE = 'P0002';
    END IF;
    IF NOT COALESCE(v_cust.loan_given, false) THEN
        RAISE EXCEPTION 'CONFLICT: Pending loan #% cannot be closed before disbursement.', p_customer_id USING ERRCODE = '23514';
    END IF;
    IF v_cust.loan_date IS NULL OR v_cust.loan_date > v_today THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% has missing or future disbursement date (%).', p_customer_id, v_cust.loan_date USING ERRCODE = '23514';
    END IF;
    IF COALESCE(v_cust.loan_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% has invalid loan amount (%).', p_customer_id, v_cust.loan_amount USING ERRCODE = '23514';
    END IF;

    SELECT
        COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN payment_date >  v_today THEN amount_paid ELSE 0 END), 0)
      INTO v_as_of_paid, v_future_paid
      FROM public.transactions
     WHERE customer_id = p_customer_id;

    v_balance := COALESCE(v_cust.loan_amount, 0) - v_as_of_paid;
    IF v_balance > 0 THEN
        IF v_future_paid > 0 THEN
            RAISE EXCEPTION 'CONFLICT: Cannot close loan #% with unpaid as-of balance ₹% on % (₹% in future-dated receipts excluded).',
                p_customer_id, v_balance, v_today, v_future_paid USING ERRCODE = '23514';
        END IF;
        RAISE EXCEPTION 'CONFLICT: Cannot close loan #% with unpaid balance ₹%.', p_customer_id, v_balance USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.app_settings (key, value)
    VALUES (
        'closed_loan_' || p_customer_id::text,
        jsonb_build_object('closed_at', (now() AT TIME ZONE 'UTC'))::text
    )
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

    UPDATE public.customers SET ready_to_close = true WHERE customer_id = p_customer_id;

    v_result := jsonb_build_object(
        'message', 'Loan closed successfully',
        'customer_id', p_customer_id,
        'is_closed', true,
        'total_paid', v_as_of_paid,
        'as_of_paid', v_as_of_paid,
        'future_dated_paid_excluded', v_future_paid,
        'balance', v_balance
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'loan_close', v_fp, p_customer_id, v_result);

    RETURN v_result;
END;
$$;

-- 10. Atomic Customer Edit
--   - Nonfinancial profile edits preserve ALL financial columns EXACTLY (including NULL legacy values).
--   - Funded financial edits verify source, customer, type, amount AND date on loan/purchase/advance rows.
--   - Amount-only edits NEVER modify cashbook.date; date-only edits NEVER modify cashbook.amount.
CREATE OR REPLACE FUNCTION public.r3_update_customer(
    p_customer_id   bigint,
    p_patch         jsonb,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today             date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key            text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp                jsonb;
    v_op_row            record;
    v_cust              record;
    v_type              text;
    v_new_name          text;
    v_new_phone         text;
    v_new_address       text;
    v_new_place_id      bigint;
    v_new_loan_amount   bigint;
    v_new_sp            bigint;
    v_new_interest      bigint;
    v_new_net_given     bigint;
    v_new_purchase_cost bigint;
    v_old_purchase_cost bigint;
    v_new_loan_date     date;
    v_new_due_date      date;
    v_amount_changed    boolean := false;
    v_date_changed      boolean := false;
    v_due_date_changed  boolean := false;
    v_old_expected_12   bigint;
    v_old_book_charge   bigint;
    v_total_paid        bigint;
    v_as_of_paid        bigint;
    v_min_tx_date       date;
    v_cb_count          integer;
    v_cb_row            record;
    v_adv_count         integer;
    v_adv_row           record;
    v_updated           jsonb;
    v_result            jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'customer_id', p_customer_id,
        'patch', COALESCE(p_patch, '{}'::jsonb)
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'customer_update' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_patch IS NULL OR p_patch = '{}'::jsonb THEN
        RAISE EXCEPTION 'VALIDATION: No fields provided to update.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_cust FROM public.customers WHERE customer_id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', p_customer_id USING ERRCODE = 'P0002';
    END IF;

    v_type := COALESCE(v_cust.type, 'DL');
    v_new_name := CASE WHEN p_patch ? 'name' THEN btrim(COALESCE(p_patch->>'name', '')) ELSE v_cust.name END;
    v_new_phone := CASE WHEN p_patch ? 'phone' THEN p_patch->>'phone' ELSE v_cust.phone END;
    v_new_address := CASE WHEN p_patch ? 'address' THEN COALESCE(p_patch->>'address', '') ELSE v_cust.address END;
    v_new_place_id := CASE
        WHEN p_patch ? 'place_id' THEN NULLIF(p_patch->>'place_id', '')::bigint
        ELSE v_cust.place_id
    END;

    -- Preserve exact stored financial values (including legacy NULLs!)
    v_new_loan_amount := v_cust.loan_amount;
    v_new_sp := v_cust.selling_price;
    v_new_interest := v_cust.interest;
    v_new_net_given := v_cust.net_given;
    v_new_loan_date := v_cust.loan_date;
    v_new_due_date := v_cust.due_date;

    IF v_new_name IS NULL OR v_new_name = '' THEN
        RAISE EXCEPTION 'VALIDATION: Customer name cannot be blank.' USING ERRCODE = '22023';
    END IF;
    IF (p_patch ? 'phone') AND v_new_phone IS NOT NULL AND length(v_new_phone) < 10 THEN
        RAISE EXCEPTION 'VALIDATION: Valid phone number is required.' USING ERRCODE = '22023';
    END IF;

    IF p_patch ? 'loan_amount' AND NULLIF(p_patch->>'loan_amount', '') IS NOT NULL THEN
        v_new_loan_amount := (p_patch->>'loan_amount')::bigint;
        v_amount_changed := (v_new_loan_amount IS DISTINCT FROM v_cust.loan_amount);
    END IF;
    IF p_patch ? 'loan_date' AND NULLIF(p_patch->>'loan_date', '') IS NOT NULL THEN
        v_new_loan_date := (p_patch->>'loan_date')::date;
        v_date_changed := (v_new_loan_date IS DISTINCT FROM v_cust.loan_date);
    END IF;
    IF p_patch ? 'due_date' AND NULLIF(p_patch->>'due_date', '') IS NOT NULL THEN
        v_new_due_date := (p_patch->>'due_date')::date;
        v_due_date_changed := (v_new_due_date IS DISTINCT FROM v_cust.due_date);
    END IF;

    -- Fast path: nonfinancial profile edit ONLY — NEVER touch any financial column!
    IF NOT (v_amount_changed OR v_date_changed OR v_due_date_changed) THEN
        UPDATE public.customers
           SET name = v_new_name,
               phone = v_new_phone,
               address = v_new_address,
               place_id = v_new_place_id
         WHERE customer_id = p_customer_id
         RETURNING to_jsonb(customers.*) INTO v_updated;

        v_result := jsonb_build_object(
            'message', 'Customer updated successfully',
            'customer', v_updated
        );

        INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
        VALUES (v_op_key, 'customer_update', v_fp, p_customer_id, v_result);

        RETURN v_result;
    END IF;

    IF (v_amount_changed OR v_date_changed) AND EXISTS (
        SELECT 1 FROM public.app_settings WHERE key = 'closed_loan_' || p_customer_id::text
    ) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is closed. Reopen before editing financial terms.', p_customer_id USING ERRCODE = '23514';
    END IF;

    IF v_date_changed THEN
        IF NOT COALESCE(v_cust.loan_given, false) THEN
            RAISE EXCEPTION 'CONFLICT: Use Activate Loan to set the disbursement date for pending loan #%.', p_customer_id USING ERRCODE = '23514';
        END IF;
        IF v_new_loan_date > v_today THEN
            RAISE EXCEPTION 'VALIDATION: Future-dated loan date (%) is not allowed (IST today: %).', v_new_loan_date, v_today USING ERRCODE = '22023';
        END IF;
        SELECT MIN(payment_date) INTO v_min_tx_date
          FROM public.transactions
         WHERE customer_id = p_customer_id;
        IF v_min_tx_date IS NOT NULL AND v_new_loan_date > v_min_tx_date THEN
            RAISE EXCEPTION 'VALIDATION: Loan date (%) cannot be after earliest payment date (%).', v_new_loan_date, v_min_tx_date USING ERRCODE = '22023';
        END IF;
        IF v_type = 'DL' AND NOT v_due_date_changed THEN
            v_new_due_date := v_new_loan_date + 100;
            v_due_date_changed := (v_new_due_date IS DISTINCT FROM v_cust.due_date);
        END IF;
    END IF;

    IF (v_date_changed OR v_due_date_changed)
       AND v_new_due_date IS NOT NULL
       AND v_new_loan_date IS NOT NULL
       AND v_new_due_date < v_new_loan_date THEN
        RAISE EXCEPTION 'VALIDATION: Due date (%) cannot be earlier than loan/delivery date (%).', v_new_due_date, v_new_loan_date USING ERRCODE = '22023';
    END IF;

    IF v_amount_changed THEN
        SELECT
            COALESCE(SUM(amount_paid), 0),
            COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0)
          INTO v_total_paid, v_as_of_paid
          FROM public.transactions
         WHERE customer_id = p_customer_id;

        IF v_new_loan_amount <= 0 THEN
            RAISE EXCEPTION 'VALIDATION: Loan amount must be greater than zero.' USING ERRCODE = '22023';
        END IF;
        IF v_new_loan_amount < v_total_paid THEN
            RAISE EXCEPTION 'VALIDATION: Loan amount (%) cannot be less than total already paid (%).', v_new_loan_amount, v_total_paid USING ERRCODE = '22023';
        END IF;

        IF v_type = 'DL' THEN
            IF v_cust.loan_amount IS NULL OR v_cust.interest IS NULL OR v_cust.net_given IS NULL THEN
                RAISE EXCEPTION 'CONFLICT: Historical DL financial terms are incomplete (NULL) for customer #%; financial edit aborted.', p_customer_id USING ERRCODE = '23514';
            END IF;
            -- Preserve original DL book charge tier (₹50 vs ₹100)
            v_old_expected_12 := trunc((v_cust.loan_amount * 12)::numeric / 100)::bigint;
            v_old_book_charge := v_cust.interest - v_old_expected_12;
            IF v_old_book_charge NOT IN (50, 100) THEN
                RAISE EXCEPTION 'CONFLICT: Cannot preserve DL book fee tier for customer #% (stored interest=%, expected 12%%=%).',
                    p_customer_id, v_cust.interest, v_old_expected_12 USING ERRCODE = '23514';
            END IF;
            v_new_interest := trunc((v_new_loan_amount * 12)::numeric / 100)::bigint + v_old_book_charge;
            v_new_net_given := v_new_loan_amount - v_new_interest;
            IF v_new_net_given <= 0 THEN
                RAISE EXCEPTION 'VALIDATION: Net disbursement must be greater than zero.' USING ERRCODE = '22023';
            END IF;
        ELSE
            -- Furniture: require consistent existing terms and preserve margin & advance
            IF COALESCE(v_cust.selling_price, 0) <= 0
               OR COALESCE(v_cust.advance_amount, 0) < 0
               OR v_cust.loan_amount IS NULL
               OR v_cust.selling_price - COALESCE(v_cust.advance_amount, 0) <> v_cust.loan_amount
               OR COALESCE(v_cust.interest, 0) <= 0
               OR v_cust.interest >= v_cust.loan_amount THEN
                RAISE EXCEPTION 'CONFLICT: Existing Furniture terms are inconsistent for customer #%; financial edit aborted.', p_customer_id USING ERRCODE = '23514';
            END IF;
            v_new_sp := v_new_loan_amount + COALESCE(v_cust.advance_amount, 0);
            v_new_interest := v_cust.interest;
            v_new_purchase_cost := v_new_sp - v_new_interest;
            v_new_net_given := v_new_loan_amount - v_new_interest;
            IF v_new_purchase_cost <= 0 OR v_new_net_given <= 0 THEN
                RAISE EXCEPTION 'VALIDATION: Updated Furniture purchase cost and net capital deployed must be positive.' USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;

    -- Atomically verify source, customer, type, amount AND date before updating cashbook!
    IF COALESCE(v_cust.loan_given, false) AND (v_amount_changed OR v_date_changed) THEN
        IF v_cust.loan_date IS NULL THEN
            RAISE EXCEPTION 'CONFLICT: Stored loan_date is missing for funded customer #%; historical cashbook cannot be verified safely.', p_customer_id USING ERRCODE = '23514';
        END IF;

        IF v_type = 'DL' THEN
            IF v_cust.net_given IS NULL OR v_cust.net_given <= 0 THEN
                RAISE EXCEPTION 'CONFLICT: Stored net_given is missing or invalid for funded DL customer #%; edit aborted.', p_customer_id USING ERRCODE = '23514';
            END IF;
            SELECT COUNT(*) INTO v_cb_count
              FROM public.cashbook
             WHERE source = 'loan' AND reference_id = p_customer_id::text;
            IF v_cb_count <> 1 THEN
                RAISE EXCEPTION 'CONFLICT: Expected exactly 1 loan cashbook row for customer #%, found % (edit aborted).',
                    p_customer_id, v_cb_count USING ERRCODE = '23514';
            END IF;
            SELECT * INTO v_cb_row
              FROM public.cashbook
             WHERE source = 'loan' AND reference_id = p_customer_id::text
               FOR UPDATE;
            IF v_cb_row.type IS DISTINCT FROM 'debit'
               OR v_cb_row.source IS DISTINCT FROM 'loan'
               OR v_cb_row.reference_id IS DISTINCT FROM p_customer_id::text
               OR v_cb_row.amount IS DISTINCT FROM v_cust.net_given
               OR v_cb_row.date IS NULL
               OR v_cb_row.date < v_cust.loan_date::timestamp without time zone
               OR v_cb_row.date >= (v_cust.loan_date + 1)::timestamp without time zone THEN
                RAISE EXCEPTION 'CONFLICT: Historical loan cashbook row #% (type=%, amount=%, date=%) does not match customer #% (debit, %, %); edit aborted.',
                    v_cb_row.id, v_cb_row.type, v_cb_row.amount, v_cb_row.date::date, p_customer_id, v_cust.net_given, v_cust.loan_date
                    USING ERRCODE = '23514';
            END IF;

            -- Amount-only edits NEVER modify cashbook.date; date-only edits NEVER modify cashbook.amount
            UPDATE public.cashbook
               SET amount = CASE WHEN v_amount_changed THEN v_new_net_given ELSE amount END,
                   date   = CASE WHEN v_date_changed   THEN v_new_loan_date::timestamp without time zone ELSE date END
             WHERE id = v_cb_row.id;
        ELSE
            IF COALESCE(v_cust.selling_price, 0) <= 0 OR COALESCE(v_cust.interest, 0) <= 0 THEN
                RAISE EXCEPTION 'CONFLICT: Existing Furniture terms are missing for customer #%; cashbook sync aborted.', p_customer_id USING ERRCODE = '23514';
            END IF;
            v_old_purchase_cost := v_cust.selling_price - v_cust.interest;
            IF NOT v_amount_changed THEN
                v_new_purchase_cost := v_old_purchase_cost;
            END IF;

            SELECT COUNT(*) INTO v_cb_count
              FROM public.cashbook
             WHERE source = 'purchase' AND reference_id = p_customer_id::text;
            IF v_cb_count <> 1 THEN
                RAISE EXCEPTION 'CONFLICT: Expected exactly 1 purchase cashbook row for customer #%, found % (edit aborted).',
                    p_customer_id, v_cb_count USING ERRCODE = '23514';
            END IF;
            SELECT * INTO v_cb_row
              FROM public.cashbook
             WHERE source = 'purchase' AND reference_id = p_customer_id::text
               FOR UPDATE;
            IF v_cb_row.type IS DISTINCT FROM 'debit'
               OR v_cb_row.source IS DISTINCT FROM 'purchase'
               OR v_cb_row.reference_id IS DISTINCT FROM p_customer_id::text
               OR v_cb_row.amount IS DISTINCT FROM v_old_purchase_cost
               OR v_cb_row.date IS NULL
               OR v_cb_row.date < v_cust.loan_date::timestamp without time zone
               OR v_cb_row.date >= (v_cust.loan_date + 1)::timestamp without time zone THEN
                RAISE EXCEPTION 'CONFLICT: Historical purchase cashbook row #% (type=%, amount=%, date=%) does not match customer #% (debit, %, %); edit aborted.',
                    v_cb_row.id, v_cb_row.type, v_cb_row.amount, v_cb_row.date::date, p_customer_id, v_old_purchase_cost, v_cust.loan_date
                    USING ERRCODE = '23514';
            END IF;

            -- Verify advance entry (when advance_amount > 0) on ANY funded Furniture edit
            IF COALESCE(v_cust.advance_amount, 0) > 0 THEN
                SELECT COUNT(*) INTO v_adv_count
                  FROM public.cashbook
                 WHERE source = 'advance' AND reference_id = p_customer_id::text;
                IF v_adv_count <> 1 THEN
                    RAISE EXCEPTION 'CONFLICT: Expected exactly 1 advance cashbook row for customer #%, found % (edit aborted).',
                        p_customer_id, v_adv_count USING ERRCODE = '23514';
                END IF;
                SELECT * INTO v_adv_row
                  FROM public.cashbook
                 WHERE source = 'advance' AND reference_id = p_customer_id::text
                   FOR UPDATE;
                IF v_adv_row.type IS DISTINCT FROM 'credit'
                   OR v_adv_row.source IS DISTINCT FROM 'advance'
                   OR v_adv_row.reference_id IS DISTINCT FROM p_customer_id::text
                   OR v_adv_row.amount IS DISTINCT FROM v_cust.advance_amount
                   OR v_adv_row.date IS NULL
                   OR v_adv_row.date < v_cust.loan_date::timestamp without time zone
                   OR v_adv_row.date >= (v_cust.loan_date + 1)::timestamp without time zone THEN
                    RAISE EXCEPTION 'CONFLICT: Historical advance cashbook row #% (type=%, amount=%, date=%) does not match customer #% (credit, %, %); edit aborted.',
                        v_adv_row.id, v_adv_row.type, v_adv_row.amount, v_adv_row.date::date, p_customer_id, v_cust.advance_amount, v_cust.loan_date
                        USING ERRCODE = '23514';
                END IF;
                IF v_date_changed THEN
                    UPDATE public.cashbook
                       SET date = v_new_loan_date::timestamp without time zone
                     WHERE id = v_adv_row.id;
                END IF;
            END IF;

            -- Amount-only edits NEVER modify purchase.date; date-only edits NEVER modify purchase.amount
            UPDATE public.cashbook
               SET amount = CASE WHEN v_amount_changed THEN v_new_purchase_cost ELSE amount END,
                   date   = CASE WHEN v_date_changed   THEN v_new_loan_date::timestamp without time zone ELSE date END
             WHERE id = v_cb_row.id;
        END IF;
    END IF;

    UPDATE public.customers
       SET name = v_new_name,
           phone = v_new_phone,
           address = v_new_address,
           place_id = v_new_place_id,
           selling_price = CASE WHEN v_amount_changed THEN v_new_sp ELSE selling_price END,
           loan_amount = CASE WHEN v_amount_changed THEN v_new_loan_amount ELSE loan_amount END,
           interest = CASE WHEN v_amount_changed THEN v_new_interest ELSE interest END,
           net_given = CASE WHEN v_amount_changed THEN v_new_net_given ELSE net_given END,
           loan_date = CASE WHEN v_date_changed THEN v_new_loan_date ELSE loan_date END,
           due_date = CASE WHEN v_due_date_changed THEN v_new_due_date ELSE due_date END,
           ready_to_close = CASE
               WHEN v_amount_changed AND COALESCE(v_cust.loan_given, false) THEN (v_as_of_paid >= v_new_loan_amount)
               ELSE ready_to_close
           END
     WHERE customer_id = p_customer_id
     RETURNING to_jsonb(customers.*) INTO v_updated;

    v_result := jsonb_build_object(
        'message', 'Customer updated successfully',
        'customer', v_updated
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'customer_update', v_fp, p_customer_id, v_result);

    RETURN v_result;
END;
$$;

-- 11. Atomic Loan Reopen (preserves all history; recomputes ready_to_close as-of IST today)
CREATE OR REPLACE FUNCTION public.r3_reopen_loan(
    p_customer_id   bigint,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today      date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key     text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_fp         jsonb;
    v_op_row     record;
    v_cust       record;
    v_as_of_paid bigint;
    v_ready      boolean;
    v_result     jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object('customer_id', p_customer_id);

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'loan_reopen' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    SELECT customer_id, loan_amount, loan_given INTO v_cust
      FROM public.customers
     WHERE customer_id = p_customer_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Customer #% not found.', p_customer_id USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'closed_loan_' || p_customer_id::text) THEN
        RAISE EXCEPTION 'CONFLICT: Loan #% is not currently closed.', p_customer_id USING ERRCODE = '23514';
    END IF;

    DELETE FROM public.app_settings
     WHERE key = 'closed_loan_' || p_customer_id::text;

    SELECT COALESCE(SUM(CASE WHEN payment_date <= v_today THEN amount_paid ELSE 0 END), 0)
      INTO v_as_of_paid
      FROM public.transactions
     WHERE customer_id = p_customer_id;

    v_ready := COALESCE(v_cust.loan_given, false) AND (v_as_of_paid >= COALESCE(v_cust.loan_amount, 0));
    UPDATE public.customers
       SET ready_to_close = v_ready
     WHERE customer_id = p_customer_id;

    v_result := jsonb_build_object(
        'message', 'Loan reopened successfully',
        'customer_id', p_customer_id,
        'is_closed', false,
        'as_of_paid', v_as_of_paid,
        'as_of_balance', COALESCE(v_cust.loan_amount, 0) - v_as_of_paid,
        'ready_to_close', v_ready
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'loan_reopen', v_fp, p_customer_id, v_result);

    RETURN v_result;
END;
$$;

-- 12. Atomic Investment Recording (positive amount, no future dates, mandatory idempotency)
CREATE OR REPLACE FUNCTION public.r3_add_investment(
    p_amount        bigint,
    p_note          text,
    p_date          date,
    p_operation_key text DEFAULT NULL,
    p_today_ist     date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_today  date := COALESCE(p_today_ist, (now() AT TIME ZONE 'Asia/Kolkata')::date);
    v_op_key text := NULLIF(btrim(COALESCE(p_operation_key, '')), '');
    v_note   text := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_fp     jsonb;
    v_op_row record;
    v_cb_id  integer;
    v_result jsonb;
BEGIN
    IF v_op_key IS NULL OR length(v_op_key) > 200 THEN
        RAISE EXCEPTION 'VALIDATION: A non-blank operation_key (<= 200 chars) is required.' USING ERRCODE = '22023';
    END IF;

    v_fp := jsonb_build_object(
        'amount', p_amount,
        'note', v_note,
        'date', p_date::text
    );

    PERFORM pg_advisory_xact_lock(hashtext('r3_op:' || v_op_key));
    SELECT operation_type, request_fingerprint, response_json
      INTO v_op_row
      FROM public.financial_operation_keys
     WHERE operation_key = v_op_key;
    IF FOUND THEN
        IF v_op_row.operation_type <> 'investment_add' OR v_op_row.request_fingerprint <> v_fp THEN
            RAISE EXCEPTION 'CONFLICT: Operation key "%" was already used with a different request.', v_op_key USING ERRCODE = '23505';
        END IF;
        RETURN v_op_row.response_json || jsonb_build_object('idempotent_replay', true);
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'VALIDATION: Investment amount must be greater than zero.' USING ERRCODE = '22023';
    END IF;
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'VALIDATION: Investment date is required.' USING ERRCODE = '22023';
    END IF;
    IF p_date > v_today THEN
        RAISE EXCEPTION 'VALIDATION: Future-dated investment (%) is not allowed (IST today: %).', p_date, v_today USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.cashbook (amount, type, source, reference_id, date)
    VALUES (p_amount, 'credit', 'investment', v_note, p_date::timestamp without time zone)
    RETURNING id INTO v_cb_id;

    v_result := jsonb_build_object(
        'message', 'Investment recorded successfully',
        'cashbook_id', v_cb_id,
        'amount', p_amount,
        'note', v_note,
        'date', p_date
    );

    INSERT INTO public.financial_operation_keys (operation_key, operation_type, request_fingerprint, entity_id, response_json)
    VALUES (v_op_key, 'investment_add', v_fp, v_cb_id::bigint, v_result);

    RETURN v_result;
END;
$$;

-- 13. Strict Security Grants: backend service_role ONLY (no PUBLIC/anon/authenticated)
REVOKE ALL ON FUNCTION public.r3_add_payment(bigint, bigint, date, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_update_payment(bigint, bigint, date, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_delete_payment(bigint, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_add_expense(bigint, text, date, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_add_customer(jsonb, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_activate_loan(bigint, date, date, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_close_loan(bigint, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_update_customer(bigint, jsonb, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_reopen_loan(bigint, text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.r3_add_investment(bigint, text, date, text, date) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.r3_add_payment(bigint, bigint, date, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_update_payment(bigint, bigint, date, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_delete_payment(bigint, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_add_expense(bigint, text, date, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_add_customer(jsonb, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_activate_loan(bigint, date, date, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_close_loan(bigint, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_update_customer(bigint, jsonb, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_reopen_loan(bigint, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.r3_add_investment(bigint, text, date, text, date) TO service_role;

COMMIT;
