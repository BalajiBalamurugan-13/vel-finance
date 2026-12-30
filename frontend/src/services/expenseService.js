import api from "./api";
import { invalidateClientCache } from "../utils/clientCache";

export async function addExpense(data) {
  const response = await api.post("/expenses/add", data);
  invalidateClientCache();
  return response.data;
}
