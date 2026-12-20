//go:build !windows

package config

// restrict is only needed on Windows: elsewhere mode 0600 already keeps others out.
func restrict(string) error { return nil }
