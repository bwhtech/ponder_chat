//go:build linux

package sysinfo

import (
	"fmt"
	"syscall"
)

func statFS(path string) (DiskUsage, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return DiskUsage{}, fmt.Errorf("statfs %s: %w", path, err)
	}
	bsize := uint64(st.Bsize)
	return DiskUsage{
		TotalBytes: st.Blocks * bsize,
		FreeBytes:  st.Bavail * bsize,
		UsedBytes:  (st.Blocks - st.Bfree) * bsize,
	}, nil
}
