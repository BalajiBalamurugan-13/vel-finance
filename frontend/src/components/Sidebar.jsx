import { NavLink } from "react-router-dom";
import { FiLogOut, FiX } from "react-icons/fi";
import navigation from "../constants/navigation";
import Logo from "./Logo";
import LanguageToggle from "./LanguageToggle";
import { useLanguage } from "../context/LanguageContext";
import { useAuth } from "../context/AuthContext";

const OPS_KEYS = new Set([
  "dashboard",
  "daily_collection",
  "customers",
  "add_customer",
  "collection_sheet",
  "loan_risk",
]);

function Sidebar({ drawerOpen, setDrawerOpen }) {
  const { t } = useLanguage();
  const { user, logout } = useAuth();

  const operations = navigation.filter((item) => OPS_KEYS.has(item.key));
  const management = navigation.filter((item) => !OPS_KEYS.has(item.key));

  async function handleLogout() {
    setDrawerOpen(false);
    await logout();
  }

  function renderRailLink(item) {
    const Icon = item.icon;
    const label = t(`nav.${item.key}`, item.name);

    return (
      <NavLink
        key={item.key || item.path}
        to={item.path}
        end={item.path === "/"}
        title={label}
        aria-label={label}
        className={({ isActive }) =>
          `relative h-[43px] w-[43px] grid place-items-center rounded-[14px] transition-colors ${
            isActive
              ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]"
              : "text-[#E0E7F3] hover:bg-[#2D3A4A] hover:text-[#F5F7FA] border border-transparent"
          }`
        }
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span
                className="w-[3px] h-5 bg-[#F0C979] rounded-full absolute -left-[11px]"
                aria-hidden="true"
              />
            )}
            <Icon size={19} strokeWidth={1.8} />
          </>
        )}
      </NavLink>
    );
  }

  function renderDrawerLink(item) {
    const Icon = item.icon;
    const label = t(`nav.${item.key}`, item.name);

    return (
      <NavLink
        key={item.key || item.path}
        to={item.path}
        end={item.path === "/"}
        onClick={() => setDrawerOpen(false)}
        className={({ isActive }) =>
          `flex items-center gap-3 rounded-[11px] px-3 py-2.5 text-[13px] min-h-[44px] transition-colors ${
            isActive
              ? "bg-[#2D3A4A] text-[#F0C979] font-semibold border border-[#635C40]"
              : "text-[#E0E7F3] hover:bg-[#2D3A4A]/70 hover:text-[#F5F7FA] font-medium border border-transparent"
          }`
        }
      >
        <Icon size={18} className="shrink-0" />
        <span className="truncate">{label}</span>
      </NavLink>
    );
  }

  return (
    <>
      {/* Desktop compact icon rail (66px) */}
      <aside
        aria-label="Primary navigation rail"
        className="hidden lg:flex flex-col items-center gap-2 py-3.5 px-2 w-[66px] shrink-0 bg-[#0B111D] border-r border-[#2B3D52] sticky top-[68px] h-[calc(100vh-68px)] overflow-y-auto scrollbar-none z-20"
      >
        <div className="flex flex-col items-center gap-2">
          {operations.map(renderRailLink)}
        </div>

        <div className="h-px w-6 bg-[#2B3D52] my-1.5" aria-hidden="true" />

        <div className="flex flex-col items-center gap-2">
          {management.map(renderRailLink)}
        </div>

        <div className="flex-1" />

        <button
          type="button"
          onClick={handleLogout}
          title={t("auth.logout_btn", "Logout")}
          aria-label={t("auth.logout_btn", "Logout")}
          className="h-[43px] w-[43px] grid place-items-center rounded-[14px] text-[#92A5BD] hover:bg-[#2D3A4A] hover:text-[#F09B95] transition-colors cursor-pointer"
        >
          <FiLogOut size={18} />
        </button>
      </aside>

      {/* Expandable Left Navigation Drawer (Desktop & Mobile) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setDrawerOpen(false)}
          />

          <aside className="relative z-10 w-[min(288px,86vw)] h-full bg-[#101A2A] border-r border-[#40516A] px-4 py-4 flex flex-col shadow-2xl overflow-y-auto">
            <div className="flex items-center justify-between gap-2 pb-4 mb-2 border-b border-[#2B3D52]">
              <Logo />
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label={t("fieldwork.close_menu", "Close menu")}
                className="h-9 w-9 grid place-items-center rounded-xl text-[#E0E7F3] hover:bg-[#2D3A4A] hover:text-[#F5F7FA] transition cursor-pointer shrink-0"
              >
                <FiX size={20} />
              </button>
            </div>

            <div className="sm:hidden pb-3 mb-2 border-b border-[#2B3D52] flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-widest text-[#92A5BD]">
                Language
              </span>
              <LanguageToggle />
            </div>

            <nav className="space-y-1 flex-1">
              <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#92A5BD] px-3 pt-2 pb-1.5">
                {t("fieldwork.operations", "Operations")}
              </div>
              {operations.map(renderDrawerLink)}

              <div className="h-px bg-[#2B3D52] my-3 mx-2" aria-hidden="true" />

              <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#92A5BD] px-3 pt-1 pb-1.5">
                {t("fieldwork.management", "Management")}
              </div>
              {management.map(renderDrawerLink)}
            </nav>

            <div className="pt-3 mt-4 border-t border-[#2B3D52] space-y-2.5">
              {user?.email && (
                <div
                  className="text-[11px] text-[#92A5BD] truncate px-2"
                  title={user.email}
                >
                  {user.email}
                </div>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-2.5 rounded-[11px] px-3 py-2.5 text-[13px] font-medium text-[#E0E7F3] hover:bg-[#2D3A4A] hover:text-[#F09B95] transition cursor-pointer"
              >
                <FiLogOut size={17} />
                <span>{t("auth.logout_btn", "Logout")}</span>
              </button>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

export default Sidebar;
