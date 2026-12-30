import api from "./api";
import { cachedGet, invalidateClientCache, wrapResponse } from "../utils/clientCache";

/**
 * Fetch all places ordered by priority ASC (cached briefly in memory; cleared on mutation/logout).
 */
export async function getPlaces(options = {}) {
    return cachedGet("places:list", async (reqConfig) => {
        const response = await api.get("/places/", reqConfig);
        return wrapResponse(response);
    }, { ttlMs: 60000, ...options });
}

export async function createPlace(data) {
    const response = await api.post("/places/", data);
    invalidateClientCache();
    return response.data;
}

export async function updatePlace(id, data) {
    const response = await api.put(`/places/${id}`, data);
    invalidateClientCache();
    return response.data;
}

export async function deletePlace(id) {
    const response = await api.delete(`/places/${id}`);
    invalidateClientCache();
    return response.data;
}

export async function reorderPlaces(items) {
    const response = await api.put("/places/reorder", { items });
    invalidateClientCache();
    return response.data;
}

export async function updatePlaceSession(id, session) {
    const response = await api.put(`/places/${id}/session`, { session });
    invalidateClientCache();
    return response.data;
}
