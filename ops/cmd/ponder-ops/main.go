// Command ponder-ops is the Ponder Chat ops sidecar: backups, releases,
// health checks and logs behind one authenticated web console.
//
//	ponder-ops [--config path] [--listen addr] [--dev-web url|dir]
//	ponder-ops hash-password      # read a password, print its Argon2id hash
//	ponder-ops hash-token         # generate an API bearer token and its sha256
//	ponder-ops --version
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // sentinel time zones work without /usr/share/zoneinfo

	"golang.org/x/term"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bwhtech/ponder_chat/ops/internal/api"
	"github.com/bwhtech/ponder_chat/ops/internal/auth"
	"github.com/bwhtech/ponder_chat/ops/internal/backup"
	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/logs"
	"github.com/bwhtech/ponder_chat/ops/internal/release"
	"github.com/bwhtech/ponder_chat/ops/internal/sentinel"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/internal/sysinfo"
	"github.com/bwhtech/ponder_chat/ops/web"
)

// Build information, set by GoReleaser:
// -ldflags "-X main.version=... -X main.commit=... -X main.builtAt=...".
var (
	version = "dev"
	commit  = "unknown"
	builtAt = "unknown"
)

const defaultConfigPath = "/etc/ponder-ops/config.toml"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) > 0 {
		switch args[0] {
		case "hash-password":
			return cmdHashPassword(stdin, stdout, stderr)
		case "hash-token":
			return cmdHashToken(args[1:], stdin, stdout, stderr)
		}
	}

	flags := flag.NewFlagSet("ponder-ops", flag.ContinueOnError)
	flags.SetOutput(stderr)
	configPath := flags.String("config", envOr("PONDER_OPS_CONFIG", defaultConfigPath), "path to config.toml")
	listen := flags.String("listen", "", "override server.listen (host:port)")
	devWeb := flags.String("dev-web", "", "serve console pages from a Vite dev server URL (http://127.0.0.1:5173) or a built directory on disk")
	showVersion := flags.Bool("version", false, "print the version and exit")
	flags.Usage = func() {
		fmt.Fprintf(stderr, "Usage:\n  ponder-ops [flags]\n  ponder-ops hash-password\n  ponder-ops hash-token [--stdin]\n\nFlags:\n")
		flags.PrintDefaults()
	}
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(stderr, "unknown command %q\n", flags.Arg(0))
		flags.Usage()
		return 2
	}
	if *showVersion {
		fmt.Fprintf(stdout, "ponder-ops %s (commit %s, built %s)\n", version, commit, builtAt)
		return 0
	}

	logger := slog.New(slog.NewTextHandler(stderr, nil))
	if err := serve(ctx, logger, *configPath, *listen, *devWeb); err != nil {
		logger.Error("ponder-ops stopped", "error", err)
		return 1
	}
	return 0
}

func serve(ctx context.Context, logger *slog.Logger, configPath, listen, devWeb string) error {
	cfg, err := config.Load(configPath)
	if err != nil {
		return err
	}
	if listen != "" {
		cfg.Server.Listen = listen
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid config %s:\n%w", configPath, err)
	}

	if err := os.MkdirAll(cfg.Server.DataDir, 0o750); err != nil {
		return fmt.Errorf("create data dir: %w", err)
	}
	st, err := store.Open(filepath.Join(cfg.Server.DataDir, "ops.db"))
	if err != nil {
		return err
	}
	defer st.Close()
	if n, err := st.FailInterruptedRuns(ctx); err != nil {
		return err
	} else if n > 0 {
		logger.Warn("marked runs interrupted by the last shutdown as failed", "count", n)
	}

	authenticator, err := newAuthenticator(cfg)
	if err != nil {
		return err
	}

	app, err := wire(ctx, cfg, st, authenticator, logger, devWeb)
	if err != nil {
		return err
	}
	defer app.close()

	// Schedulers stop when runCtx ends: on a signal or a server error.
	runCtx, stopSchedulers := context.WithCancel(ctx)
	defer stopSchedulers()
	if err := app.backups.StartScheduler(runCtx); err != nil {
		return err
	}
	sentinelDone, err := app.sentinel.StartScheduler(runCtx)
	if err != nil {
		return err
	}

	srv := &http.Server{
		Handler:           app.handler,
		ReadHeaderTimeout: 10 * time.Second,
		// SSE streams and dump downloads clear their own write deadline.
		WriteTimeout:   2 * time.Minute,
		IdleTimeout:    2 * time.Minute,
		MaxHeaderBytes: 64 << 10,
		ErrorLog:       slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}
	srv.RegisterOnShutdown(app.handler.CloseStreams)
	ln, err := net.Listen("tcp", cfg.Server.Listen)
	if err != nil {
		stopSchedulers()
		<-sentinelDone
		return err
	}
	logger.Info("ponder-ops listening", "version", version, "commit", commit, "addr", ln.Addr().String(),
		"auth", authenticator.Mode(), "instance", cfg.Instance.ID)

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	var serveErr error
	select {
	case serveErr = <-errc:
	case <-ctx.Done():
	}
	logger.Info("shutting down")
	stopSchedulers()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if serveErr == nil {
		if err := srv.Shutdown(shutdownCtx); err != nil {
			serveErr = fmt.Errorf("shutdown: %w", err)
		} else if err := <-errc; err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr = err
		}
	}
	<-sentinelDone
	// A deploy, rollback or self-update writes ops.db until it ends; let it
	// finish before the store closes. systemd's stop timeout bounds this.
	logger.Info("waiting for running deploys")
	app.releases.Wait()
	app.updates.Wait()
	return serveErr
}

func newAuthenticator(cfg *config.Config) (*auth.Authenticator, error) {
	var opts []auth.Option
	if cfg.Auth.Mode == config.AuthModeToken {
		key, err := auth.LoadOrCreateSessionKey(filepath.Join(cfg.Server.DataDir, "session.key"))
		if err != nil {
			return nil, err
		}
		opts = append(opts, auth.WithSessionKey(key))
	}
	return auth.New(cfg.Auth, opts...)
}

// app holds the wired managers.
type app struct {
	handler  *api.Handler
	backups  *backup.Manager
	sentinel *sentinel.Sentinel
	releases *release.Manager
	updates  *api.UpdateChecker
	db       *pgxpool.Pool
}

func (a *app) close() {
	if a.db != nil {
		a.db.Close()
	}
}

// wire builds every manager and the HTTP handler.
func wire(ctx context.Context, cfg *config.Config, st *store.Store, authenticator *auth.Authenticator, logger *slog.Logger, devWeb string) (*app, error) {
	a := &app{}

	// Ponder Chat's database is optional: without ponder.db_dsn the
	// database parts of the overview and sentinel are skipped. The pool
	// connects lazily, so a down Postgres does not stop ponder-ops.
	collector := &sysinfo.Collector{Config: cfg}
	probes := &sentinel.SystemProbes{Config: cfg, Collector: collector}
	sentinelOpts := sentinel.Options{Config: cfg, Store: st, Probes: probes, Logger: logger.With("component", "sentinel")}
	if cfg.Ponder.DBDSN != "" {
		db, err := sysinfo.OpenDB(ctx, cfg.Ponder.DBDSN)
		if err != nil {
			return nil, err
		}
		a.db = db
		collector.DB = db
		sentinelOpts.DB = db
	} else {
		logger.Warn("ponder.db_dsn is not set: database checks and stats are off")
	}

	var err error
	if a.sentinel, err = sentinel.New(sentinelOpts); err != nil {
		a.close()
		return nil, err
	}

	backupOpts := backup.Options{
		InstanceID: cfg.Instance.ID,
		Backup:     cfg.Backup,
		DSN:        cfg.Ponder.DBDSN,
		Store:      st,
		Metadata:   backupMetadata(collector),
		OnResult:   reportBackupResult(a.sentinel, logger),
		Logger:     logger.With("component", "backup"),
	}
	if cfg.Backup.S3.Bucket != "" {
		client, err := backup.NewS3Client(ctx, cfg.Backup.S3)
		if err != nil {
			a.close()
			return nil, err
		}
		backupOpts.S3 = client
	}
	if a.backups, err = backup.New(backupOpts); err != nil {
		a.close()
		return nil, err
	}

	secret, err := cfg.ReadInternalSecret()
	if err != nil {
		logger.Warn("no Ponder Chat internal secret: drain and status calls will fail", "error", err)
	}
	a.releases, err = release.New(release.Options{
		RootDir:    cfg.Ponder.RootDir,
		Store:      st,
		GitHub:     release.NewGitHubClient(cfg.GitHub.Repo, cfg.GitHub.Token),
		Ponder:     release.NewPonderClient(cfg.Ponder.InternalURL, secret),
		System:     release.NewExecSystem(),
		PreBackup:  a.backups.Run,
		OpsVersion: version,
		Logger:     logger,
	})
	if err != nil {
		a.close()
		return nil, err
	}
	a.updates = api.NewUpdateChecker(a.releases.ListReleases, version)

	a.handler, err = api.NewHandler(api.Deps{
		Auth:     authenticator,
		Config:   cfg,
		Store:    st,
		Overview: collector,
		Backups:  a.backups,
		Releases: a.releases,
		Alerts:   a.sentinel,
		Logs:     &logs.Streamer{},
		Updates:  a.updates,
		Version:  version,
		PonderVersion: func(ctx context.Context) string {
			status, err := collector.FetchPonderStatus(ctx)
			if err != nil {
				return ""
			}
			return status.Version
		},
		WebFS:  webFS(),
		DevWeb: devWeb,
		Logger: logger.With("component", "api"),
	})
	if err != nil {
		a.close()
		return nil, err
	}
	return a, nil
}

// backupMetadata tags offsite backups with the live release, Postgres
// version and thread count. Whatever cannot be read is left out.
func backupMetadata(c *sysinfo.Collector) backup.MetadataProvider {
	return func(ctx context.Context) (backup.Metadata, error) {
		var m backup.Metadata
		if status, err := c.FetchPonderStatus(ctx); err == nil {
			m.ReleaseVersion = status.Version
		}
		if c.DB != nil {
			if stats := c.DBStats(ctx); stats.OK {
				threads := stats.Threads
				m.PGVersion, m.ThreadsCount = stats.PGVersion, &threads
			}
		}
		return m, nil
	}
}

// reportBackupResult alerts at once when a backup run fails, and resolves
// the alert when the next one succeeds.
func reportBackupResult(s *sentinel.Sentinel, logger *slog.Logger) func(context.Context, store.BackupRun, error) {
	return func(ctx context.Context, run store.BackupRun, runErr error) {
		var err error
		if runErr != nil {
			err = s.ReportImmediateFailure(ctx, sentinel.CheckBackupRun,
				fmt.Sprintf("The %s backup failed: %v", run.Trigger, runErr))
		} else {
			err = s.ReportRecovery(ctx, sentinel.CheckBackupRun)
		}
		if err != nil {
			logger.Error("report backup result to the sentinel", "error", err)
		}
	}
}

func cmdHashPassword(stdin io.Reader, stdout, stderr io.Writer) int {
	password, err := readPassword(stdin, stderr)
	if err != nil {
		fmt.Fprintln(stderr, "hash-password:", err)
		return 1
	}
	hash, err := config.HashPassword(password)
	if err != nil {
		fmt.Fprintln(stderr, "hash-password:", err)
		return 1
	}
	fmt.Fprintln(stdout, hash)
	return 0
}

// readPassword prompts twice on a terminal, or reads one line from a pipe.
func readPassword(stdin io.Reader, stderr io.Writer) (string, error) {
	if f, ok := stdin.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprint(stderr, "Password: ")
		first, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(stderr)
		if err != nil {
			return "", err
		}
		fmt.Fprint(stderr, "Again: ")
		second, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(stderr)
		if err != nil {
			return "", err
		}
		if string(first) != string(second) {
			return "", errors.New("passwords do not match")
		}
		return string(first), nil
	}
	line, err := bufio.NewReader(stdin).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return "", errors.New("empty password")
	}
	return line, nil
}

func cmdHashToken(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("hash-token", flag.ContinueOnError)
	flags.SetOutput(stderr)
	fromStdin := flags.Bool("stdin", false, "hash an existing token read from stdin instead of generating one")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if *fromStdin {
		token, err := readPassword(stdin, stderr)
		if err != nil {
			fmt.Fprintln(stderr, "hash-token:", err)
			return 1
		}
		fmt.Fprintln(stdout, config.HashAPIToken(strings.TrimSpace(token)))
		return 0
	}
	token, hash, err := auth.GenerateAPIToken()
	if err != nil {
		fmt.Fprintln(stderr, "hash-token:", err)
		return 1
	}
	fmt.Fprintf(stdout, "token:  %s\nsha256: %s\n", token, hash)
	fmt.Fprintln(stderr, "Give the token to the API client (Authorization: Bearer <token>) and add the sha256 to auth.api_token_hashes. The token is not shown again.")
	return 0
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// webFS is the embedded console; tests swap it.
var webFS = web.Dist
