package sysinfo

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// HostStats is the "host" object of GET /api/overview.
type HostStats struct {
	DiskUsedPercent   float64 `json:"diskUsedPercent"`
	DiskFreeBytes     uint64  `json:"diskFreeBytes"`
	DiskTotalBytes    uint64  `json:"diskTotalBytes"`
	MemUsedPercent    float64 `json:"memUsedPercent"`
	MemAvailableBytes uint64  `json:"memAvailableBytes"`
	MemTotalBytes     uint64  `json:"memTotalBytes"`
	LoadAvg1          float64 `json:"loadAvg1"`
	UptimeSeconds     float64 `json:"uptimeSeconds"`
}

// DiskUsage is a file system's size, as statfs(2) reports it.
type DiskUsage struct {
	TotalBytes uint64
	// FreeBytes is what an unprivileged user may still write (f_bavail).
	FreeBytes uint64
	// UsedBytes is total minus every free block, reserved ones included.
	UsedBytes uint64
}

// UsedPercent is df's "Use%": used / (used + available to users), so the
// blocks reserved for root count as neither.
func (d DiskUsage) UsedPercent() float64 {
	denom := d.UsedBytes + d.FreeBytes
	if denom == 0 {
		return 0
	}
	return float64(d.UsedBytes) * 100 / float64(denom)
}

// DFPercent is UsedPercent rounded up, as df prints it.
func (d DiskUsage) DFPercent() int {
	return int(math.Ceil(d.UsedPercent()))
}

// Memory is the part of /proc/meminfo ponder-ops uses.
type Memory struct {
	TotalBytes     uint64
	AvailableBytes uint64
}

// AvailablePercent is MemAvailable*100/MemTotal truncated, like sentinel.sh's
// awk did.
func (m Memory) AvailablePercent() int {
	if m.TotalBytes == 0 {
		return 0
	}
	return int(m.AvailableBytes * 100 / m.TotalBytes)
}

// UsedPercent is the share of memory not available.
func (m Memory) UsedPercent() float64 {
	if m.TotalBytes == 0 {
		return 0
	}
	return float64(m.TotalBytes-min(m.AvailableBytes, m.TotalBytes)) * 100 / float64(m.TotalBytes)
}

// ParseMeminfo reads MemTotal and MemAvailable (in kB) from /proc/meminfo.
func ParseMeminfo(r io.Reader) (Memory, error) {
	var (
		m                    Memory
		haveTotal, haveAvail bool
	)
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		key, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok || (key != "MemTotal" && key != "MemAvailable") {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			return m, fmt.Errorf("meminfo: %s has no value", key)
		}
		kb, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			return m, fmt.Errorf("meminfo: %s: %w", key, err)
		}
		if len(fields) > 1 && fields[1] != "kB" {
			return m, fmt.Errorf("meminfo: %s: unknown unit %q", key, fields[1])
		}
		if key == "MemTotal" {
			m.TotalBytes, haveTotal = kb*1024, true
		} else {
			m.AvailableBytes, haveAvail = kb*1024, true
		}
	}
	if err := scanner.Err(); err != nil {
		return m, fmt.Errorf("meminfo: %w", err)
	}
	if !haveTotal || !haveAvail {
		return m, errors.New("meminfo: MemTotal or MemAvailable missing")
	}
	return m, nil
}

// ParseLoadavg returns the 1-minute load average from /proc/loadavg.
func ParseLoadavg(s string) (float64, error) {
	return firstFloat("loadavg", s)
}

// ParseUptime returns the seconds since boot from /proc/uptime.
func ParseUptime(s string) (float64, error) {
	return firstFloat("uptime", s)
}

func firstFloat(what, s string) (float64, error) {
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return 0, fmt.Errorf("%s: empty", what)
	}
	v, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", what, err)
	}
	return v, nil
}

// Memory reads <ProcRoot>/meminfo.
func (c *Collector) Memory() (Memory, error) {
	f, err := os.Open(filepath.Join(c.procRoot(), "meminfo"))
	if err != nil {
		return Memory{}, err
	}
	defer f.Close()
	return ParseMeminfo(f)
}

// Disk returns the usage of the file system at DiskPath ("/" by default).
func (c *Collector) Disk() (DiskUsage, error) {
	statfs := c.StatFS
	if statfs == nil {
		statfs = statFS
	}
	path := c.DiskPath
	if path == "" {
		path = "/"
	}
	return statfs(path)
}

// HostStats reads disk, memory, load and uptime. A part that cannot be read
// stays zero; the first error is returned along with what was read.
func (c *Collector) HostStats(_ context.Context) (HostStats, error) {
	var (
		h    HostStats
		errs []error
	)
	if d, err := c.Disk(); err != nil {
		errs = append(errs, err)
	} else {
		h.DiskUsedPercent = round1(d.UsedPercent())
		h.DiskFreeBytes = d.FreeBytes
		h.DiskTotalBytes = d.TotalBytes
	}
	if m, err := c.Memory(); err != nil {
		errs = append(errs, err)
	} else {
		h.MemUsedPercent = round1(m.UsedPercent())
		h.MemAvailableBytes = m.AvailableBytes
		h.MemTotalBytes = m.TotalBytes
	}
	if s, err := os.ReadFile(filepath.Join(c.procRoot(), "loadavg")); err != nil {
		errs = append(errs, err)
	} else if h.LoadAvg1, err = ParseLoadavg(string(s)); err != nil {
		errs = append(errs, err)
	}
	if s, err := os.ReadFile(filepath.Join(c.procRoot(), "uptime")); err != nil {
		errs = append(errs, err)
	} else if h.UptimeSeconds, err = ParseUptime(string(s)); err != nil {
		errs = append(errs, err)
	}
	return h, errors.Join(errs...)
}

func (c *Collector) procRoot() string {
	if c.ProcRoot == "" {
		return "/proc"
	}
	return c.ProcRoot
}

func round1(v float64) float64 {
	return math.Round(v*10) / 10
}
