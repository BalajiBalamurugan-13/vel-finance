import { Routes, Route } from "react-router-dom";

import MainLayout from "./layouts/MainLayout";
import logoImg from "./assets/Vel finance logo white.png";
import { useAuth } from "./context/AuthContext";
import { useLanguage } from "./context/LanguageContext";

import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import DailyCollection from "./pages/DailyCollection";
import ViewCustomer from "./pages/ViewCustomer";
import AddCustomer from "./pages/AddCustomer";
import AddExpense from "./pages/AddExpense";
import History from "./pages/History";
import BusinessSummary from "./pages/BusinessSummary";
import CollectionSheet from "./pages/CollectionSheet";
import PlaceManagement from "./pages/PlaceManagement";
import LoanRisk from "./pages/LoanRisk";

function App() {
  const { isAuthenticated, initializing, serverWaking, sessionEpoch } = useAuth();
  const { t } = useLanguage();

  if (initializing) {
    return (
      <div className="min-h-screen bg-[#101826] text-[#F5F7FA] flex flex-col items-center justify-center p-6 text-center">
        <img
          src={logoImg}
          alt="VEL Finance"
          className="w-16 h-16 object-contain mb-5"
        />
        <div className="h-6 w-6 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-sm font-medium text-[#F5F7FA]">
          {t("auth.checking_session", "Checking session…")}
        </p>
        {serverWaking && (
          <p className="text-xs text-[#C1CCDC] mt-2 max-w-xs">
            {t(
              "auth.waking_server",
              "Server is waking up. First load can take up to 30–60 seconds…"
            )}
          </p>
        )}
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Login />;
  }

  return (
    <MainLayout key={sessionEpoch}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/daily-collection" element={<DailyCollection />} />
        <Route path="/customers" element={<ViewCustomer />} />
        <Route path="/add-customer" element={<AddCustomer />} />
        <Route path="/expenses" element={<AddExpense />} />
        <Route path="/history" element={<History />} />
        <Route path="/business-summary" element={<BusinessSummary />} />
        <Route path="/collection-sheet" element={<CollectionSheet />} />
        <Route path="/loan-risk" element={<LoanRisk />} />
        <Route path="/places" element={<PlaceManagement />} />
      </Routes>
    </MainLayout>
  );
}

export default App;
