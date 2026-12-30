import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { FiMenu } from "react-icons/fi";
import Sidebar from "../components/Sidebar";
import LanguageToggle from "../components/LanguageToggle";
import Logo from "../components/Logo";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";

function MainLayout({ children }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { user } = useAuth();
  const { t } = useLanguage();

  const initial = (user?.email || "V").trim().charAt(0).toUpperCase();

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape" && drawerOpen) {
        setDrawerOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  return (
    <div className="min-h-screen bg-[#101826] text-[#F5F7FA] flex flex-col">
      {/* Sticky Fieldwork Top Header (68px desktop / 64px mobile) */}
      <header className="sticky top-0 z-30 h-[64px] lg:h-[68px] bg-[#0B111D]/95 backdrop-blur-md border-b border-[#2B3D52] px-3.5 sm:px-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label={t("fieldwork.open_menu", "Open menu")}
            title={t("fieldwork.open_menu", "Open menu")}
            className="h-10 w-10 rounded-full border border-[#40516A] bg-[#182434] hover:bg-[#2D3A4A] hover:border-[#F0C979] text-[#F5F7FA] inline-flex items-center justify-center transition cursor-pointer shrink-0"
          >
            <FiMenu size={19} />
          </button>

          <Link to="/" className="min-w-0 focus:outline-none">
            <Logo />
          </Link>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <LanguageToggle />
          <div
            className="hidden sm:grid place-items-center h-9 w-9 rounded-full bg-[#2D3A4A] border border-[#635C40] text-[#F0C979] text-sm font-bold shrink-0"
            title={user?.email || "VEL Finance"}
            aria-label={user?.email || "Signed in user"}
          >
            {initial}
          </div>
        </div>
      </header>

      {/* Body Grid: Desktop compact rail + main content */}
      <div className="flex flex-1 min-w-0">
        <Sidebar drawerOpen={drawerOpen} setDrawerOpen={setDrawerOpen} />

        <main className="flex-1 min-w-0 px-4 py-5 sm:px-6 lg:px-7 lg:py-6 pb-10">
          {children}
        </main>
      </div>
    </div>
  );
}

export default MainLayout;