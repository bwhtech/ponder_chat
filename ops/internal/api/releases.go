package api

import (
	"errors"
	"net/http"

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
	"github.com/bwhtech/ponder_chat/ops/internal/release"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// releaseObserver lets GET /api/releases refresh the update cache for free.
type releaseObserver interface {
	Observe(list *release.ReleaseList)
}

func (h *Handler) listReleases(w http.ResponseWriter, r *http.Request) {
	list, err := h.d.Releases.ListReleases(r.Context())
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	if o, ok := h.d.Updates.(releaseObserver); ok {
		o.Observe(list)
	}
	writeJSON(w, http.StatusOK, list)
}

func (h *Handler) deploy(w http.ResponseWriter, r *http.Request) {
	var req release.DeployRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Version == "" {
		writeError(w, http.StatusBadRequest, "version is required")
		return
	}
	run, err := h.d.Releases.StartDeploy(r.Context(), auth.ActorFromContext(r.Context()), req)
	if !h.deployError(w, r, err) {
		writeJSON(w, http.StatusAccepted, map[string]any{"deployRun": run})
	}
}

type rollbackRequest struct {
	ReleaseName string `json:"releaseName"`
}

func (h *Handler) rollback(w http.ResponseWriter, r *http.Request) {
	var req rollbackRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	run, err := h.d.Releases.Rollback(r.Context(), auth.ActorFromContext(r.Context()), req.ReleaseName)
	if h.deployError(w, r, err) {
		return
	}
	// An empty releaseName means "the previous release"; name it by the
	// version the run goes to.
	target := req.ReleaseName
	if target == "" {
		target = run.ToVersion
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"deployRun":        run,
		"migrationWarning": h.d.Releases.MigrationWarning(r.Context(), target),
	})
}

type selfUpdateRequest struct {
	Version string `json:"version"`
}

func (h *Handler) selfUpdate(w http.ResponseWriter, r *http.Request) {
	var req selfUpdateRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Version == "" {
		writeError(w, http.StatusBadRequest, "version is required")
		return
	}
	run, err := h.d.Releases.SelfUpdate(r.Context(), auth.ActorFromContext(r.Context()), req.Version)
	if !h.deployError(w, r, err) {
		writeJSON(w, http.StatusAccepted, map[string]any{"deployRun": run})
	}
}

// deployError answers a failed deploy, rollback or self-update start and
// reports whether there was one.
func (h *Handler) deployError(w http.ResponseWriter, r *http.Request, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, release.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, store.ErrDeployInProgress):
		writeError(w, http.StatusConflict, err.Error())
	default:
		h.internalError(w, r, err)
	}
	return true
}

func (h *Handler) listDeploys(w http.ResponseWriter, r *http.Request) {
	limit, err := queryInt(r, "limit", 50, 1, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	runs, err := h.d.Store.ListDeployRuns(r.Context(), limit)
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deploys": nonNil(runs)})
}
