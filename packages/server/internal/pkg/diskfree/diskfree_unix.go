//go:build !windows

package diskfree

import "syscall"

// Of returns the usage of the file system holding path.
func Of(path string) (Usage, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return Usage{}, err
	}
	block := uint64(st.Bsize) //nolint:gosec,unconvert // Bsize is positive; its type differs per OS
	return Usage{TotalBytes: st.Blocks * block, FreeBytes: st.Bavail * block}, nil
}
