package update

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/soup9x/colony/agent/internal/protocol"
)

// testKey replaces the compiled-in keys with a fresh one for the test and returns it.
func testKey(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	prev, prevOS, prevArch, prevVersion := trusted, goos, goarch, currentVersion()
	trusted, goos, goarch = []ed25519.PublicKey{pub}, "linux", "amd64"
	SetVersion("1.0.0")
	t.Cleanup(func() { trusted, goos, goarch = prev, prevOS, prevArch; SetVersion(prevVersion) })
	signingKey = priv
	return priv
}

var signingKey ed25519.PrivateKey

// signed adds a valid signature (from testKey's key) to an offer.
func signed(t *testing.T, o protocol.UpdateOffer) protocol.UpdateOffer {
	t.Helper()
	if signingKey == nil || len(trusted) == 0 || !trusted[0].Equal(signingKey.Public()) {
		testKey(t)
	}
	o.Signature = Sign(signingKey, o.Version, goos, goarch, o.SHA256)
	return o
}

func TestApplyRejectsUnsignedAndMismatchedBuilds(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	key := testKey(t)
	_, otherKey, _ := ed25519.GenerateKey(rand.Reader)
	base := protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/linux/amd64", SHA256: sum}

	with := func(f func(o *protocol.UpdateOffer)) protocol.UpdateOffer {
		o := base
		o.Signature = Sign(key, o.Version, "linux", "amd64", sum)
		f(&o)
		return o
	}
	cases := map[string]protocol.UpdateOffer{
		"unsigned":       with(func(o *protocol.UpdateOffer) { o.Signature = "" }),
		"malformed":      with(func(o *protocol.UpdateOffer) { o.Signature = "not-base64!" }),
		"untrusted key":  with(func(o *protocol.UpdateOffer) { o.Signature = Sign(otherKey, "2.0.0", "linux", "amd64", sum) }),
		"other version":  with(func(o *protocol.UpdateOffer) { o.Signature = Sign(key, "1.9.0", "linux", "amd64", sum) }),
		"other platform": with(func(o *protocol.UpdateOffer) { o.Signature = Sign(key, "2.0.0", "windows", "amd64", sum) }),
		"other build": with(func(o *protocol.UpdateOffer) {
			o.Signature = Sign(key, "2.0.0", "linux", "amd64", strings.Repeat("0", 64))
		}),
		"downgrade": with(func(o *protocol.UpdateOffer) {
			o.Version = "0.9.0"
			o.Signature = Sign(key, "0.9.0", "linux", "amd64", sum)
		}),
		"same version": with(func(o *protocol.UpdateOffer) {
			o.Version = "1.0.0"
			o.Signature = Sign(key, "1.0.0", "linux", "amd64", sum)
		}),
		"offer lies (sum)": with(func(o *protocol.UpdateOffer) {
			o.SHA256 = strings.Repeat("a", 64)
			o.Signature = Sign(key, "2.0.0", "linux", "amd64", o.SHA256)
		}),
	}
	for name, offer := range cases {
		err := u.Apply(context.Background(), srv.Client(), srv.URL, offer)
		if err == nil {
			t.Fatalf("%s: accepted", name)
		}
		if name != "offer lies (sum)" && !errors.Is(err, ErrRejected) {
			t.Fatalf("%s: not reported as rejected: %v", name, err)
		}
		if read(t, exe) != "old" {
			t.Fatalf("%s: binary changed", name)
		}
	}

	if err := u.Apply(context.Background(), srv.Client(), srv.URL, with(func(*protocol.UpdateOffer) {})); err != nil {
		t.Fatalf("valid signature refused: %v", err)
	}
	if read(t, exe) != "new build" {
		t.Fatal("binary not swapped")
	}
}

func TestNoCompiledKeysRefusesEveryUpdate(t *testing.T) {
	exe, srv, sum := setup(t)
	u := &Updater{log: quiet(), exe: exe}
	key := testKey(t)
	trusted = nil
	o := protocol.UpdateOffer{Version: "2.0.0", URL: "/agent/download/linux/amd64", SHA256: sum, Signature: Sign(key, "2.0.0", "linux", "amd64", sum)}
	err := u.Apply(context.Background(), srv.Client(), srv.URL, o)
	if !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "no update-signing key") {
		t.Fatalf("got %v", err)
	}
}

func TestLoadKeys(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(pub)
	good := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})
	keys, err := loadKeys(fstest.MapFS{"keys/a.pem": {Data: good}, "keys/README.md": {Data: []byte("x")}})
	if err != nil || len(keys) != 1 || !keys[0].Equal(pub) {
		t.Fatalf("keys %v err %v", keys, err)
	}
	if _, err := loadKeys(fstest.MapFS{"keys/bad.pem": {Data: []byte("nope")}}); err == nil {
		t.Fatal("accepted a broken key file")
	}
	// The keys in the repository must parse (a broken one would make every agent panic).
	if _, err := loadKeys(keyFiles); err != nil {
		t.Fatal(err)
	}
}

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"1.0.1", "1.0.0", true}, {"1.0.0", "1.0.0", false}, {"0.9.9", "1.0.0", false},
		{"1.10.0", "1.9.0", true}, {"1.0.0", "1.0.0-rc.1", true}, {"1.0.0-rc.2", "1.0.0-rc.1", true},
		{"1.0.0-rc.10", "1.0.0-rc.9", true}, {"1.0.0-rc.1", "1.0.0", false}, {"0.1.0", "0.0.0-dev", true},
		{"v2.0.0", "1.0.0", true}, {"garbage", "1.0.0", false}, {"1.0.0", "", true}, {"1.0", "0.1.0", false},
		// Builds from a clone: 0.0.0-dev.<agent build number>.
		{"0.0.0-dev.2", "0.0.0-dev.1", true}, {"0.0.0-dev.10", "0.0.0-dev.9", true},
		{"0.0.0-dev.1", "0.0.0-dev", true}, {"0.0.0-dev.3", "0.0.0-dev.3", false},
		{"0.0.0-dev.2", "0.0.0-dev.3", false}, {"0.0.0-dev.99", "1.0.0", false},
	} {
		if got := newer(c.a, c.b); got != c.want {
			t.Errorf("newer(%q, %q) = %v", c.a, c.b, got)
		}
	}
}
