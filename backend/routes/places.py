import json
import httpx
from fastapi import APIRouter, HTTPException
from backend.db import supabase
from backend.schemas import PlaceCreate, PlaceUpdate, PlaceReorder, PlaceSessionUpdate
from backend.services.perf_cache import (
    get_cached_app_settings,
    get_cached_places,
    invalidate_financial_caches,
)

router = APIRouter(prefix="/places", tags=["places"])


def get_place_sessions() -> dict:
    """
    Fetch place session mappings from cached app_settings.
    Returns {} only when app_settings loaded cleanly and no `place_sessions` key exists.
    Raises HTTP 503 on fetch failure so evening routes are never silently mislabeled morning.
    """
    try:
        rows = get_cached_app_settings(supabase)
    except Exception as e:
        print(f"[places] Error loading place_sessions settings: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Place session settings are temporarily unavailable. Please retry.",
        )

    for row in rows:
        if row.get("key") == "place_sessions":
            raw = row.get("value")
            if not raw:
                return {}
            try:
                parsed = json.loads(raw) if isinstance(raw, str) else raw
                if isinstance(parsed, dict):
                    return parsed
            except Exception as e:
                print(f"[places] Invalid place_sessions JSON: {e}")
                raise HTTPException(
                    status_code=503,
                    detail="Place session configuration is invalid. Please retry.",
                )
    return {}


def save_place_sessions(sessions: dict):
    """Save place session mappings into app_settings and invalidate cache."""
    try:
        supabase.table("app_settings").upsert({
            "key": "place_sessions",
            "value": json.dumps(sessions)
        }).execute()
        invalidate_financial_caches()
    except Exception as e:
        print("[places] Error saving place_sessions:", e)


@router.get("/")
def get_places():
    """Return all places ordered by priority ASC, enriched with session (morning/evening)."""
    try:
        sessions = get_place_sessions()
        rows = get_cached_places(supabase)
    except HTTPException:
        raise
    except (httpx.HTTPError, ConnectionResetError, TimeoutError) as e:
        print(f"[places] Transient upstream error loading places: {type(e).__name__}: {e}")
        raise HTTPException(
            status_code=503,
            detail="Database connection was briefly interrupted. Please retry.",
        )
    return [
        {**p, "session": sessions.get(str(p["id"]), "morning")}
        for p in rows
    ]


@router.post("/")
def create_place(data: PlaceCreate):
    """Create a new place with session."""
    # Check for duplicate name
    existing = (
        supabase.table("places")
        .select("id")
        .eq("name", data.name.strip())
        .execute()
    )
    if existing.data:
        raise HTTPException(status_code=400, detail="A place with this name already exists.")

    res = (
        supabase.table("places")
        .insert({"name": data.name.strip(), "priority": data.priority})
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=500, detail="Failed to create place.")

    new_place = res.data[0]
    session_val = data.session or "morning"
    sessions = get_place_sessions()
    sessions[str(new_place["id"])] = session_val
    save_place_sessions(sessions)

    new_place["session"] = session_val
    invalidate_financial_caches()
    return new_place


@router.put("/reorder")
def reorder_places(data: PlaceReorder):
    """Bulk-update priorities for a list of places."""
    errors = []
    for item in data.items:
        try:
            supabase.table("places").update({"priority": item.priority}).eq("id", item.id).execute()
        except Exception as e:
            errors.append({"id": item.id, "error": str(e)})
    invalidate_financial_caches()
    if errors:
        raise HTTPException(status_code=500, detail={"message": "Some updates failed", "errors": errors})
    return {"message": "Priorities updated successfully."}


@router.put("/{place_id}/session")
def update_place_session(place_id: int, data: PlaceSessionUpdate):
    """Quickly update only a place's session (morning or evening)."""
    if data.session not in ["morning", "evening"]:
        raise HTTPException(status_code=400, detail="Session must be 'morning' or 'evening'.")

    sessions = get_place_sessions()
    sessions[str(place_id)] = data.session
    save_place_sessions(sessions)

    return {"message": f"Place {place_id} session updated to {data.session}.", "session": data.session}


@router.put("/{place_id}")
def update_place(place_id: int, data: PlaceUpdate):
    """Update a place's name, priority, and/or session."""
    update_data = data.dict(exclude_none=True)
    session_val = update_data.pop("session", None)

    if session_val is not None:
        if session_val not in ["morning", "evening"]:
            raise HTTPException(status_code=400, detail="Session must be 'morning' or 'evening'.")
        sessions = get_place_sessions()
        sessions[str(place_id)] = session_val
        save_place_sessions(sessions)

    if "name" in update_data:
        update_data["name"] = update_data["name"].strip()
        if not update_data["name"]:
            raise HTTPException(status_code=400, detail="Place name cannot be empty.")

    if update_data:
        res = (
            supabase.table("places")
            .update(update_data)
            .eq("id", place_id)
            .execute()
        )
        if not res.data:
            raise HTTPException(status_code=404, detail="Place not found.")
        place = res.data[0]
        invalidate_financial_caches()
    else:
        # If only session was updated, fetch existing place row
        res = supabase.table("places").select("id, name, priority").eq("id", place_id).execute()
        if not res.data:
            raise HTTPException(status_code=404, detail="Place not found.")
        place = res.data[0]

    sessions = get_place_sessions()
    place["session"] = sessions.get(str(place["id"]), "morning")
    return place


@router.delete("/{place_id}")
def delete_place(place_id: int):
    """Delete a place only if no customers reference it."""
    # Check if any customers use this place
    customers = (
        supabase.table("customers")
        .select("customer_id")
        .eq("place_id", place_id)
        .execute()
    )
    if customers.data:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete: {len(customers.data)} customer(s) are assigned to this place. Reassign them first."
        )

    res = (
        supabase.table("places")
        .delete()
        .eq("id", place_id)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Place not found.")

    # Clean up from sessions map
    sessions = get_place_sessions()
    if str(place_id) in sessions:
        del sessions[str(place_id)]
        save_place_sessions(sessions)
    invalidate_financial_caches()

    return {"message": "Place deleted successfully."}
