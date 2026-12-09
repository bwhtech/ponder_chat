package backup

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"

	"filippo.io/age"
)

// encrypted is the result of encrypting a dump.
type encrypted struct {
	path   string
	size   int64
	sha256 string
}

// parseRecipients parses age X25519 public keys (age1...).
func parseRecipients(keys []string) ([]age.Recipient, error) {
	recipients := make([]age.Recipient, 0, len(keys))
	for _, k := range keys {
		r, err := age.ParseX25519Recipient(k)
		if err != nil {
			return nil, fmt.Errorf("backup: bad age recipient %q: %w", truncate(k, 12), err)
		}
		recipients = append(recipients, r)
	}
	if len(recipients) == 0 {
		return nil, errors.New("backup: no age recipients")
	}
	return recipients, nil
}

// encryptFile age-encrypts src into dst and returns dst's size and sha256.
func encryptFile(src, dst string, recipients []age.Recipient) (encrypted, error) {
	in, err := os.Open(src)
	if err != nil {
		return encrypted{}, fmt.Errorf("backup: open dump: %w", err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return encrypted{}, fmt.Errorf("backup: create encrypted dump: %w", err)
	}
	hash := sha256.New()
	counter := &countWriter{}
	w, err := age.Encrypt(io.MultiWriter(out, hash, counter), recipients...)
	if err == nil {
		_, err = io.Copy(w, in)
	}
	if err == nil {
		err = w.Close()
	}
	if err == nil {
		err = out.Sync()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(dst)
		return encrypted{}, fmt.Errorf("backup: encrypt dump: %w", err)
	}
	return encrypted{path: dst, size: counter.n, sha256: hex.EncodeToString(hash.Sum(nil))}, nil
}

type countWriter struct{ n int64 }

func (c *countWriter) Write(p []byte) (int, error) {
	c.n += int64(len(p))
	return len(p), nil
}
