package backup

import (
	"bytes"
	"context"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

// Dumper makes and checks a custom-format Postgres dump.
type Dumper interface {
	Dump(ctx context.Context, dsn, outPath string) error
	Verify(ctx context.Context, dumpPath string) error
}

// PGDumper runs pg_dump and pg_restore from PATH (or the set paths).
type PGDumper struct {
	PgDumpPath    string
	PgRestorePath string
}

// Dump runs pg_dump -Fc --no-owner --no-acl. The password moves from the
// DSN to PGPASSWORD so it never shows in the process list or in errors.
func (d PGDumper) Dump(ctx context.Context, dsn, outPath string) error {
	cmd := exec.CommandContext(ctx, orDefault(d.PgDumpPath, "pg_dump"), pgDumpArgs(dsn, outPath)...)
	_, password := splitDSNPassword(dsn)
	cmd.Env = os.Environ()
	if password != "" {
		cmd.Env = append(cmd.Env, "PGPASSWORD="+password)
	}
	return runQuiet(cmd, "pg_dump", password)
}

// Verify runs pg_restore --list to prove the archive is readable.
func (d PGDumper) Verify(ctx context.Context, dumpPath string) error {
	cmd := exec.CommandContext(ctx, orDefault(d.PgRestorePath, "pg_restore"), "--list", dumpPath)
	return runQuiet(cmd, "pg_restore --list", "")
}

func pgDumpArgs(dsn, outPath string) []string {
	clean, _ := splitDSNPassword(dsn)
	return []string{"-Fc", "--no-owner", "--no-acl", "-f", outPath, "-d", clean}
}

var keywordPassword = regexp.MustCompile(`(?:^|\s)password\s*=\s*('(?:[^'\\]|\\.)*'|\S+)`)

// splitDSNPassword returns dsn without its password, and the password.
// It handles URL DSNs (postgres://u:pw@h/db) and keyword DSNs
// (host=h password=pw).
func splitDSNPassword(dsn string) (clean, password string) {
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		u, err := url.Parse(dsn)
		if err != nil || u.User == nil {
			return dsn, ""
		}
		password, _ = u.User.Password()
		u.User = url.User(u.User.Username())
		return u.String(), password
	}
	m := keywordPassword.FindStringSubmatchIndex(dsn)
	if m == nil {
		return dsn, ""
	}
	password = strings.Trim(dsn[m[2]:m[3]], "'")
	password = strings.ReplaceAll(password, `\'`, `'`)
	clean = strings.TrimSpace(strings.TrimRight(dsn[:m[0]], " ") + " " + strings.TrimLeft(dsn[m[1]:], " "))
	return clean, password
}

// runQuiet runs cmd and folds stderr into the error, minus any secret.
func runQuiet(cmd *exec.Cmd, name, secret string) error {
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if secret != "" {
			msg = strings.ReplaceAll(msg, secret, "***")
		}
		return fmt.Errorf("backup: %s: %w: %s", name, err, truncate(msg, 500))
	}
	return nil
}

func orDefault(s, def string) string {
	if s == "" {
		return def
	}
	return s
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
