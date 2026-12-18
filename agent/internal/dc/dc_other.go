//go:build !windows

package dc

func detect() (bool, string) { return detectSamba() }
