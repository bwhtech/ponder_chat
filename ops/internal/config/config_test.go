package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sampleTOML = `
[instance]
id = "acme"
domain = "chat.acme.org"
ops_domain = "ops.acme.org"

[server]
listen = "127.0.0.1:3601"
data_dir = "/tmp/ops"

[auth]
mode = "cloudflare_access"
cf_team_domain = "https://acme.cloudflareaccess.com"
cf_audience = "aud-tag-123"
tailscale_allowed_users = ["a@acme.org"]

[ponder]
internal_secret_file = "/etc/ponder-ops/internal-secret"
db_dsn = "postgres://ponder_backup:hunter2@127.0.0.1:5432/ponder_chat?sslmode=disable"

[github]
token = "ghp_secret_token"

[backup]
schedule = "03:30"
local_keep = 7
age_recipients = ["age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq"]
yearly_enabled = true
encrypt_local = true

[backup.s3]
endpoint = "https://s3.ap-south-1.amazonaws.com"
region = "ap-south-1"
bucket = "ponder-chat-backups"
access_key_id = "AKIAEXAMPLEKEY"
secret_access_key = "s3-super-secret"

[sentinel]
notify_url = "https://ntfy.sh/secret-topic"
disk_alert_percent = 90
`

func writeFile(t *testing.T, name, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func noEnv() []string { return nil }

func validConfig() Config {
	c := DefaultConfig()
	c.Instance.ID = "acme"
	c.Auth.Mode = AuthModeTailscale
	return c
}

func TestDefaultConfigMatchesSpec(t *testing.T) {
	c := DefaultConfig()
	if c.Server.Listen != "127.0.0.1:3501" || c.Server.DataDir != "/var/lib/ponder-ops" {
		t.Errorf("server defaults = %+v", c.Server)
	}
	if c.Server.AllowNonLoopback {
		t.Error("allow_non_loopback must default to false")
	}
	if c.Auth.Mode != "" {
		t.Errorf("auth.mode must have no default, got %q", c.Auth.Mode)
	}
	if c.Backup.Schedule != "02:15" || c.Backup.LocalKeep != 14 || c.Backup.RestoreTestWeekday != "sunday" {
		t.Errorf("backup defaults = %+v", c.Backup)
	}
	if c.Sentinel.IntervalSeconds != 300 || c.Sentinel.DailySummaryTZ != "Asia/Kolkata" || c.Sentinel.BackupMaxAgeHours != 26 {
		t.Errorf("sentinel defaults = %+v", c.Sentinel)
	}
}

func TestLoadLayersTOMLOverDefaults(t *testing.T) {
	cfg, err := load(writeFile(t, "config.toml", sampleTOML), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Instance.ID != "acme" || cfg.Instance.OpsDomain != "ops.acme.org" {
		t.Errorf("instance = %+v", cfg.Instance)
	}
	if cfg.Server.Listen != "127.0.0.1:3601" {
		t.Errorf("listen = %q", cfg.Server.Listen)
	}
	if cfg.Backup.Schedule != "03:30" || cfg.Backup.LocalKeep != 7 || !cfg.Backup.EncryptLocal || !cfg.Backup.YearlyEnabled {
		t.Errorf("backup = %+v", cfg.Backup)
	}
	if cfg.Backup.S3.Bucket != "ponder-chat-backups" || cfg.Backup.S3.SecretAccessKey != "s3-super-secret" {
		t.Errorf("s3 = %+v", cfg.Backup.S3)
	}
	if got := cfg.Auth.TailscaleAllowedUsers; len(got) != 1 || got[0] != "a@acme.org" {
		t.Errorf("allowed users = %v", got)
	}
	// Keys missing from the file keep their defaults.
	if cfg.Backup.RestoreTestWeekday != "sunday" || cfg.Sentinel.IntervalSeconds != 300 || cfg.Sentinel.DiskAlertPercent != 90 {
		t.Errorf("defaults lost: backup=%+v sentinel=%+v", cfg.Backup, cfg.Sentinel)
	}
	if cfg.Ponder.InternalURL != "http://127.0.0.1:3500" {
		t.Errorf("ponder.internal_url default lost: %q", cfg.Ponder.InternalURL)
	}
	if err := cfg.Validate(); err != nil {
		t.Errorf("sample config should be valid: %v", err)
	}
}

func TestLoadEnvOverridesTOMLWithNesting(t *testing.T) {
	environ := func() []string {
		return []string{
			"PONDER_OPS_AUTH__MODE=token",
			"PONDER_OPS_AUTH__API_TOKEN_HASHES=" + strings.Repeat("a", 64) + ", " + strings.Repeat("b", 64),
			"PONDER_OPS_BACKUP__S3__BUCKET=env-bucket",
			"PONDER_OPS_BACKUP__S3__PATH_STYLE=true",
			"PONDER_OPS_BACKUP__LOCAL_KEEP=3",
			"PONDER_OPS_SENTINEL__SPEND_ALERT_USD=12.5",
			"PONDER_OPS_SERVER__ALLOW_NON_LOOPBACK=true",
			"PONDER_OPS_PONDER__INTERNAL_SECRET=from-env",
			"UNRELATED_VAR=1",
		}
	}
	cfg, err := load(writeFile(t, "config.toml", sampleTOML), environ)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Auth.Mode != "token" {
		t.Errorf("mode = %q", cfg.Auth.Mode)
	}
	if got := cfg.Auth.APITokenHashes; len(got) != 2 || got[1] != strings.Repeat("b", 64) {
		t.Errorf("api_token_hashes = %v", got)
	}
	if cfg.Backup.S3.Bucket != "env-bucket" || !cfg.Backup.S3.PathStyle {
		t.Errorf("s3 = %+v", cfg.Backup.S3)
	}
	if cfg.Backup.S3.Region != "ap-south-1" {
		t.Errorf("TOML sibling lost: region = %q", cfg.Backup.S3.Region)
	}
	if cfg.Backup.LocalKeep != 3 || cfg.Sentinel.SpendAlertUSD != 12.5 || !cfg.Server.AllowNonLoopback {
		t.Errorf("typed env values not decoded: keep=%d spend=%v allow=%v", cfg.Backup.LocalKeep, cfg.Sentinel.SpendAlertUSD, cfg.Server.AllowNonLoopback)
	}
	if cfg.Ponder.InternalSecret != "from-env" {
		t.Errorf("internal secret = %q", cfg.Ponder.InternalSecret)
	}
}

func TestLoadWithoutFileUsesDefaultsAndEnv(t *testing.T) {
	cfg, err := load("", func() []string { return []string{"PONDER_OPS_INSTANCE__ID=solo"} })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Instance.ID != "solo" || cfg.Server.Listen != "127.0.0.1:3501" {
		t.Errorf("cfg = %+v", cfg)
	}
}

func TestLoadReportsMissingFileAndBadTOML(t *testing.T) {
	if _, err := load(filepath.Join(t.TempDir(), "missing.toml"), noEnv); err == nil {
		t.Error("missing file should fail")
	}
	if _, err := load(writeFile(t, "bad.toml", "[server\nlisten="), noEnv); err == nil {
		t.Error("malformed TOML should fail")
	}
}

func TestValidate(t *testing.T) {
	hash, err := HashPassword("correct horse")
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name    string
		mutate  func(*Config)
		wantErr string
	}{
		{"tailscale ok", func(c *Config) {}, ""},
		{"missing mode", func(c *Config) { c.Auth.Mode = "" }, "auth.mode is required"},
		{"invalid mode", func(c *Config) { c.Auth.Mode = "basic" }, `auth.mode "basic" is invalid`},
		{"missing instance id", func(c *Config) { c.Instance.ID = "" }, "instance.id"},
		{"bad instance id", func(c *Config) { c.Instance.ID = "Acme Corp" }, "instance.id"},
		{"cf ok", func(c *Config) {
			c.Auth = AuthConfig{Mode: AuthModeCloudflareAccess, CFTeamDomain: "acme.cloudflareaccess.com", CFAudience: "aud"}
		}, ""},
		{"cf missing team", func(c *Config) { c.Auth = AuthConfig{Mode: AuthModeCloudflareAccess, CFAudience: "aud"} }, "cf_team_domain is required"},
		{"cf http team", func(c *Config) {
			c.Auth = AuthConfig{Mode: AuthModeCloudflareAccess, CFTeamDomain: "http://acme.cloudflareaccess.com", CFAudience: "aud"}
		}, "must be an https URL"},
		{"cf missing aud", func(c *Config) {
			c.Auth = AuthConfig{Mode: AuthModeCloudflareAccess, CFTeamDomain: "https://acme.cloudflareaccess.com"}
		}, "cf_audience is required"},
		{"token with password", func(c *Config) { c.Auth = AuthConfig{Mode: AuthModeToken, PasswordHash: hash} }, ""},
		{"token with api token", func(c *Config) {
			c.Auth = AuthConfig{Mode: AuthModeToken, APITokenHashes: []string{HashAPIToken("t")}}
		}, ""},
		{"token without credentials", func(c *Config) { c.Auth = AuthConfig{Mode: AuthModeToken} }, "needs auth.password_hash or auth.api_token_hashes"},
		{"token bad hash", func(c *Config) { c.Auth = AuthConfig{Mode: AuthModeToken, PasswordHash: "plaintext"} }, "auth.password_hash"},
		{"token bad api hash", func(c *Config) {
			c.Auth = AuthConfig{Mode: AuthModeToken, APITokenHashes: []string{"not-hex"}}
		}, "sha256 hex"},
		{"public listen", func(c *Config) { c.Server.Listen = "0.0.0.0:3501" }, "not a loopback address"},
		{"empty host listen", func(c *Config) { c.Server.Listen = ":3501" }, "not a loopback address"},
		{"public listen allowed", func(c *Config) {
			c.Server.Listen = "0.0.0.0:3501"
			c.Server.AllowNonLoopback = true
		}, ""},
		{"ipv6 loopback", func(c *Config) { c.Server.Listen = "[::1]:3501" }, ""},
		{"localhost", func(c *Config) { c.Server.Listen = "localhost:3501" }, ""},
		{"bad schedule", func(c *Config) { c.Backup.Schedule = "2am" }, "backup.schedule"},
		{"bad weekday", func(c *Config) { c.Backup.RestoreTestWeekday = "someday" }, "restore_test_weekday"},
		{"bad keep", func(c *Config) { c.Backup.LocalKeep = 0 }, "local_keep"},
		{"bad recipient", func(c *Config) { c.Backup.AgeRecipients = []string{"AGE-SECRET-KEY-1ABC"} }, "age public keys"},
		{"bad tz", func(c *Config) { c.Sentinel.DailySummaryTZ = "Mars/Olympus" }, "daily_summary_tz"},
		// Caddy would serve the console publicly, and a caller could send its own
		// Tailscale-User-Login: tailscale mode trusts only Tailscale Serve.
		{"tailscale behind a public ops_domain", func(c *Config) { c.Instance.OpsDomain = "ops.acme.org" }, "auth.mode \"tailscale\" cannot be used with instance.ops_domain"},
		{"cf with ops_domain", func(c *Config) {
			c.Instance.OpsDomain = "ops.acme.org"
			c.Auth = AuthConfig{Mode: AuthModeCloudflareAccess, CFTeamDomain: "acme.cloudflareaccess.com", CFAudience: "aud"}
		}, ""},
		{"token with ops_domain", func(c *Config) {
			c.Instance.OpsDomain = "ops.acme.org"
			c.Auth = AuthConfig{Mode: AuthModeToken, PasswordHash: hash}
		}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := validConfig()
			tc.mutate(&c)
			err := c.Validate()
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("error = %v, want it to contain %q", err, tc.wantErr)
			}
		})
	}
}

func TestValidateNeverEchoesSecretKeyMaterial(t *testing.T) {
	c := validConfig()
	c.Backup.AgeRecipients = []string{"AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQ"}
	err := c.Validate()
	if err == nil || strings.Contains(err.Error(), "QQQQQQQQQQQQ") {
		t.Fatalf("error leaks key material: %v", err)
	}
}

func TestPublicSummaryHidesSecrets(t *testing.T) {
	cfg, err := load(writeFile(t, "config.toml", sampleTOML), noEnv)
	if err != nil {
		t.Fatal(err)
	}
	cfg.Ponder.InternalSecret = "internal-shared-secret"
	cfg.Auth.PasswordHash = "$argon2id$v=19$m=65536,t=3,p=2$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA"
	cfg.Auth.APITokenHashes = []string{strings.Repeat("c", 64)}

	summary := cfg.PublicSummary()
	raw, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, secret := range []string{"hunter2", "ghp_secret_token", "s3-super-secret", "AKIAEXAMPLEKEY", "secret-topic", "internal-shared-secret", "argon2id", strings.Repeat("c", 64), "aud-tag-123"} {
		if strings.Contains(text, secret) {
			t.Errorf("public summary leaks %q: %s", secret, text)
		}
	}

	if summary.Backup.S3.Bucket != "ponder-chat-backups" || summary.Backup.S3.Region != "ap-south-1" || !summary.Backup.S3.CredentialsConfigured {
		t.Errorf("s3 summary = %+v", summary.Backup.S3)
	}
	if got := summary.Backup.Tiers; strings.Join(got, ",") != "daily,weekly,monthly,yearly,manual" {
		t.Errorf("tiers = %v", got)
	}
	if summary.Backup.AgeRecipientCount != 1 || summary.Backup.AgeRecipients[0] != "age1qyqszqgp…90gq" {
		t.Errorf("age recipients = %v", summary.Backup.AgeRecipients)
	}
	if !summary.Sentinel.NotifyConfigured || !summary.GitHub.TokenConfigured || !summary.Ponder.InternalSecretConfigured {
		t.Errorf("configured flags wrong: %+v %+v %+v", summary.Sentinel, summary.GitHub, summary.Ponder)
	}
	if summary.Ponder.DB != "postgres://ponder_backup:xxxxx@127.0.0.1:5432/ponder_chat?sslmode=disable" {
		t.Errorf("db = %q", summary.Ponder.DB)
	}
	if !summary.Auth.PasswordConfigured || summary.Auth.APITokenCount != 1 || !summary.Auth.CFAudienceConfigured {
		t.Errorf("auth summary = %+v", summary.Auth)
	}
	if !strings.Contains(text, `"opsDomain":"ops.acme.org"`) {
		t.Errorf("expected camelCase JSON, got %s", text)
	}
}

func TestPublicSummaryTiersWithoutYearly(t *testing.T) {
	c := validConfig()
	if got := strings.Join(c.PublicSummary().Backup.Tiers, ","); got != "daily,weekly,monthly,manual" {
		t.Errorf("tiers = %s", got)
	}
}

func TestReadInternalSecret(t *testing.T) {
	c := validConfig()
	c.Ponder.InternalSecretFile = writeFile(t, "secret", "  from-file\n")
	if got, err := c.ReadInternalSecret(); err != nil || got != "from-file" {
		t.Errorf("file secret = %q, %v", got, err)
	}

	c.Ponder.InternalSecret = "direct"
	if got, err := c.ReadInternalSecret(); err != nil || got != "direct" {
		t.Errorf("direct secret = %q, %v", got, err)
	}

	c.Ponder.InternalSecret = ""
	c.Ponder.InternalSecretFile = writeFile(t, "empty", "\n")
	if _, err := c.ReadInternalSecret(); err == nil {
		t.Error("empty secret file should fail")
	}

	c.Ponder.InternalSecretFile = filepath.Join(t.TempDir(), "missing")
	if _, err := c.ReadInternalSecret(); err == nil {
		t.Error("missing secret file should fail")
	}

	c.Ponder.InternalSecretFile = ""
	if _, err := c.ReadInternalSecret(); err == nil {
		t.Error("no secret configured should fail")
	}
}

func TestHashPasswordRoundTrip(t *testing.T) {
	hash, err := HashPassword("correct horse battery staple")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(hash, "$argon2id$v=19$m=65536,t=3,p=2$") {
		t.Errorf("hash format = %q", hash)
	}
	if ok, err := VerifyPassword("correct horse battery staple", hash); err != nil || !ok {
		t.Errorf("correct password rejected: %v %v", ok, err)
	}
	if ok, err := VerifyPassword("wrong", hash); err != nil || ok {
		t.Errorf("wrong password accepted: %v %v", ok, err)
	}
	other, _ := HashPassword("correct horse battery staple")
	if other == hash {
		t.Error("hashes must use a random salt")
	}
	if _, err := HashPassword(""); err == nil {
		t.Error("empty password should be refused")
	}
}

func TestVerifyPasswordKnownVector(t *testing.T) {
	// Reference tag from an independent implementation (OpenSSL via Node):
	// crypto.argon2Sync("argon2id", {message: "password", nonce: "somesalt",
	//   parallelism: 4, tagLength: 32, memory: 65536, passes: 2})
	const ref = "$argon2id$v=19$m=65536,t=2,p=4$c29tZXNhbHQ$GpZ3sK/oH9p7VIiV56G/64Zo/8GaUw434IimaPqxwCo"
	if ok, err := VerifyPassword("password", ref); err != nil || !ok {
		t.Errorf("reference vector rejected: %v %v", ok, err)
	}
}

func TestVerifyPasswordRejectsMalformedHashes(t *testing.T) {
	for _, bad := range []string{
		"",
		"plaintext",
		"$argon2i$v=19$m=65536,t=3,p=2$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA",
		"$argon2id$v=16$m=65536,t=3,p=2$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA",
		"$argon2id$v=19$m=99999999,t=3,p=2$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA",
		"$argon2id$v=19$m=65536,t=3,p=2$!!$aGFzaGhhc2hoYXNoaGFzaA",
	} {
		if _, err := VerifyPassword("x", bad); err == nil {
			t.Errorf("malformed hash %q accepted", bad)
		}
	}
}

func TestHashAPITokenIsSHA256Hex(t *testing.T) {
	// sha256("abc") from FIPS 180-2.
	if got := HashAPIToken("abc"); got != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Errorf("HashAPIToken(abc) = %s", got)
	}
}

// One tier list for the console's summary (public.go) and the backups
// themselves (internal/backup).
func TestBackupTiers(t *testing.T) {
	if got := strings.Join(AllBackupTiers(), ","); got != "daily,weekly,monthly,yearly,manual" {
		t.Errorf("AllBackupTiers = %s", got)
	}
	if got := strings.Join(BackupTiers(true), ","); got != strings.Join(AllBackupTiers(), ",") {
		t.Errorf("BackupTiers(true) = %s", got)
	}
	if got := strings.Join(BackupTiers(false), ","); got != "daily,weekly,monthly,manual" {
		t.Errorf("BackupTiers(false) = %s", got)
	}
	// Callers get their own copy.
	tiers := AllBackupTiers()
	tiers[0] = "changed"
	if AllBackupTiers()[0] != TierDaily {
		t.Error("AllBackupTiers shares its slice")
	}
}
