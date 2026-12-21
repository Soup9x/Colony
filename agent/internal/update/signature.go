package update

import (
	"crypto/ed25519"
	"crypto/x509"
	"embed"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"strconv"
	"strings"

	"github.com/soup9x/colony/agent/internal/protocol"
)

// Update signatures: every agent build is signed with a private key that the Colony
// application never holds, and the agent only accepts a build signed by one of the public
// keys compiled into it. Release CI signs releases with the release key. An install built
// from a clone signs with its own key, which stays in the install folder on the host (outside
// the Colony container) and whose public half is compiled in at build time
// (keys/local-install.pem, deploy/build-agents.sh). A compromised Colony application can
// therefore offer an update, but not one this agent installs.

//go:embed keys
var keyFiles embed.FS

// trusted holds the compiled-in public keys (tests replace it).
var trusted = mustLoadKeys(keyFiles)

// ErrRejected marks an update the agent refused (unsigned, bad signature, not newer): these
// are logged and reported as "rejected", not as a failed download.
var ErrRejected = errors.New("update rejected")

func rejected(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrRejected, fmt.Sprintf(format, a...))
}

func mustLoadKeys(fsys fs.FS) []ed25519.PublicKey {
	keys, err := loadKeys(fsys)
	if err != nil {
		panic(err)
	}
	return keys
}

func loadKeys(fsys fs.FS) ([]ed25519.PublicKey, error) {
	paths, err := fs.Glob(fsys, "keys/*.pem")
	if err != nil {
		return nil, err
	}
	var keys []ed25519.PublicKey
	for _, p := range paths {
		b, err := fs.ReadFile(fsys, p)
		if err != nil {
			return nil, err
		}
		k, err := ParsePublicKey(b)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", p, err)
		}
		keys = append(keys, k)
	}
	return keys, nil
}

// ParsePublicKey reads an Ed25519 public key in PKIX PEM form (`openssl pkey -pubout`).
func ParsePublicKey(b []byte) (ed25519.PublicKey, error) {
	blk, _ := pem.Decode(b)
	if blk == nil || blk.Type != "PUBLIC KEY" {
		return nil, errors.New("not a PEM public key")
	}
	k, err := x509.ParsePKIXPublicKey(blk.Bytes)
	if err != nil {
		return nil, err
	}
	pub, ok := k.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("not an Ed25519 key")
	}
	return pub, nil
}

// ParsePrivateKey reads an Ed25519 private key in PKCS#8 PEM form (`openssl genpkey
// -algorithm ed25519`).
func ParsePrivateKey(b []byte) (ed25519.PrivateKey, error) {
	blk, _ := pem.Decode(b)
	if blk == nil || blk.Type != "PRIVATE KEY" {
		return nil, errors.New("not a PEM private key")
	}
	k, err := x509.ParsePKCS8PrivateKey(blk.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := k.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("not an Ed25519 key")
	}
	return priv, nil
}

// Message is what gets signed: the build's version, platform and SHA-256, so a signature
// can't be reused for another version (a downgrade) or another platform.
func Message(version, goos, goarch, sha256hex string) []byte {
	return []byte("colony-agent update v1\nversion=" + version + "\nplatform=" + goos + "/" + goarch +
		"\nsha256=" + strings.ToLower(sha256hex) + "\n")
}

// Sign returns the base64 signature for a build (release CI, cmd/colony-sign).
func Sign(key ed25519.PrivateKey, version, goos, goarch, sha256hex string) string {
	return base64.StdEncoding.EncodeToString(ed25519.Sign(key, Message(version, goos, goarch, sha256hex)))
}

// Verify checks a build's signature against the compiled-in keys.
func Verify(version, goos, goarch, sha256hex, signature string) error {
	return verifyWith(trusted, version, goos, goarch, sha256hex, signature)
}

// checkSignable refuses an offer that can't pass verifyWith, before anything is downloaded.
func checkSignable(keys []ed25519.PublicKey, offer protocol.UpdateOffer) error {
	if len(keys) == 0 {
		return rejected("this agent build has no update-signing key (a development build, or one from before this Colony signed its agents), so it can't update itself; run a new install command from Colony instead")
	}
	if offer.Signature == "" {
		return rejected("the offered build %s isn't signed", offer.Version)
	}
	return nil
}

func verifyWith(keys []ed25519.PublicKey, version, goos, goarch, sha256hex, signature string) error {
	if err := checkSignable(keys, protocol.UpdateOffer{Version: version, Signature: signature}); err != nil {
		return err
	}
	sig, err := base64.StdEncoding.DecodeString(signature)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return rejected("the offered build %s has a malformed signature", version)
	}
	msg := Message(version, goos, goarch, sha256hex)
	for _, k := range keys {
		if ed25519.Verify(k, msg, sig) {
			return nil
		}
	}
	return rejected("the signature of build %s for %s/%s doesn't match a trusted release key", version, goos, goarch)
}

// newer reports whether version a is newer than b (semantic versions; a pre-release sorts
// before its release). Unparseable versions are never newer.
func newer(a, b string) bool {
	pa, oka := parseVersion(a)
	pb, okb := parseVersion(b)
	if !oka {
		return false
	}
	if !okb {
		return true
	}
	for i := 0; i < 3; i++ {
		if pa.n[i] != pb.n[i] {
			return pa.n[i] > pb.n[i]
		}
	}
	switch {
	case pa.pre == pb.pre:
		return false
	case pa.pre == "":
		return true
	case pb.pre == "":
		return false
	}
	return comparePre(pa.pre, pb.pre) > 0
}

type semver struct {
	n   [3]int
	pre string
}

func parseVersion(s string) (semver, bool) {
	s = strings.TrimPrefix(s, "v")
	if i := strings.IndexByte(s, '+'); i >= 0 {
		s = s[:i]
	}
	var v semver
	core := s
	if i := strings.IndexByte(s, '-'); i >= 0 {
		core, v.pre = s[:i], s[i+1:]
		if v.pre == "" {
			return v, false
		}
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return v, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return v, false
		}
		v.n[i] = n
	}
	return v, true
}

func comparePre(a, b string) int {
	as, bs := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(as) && i < len(bs); i++ {
		na, ea := strconv.Atoi(as[i])
		nb, eb := strconv.Atoi(bs[i])
		switch {
		case ea == nil && eb == nil:
			if na != nb {
				if na > nb {
					return 1
				}
				return -1
			}
		case ea == nil:
			return -1 // numeric identifiers sort first
		case eb == nil:
			return 1
		default:
			if c := strings.Compare(as[i], bs[i]); c != 0 {
				return c
			}
		}
	}
	return len(as) - len(bs)
}
