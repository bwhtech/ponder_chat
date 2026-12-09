//go:build !linux

package sysinfo

import "errors"

func statFS(string) (DiskUsage, error) {
	return DiskUsage{}, errors.New("statfs: only supported on Linux")
}
