// Command colony-agent is the Colony host agent. Implemented in Phase 5.
package main

import (
	"fmt"
	"os"
)

// version is set at build time by goreleaser (-ldflags "-X main.version=...").
var version = "0.0.0-dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Println(version)
		return
	}
	fmt.Fprintln(os.Stderr, "colony-agent", version, "- not implemented yet (Phase 5)")
	os.Exit(1)
}
