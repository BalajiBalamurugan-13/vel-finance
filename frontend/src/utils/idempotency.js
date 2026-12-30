/**
 * Generate a unique per-operation idempotency key for safe retries
 * without blocking genuine distinct same-amount payments.
 */
export function generateOperationKey(prefix = "op") {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback below
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Keep the same operation_key for an intended operation until the server
 * acknowledges it via clearOperationKey(). If the normalized request
 * signature changes, generate a fresh key so distinct requests never collide.
 */
export function getOrCreateOperationKey(refObj, slot, signature, prefix = "op") {
  if (!refObj.current || typeof refObj.current !== "object") {
    refObj.current = {};
  }
  const existing = refObj.current[slot];
  if (existing && existing.signature === signature && existing.key) {
    return existing.key;
  }
  const nextKey = generateOperationKey(prefix);
  refObj.current[slot] = { signature, key: nextKey };
  return nextKey;
}

export function clearOperationKey(refObj, slot) {
  if (refObj?.current && slot in refObj.current) {
    delete refObj.current[slot];
  }
}
