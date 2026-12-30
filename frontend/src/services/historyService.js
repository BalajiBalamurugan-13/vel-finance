import api from "./api";
import { forceRefreshHeaders } from "../utils/clientCache";

export async function getHistoryByDate(selectedDate, { forceRefresh = false } = {}) {
  const headers = forceRefreshHeaders(forceRefresh);
  const response = await api.get(
    `/transactions/summary-by-date/${selectedDate}`,
    headers ? { headers } : undefined
  );
  return response.data;
}

export async function getCashFlow(selectedDate, { forceRefresh = false } = {}) {
  const headers = forceRefreshHeaders(forceRefresh);
  const response = await api.get(
    `/transactions/cash-flow/${selectedDate}`,
    headers ? { headers } : undefined
  );
  return response.data;
}
