import api from "./api";
import { cachedGet, invalidateClientCache, wrapResponse } from "../utils/clientCache";
import { getIstTodayStr } from "../utils/dateUtils";

export const getDashboard = async (date, options = {}) => {
    const d = date || getIstTodayStr();
    return cachedGet(`dashboard:${d}`, async (reqConfig) => {
        const response = await api.get(`/transactions/dashboard?date=${d}`, reqConfig);
        return wrapResponse(response);
    }, { istDate: d, ...options });
};

export async function getCashbook(options = {}) {
    const headers = options.forceRefresh ? { "X-Force-Refresh": "1" } : undefined;
    const response = await api.get("/transactions/cashbook", headers ? { headers } : undefined);
    return response.data;
}

export async function getCashFlow(date, options = {}) {
    return cachedGet(`cashflow:${date}`, async (reqConfig) => {
        const res = await api.get(`/transactions/cash-flow/${date}`, reqConfig);
        return wrapResponse(res);
    }, { istDate: date, ...options });
}

export async function getTodayCashFlow(date, options = {}) {
    const d = date || getIstTodayStr();
    return getCashFlow(d, options);
}

export async function getMigrationStatus() {
    const response = await api.get("/transactions/migration-status");
    return response.data;
}

export async function completeMigration() {
    const response = await api.post("/transactions/complete-migration");
    invalidateClientCache();
    return response.data;
}

export async function addInvestment(data) {
    const response = await api.post("/transactions/add-investment", data);
    invalidateClientCache();
    return response.data;
}

export async function getLoansByDate(date, options = {}) {
    const headers = options.forceRefresh ? { "X-Force-Refresh": "1" } : undefined;
    const response = await api.get(`/transactions/loans-by-date/${date}`, headers ? { headers } : undefined);
    return response.data;
}

export async function getTodayLoans(date, options = {}) {
    const d = date || getIstTodayStr();
    return getLoansByDate(d, options);
}
