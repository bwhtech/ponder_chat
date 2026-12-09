// Package config loads and validates the ponder-ops configuration.
//
// Values are layered: built-in defaults, then the TOML file
// (/etc/ponder-ops/config.toml in production), then PONDER_OPS_* environment
// variables, where "__" separates nested keys:
//
//	PONDER_OPS_AUTH__MODE=token            -> auth.mode
//	PONDER_OPS_BACKUP__S3__BUCKET=backups  -> backup.s3.bucket
//	PONDER_OPS_AUTH__API_TOKEN_HASHES=a,b  -> auth.api_token_hashes (comma-separated)
package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/knadh/koanf/parsers/toml/v2"
	"github.com/knadh/koanf/providers/env/v2"
	"github.com/knadh/koanf/providers/file"
	"github.com/knadh/koanf/providers/structs"
	"github.com/knadh/koanf/v2"
)

// EnvPrefix is the prefix of every environment variable override.
const EnvPrefix = "PONDER_OPS_"

// Auth modes.
const (
	AuthModeCloudflareAccess = "cloudflare_access"
	AuthModeTailscale        = "tailscale"
	AuthModeToken            = "token"
)

// Config is the whole ponder-ops configuration.
type Config struct {
	Instance InstanceConfig `koanf:"instance"`
	Server   ServerConfig   `koanf:"server"`
	Auth     AuthConfig     `koanf:"auth"`
	Ponder   PonderConfig   `koanf:"ponder"`
	GitHub   GitHubConfig   `koanf:"github"`
	Backup   BackupConfig   `koanf:"backup"`
	Sentinel SentinelConfig `koanf:"sentinel"`
}

// InstanceConfig identifies this Ponder Chat deployment.
type InstanceConfig struct {
	// ID is a unique slug used in S3 keys and alert titles.
	ID        string `koanf:"id"`
	Domain    string `koanf:"domain"`
	OpsDomain string `koanf:"ops_domain"`
}

// ServerConfig controls the HTTP listener and local state.
type ServerConfig struct {
	Listen  string `koanf:"listen"`
	DataDir string `koanf:"data_dir"`
	// AllowNonLoopback lets Listen bind a non-loopback address. Only for tests
	// and special setups: production must sit behind Caddy, Tailscale Serve or
	// an SSH tunnel.
	AllowNonLoopback bool `koanf:"allow_non_loopback"`
}

// AuthConfig selects and configures one auth mode.
type AuthConfig struct {
	Mode string `koanf:"mode"`

	// cloudflare_access
	CFTeamDomain string `koanf:"cf_team_domain"`
	CFAudience   string `koanf:"cf_audience"`

	// tailscale
	TailscaleAllowedUsers []string `koanf:"tailscale_allowed_users"`

	// token
	PasswordHash   string   `koanf:"password_hash"`
	APITokenHashes []string `koanf:"api_token_hashes"`
}

// PonderConfig points at the Ponder Chat install this sidecar operates.
type PonderConfig struct {
	RootDir     string `koanf:"root_dir"`
	InternalURL string `koanf:"internal_url"`
	// InternalSecret overrides InternalSecretFile (tests, env injection).
	InternalSecret     string `koanf:"internal_secret"`
	InternalSecretFile string `koanf:"internal_secret_file"`
	DBDSN              string `koanf:"db_dsn"`
}

// GitHubConfig is used to list and download releases.
type GitHubConfig struct {
	Repo  string `koanf:"repo"`
	Token string `koanf:"token"`
}

// BackupConfig controls scheduled dumps and offsite uploads.
type BackupConfig struct {
	Schedule           string   `koanf:"schedule"`
	RestoreTestWeekday string   `koanf:"restore_test_weekday"`
	LocalDir           string   `koanf:"local_dir"`
	LocalKeep          int      `koanf:"local_keep"`
	AgeRecipients      []string `koanf:"age_recipients"`
	YearlyEnabled      bool     `koanf:"yearly_enabled"`
	// EncryptLocal stores local dumps age-encrypted too.
	EncryptLocal bool     `koanf:"encrypt_local"`
	S3           S3Config `koanf:"s3"`
}

// S3Config is any S3-compatible object store.
type S3Config struct {
	Endpoint        string `koanf:"endpoint"`
	Region          string `koanf:"region"`
	Bucket          string `koanf:"bucket"`
	PathStyle       bool   `koanf:"path_style"`
	AccessKeyID     string `koanf:"access_key_id"`
	SecretAccessKey string `koanf:"secret_access_key"`
}

// SentinelConfig controls health checks and alerts.
type SentinelConfig struct {
	IntervalSeconds      int     `koanf:"interval_seconds"`
	RepeatAlertHours     int     `koanf:"repeat_alert_hours"`
	DailySummaryTime     string  `koanf:"daily_summary_time"`
	DailySummaryTZ       string  `koanf:"daily_summary_tz"`
	NotifyURL            string  `koanf:"notify_url"`
	SpendAlertUSD        float64 `koanf:"spend_alert_usd"`
	DiskAlertPercent     int     `koanf:"disk_alert_percent"`
	MemoryMinFreePercent int     `koanf:"memory_min_free_percent"`
	BackupMaxAgeHours    int     `koanf:"backup_max_age_hours"`
}

// DefaultConfig returns the built-in defaults. Auth mode and instance ID have
// no default: the operator must choose them.
func DefaultConfig() Config {
	return Config{
		Server: ServerConfig{
			Listen:  "127.0.0.1:3501",
			DataDir: "/var/lib/ponder-ops",
		},
		Ponder: PonderConfig{
			RootDir:            "/srv/ponder-chat",
			InternalURL:        "http://127.0.0.1:3500",
			InternalSecretFile: "/etc/ponder-ops/internal-secret",
		},
		GitHub: GitHubConfig{Repo: "bwhtech/ponder_chat"},
		Backup: BackupConfig{
			Schedule:           "02:15",
			RestoreTestWeekday: "sunday",
			LocalDir:           "/var/backups/ponder-chat",
			LocalKeep:          14,
		},
		Sentinel: SentinelConfig{
			IntervalSeconds:      300,
			RepeatAlertHours:     6,
			DailySummaryTime:     "09:00",
			DailySummaryTZ:       "Asia/Kolkata",
			SpendAlertUSD:        10,
			DiskAlertPercent:     85,
			MemoryMinFreePercent: 10,
			BackupMaxAgeHours:    26,
		},
	}
}

// listKeys are read from the environment as comma-separated lists.
var listKeys = map[string]bool{
	"auth.tailscale_allowed_users": true,
	"auth.api_token_hashes":        true,
	"backup.age_recipients":        true,
}

// Load reads defaults, then the TOML file at path (skipped when path is
// empty), then PONDER_OPS_* environment variables. It does not validate.
func Load(path string) (*Config, error) {
	return load(path, os.Environ)
}

func load(path string, environ func() []string) (*Config, error) {
	k := koanf.New(".")
	if err := k.Load(structs.Provider(DefaultConfig(), "koanf"), nil); err != nil {
		return nil, fmt.Errorf("load defaults: %w", err)
	}
	if path != "" {
		if err := k.Load(file.Provider(path), toml.Parser()); err != nil {
			return nil, fmt.Errorf("load %s: %w", path, err)
		}
	}
	envProvider := env.Provider(".", env.Opt{
		Prefix:        EnvPrefix,
		EnvironFunc:   environ,
		TransformFunc: transformEnv,
	})
	if err := k.Load(envProvider, nil); err != nil {
		return nil, fmt.Errorf("load environment: %w", err)
	}
	var cfg Config
	if err := k.UnmarshalWithConf("", &cfg, koanf.UnmarshalConf{Tag: "koanf"}); err != nil {
		return nil, fmt.Errorf("decode config: %w", err)
	}
	return &cfg, nil
}

func transformEnv(key, value string) (string, any) {
	key = strings.ToLower(strings.TrimPrefix(key, EnvPrefix))
	key = strings.ReplaceAll(key, "__", ".")
	if listKeys[key] {
		return key, splitList(value)
	}
	return key, value
}

func splitList(value string) []string {
	items := []string{}
	for _, item := range strings.Split(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}

var (
	instanceIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	sha256HexPattern  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	clockPattern      = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	weekdays          = map[string]bool{
		"sunday": true, "monday": true, "tuesday": true, "wednesday": true,
		"thursday": true, "friday": true, "saturday": true,
	}
)

// Validate refuses configurations that are unsafe or cannot work. It reports
// every problem at once.
func (c *Config) Validate() error {
	var errs []error
	add := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	if !instanceIDPattern.MatchString(c.Instance.ID) {
		add("instance.id must be a lowercase slug (a-z, 0-9, -), got %q", c.Instance.ID)
	}

	if c.Server.Listen == "" {
		add("server.listen is required")
	} else if !c.Server.AllowNonLoopback && !IsLoopbackListen(c.Server.Listen) {
		add("server.listen %q is not a loopback address; put ponder-ops behind Caddy, Tailscale Serve or an SSH tunnel (or set server.allow_non_loopback = true)", c.Server.Listen)
	}
	if c.Server.DataDir == "" {
		add("server.data_dir is required")
	}

	errs = append(errs, c.Auth.validate()...)
	// With ops_domain, Caddy serves the console to the internet. Tailscale mode
	// trusts the Tailscale-User-Login header, which only Tailscale Serve may set:
	// Serve terminates HTTPS itself and must not sit behind a public Caddy site.
	if c.Auth.Mode == AuthModeTailscale && c.Instance.OpsDomain != "" {
		add("auth.mode \"tailscale\" cannot be used with instance.ops_domain %q: Tailscale Serve handles HTTPS for the console itself, so leave ops_domain empty (or use cloudflare_access or token behind Caddy)", c.Instance.OpsDomain)
	}

	if !clockPattern.MatchString(c.Backup.Schedule) {
		add("backup.schedule must be HH:MM (UTC), got %q", c.Backup.Schedule)
	}
	if !weekdays[strings.ToLower(c.Backup.RestoreTestWeekday)] {
		add("backup.restore_test_weekday must be a weekday name, got %q", c.Backup.RestoreTestWeekday)
	}
	if c.Backup.LocalKeep < 1 {
		add("backup.local_keep must be at least 1, got %d", c.Backup.LocalKeep)
	}
	for _, r := range c.Backup.AgeRecipients {
		if !strings.HasPrefix(r, "age1") {
			add("backup.age_recipients must hold age public keys (age1...), got %q", truncate(r, 12))
		}
	}

	if c.Sentinel.IntervalSeconds < 10 {
		add("sentinel.interval_seconds must be at least 10, got %d", c.Sentinel.IntervalSeconds)
	}
	if c.Sentinel.RepeatAlertHours < 1 {
		add("sentinel.repeat_alert_hours must be at least 1, got %d", c.Sentinel.RepeatAlertHours)
	}
	if !clockPattern.MatchString(c.Sentinel.DailySummaryTime) {
		add("sentinel.daily_summary_time must be HH:MM, got %q", c.Sentinel.DailySummaryTime)
	}
	if _, err := time.LoadLocation(c.Sentinel.DailySummaryTZ); err != nil {
		add("sentinel.daily_summary_tz %q is not a known time zone", c.Sentinel.DailySummaryTZ)
	}

	return errors.Join(errs...)
}

func (a *AuthConfig) validate() []error {
	var errs []error
	add := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	switch a.Mode {
	case "":
		add("auth.mode is required (cloudflare_access, tailscale or token)")
	case AuthModeCloudflareAccess:
		if a.CFTeamDomain == "" {
			add("auth.cf_team_domain is required in cloudflare_access mode")
		} else if u, err := url.Parse(NormalizeTeamDomain(a.CFTeamDomain)); err != nil || u.Scheme != "https" || u.Host == "" {
			add("auth.cf_team_domain must be an https URL such as https://acme.cloudflareaccess.com, got %q", a.CFTeamDomain)
		}
		if a.CFAudience == "" {
			add("auth.cf_audience is required in cloudflare_access mode")
		}
	case AuthModeTailscale:
		// An empty allowlist means any tailnet user.
	case AuthModeToken:
		if a.PasswordHash == "" && len(a.APITokenHashes) == 0 {
			add("token mode needs auth.password_hash or auth.api_token_hashes (see `ponder-ops hash-password` and `ponder-ops hash-token`)")
		}
		if a.PasswordHash != "" {
			if _, err := parseArgon2id(a.PasswordHash); err != nil {
				add("auth.password_hash: %w", err)
			}
		}
		for _, h := range a.APITokenHashes {
			if !sha256HexPattern.MatchString(h) {
				add("auth.api_token_hashes must hold lowercase sha256 hex digests, got %q", truncate(h, 8))
			}
		}
	default:
		add("auth.mode %q is invalid (cloudflare_access, tailscale or token)", a.Mode)
	}
	return errs
}

// IsLoopbackListen reports whether a host:port listen address binds only to
// the loopback interface.
func IsLoopbackListen(listen string) bool {
	host, _, err := net.SplitHostPort(listen)
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// NormalizeTeamDomain turns "acme.cloudflareaccess.com" or
// "https://acme.cloudflareaccess.com/" into "https://acme.cloudflareaccess.com".
func NormalizeTeamDomain(domain string) string {
	domain = strings.TrimSpace(domain)
	if domain != "" && !strings.Contains(domain, "://") {
		domain = "https://" + domain
	}
	return strings.TrimRight(domain, "/")
}

// ReadInternalSecret returns the shared secret for Ponder Chat's /_internal/*
// routes: ponder.internal_secret when set, otherwise the trimmed contents of
// ponder.internal_secret_file.
func (c *Config) ReadInternalSecret() (string, error) {
	if s := strings.TrimSpace(c.Ponder.InternalSecret); s != "" {
		return s, nil
	}
	if c.Ponder.InternalSecretFile == "" {
		return "", errors.New("no ponder.internal_secret or ponder.internal_secret_file configured")
	}
	data, err := os.ReadFile(c.Ponder.InternalSecretFile)
	if err != nil {
		return "", fmt.Errorf("read internal secret: %w", err)
	}
	s := strings.TrimSpace(string(data))
	if s == "" {
		return "", fmt.Errorf("internal secret file %s is empty", c.Ponder.InternalSecretFile)
	}
	return s, nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
