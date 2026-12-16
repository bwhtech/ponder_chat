package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/backup"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

func (h *Handler) listBackups(w http.ResponseWriter, r *http.Request) {
	inv, err := h.d.Backups.ListBackups(r.Context())
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, inv)
}

func (h *Handler) runBackup(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	version := h.d.PonderVersion(ctx)
	cancel()
	run, err := h.d.Backups.StartRun(r.Context(), store.TriggerManual, version)
	switch {
	case errors.Is(err, backup.ErrBusy):
		writeError(w, http.StatusConflict, err.Error())
	case err != nil:
		h.internalError(w, r, err)
	default:
		writeJSON(w, http.StatusAccepted, map[string]any{"run": run})
	}
}

type restoreTestRequest struct {
	Source string `json:"source"`
}

func (h *Handler) restoreTest(w http.ResponseWriter, r *http.Request) {
	var req restoreTestRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	test, err := h.d.Backups.StartRestoreTest(r.Context(), req.Source)
	switch {
	case errors.Is(err, backup.ErrRestoreBusy):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, backup.ErrInvalidSource):
		writeError(w, http.StatusBadRequest, err.Error())
	case err != nil:
		h.internalError(w, r, err)
	default:
		writeJSON(w, http.StatusAccepted, map[string]any{"test": test})
	}
}
