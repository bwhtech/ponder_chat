package release

import (
	"context"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/store"
)

// Subscribe streams snapshots of the running deploy with deployID: the
// current one at once, then one per change. The channel closes when the
// deploy finishes (after its final snapshot) or when cancel is called. For a
// deploy that is not running, the channel is already closed: read the final
// state from the store.
func (m *Manager) Subscribe(deployID string) (<-chan store.DeployRun, func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ch := make(chan store.DeployRun, 16)
	latest, running := m.latest[deployID]
	if !running {
		close(ch)
		return ch, func() {}
	}
	ch <- latest
	id := m.nextSub
	m.nextSub++
	if m.subs[deployID] == nil {
		m.subs[deployID] = map[int]chan store.DeployRun{}
	}
	m.subs[deployID][id] = ch
	cancel := func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if c, ok := m.subs[deployID][id]; ok {
			delete(m.subs[deployID], id)
			close(c)
		}
	}
	return ch, cancel
}

// publish sends run to its subscribers without blocking: a slow subscriber
// loses its oldest snapshot, never the newest. With final, subscribers are
// closed and the run is forgotten.
func (m *Manager) publish(run store.DeployRun, final bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, ch := range m.subs[run.ID] {
		snapshot := cloneRun(run)
		select {
		case ch <- snapshot:
		default:
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- snapshot:
			default:
			}
		}
	}
	if final {
		for _, ch := range m.subs[run.ID] {
			close(ch)
		}
		delete(m.subs, run.ID)
		delete(m.latest, run.ID)
		return
	}
	m.latest[run.ID] = cloneRun(run)
}

func cloneRun(run store.DeployRun) store.DeployRun {
	run.Steps = append([]store.DeployStep(nil), run.Steps...)
	return run
}

// tracker records one deploy run's progress: every change is saved to
// ops.db and broadcast to subscribers.
type tracker struct {
	m   *Manager
	ctx context.Context
	run store.DeployRun
}

func (m *Manager) newTracker(ctx context.Context, run store.DeployRun) *tracker {
	t := &tracker{m: m, ctx: ctx, run: run}
	m.publish(run, false)
	return t
}

func (t *tracker) snapshot() store.DeployRun { return cloneRun(t.run) }

func (t *tracker) step(name string) *store.DeployStep {
	for i := range t.run.Steps {
		if t.run.Steps[i].Name == name {
			return &t.run.Steps[i]
		}
	}
	t.run.Steps = append(t.run.Steps, store.DeployStep{Name: name, Status: store.StepPending})
	return &t.run.Steps[len(t.run.Steps)-1]
}

func (t *tracker) now() *time.Time {
	now := t.m.opts.Now().UTC()
	return &now
}

func (t *tracker) start(name, message string) {
	s := t.step(name)
	s.Status, s.Message, s.StartedAt, s.FinishedAt = store.StepRunning, message, t.now(), nil
	t.save(false)
}

// progress updates a running step's message (drain countdown, health polls).
func (t *tracker) progress(name, message string) {
	t.step(name).Message = message
	t.save(false)
}

func (t *tracker) end(name, status, message string) {
	s := t.step(name)
	if s.StartedAt == nil {
		s.StartedAt = t.now()
	}
	s.Status, s.Message, s.FinishedAt = status, message, t.now()
	t.save(false)
}

func (t *tracker) ok(name, message string)   { t.end(name, store.StepOK, message) }
func (t *tracker) fail(name, message string) { t.end(name, store.StepFailed, message) }
func (t *tracker) skip(name, message string) { t.end(name, store.StepSkipped, message) }

// finish marks pending steps skipped and closes the run with status.
func (t *tracker) finish(status, errMessage string) {
	for i := range t.run.Steps {
		if t.run.Steps[i].Status == store.StepPending {
			t.run.Steps[i].Status = store.StepSkipped
		}
	}
	t.run.Status, t.run.Error, t.run.FinishedAt = status, errMessage, t.now()
	t.save(true)
}

func (t *tracker) save(final bool) {
	if err := t.m.opts.Store.UpdateDeployRun(t.ctx, t.run); err != nil {
		t.m.log.Error("save deploy run", "id", t.run.ID, "err", err)
	}
	t.m.publish(t.run, final)
}
