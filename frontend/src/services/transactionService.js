import api from "./api";
import { cachedGet, forceRefreshHeaders, invalidateClientCache, wrapResponse } from "../utils/clientCache";

export async function addPayment(payment) {
    const response = await api.post("/transactions/add", payment);
    invalidateClientCache();
    return response.data;
}

export async function getBusinessSummary(options = {}) {
    return cachedGet("business-summary", async (reqConfig) => {
        const response = await api.get("/transactions/business-summary", reqConfig);
        return wrapResponse(response);
    }, options);
}

export async function getOutstandingDetails(options = {}) {
    return cachedGet("outstanding-details", async (reqConfig) => {
        const response = await api.get("/transactions/outstanding-details", reqConfig);
        return wrapResponse(response);
    }, options);
}

export async function getDailySheet(selectedDate, options = {}) {
    return cachedGet(`daily-sheet:${selectedDate}`, async (reqConfig) => {
        const response = await api.get(`/transactions/daily-sheet/${selectedDate}`, reqConfig);
        return wrapResponse(response);
    }, { istDate: selectedDate, ...options });
}

export async function deletePayment(transactionId, operationKey = null) {
    const config = operationKey ? { params: { operation_key: operationKey } } : undefined;
    const response = await api.delete(`/transactions/delete/${transactionId}`, config);
    invalidateClientCache();
    return response.data;
}

export async function updatePayment(transactionId, data) {
    const response = await api.put(`/transactions/update/${transactionId}`, data);
    invalidateClientCache();
    return response.data;
}

export async function getLoanRisk(params = {}, config = {}) {
    const { forceRefresh, ...restConfig } = config;
    const headers = forceRefresh
        ? { ...(restConfig.headers || {}), ...forceRefreshHeaders(true) }
        : restConfig.headers;
    const response = await api.get("/transactions/loan-risk", {
        params,
        ...restConfig,
        ...(headers ? { headers } : {}),
    });
    return response.data;
}

export async function getProfitSummary() {
    const response = await api.get("/transactions/profit-summary");
    return response.data;
}

export async function getProfitByCategory() {
    const response = await api.get("/transactions/profit-by-category");
    return response.data;
}

export async function getProfitAudit(mode = "all_time", options = {}) {
    return cachedGet(`profit-audit:${mode}`, async (reqConfig) => {
        const response = await api.get("/transactions/profit-audit", {
            params: { mode },
            ...(reqConfig || {}),
        });
        return wrapResponse(response);
    }, options);
}
