//go:build windows

package diskfree

import "errors"

// Of is not implemented on Windows; the status endpoint then reports no disk numbers.
func Of(string) (Usage, error) {
	return Usage{}, errors.New("disk usage is not available on windows")
}
