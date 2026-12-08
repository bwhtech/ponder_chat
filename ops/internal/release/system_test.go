package release

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakeSudo writes a script that records its arguments, one per line.
func fakeSudo(t *testing.T) (sudo, argsFile string) {
	t.Helper()
	dir := t.TempDir()
	argsFile = filepath.Join(dir, "args")
	sudo = filepath.Join(dir, "sudo")
	script := "#!/bin/sh\nprintf '%s\\n' \"$@\" >> " + argsFile + "\n"
	if err := os.WriteFile(sudo, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return sudo, argsFile
}

func readArgs(t *testing.T, path string) []string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func TestExecSystemRunBootstrapGoesThroughTheHelper(t *testing.T) {
	sudo, argsFile := fakeSudo(t)
	s := &ExecSystem{SudoPath: sudo}
	if err := s.RunBootstrap(context.Background(), "/srv/ponder-chat/releases/20261207-101500-0.5.0/"); err != nil {
		t.Fatal(err)
	}
	got := strings.Join(readArgs(t, argsFile), " ")
	want := "-n " + DefaultHelperPath + " run-bootstrap 20261207-101500-0.5.0"
	if got != want {
		t.Errorf("sudo args = %q, want %q", got, want)
	}
}

func TestExecSystemRefusesBadReleaseNames(t *testing.T) {
	sudo, argsFile := fakeSudo(t)
	s := &ExecSystem{SudoPath: sudo}
	for _, dir := range []string{"/", "/srv/ponder-chat/releases/bad name", "."} {
		if err := s.RunBootstrap(context.Background(), dir); err == nil {
			t.Errorf("RunBootstrap(%q) accepted", dir)
		}
	}
	if err := s.ApplyConfig(context.Background(), "../etc"); err == nil {
		t.Error("ApplyConfig accepted ../etc")
	}
	if _, err := os.Stat(argsFile); !os.IsNotExist(err) {
		t.Errorf("sudo ran for a bad name")
	}
}
