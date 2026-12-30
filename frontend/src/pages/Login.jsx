import { useRef, useState } from "react";
import { FiEye, FiEyeOff, FiLock, FiMail, FiRefreshCw } from "react-icons/fi";
import logoImg from "../assets/Vel finance logo white.png";
import LanguageToggle from "../components/LanguageToggle";
import { useLanguage } from "../context/LanguageContext";
import { useAuth } from "../context/AuthContext";
import { isColdStartOrNetworkError } from "../utils/authHelpers";

const COLD_START_HINT_MS = 3500;

export default function Login() {
  const { t } = useLanguage();
  const { login, startupError, retryBootstrap, serverWaking } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [wakingHint, setWakingHint] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const wakeTimerRef = useRef(null);

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMsg(t("auth.required_fields", "Please enter both email and password."));
      return;
    }

    setErrorMsg("");
    setWakingHint(false);
    setSubmitting(true);
    wakeTimerRef.current = setTimeout(() => setWakingHint(true), COLD_START_HINT_MS);

    try {
      await login(cleanEmail, password);
    } catch (err) {
      const status = err?.response?.status;
      if (isColdStartOrNetworkError(err)) {
        setErrorMsg(
          t(
            "auth.server_unreachable",
            "Server is waking up or temporarily unreachable. Please wait a moment and try again."
          )
        );
      } else if (status === 401) {
        setErrorMsg(t("auth.invalid_credentials", "Invalid email or password."));
      } else if (status === 403) {
        setErrorMsg(
          err?.response?.data?.detail ||
            t("auth.unauthorized_account", "This account is not authorized to access VEL Finance DL.")
        );
      } else if (status === 503) {
        setErrorMsg(
          err?.response?.data?.detail ||
            t("auth.service_unavailable", "Authentication service is temporarily unavailable.")
        );
      } else if (status === 429) {
        setErrorMsg(t("auth.rate_limited", "Too many attempts. Please wait and try again."));
      } else {
        setErrorMsg(
          err?.response?.data?.detail ||
            t("auth.login_failed", "Unable to sign in right now. Please try again.")
        );
      }
    } finally {
      if (wakeTimerRef.current) {
        clearTimeout(wakeTimerRef.current);
        wakeTimerRef.current = null;
      }
      setWakingHint(false);
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#101826] text-[#F5F7FA] flex items-center justify-center p-4 relative overflow-hidden">
      {/* Subtle navy ambient glow */}
      <div
        className="fixed inset-0 pointer-events-none z-0"
        aria-hidden="true"
        style={{
          background:
            "radial-gradient(ellipse 65% 45% at 50% 0%, rgba(34,69,89,0.42), transparent 70%)",
        }}
      />

      {/* Language Toggle */}
      <div className="fixed top-4 right-4 z-20">
        <LanguageToggle />
      </div>

      <div className="w-full max-w-[420px] bg-[#182434] border border-[#40516A] rounded-[22px] overflow-hidden shadow-2xl relative z-10">
        <div
          className="px-6 pt-8 pb-6 flex flex-col items-center text-center border-b border-white/15"
          style={{
            background: "linear-gradient(125deg, #224559, #17263B)",
          }}
        >
          <img
            src={logoImg}
            alt="VEL Finance"
            className="w-16 h-16 object-contain mb-3"
          />
          <h1 className="text-2xl font-bold tracking-tight text-[#F5F7FA]">
            VEL Finance{" "}
            <span className="ml-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[#F0C979] border border-[#635C40] bg-[#2D3A4A]/70 px-2 py-0.5 rounded-full align-middle">
              DL
            </span>
          </h1>
          <p className="text-[13px] text-[#C1CCDC] mt-2">
            {t("auth.subtitle", "Private family access only")}
          </p>
        </div>

        <div className="p-6 sm:p-7">
          {startupError && (
            <div className="mb-5 rounded-xl border border-[#635C40] bg-[#2D3A4A] p-3.5 text-sm text-[#F5C478] flex items-start justify-between gap-3">
              <span>{startupError}</span>
              <button
                type="button"
                onClick={retryBootstrap}
                className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-[#172536] border border-[#635C40] px-2.5 py-1 text-xs font-semibold text-[#F0C979] hover:bg-[#182434] transition cursor-pointer"
              >
                <FiRefreshCw size={13} />
                {t("auth.retry", "Retry")}
              </button>
            </div>
          )}

          {(wakingHint || serverWaking) && (
            <div className="mb-5 rounded-xl border border-[#40516A] bg-[#142439] p-3.5 text-xs text-[#C1CCDC] flex items-center gap-2.5">
              <span className="h-4 w-4 shrink-0 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin" />
              <span>
                {t(
                  "auth.waking_server",
                  "Server is waking up. First load can take up to 30–60 seconds…"
                )}
              </span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-[#F09B95]/50 bg-[#3B2329] p-3.5 text-sm text-[#F5C2BE]"
            >
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="dl-login-email"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5"
              >
                {t("auth.email_label", "Email Address")}
              </label>
              <div className="relative">
                <FiMail
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#92A5BD] pointer-events-none"
                />
                <input
                  id="dl-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("auth.email_placeholder", "you@example.com")}
                  disabled={submitting}
                  className="fw-field w-full pl-10 pr-4 py-3 text-[15px] disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="dl-login-password"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[#C1CCDC] mb-1.5"
              >
                {t("auth.password_label", "Password")}
              </label>
              <div className="relative">
                <FiLock
                  size={17}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#92A5BD] pointer-events-none"
                />
                <input
                  id="dl-login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("auth.password_placeholder", "Enter your password")}
                  disabled={submitting}
                  className="fw-field w-full pl-10 pr-11 py-3 text-[15px] disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#92A5BD] hover:text-[#F5F7FA] p-1 cursor-pointer"
                >
                  {showPassword ? <FiEyeOff size={17} /> : <FiEye size={17} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="fw-btn-gold w-full mt-2 rounded-xl py-3.5 text-[15px] cursor-pointer flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <span className="h-4 w-4 border-2 border-[#22190B] border-t-transparent rounded-full animate-spin" />
                  {t("auth.signing_in", "Signing in…")}
                </>
              ) : (
                t("auth.sign_in_btn", "Sign In")
              )}
            </button>
          </form>

          <p className="mt-6 text-center text-[11px] text-[#92A5BD]">
            {t(
              "auth.no_signup_notice",
              "Approved family accounts only. Public registration is disabled."
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
