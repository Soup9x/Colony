// Command colony-sign signs the agent builds in a directory written by
// deploy/build-agents.sh: agents install a self-update only if it is signed by a key
// compiled into them (internal/update/keys). Release CI signs with the release key; a build
// from a clone signs with the key of that install (docs/AGENT.md#updates).
//
//	COLONY_AGENT_SIGNING_KEY_FILE=key.pem colony-sign <dir>
//	COLONY_AGENT_SIGNING_KEY_FILE=key.pem colony-sign -pubkey   # print its public key (PEM)
//
// It adds a "signature" to every build in <dir>/builds.json, then checks each one against
// the agent's compiled-in public keys, so a release signed with a key agents don't trust
// fails here instead of being refused by every agent.
package main

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/soup9x/colony/agent/internal/update"
)

const envKey = "COLONY_AGENT_SIGNING_KEY_FILE"

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: "+envKey+"=key.pem colony-sign <dir with builds.json> | -pubkey")
		os.Exit(2)
	}
	if os.Args[1] == "-pubkey" {
		out, err := publicKey(os.Getenv(envKey))
		if err != nil {
			fmt.Fprintln(os.Stderr, "colony-sign:", err)
			os.Exit(1)
		}
		_, _ = os.Stdout.Write(out)
		return
	}
	if err := run(os.Args[1], os.Getenv(envKey), update.Verify); err != nil {
		fmt.Fprintln(os.Stderr, "colony-sign:", err)
		os.Exit(1)
	}
}

// publicKey returns the public half of the signing key, in the PEM form the agent compiles
// in. A build from a clone writes it to internal/update/keys before compiling.
func publicKey(keyFile string) ([]byte, error) {
	if keyFile == "" {
		return nil, errors.New(envKey + " isn't set")
	}
	pemBytes, err := os.ReadFile(keyFile)
	if err != nil {
		return nil, err
	}
	key, err := update.ParsePrivateKey(pemBytes)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", keyFile, err)
	}
	der, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}), nil
}

type verifier func(version, goos, goarch, sha256hex, signature string) error

func run(dir, keyFile string, verify verifier) error {
	if keyFile == "" {
		return errors.New(envKey + " isn't set")
	}
	pemBytes, err := os.ReadFile(keyFile)
	if err != nil {
		return err
	}
	key, err := update.ParsePrivateKey(pemBytes)
	if err != nil {
		return fmt.Errorf("%s: %w", keyFile, err)
	}
	manifest := filepath.Join(dir, "builds.json")
	raw, err := os.ReadFile(manifest)
	if err != nil {
		return err
	}
	var builds struct {
		Version string           `json:"version"`
		Files   []map[string]any `json:"files"`
	}
	if err := json.Unmarshal(raw, &builds); err != nil {
		return fmt.Errorf("%s: %w", manifest, err)
	}
	for _, f := range builds.Files {
		goos, _ := f["os"].(string)
		goarch, _ := f["arch"].(string)
		name, _ := f["file"].(string)
		if goos == "" || goarch == "" || name == "" || filepath.Base(name) != name {
			return fmt.Errorf("%s: bad entry %v", manifest, f)
		}
		// Sign what is on disk, not what the manifest says.
		sum, err := fileSHA256(filepath.Join(dir, name))
		if err != nil {
			return err
		}
		if want, _ := f["sha256"].(string); want != sum {
			return fmt.Errorf("%s: sha256 in builds.json doesn't match the file", name)
		}
		sig := update.Sign(key, builds.Version, goos, goarch, sum)
		if err := verify(builds.Version, goos, goarch, sum, sig); err != nil {
			return fmt.Errorf("%s: the signing key doesn't match a public key in agent/internal/update/keys: %w", name, err)
		}
		f["signature"] = sig
		fmt.Printf("signed %s (%s %s/%s)\n", name, builds.Version, goos, goarch)
	}
	out, err := json.Marshal(builds)
	if err != nil {
		return err
	}
	return os.WriteFile(manifest, append(out, '\n'), 0o644)
}

func fileSHA256(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
