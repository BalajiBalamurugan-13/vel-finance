import api from "./api";
import { cachedGet, forceRefreshHeaders, invalidateClientCache, wrapResponse } from "../utils/clientCache";

export async function getCustomers(options = {}) {
    return cachedGet("customers:list", async (reqConfig) => {
        const response = await api.get("/customers/", reqConfig);
        return wrapResponse(response);
    }, options);
}

export async function getCustomerDetails(customerId, { forceRefresh = false } = {}) {
    const headers = forceRefreshHeaders(forceRefresh);
    const response = await api.get(
        `/transactions/customer/${customerId}`,
        headers ? { headers } : undefined
    );
    return response.data;
}

export async function deleteCustomer(customerId) {
    const response = await api.delete(`/customers/delete/${customerId}`);
    invalidateClientCache();
    return response.data;
}

export async function activateLoan(customerId, data) {
    const response = await api.put(`/customers/activate-loan/${customerId}`, data);
    invalidateClientCache();
    return response.data;
}

export async function updateCustomer(customerId, data) {
    const response = await api.put(`/customers/update/${customerId}`, data);
    invalidateClientCache();
    return response.data;
}

export async function addCustomer(data) {
    const response = await api.post("/customers/add", data);
    invalidateClientCache();
    return response.data;
}

export async function closeLoan(customerId, operationKey = null) {
    const config = operationKey ? { params: { operation_key: operationKey } } : undefined;
    const res = await api.put(`/customers/close-loan/${customerId}`, null, config);
    invalidateClientCache();
    return res.data;
}

export async function reopenLoan(customerId, operationKey = null) {
    const config = operationKey ? { params: { operation_key: operationKey } } : undefined;
    const res = await api.put(`/customers/reopen-loan/${customerId}`, null, config);
    invalidateClientCache();
    return res.data;
}
