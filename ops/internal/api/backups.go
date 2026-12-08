package api

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/url"
	"os"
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

type downloadRequest struct {
	Key           string `json:"key"`
	LocalFilename string `json:"localFilename"`
}

type downloadResponse struct {
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// downloadBackup returns a link to one backup: a presigned S3 URL for an
// offsite key, or the console's own stream URL for a local dump.
func (h *Handler) downloadBackup(w http.ResponseWriter, r *http.Request) {
	var req downloadRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	switch {
	case (req.Key == "") == (req.LocalFilename == ""):
		writeError(w, http.StatusBadRequest, "give either key or localFilename")
	case req.Key != "":
		link, expires, err := h.d.Backups.PresignDownload(r.Context(), req.Key)
		switch {
		case errors.Is(err, backup.ErrForeignKey), errors.Is(err, backup.ErrOffsiteDisabled):
			writeError(w, http.StatusBadRequest, err.Error())
		case err != nil:
			h.internalError(w, r, err)
		default:
			writeJSON(w, http.StatusOK, downloadResponse{URL: link, ExpiresAt: expires})
		}
	default:
		if _, err := h.d.Backups.LocalDumpPath(req.LocalFilename); err != nil {
			writeLocalDumpError(w, err)
			return
		}
		// The link is the authenticated stream route, so it does not expire
		// by itself; expiresAt keeps the S3 shape.
		writeJSON(w, http.StatusOK, downloadResponse{
			URL:       "/api/backups/local/" + url.PathEscape(req.LocalFilename),
			ExpiresAt: time.Now().UTC().Add(backup.PresignTTL),
		})
	}
}

// localBackup streams one local dump as an attachment. LocalDumpPath only
// accepts plain dump file names in backup.local_dir, never paths.
func (h *Handler) localBackup(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("filename")
	path, err := h.d.Backups.LocalDumpPath(name)
	if err != nil {
		writeLocalDumpError(w, err)
		return
	}
	f, err := os.Open(path)
	if err != nil {
		writeLocalDumpError(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	// A dump can take longer than the server's write timeout.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, name, info.ModTime(), f)
}

func writeLocalDumpError(w http.ResponseWriter, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, "no such local dump")
		return
	}
	writeError(w, http.StatusBadRequest, err.Error())
}
