// Package diskfree reports free space on the file system holding a path.
package diskfree

// Usage is the size of a file system and how much of it is free to the server.
type Usage struct {
	TotalBytes uint64
	FreeBytes  uint64
}

// FreePercent is FreeBytes as a percentage of TotalBytes (0 when unknown).
func (u Usage) FreePercent() float64 {
	if u.TotalBytes == 0 {
		return 0
	}
	return float64(u.FreeBytes) * 100 / float64(u.TotalBytes)
}
