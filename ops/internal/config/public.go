package config

import (
	"net/url"
	"strings"
)

// PublicConfig is the non-secret view of Config served by GET /api/instance.
// It never holds passwords, keys, tokens, DSN passwords or the ntfy topic URL.
type PublicConfig struct {
	Instance PublicInstance `json:"instance"`
	Server   PublicServer   `json:"server"`
	Auth     PublicAuth     `json:"auth"`
	Ponder   PublicPonder   `json:"ponder"`
	GitHub   PublicGitHub   `json:"github"`
	Backup   PublicBackup   `json:"backup"`
	Sentinel PublicSentinel `json:"sentinel"`
}

type PublicInstance struct {
	ID        string `json:"id"`
	Domain    string `json:"domain"`
	OpsDomain string `json:"opsDomain"`
}

type PublicServer struct {
	Listen  string `json:"listen"`
	DataDir string `json:"dataDir"`
}

type PublicAuth struct {
	Mode                  string   `json:"mode"`
	CFTeamDomain          string   `json:"cfTeamDomain,omitempty"`
	CFAudienceConfigured  bool     `json:"cfAudienceConfigured"`
	TailscaleAllowedUsers []string `json:"tailscaleAllowedUsers"`
	PasswordConfigured    bool     `json:"passwordConfigured"`
	APITokenCount         int      `json:"apiTokenCount"`
}

type PublicPonder struct {
	RootDir                  string `json:"rootDir"`
	InternalURL              string `json:"internalUrl"`
	InternalSecretConfigured bool   `json:"internalSecretConfigured"`
	// DB is the DSN with its password masked, or "" when unset.
	DB string `json:"db"`
}

type PublicGitHub struct {
	Repo            string `json:"repo"`
	TokenConfigured bool   `json:"tokenConfigured"`
}

type PublicBackup struct {
	Schedule           string   `json:"schedule"`
	RestoreTestWeekday string   `json:"restoreTestWeekday"`
	LocalDir           string   `json:"localDir"`
	LocalKeep          int      `json:"localKeep"`
	EncryptLocal       bool     `json:"encryptLocal"`
	YearlyEnabled      bool     `json:"yearlyEnabled"`
	Tiers              []string `json:"tiers"`
	// AgeRecipients are shortened public keys, e.g. "age1qyqs…x7kd".
	AgeRecipients     []string `json:"ageRecipients"`
	AgeRecipientCount int      `json:"ageRecipientCount"`
	S3                PublicS3 `json:"s3"`
}

type PublicS3 struct {
	Endpoint              string `json:"endpoint"`
	Region                string `json:"region"`
	Bucket                string `json:"bucket"`
	PathStyle             bool   `json:"pathStyle"`
	Configured            bool   `json:"configured"`
	CredentialsConfigured bool   `json:"credentialsConfigured"`
}

type PublicSentinel struct {
	IntervalSeconds      int     `json:"intervalSeconds"`
	RepeatAlertHours     int     `json:"repeatAlertHours"`
	DailySummaryTime     string  `json:"dailySummaryTime"`
	DailySummaryTZ       string  `json:"dailySummaryTz"`
	NotifyConfigured     bool    `json:"notifyConfigured"`
	SpendAlertUSD        float64 `json:"spendAlertUsd"`
	DiskAlertPercent     int     `json:"diskAlertPercent"`
	MemoryMinFreePercent int     `json:"memoryMinFreePercent"`
	BackupMaxAgeHours    int     `json:"backupMaxAgeHours"`
}

// PublicSummary returns the configuration with every secret removed.
func (c *Config) PublicSummary() PublicConfig {
	recipients := make([]string, 0, len(c.Backup.AgeRecipients))
	for _, r := range c.Backup.AgeRecipients {
		recipients = append(recipients, shortKey(r))
	}
	allowed := append([]string{}, c.Auth.TailscaleAllowedUsers...)
	s3 := c.Backup.S3
	teamDomain := ""
	if c.Auth.CFTeamDomain != "" {
		teamDomain = NormalizeTeamDomain(c.Auth.CFTeamDomain)
	}

	return PublicConfig{
		Instance: PublicInstance{ID: c.Instance.ID, Domain: c.Instance.Domain, OpsDomain: c.Instance.OpsDomain},
		Server:   PublicServer{Listen: c.Server.Listen, DataDir: c.Server.DataDir},
		Auth: PublicAuth{
			Mode:                  c.Auth.Mode,
			CFTeamDomain:          teamDomain,
			CFAudienceConfigured:  c.Auth.CFAudience != "",
			TailscaleAllowedUsers: allowed,
			PasswordConfigured:    c.Auth.PasswordHash != "",
			APITokenCount:         len(c.Auth.APITokenHashes),
		},
		Ponder: PublicPonder{
			RootDir:                  c.Ponder.RootDir,
			InternalURL:              c.Ponder.InternalURL,
			InternalSecretConfigured: c.Ponder.InternalSecret != "" || c.Ponder.InternalSecretFile != "",
			DB:                       redactDSN(c.Ponder.DBDSN),
		},
		GitHub: PublicGitHub{Repo: c.GitHub.Repo, TokenConfigured: c.GitHub.Token != ""},
		Backup: PublicBackup{
			Schedule:           c.Backup.Schedule,
			RestoreTestWeekday: c.Backup.RestoreTestWeekday,
			LocalDir:           c.Backup.LocalDir,
			LocalKeep:          c.Backup.LocalKeep,
			EncryptLocal:       c.Backup.EncryptLocal,
			YearlyEnabled:      c.Backup.YearlyEnabled,
			Tiers:              c.Backup.Tiers(),
			AgeRecipients:      recipients,
			AgeRecipientCount:  len(recipients),
			S3: PublicS3{
				Endpoint:              s3.Endpoint,
				Region:                s3.Region,
				Bucket:                s3.Bucket,
				PathStyle:             s3.PathStyle,
				Configured:            s3.Bucket != "",
				CredentialsConfigured: s3.AccessKeyID != "" && s3.SecretAccessKey != "",
			},
		},
		Sentinel: PublicSentinel{
			IntervalSeconds:      c.Sentinel.IntervalSeconds,
			RepeatAlertHours:     c.Sentinel.RepeatAlertHours,
			DailySummaryTime:     c.Sentinel.DailySummaryTime,
			DailySummaryTZ:       c.Sentinel.DailySummaryTZ,
			NotifyConfigured:     c.Sentinel.NotifyURL != "",
			SpendAlertUSD:        c.Sentinel.SpendAlertUSD,
			DiskAlertPercent:     c.Sentinel.DiskAlertPercent,
			MemoryMinFreePercent: c.Sentinel.MemoryMinFreePercent,
			BackupMaxAgeHours:    c.Sentinel.BackupMaxAgeHours,
		},
	}
}

// Tiers lists the S3 prefixes this instance writes to.
func (b BackupConfig) Tiers() []string {
	tiers := []string{"daily", "weekly", "monthly"}
	if b.YearlyEnabled {
		tiers = append(tiers, "yearly")
	}
	return append(tiers, "manual")
}

// shortKey keeps the start and end of a public key so operators can tell
// keys apart: "age1qyqszqgpqyqszqgp…x7kd".
func shortKey(key string) string {
	if len(key) <= 16 {
		return key
	}
	return key[:12] + "…" + key[len(key)-4:]
}

func redactDSN(dsn string) string {
	if dsn == "" {
		return ""
	}
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme == "" {
		// Key/value DSNs ("host=... password=...") cannot be shown safely.
		return "(configured)"
	}
	if _, has := u.User.Password(); has {
		u.User = url.UserPassword(u.User.Username(), "xxxxx")
	}
	u.RawQuery = redactQuery(u.Query())
	return u.String()
}

func redactQuery(q url.Values) string {
	for key := range q {
		if strings.Contains(strings.ToLower(key), "password") {
			q.Set(key, "xxxxx")
		}
	}
	return q.Encode()
}
