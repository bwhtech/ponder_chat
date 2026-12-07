package backup

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bwhtech/ponder_chat/ops/internal/config"
)

type seenRequest struct {
	method, path, query string
	header              http.Header
	body                []byte
}

// s3Server records requests and answers like a path-style S3 endpoint.
func s3Server(t *testing.T) (*httptest.Server, *[]seenRequest) {
	t.Helper()
	var mu sync.Mutex
	seen := []seenRequest{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		seen = append(seen, seenRequest{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Clone(), body})
		mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Query().Get("list-type") == "2":
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><Name>backups</Name><Prefix>daily/acme/</Prefix><KeyCount>1</KeyCount><IsTruncated>false</IsTruncated>
<Contents><Key>daily/acme/ponder_chat-20261208-021500-scheduled.dump.age</Key><Size>123</Size><LastModified>2026-12-08T02:16:00.000Z</LastModified></Contents>
</ListBucketResult>`)
		case r.Method == http.MethodPut && r.Header.Get("X-Amz-Copy-Source") != "":
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, `<CopyObjectResult><ETag>"abc"</ETag><LastModified>2026-12-08T02:16:00.000Z</LastModified></CopyObjectResult>`)
		default:
			w.Header().Set("ETag", `"abc"`)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &seen
}

func newTestAWSClient(t *testing.T, endpoint string) *AWSClient {
	t.Helper()
	t.Setenv("AWS_CONFIG_FILE", "/nonexistent")
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", "/nonexistent")
	c, err := NewS3Client(context.Background(), config.S3Config{
		Endpoint: endpoint, Region: "auto", Bucket: "backups", PathStyle: true,
		AccessKeyID: "AKIDTEST", SecretAccessKey: "secret",
	})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestAWSClientPutCopyList(t *testing.T) {
	srv, seen := s3Server(t)
	c := newTestAWSClient(t, srv.URL)
	ctx := context.Background()
	key := "daily/acme/ponder_chat-20261208-021500-scheduled.dump.age"

	body := []byte("ciphertext")
	if err := c.PutObject(ctx, key, bytes.NewReader(body), int64(len(body)), map[string]string{"sha256": "deadbeef", "instance": "acme"}); err != nil {
		t.Fatal(err)
	}
	put := (*seen)[0]
	if put.method != http.MethodPut || put.path != "/backups/"+key || !bytes.Equal(put.body, body) {
		t.Fatalf("put %s %s %q", put.method, put.path, put.body)
	}
	if put.header.Get("X-Amz-Meta-Sha256") != "deadbeef" || put.header.Get("X-Amz-Meta-Instance") != "acme" {
		t.Fatalf("put headers %v", put.header)
	}

	weekly := strings.Replace(key, "daily/", "weekly/", 1)
	if err := c.CopyObject(ctx, key, weekly); err != nil {
		t.Fatal(err)
	}
	cp := (*seen)[1]
	if cp.path != "/backups/"+weekly || cp.header.Get("X-Amz-Copy-Source") != "backups/"+key ||
		cp.header.Get("X-Amz-Metadata-Directive") != "COPY" {
		t.Fatalf("copy %s %v", cp.path, cp.header)
	}

	objects, err := c.ListObjectsV2(ctx, "daily/acme/")
	if err != nil {
		t.Fatal(err)
	}
	want := []S3Object{{Key: key, Size: 123, LastModified: utc("2026-12-08T02:16:00Z")}}
	if !reflect.DeepEqual(objects, want) {
		t.Fatalf("list %+v", objects)
	}
	if q, _ := url.ParseQuery((*seen)[2].query); q.Get("prefix") != "daily/acme/" || (*seen)[2].path != "/backups" && (*seen)[2].path != "/backups/" {
		t.Fatalf("list request %s?%s", (*seen)[2].path, (*seen)[2].query)
	}
}

func TestAWSClientPresign(t *testing.T) {
	c := newTestAWSClient(t, "http://127.0.0.1:9000")
	key := "weekly/acme/ponder_chat-20261206-021500-scheduled.dump.age"
	raw, err := c.PresignGetObject(context.Background(), key, 5*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	if u.Host != "127.0.0.1:9000" || u.Path != "/backups/"+key || u.Query().Get("X-Amz-Expires") != "300" ||
		u.Query().Get("X-Amz-Signature") == "" {
		t.Fatalf("presigned %s", raw)
	}
}

func TestNewS3ClientNeedsBucket(t *testing.T) {
	if _, err := NewS3Client(context.Background(), config.S3Config{}); err == nil {
		t.Fatal("accepted empty bucket")
	}
}

func TestPGDumpArgsKeepPasswordOffTheCommandLine(t *testing.T) {
	cases := []struct{ dsn, clean, password string }{
		{"postgres://ponder_backup:s3cr%40t@127.0.0.1:5432/ponder_chat?sslmode=disable",
			"postgres://ponder_backup@127.0.0.1:5432/ponder_chat?sslmode=disable", "s3cr@t"},
		{"postgresql://u@h/db", "postgresql://u@h/db", ""},
		{"host=127.0.0.1 user=ponder_backup password=hunter2 dbname=ponder_chat",
			"host=127.0.0.1 user=ponder_backup dbname=ponder_chat", "hunter2"},
		{"host=h password='a b\\'c' dbname=d", "host=h dbname=d", "a b'c"},
		{"dbname=ponder_chat", "dbname=ponder_chat", ""},
	}
	for _, c := range cases {
		clean, password := splitDSNPassword(c.dsn)
		if clean != c.clean || password != c.password {
			t.Errorf("split(%q) = %q, %q", c.dsn, clean, password)
		}
	}
	args := pgDumpArgs("postgres://u:topsecret@h/db", "/tmp/out.dump")
	want := []string{"-Fc", "--no-owner", "--no-acl", "-f", "/tmp/out.dump", "-d", "postgres://u@h/db"}
	if !reflect.DeepEqual(args, want) {
		t.Fatalf("args %v", args)
	}
}
