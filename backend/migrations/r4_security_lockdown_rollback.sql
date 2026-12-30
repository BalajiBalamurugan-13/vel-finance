-- =============================================================================
-- VEL Finance DL — R4 Security-Preserving Recovery Procedure (NO PUBLIC REOPEN)
-- Status: DRAFT ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL
-- Policy:
--   R4 rollback MUST NOT reopen direct `anon`, `authenticated`, or `PUBLIC`
--   access to customer or financial data.
--   The pre-change catalog audit CSV (2026-12-29) is retained privately as the
--   historical record.
--
-- If the DL backend experiences permission errors after R4 lockdown:
--   1. Run the verification block below (read-only/self-checking) in DL's
--      Supabase SQL Editor to confirm backend `service_role` access is intact.
--   2. Confirm Render/local backend uses DL's `service_role` / `sb_secret_*`
--      key (NOT `anon` or `sb_publishable_*`).
--   3. If a specific `service_role` privilege is missing, grant ONLY that
--      minimum required privilege to `service_role` (never `PUBLIC`/`anon`/
--      `authenticated`, and never `GRANT ALL` on `financial_operation_keys`).
--   4. Do NOT restore the 10 legacy permissive public/anon RLS policies.
--      Emergency downtime is safer than exposing private family ledger data.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Repair ONLY missing backend `service_role` privileges while keeping untrusted roles locked out
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_settings TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.cashbook     TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customers    TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.expenses     TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.places       TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transactions TO service_role;

GRANT USAGE, SELECT, UPDATE ON SEQUENCE public."Customers_customer_id_seq" TO service_role;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE public."Transactions_id_seq"       TO service_role;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.cashbook_id_seq             TO service_role;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.expenses_id_seq             TO service_role;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.places_id_seq               TO service_role;

GRANT EXECUTE ON FUNCTION public.get_profit_by_category() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_profit_summary()     TO service_role;

-- Re-verify untrusted roles remain completely blocked
DO $$
DECLARE
    v_tbl  text;
    v_role text;
    v_tables text[] := ARRAY[
        'app_settings',
        'cashbook',
        'customers',
        'expenses',
        'places',
        'transactions'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables LOOP
        FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
            IF has_table_privilege(v_role, to_regclass('public.' || v_tbl), 'SELECT')
               OR has_table_privilege(v_role, to_regclass('public.' || v_tbl), 'INSERT')
               OR has_table_privilege(v_role, to_regclass('public.' || v_tbl), 'UPDATE')
               OR has_table_privilege(v_role, to_regclass('public.' || v_tbl), 'DELETE') THEN
                RAISE EXCEPTION 'SECURITY_STOP: Untrusted role % has access to public.%', v_role, v_tbl;
            END IF;
        END LOOP;
    END LOOP;
END;
$$;

COMMIT;
