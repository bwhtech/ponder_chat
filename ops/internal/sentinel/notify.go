package sentinel

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ntfy priorities.
const (
	PriorityHigh    = "high"
	PriorityDefault = "default"
	PriorityLow     = "low"
)

// ErrNotifyNotConfigured is returned by Notify when sentinel.notify_url is
// empty: the alert goes to the log and the event table only.
var ErrNotifyNotConfigured = errors.New("sentinel: no notify_url configured")

// Notifier sends one alert.
type Notifier interface {
	Notify(ctx context.Context, title, message, priority string) error
}

// Ntfy posts alerts to an ntfy topic URL, as sentinel.sh did with curl.
type Ntfy struct {
	URL    string
	Client *http.Client
}

// Notify posts message with Title, Priority and "Tags: ponder-chat" headers.
func (n *Ntfy) Notify(ctx context.Context, title, message, priority string) error {
	if n == nil || n.URL == "" {
		return ErrNotifyNotConfigured
	}
	client := n.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.URL, strings.NewReader(message))
	if err != nil {
		return fmt.Errorf("ntfy: %w", err)
	}
	req.Header.Set("Title", title)
	req.Header.Set("Priority", priority)
	req.Header.Set("Tags", "ponder-chat")
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("ntfy: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("ntfy: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}
