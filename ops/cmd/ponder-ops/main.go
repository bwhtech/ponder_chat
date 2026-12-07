// Command ponder-ops is the Ponder Chat ops sidecar: backups, releases,
// health checks and logs behind one authenticated web console.
//
//	ponder-ops [--config path] [--listen addr] [--dev-web url]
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

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
	"github.com/bwhtech/ponder_chat/ops/internal/config"
	"github.com/bwhtech/ponder_chat/ops/internal/store"
	"github.com/bwhtech/ponder_chat/ops/web"
)

// version is set at build time: -ldflags "-X main.version=ops/v0.1.0".
var version = "dev"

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
	devWeb := flags.String("dev-web", "", "proxy console pages to a Vite dev server, e.g. http://127.0.0.1:5173")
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
		fmt.Fprintln(stdout, version)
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

	var authOpts []auth.Option
	if cfg.Auth.Mode == config.AuthModeToken {
		key, err := auth.LoadOrCreateSessionKey(filepath.Join(cfg.Server.DataDir, "session.key"))
		if err != nil {
			return err
		}
		authOpts = append(authOpts, auth.WithSessionKey(key))
	}
	authenticator, err := auth.New(cfg.Auth, authOpts...)
	if err != nil {
		return err
	}

	handler, err := newHandler(handlerDeps{auth: authenticator, store: st, devWeb: devWeb})
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}
	ln, err := net.Listen("tcp", cfg.Server.Listen)
	if err != nil {
		return err
	}
	logger.Info("ponder-ops listening", "version", version, "addr", ln.Addr().String(), "auth", authenticator.Mode(), "instance", cfg.Instance.ID)

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shutdown: %w", err)
	}
	if err := <-errc; err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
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
