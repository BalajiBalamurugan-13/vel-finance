import { useState, useEffect, useRef, useCallback } from "react";
import { toast } from "react-toastify";
import {
  FiAlertCircle,
  FiMapPin,
  FiPlus,
  FiArrowUp,
  FiArrowDown,
  FiTrash2,
  FiEdit2,
  FiCheck,
  FiX,
  FiCornerDownRight,
} from "react-icons/fi";
import { GripVertical } from "lucide-react";
import PageHeader from "../components/PageHeader";
import {
  getPlaces,
  createPlace,
  updatePlace,
  deletePlace,
  reorderPlaces,
  updatePlaceSession,
} from "../services/placeService";
import { useLanguage } from "../context/LanguageContext";

function PlaceManagement() {
  const { t } = useLanguage();
  const [places, setPlaces] = useState([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const requestIdRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const [newName, setNewName] = useState("");
  const [newSession, setNewSession] = useState("morning");
  const [filterSession, setFilterSession] = useState("all");
  const [togglingId, setTogglingId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");

  // Drag and Drop States
  const [draggedIdx, setDraggedIdx] = useState(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);
  const [isTouchDragging, setIsTouchDragging] = useState(false);
  const touchCurrentIdx = useRef(null);

  // Quick Move Modal State
  const [moveModalPlace, setMoveModalPlace] = useState(null);
  const [targetPos, setTargetPos] = useState("");

  const loadPlaces = useCallback(async (forceRefresh = false) => {
    const reqId = ++requestIdRef.current;
    setLoadError(null);
    if (!hasLoadedRef.current) {
      setLoading(true);
    }
    try {
      const data = await getPlaces({ forceRefresh });
      if (reqId !== requestIdRef.current) return;
      setPlaces(Array.isArray(data) ? data : []);
      hasLoadedRef.current = true;
      setHasLoaded(true);
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      console.error(err);
      setLoadError("load_failed");
      toast.error(t("places.load_failed", "Failed to load places."));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPlaces(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [loadPlaces]);

  // ── Persist Reorder ────────────────────────────────────────────────────────
  async function persistOrder(updatedPlaces) {
    setSaving(true);
    const items = updatedPlaces.map((p, i) => ({ id: p.id, priority: i }));
    try {
      await reorderPlaces(items);
      toast.success(t("places.reorder_success") || "வரிசை சேமிக்கப்பட்டது!");
    } catch (err) {
      console.error(err);
      toast.error("Failed to reorder places.");
      await loadPlaces();
    } finally {
      setSaving(false);
    }
  }

  // ── Add ──────────────────────────────────────────────────────────────────
  async function handleAdd() {
    const name = newName.trim();
    if (!name) {
      toast.error("Place name cannot be empty.");
      return;
    }
    setAdding(true);
    try {
      const maxPriority =
        places.length > 0 ? Math.max(...places.map((p) => p.priority)) : -1;
      await createPlace({ name, priority: maxPriority + 1, session: newSession });
      setNewName("");
      toast.success(`"${name}" (${newSession === "evening" ? (t("places.evening") || "மாலை") : (t("places.morning") || "காலை")}) added.`);
      await loadPlaces();
    } catch (err) {
      toast.error(err.response?.data?.detail || "Failed to add place.");
    } finally {
      setAdding(false);
    }
  }

  // ── 1-Click Toggle Session (Morning <-> Evening) ──────────────────────────
  async function handleToggleSession(place) {
    const nextSession = place.session === "evening" ? "morning" : "evening";
    setTogglingId(place.id);
    // Optimistic update
    setPlaces((prev) =>
      prev.map((p) => (p.id === place.id ? { ...p, session: nextSession } : p))
    );
    try {
      await updatePlaceSession(place.id, nextSession);
      const label = nextSession === "evening" ? (t("places.evening") || "மாலை") : (t("places.morning") || "காலை");
      toast.success(`${place.name} → ${label}`);
    } catch (err) {
      console.error("Failed to toggle session:", err);
      toast.error("Failed to update session.");
      await loadPlaces();
    } finally {
      setTogglingId(null);
    }
  }

  // ── Edit ─────────────────────────────────────────────────────────────────
  function startEdit(place) {
    setEditingId(place.id);
    setEditName(place.name);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName("");
  }

  async function commitEdit(place) {
    const name = editName.trim();
    if (!name) {
      toast.error("Place name cannot be empty.");
      return;
    }
    if (name === place.name) {
      cancelEdit();
      return;
    }
    setSaving(true);
    try {
      await updatePlace(place.id, { name });
      toast.success("Place renamed.");
      cancelEdit();
      await loadPlaces();
    } catch (err) {
      toast.error(err.response?.data?.detail || "Failed to rename place.");
    } finally {
      setSaving(false);
    }
  }

  // ── Move Up / Down Single Steps ──────────────────────────────────────────
  async function moveUp(index) {
    if (index === 0) return;
    const updated = [...places];
    [updated[index - 1], updated[index]] = [updated[index], updated[index - 1]];
    setPlaces(updated);
    await persistOrder(updated);
  }

  async function moveDown(index) {
    if (index === places.length - 1) return;
    const updated = [...places];
    [updated[index], updated[index + 1]] = [updated[index + 1], updated[index]];
    setPlaces(updated);
    await persistOrder(updated);
  }

  // ── Move to Exact Position (Direct Shuffle) ───────────────────────────────
  function openMoveModal(place, index) {
    setMoveModalPlace({ ...place, currentIndex: index });
    setTargetPos(String(index + 1));
  }

  async function handleMoveToPosition(customTarget) {
    if (!moveModalPlace) return;
    const fromIdx = moveModalPlace.currentIndex;
    const dest = customTarget !== undefined ? customTarget : parseInt(targetPos, 10);

    if (isNaN(dest) || dest < 1 || dest > places.length) {
      toast.error(`Please enter a valid position between 1 and ${places.length}`);
      return;
    }

    const toIdx = dest - 1;
    if (fromIdx === toIdx) {
      setMoveModalPlace(null);
      return;
    }

    const updated = [...places];
    const [moved] = updated.splice(fromIdx, 1);
    updated.splice(toIdx, 0, moved);

    setPlaces(updated);
    setMoveModalPlace(null);
    await persistOrder(updated);
    toast.success(`"${moved.name}" ➔ #${dest}-க்கு நகர்த்தப்பட்டது!`);
  }

  // ── Desktop Drag and Drop ────────────────────────────────────────────────
  const handleDragStart = (e, index) => {
    e.dataTransfer.setData("text/plain", String(index));
    e.dataTransfer.effectAllowed = "move";
    setDraggedIdx(index);
  };

  const handleDragOver = (e, index) => {
    e.preventDefault();
    if (draggedIdx === null || draggedIdx === index) return;
    setDragOverIdx(index);

    // Live array shuffle during drag
    setPlaces((prev) => {
      const updated = [...prev];
      const [item] = updated.splice(draggedIdx, 1);
      updated.splice(index, 0, item);
      setDraggedIdx(index);
      return updated;
    });
  };

  const handleDragEnd = async () => {
    setDraggedIdx(null);
    setDragOverIdx(null);
    await persistOrder(places);
  };

  // ── Mobile Touch Drag ────────────────────────────────────────────────────
  const handleTouchStart = (e, index) => {
    touchCurrentIdx.current = index;
    setDraggedIdx(index);
    setIsTouchDragging(true);
  };

  const handleTouchMove = (e) => {
    if (touchCurrentIdx.current === null) return;
    const touch = e.touches[0];
    const elem = document.elementFromPoint(touch.clientX, touch.clientY);
    const row = elem?.closest("[data-place-index]");

    if (row) {
      const targetIndex = parseInt(row.getAttribute("data-place-index"), 10);
      if (!isNaN(targetIndex) && targetIndex !== touchCurrentIdx.current) {
        setPlaces((prev) => {
          const updated = [...prev];
          const [moved] = updated.splice(touchCurrentIdx.current, 1);
          updated.splice(targetIndex, 0, moved);
          touchCurrentIdx.current = targetIndex;
          setDraggedIdx(targetIndex);
          return updated;
        });
      }
    }
  };

  const handleTouchEnd = async () => {
    if (touchCurrentIdx.current !== null) {
      touchCurrentIdx.current = null;
      setDraggedIdx(null);
      setIsTouchDragging(false);
      await persistOrder(places);
    }
  };

  // ── Delete ────────────────────────────────────────────────────────────────
  async function handleDelete(place) {
    const confirmed = window.confirm(
      `Delete "${place.name}"? This will fail if any customers are assigned to this place.`
    );
    if (!confirmed) return;
    setSaving(true);
    try {
      await deletePlace(place.id);
      toast.success(`"${place.name}" deleted.`);
      await loadPlaces();
    } catch (err) {
      toast.error(err.response?.data?.detail || "Cannot delete place.");
    } finally {
      setSaving(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="w-full max-w-2xl mx-auto pb-12">
      <PageHeader
        eyebrow={t("fieldwork.management", "Management")}
        title={t("places.title")}
        subtitle={t("places.subtitle")}
      />

      {/* Add new place */}
      <div className="fw-card p-4 sm:p-5 mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <label className="text-[11px] uppercase tracking-wider font-semibold text-[#C1CCDC]">
            {t("places.add_place")}
          </label>
          <div className="inline-flex p-0.5 rounded-full bg-[#142439] border border-[#2B3D52] text-xs">
            <button
              type="button"
              onClick={() => setNewSession("morning")}
              className={`px-3 py-1 rounded-full font-semibold transition flex items-center gap-1 cursor-pointer ${
                newSession === "morning"
                  ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/70"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA] border border-transparent"
              }`}
            >
              <span>🌅</span>
              <span>{t("places.morning")}</span>
            </button>
            <button
              type="button"
              onClick={() => setNewSession("evening")}
              className={`px-3 py-1 rounded-full font-semibold transition flex items-center gap-1 cursor-pointer ${
                newSession === "evening"
                  ? "bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/70"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA] border border-transparent"
              }`}
            >
              <span>🌇</span>
              <span>{t("places.evening")}</span>
            </button>
          </div>
        </div>

        <div className="flex gap-2 sm:gap-3">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder={t("places.search_placeholder")}
            className="fw-field min-w-0 flex-1 px-3.5 py-2.5 text-sm min-h-[44px]"
          />
          <button
            type="button"
            onClick={handleAdd}
            disabled={adding || !newName.trim() || !hasLoaded || Boolean(loadError)}
            className="fw-btn-gold shrink-0 flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm min-h-[44px] cursor-pointer"
          >
            <FiPlus size={17} />
            <span>{adding ? t("common.loading") : t("places.save")}</span>
          </button>
        </div>
      </div>

      {/* Reorder Hint Strip */}
      <div className="bg-[#182434] border border-[#40516A] rounded-xl px-3.5 py-2.5 mb-4 flex items-center justify-between gap-3 text-xs text-[#C1CCDC]">
        <span>{t("places.drag_hint")}</span>
        {saving && (
          <span className="shrink-0 px-2 py-0.5 rounded-full bg-[#2D3A4A] text-[#F0C979] border border-[#635C40]/60 text-[11px] font-medium">
            {t("places.saving_order")}
          </span>
        )}
      </div>

      {/* Stale warning banner if refresh fails after initial valid load */}
      {loadError && hasLoaded && (
        <div
          role="alert"
          className="rounded-xl border border-[#635C40] bg-[#2E281B] px-4 py-3 mb-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[#F5C478]"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <FiAlertCircle size={15} className="shrink-0" />
            <span>{t("places.stale_warning", "Could not refresh. Showing last loaded places.")}</span>
          </span>
          <button
            type="button"
            onClick={() => loadPlaces(true)}
            className="fw-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer shrink-0"
          >
            {t("places.retry", "Retry")}
          </button>
        </div>
      )}

      {/* Places list */}
      <div className="fw-card overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#2B3D52] bg-[#142439] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <FiMapPin size={15} className="text-[#F0C979] shrink-0" />
            <span className="text-xs font-semibold uppercase tracking-wider text-[#F5F7FA]">
              {t("places.priority")}
            </span>
          </div>

          <div className="inline-flex p-0.5 rounded-full bg-[#182434] border border-[#2B3D52] text-xs">
            <button
              type="button"
              onClick={() => setFilterSession("all")}
              className={`px-2.5 py-1 rounded-full font-semibold transition cursor-pointer tabular-nums ${
                filterSession === "all"
                  ? "bg-[#2D3A4A] text-[#F0C979]"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA]"
              }`}
            >
              {t("places.all_sessions")} ({!hasLoaded && loadError ? "—" : places.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterSession("morning")}
              className={`px-2.5 py-1 rounded-full font-semibold transition cursor-pointer tabular-nums ${
                filterSession === "morning"
                  ? "bg-[#2D3A4A] text-[#F0C979]"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA]"
              }`}
            >
              {t("places.morning")} ({!hasLoaded && loadError ? "—" : places.filter((p) => (p.session || "morning") === "morning").length})
            </button>
            <button
              type="button"
              onClick={() => setFilterSession("evening")}
              className={`px-2.5 py-1 rounded-full font-semibold transition cursor-pointer tabular-nums ${
                filterSession === "evening"
                  ? "bg-[#2D3A4A] text-[#F0C979]"
                  : "text-[#C1CCDC] hover:text-[#F5F7FA]"
              }`}
            >
              {t("places.evening")} ({!hasLoaded && loadError ? "—" : places.filter((p) => p.session === "evening").length})
            </button>
          </div>
        </div>

        {loading && !hasLoaded ? (
          <div className="flex items-center gap-3 text-[#C1CCDC] text-sm py-8 px-5">
            <div className="w-5 h-5 border-2 border-[#F0C979] border-t-transparent rounded-full animate-spin" />
            {t("common.loading")}
          </div>
        ) : loadError && !hasLoaded ? (
          <div className="px-5 py-10 text-center space-y-3" role="alert">
            <FiAlertCircle size={28} className="mx-auto text-[#F09B95]" />
            <p className="text-[#F09B95] text-sm font-medium">
              {t("places.load_failed", "Failed to load places. Please check your connection and retry.")}
            </p>
            <button
              type="button"
              onClick={() => loadPlaces(true)}
              className="fw-btn-secondary px-4 py-2 rounded-xl text-sm cursor-pointer"
            >
              {t("places.retry", "Retry")}
            </button>
          </div>
        ) : places.length === 0 ? (
          <div className="px-5 py-8 text-center text-[#92A5BD] text-sm">
            No places yet. Add the first one above.
          </div>
        ) : (
          (() => {
            const displayedPlaces = places.filter((p) =>
              filterSession === "all" ? true : (p.session || "morning") === filterSession
            );

            if (displayedPlaces.length === 0) {
              return (
                <div className="px-5 py-8 text-center text-[#92A5BD] text-sm">
                  {filterSession === "evening"
                    ? `${t("places.evening")} - ஊர்கள் ஏதும் ஒதுக்கப்படவில்லை`
                    : `${t("places.morning")} - ஊர்கள் ஏதும் ஒதுக்கப்படவில்லை`}
                </div>
              );
            }

            return (
              <ul
                className="divide-y divide-[#2B3D52]"
                onTouchMove={filterSession === "all" ? handleTouchMove : undefined}
                onTouchEnd={filterSession === "all" ? handleTouchEnd : undefined}
              >
                {displayedPlaces.map((place) => {
                  const fullIdx = places.findIndex((p) => p.id === place.id);
                  const isBeingDragged = draggedIdx === fullIdx;

                  return (
                    <li
                      key={place.id}
                      data-place-index={fullIdx}
                      draggable={filterSession === "all" && editingId !== place.id}
                      onDragStart={(e) => handleDragStart(e, fullIdx)}
                      onDragOver={(e) => handleDragOver(e, fullIdx)}
                      onDragEnd={handleDragEnd}
                      className={`flex items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3 min-w-0 transition select-none ${
                        isBeingDragged
                          ? "bg-[#2D3A4A] border-y-2 border-[#F0C979] z-20"
                          : "hover:bg-[#223347]/60"
                      }`}
                    >
                      <div
                        onTouchStart={(e) => filterSession === "all" && handleTouchStart(e, fullIdx)}
                        title={filterSession === "all" ? t("places.drag_hint") : t("places.all_sessions")}
                        className={`p-1 -ml-1 rounded-lg shrink-0 transition-colors ${
                          filterSession === "all"
                            ? "cursor-grab active:cursor-grabbing text-[#92A5BD] hover:text-[#F0C979] touch-none"
                            : "text-[#2B3D52] cursor-not-allowed"
                        }`}
                      >
                        <GripVertical size={18} />
                      </div>

                      <button
                        type="button"
                        onClick={() => openMoveModal(place, fullIdx)}
                        title={`${t("places.move_to")} (Click to move anywhere)`}
                        className="min-w-[30px] h-7 px-1.5 rounded-lg bg-[#142439] hover:bg-[#2D3A4A] border border-[#40516A] text-[#F0C979] font-bold text-xs flex items-center justify-center shrink-0 tabular-nums cursor-pointer"
                      >
                        {fullIdx + 1}
                      </button>

                      {editingId === place.id ? (
                        <input
                          autoFocus
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitEdit(place);
                            if (e.key === "Escape") cancelEdit();
                          }}
                          className="fw-field min-w-0 flex-1 px-2.5 py-1.5 text-sm"
                        />
                      ) : (
                        <span
                          onClick={() => openMoveModal(place, fullIdx)}
                          className="min-w-0 flex-1 text-[#F5F7FA] font-medium text-sm truncate cursor-pointer hover:text-[#F0C979] transition"
                          title={place.name}
                        >
                          {place.name}
                        </span>
                      )}

                      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSession(place);
                          }}
                          disabled={togglingId === place.id}
                          title={place.session === "evening" ? t("places.switch_to_morning") : t("places.switch_to_evening")}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition flex items-center gap-1 shrink-0 border cursor-pointer ${
                            place.session === "evening"
                              ? "bg-[#352B1E] text-[#F5C478] border-[#635C40]/60"
                              : "bg-[#2D3A4A] text-[#92DDBA] border-[#40516A]"
                          }`}
                        >
                          <span>{place.session === "evening" ? "🌇" : "🌅"}</span>
                          <span className="hidden sm:inline">{place.session === "evening" ? t("places.evening") : t("places.morning")}</span>
                        </button>

                        {editingId === place.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => commitEdit(place)}
                              disabled={saving}
                              title="Save name"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-[#92DDBA] hover:bg-[#2D3A4A] transition cursor-pointer"
                            >
                              <FiCheck size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              title="Cancel"
                              className="w-7 h-7 flex items-center justify-center rounded-lg text-[#C1CCDC] hover:bg-[#142439] transition cursor-pointer"
                            >
                              <FiX size={14} />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEdit(place)}
                            title="Rename"
                            className="w-7 h-7 flex items-center justify-center rounded-lg text-[#C1CCDC] hover:text-[#F5F7FA] hover:bg-[#2D3A4A] transition cursor-pointer"
                          >
                            <FiEdit2 size={13} />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openMoveModal(place, fullIdx)}
                          title={t("places.move_to")}
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#F0C979] hover:bg-[#2D3A4A] transition cursor-pointer"
                        >
                          <FiCornerDownRight size={13} />
                        </button>

                        <button
                          type="button"
                          onClick={() => moveUp(fullIdx)}
                          disabled={fullIdx === 0 || saving}
                          title="Move up 1"
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#C1CCDC] hover:bg-[#2D3A4A] disabled:opacity-25 transition cursor-pointer"
                        >
                          <FiArrowUp size={13} />
                        </button>

                        <button
                          type="button"
                          onClick={() => moveDown(fullIdx)}
                          disabled={fullIdx === places.length - 1 || saving}
                          title="Move down 1"
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#C1CCDC] hover:bg-[#2D3A4A] disabled:opacity-25 transition cursor-pointer"
                        >
                          <FiArrowDown size={13} />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDelete(place)}
                          disabled={saving}
                          title="Delete"
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#92A5BD] hover:text-[#F09B95] hover:bg-[#3B2329] disabled:opacity-25 transition cursor-pointer"
                        >
                          <FiTrash2 size={13} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            );
          })()
        )}
      </div>

      {/* ── Direct "Move to Position" Modal ────────────────────────────── */}
      {moveModalPlace && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-center justify-center z-50 p-4">
          <div className="bg-[#101A2A] border border-[#40516A] rounded-[20px] p-5 sm:p-6 w-full max-w-sm shadow-2xl relative">
            <button
              type="button"
              onClick={() => setMoveModalPlace(null)}
              className="absolute right-4 top-4 text-[#C1CCDC] hover:text-[#F5F7FA] p-1 cursor-pointer"
            >
              ✕
            </button>

            <div className="flex items-center gap-2 mb-2 text-[#F0C979] text-xs font-semibold uppercase tracking-wider">
              <FiMapPin size={14} />
              <span>{t("places.move_to")}</span>
            </div>

            <h3 className="text-xl font-semibold text-[#F5F7FA] mb-1 truncate">
              {moveModalPlace.name}
            </h3>

            <p className="text-xs text-[#C1CCDC] mb-4">
              தற்போதைய வரிசை:{" "}
              <strong className="text-[#F0C979] font-bold">
                #{moveModalPlace.currentIndex + 1}
              </strong>{" "}
              (மொத்தம்: {places.length} ஊர்கள்)
            </p>

            <div className="grid grid-cols-2 gap-2 mb-4">
              <button
                type="button"
                onClick={() => handleMoveToPosition(1)}
                className="fw-btn-secondary px-3 py-2 rounded-xl text-xs text-center cursor-pointer"
              >
                {t("places.top")}
              </button>

              <button
                type="button"
                onClick={() => handleMoveToPosition(places.length)}
                className="fw-btn-secondary px-3 py-2 rounded-xl text-xs text-center cursor-pointer"
              >
                {t("places.bottom")}
              </button>

              {moveModalPlace.currentIndex >= 5 && (
                <button
                  type="button"
                  onClick={() => handleMoveToPosition(moveModalPlace.currentIndex + 1 - 5)}
                  className="fw-btn-secondary px-3 py-2 rounded-xl text-xs cursor-pointer"
                >
                  5 இடங்கள் மேலே
                </button>
              )}

              {moveModalPlace.currentIndex <= places.length - 6 && (
                <button
                  type="button"
                  onClick={() => handleMoveToPosition(moveModalPlace.currentIndex + 1 + 5)}
                  className="fw-btn-secondary px-3 py-2 rounded-xl text-xs cursor-pointer"
                >
                  5 இடங்கள் கீழே
                </button>
              )}
            </div>

            <label className="block text-[11px] uppercase tracking-wider font-semibold text-[#C1CCDC] mb-1.5">
              {t("places.move_to_position")} (1 - {places.length})
            </label>

            <div className="flex gap-2 mb-5">
              <input
                type="number"
                min="1"
                max={places.length}
                autoFocus
                value={targetPos}
                onChange={(e) => setTargetPos(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleMoveToPosition()}
                placeholder="2"
                className="fw-field w-full px-4 py-2.5 font-bold text-base text-center tabular-nums"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveModalPlace(null)}
                className="fw-btn-secondary px-4 py-2.5 rounded-xl text-sm cursor-pointer"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={() => handleMoveToPosition()}
                className="fw-btn-gold px-5 py-2.5 rounded-xl text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <span>{t("places.move")}</span>
                <span>→</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default PlaceManagement;
