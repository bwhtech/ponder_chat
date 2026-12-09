package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/logs"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// sse writes Server-Sent Events.
type sse struct {
	w  http.ResponseWriter
	rc *http.ResponseController
}

// startSSE sends the event-stream headers. Long streams must outlive the
// server's WriteTimeout, so the write deadline is cleared.
func startSSE(w http.ResponseWriter) *sse {
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	s := &sse{w: w, rc: rc}
	_ = s.flush()
	return s
}

func (s *sse) event(name string, data any) error {
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", name, b); err != nil {
		return err
	}
	return s.flush()
}

func (s *sse) comment(text string) error {
	if _, err := fmt.Fprintf(s.w, ": %s\n\n", text); err != nil {
		return err
	}
	return s.flush()
}

func (s *sse) flush() error {
	err := s.rc.Flush()
	if errors.Is(err, http.ErrNotSupported) {
		return nil
	}
	return err
}

// streamContext ends when the client goes away or the server shuts down.
func (h *Handler) streamContext(r *http.Request) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(r.Context())
	go func() {
		select {
		case <-h.closing:
			cancel()
		case <-ctx.Done():
		}
	}()
	return ctx, cancel
}

func terminal(status string) bool {
	switch status {
	case store.StatusOK, store.StatusFailed, store.StatusRolledBack:
		return true
	}
	return false
}

// deployStream sends the deploy's current state as "step", then every
// change as "step", and its final state as "done".
func (h *Handler) deployStream(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	run, err := h.d.Store.GetDeployRun(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no such deploy")
		return
	}
	if err != nil {
		h.internalError(w, r, err)
		return
	}
	ctx, cancel := h.streamContext(r)
	defer cancel()

	s := startSSE(w)
	if terminal(run.Status) {
		_ = s.event("step", run)
		_ = s.event("done", run)
		return
	}
	// Subscribe before sending, so no change between the read and the
	// subscription is lost: the channel starts with the latest snapshot.
	updates, unsubscribe := h.d.Releases.Subscribe(id)
	defer unsubscribe()
	if err := s.event("step", run); err != nil {
		return
	}
	keepAlive := time.NewTicker(h.d.KeepAlive)
	defer keepAlive.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-keepAlive.C:
			if err := s.comment("keepalive"); err != nil {
				return
			}
		case snap, ok := <-updates:
			if !ok {
				// Finished (or not running in this process): the store has
				// the final state.
				final, err := h.d.Store.GetDeployRun(context.WithoutCancel(ctx), id)
				if err != nil {
					final = run
				}
				_ = s.event("done", final)
				return
			}
			run = snap
			if err := s.event("step", snap); err != nil {
				return
			}
			if terminal(snap.Status) {
				_ = s.event("done", snap)
				return
			}
		}
	}
}

// maxLogLines caps ?lines= for the log stream.
const maxLogLines = 1000

// logStream follows journalctl for one unit: "log" events, ": keepalive"
// comments, and "done" if journalctl ends.
func (h *Handler) logStream(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	unit := q.Get("unit")
	if unit == "" {
		unit = "ponder-chat"
	}
	lines, err := queryInt(r, "lines", logs.DefaultLines, 1, maxLogLines)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := h.streamContext(r)
	defer cancel()
	entries, err := h.d.Logs.Stream(ctx, logs.StreamOptions{Unit: unit, Lines: lines, Priority: q.Get("priority"), Follow: true})
	switch {
	case errors.Is(err, logs.ErrInvalidUnit), errors.Is(err, logs.ErrInvalidPriority):
		writeError(w, http.StatusBadRequest, err.Error())
		return
	case err != nil:
		h.internalError(w, r, err)
		return
	}

	s := startSSE(w)
	keepAlive := time.NewTicker(h.d.KeepAlive)
	defer keepAlive.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-keepAlive.C:
			if err := s.comment("keepalive"); err != nil {
				return
			}
		case entry, ok := <-entries:
			if !ok {
				_ = s.event("done", map[string]string{"unit": unit})
				return
			}
			if err := s.event("log", entry); err != nil {
				return
			}
		}
	}
}
