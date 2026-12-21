package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/soup9x/colony/agent/internal/update"
)

func TestSignsEveryBuild(t *testing.T) {
	dir := t.TempDir()
	body := []byte("agent binary")
	h := sha256.Sum256(body)
	sum := hex.EncodeToString(h[:])
	_ = os.WriteFile(filepath.Join(dir, "colony-agent-linux-amd64"), body, 0o755)
	manifest := `{"version":"1.2.3","files":[{"os":"linux","arch":"amd64","file":"colony-agent-linux-amd64","sha256":"` + sum + `","size":12}]}`
	_ = os.WriteFile(filepath.Join(dir, "builds.json"), []byte(manifest), 0o644)

	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(priv)
	keyFile := filepath.Join(t.TempDir(), "key.pem")
	_ = os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600)

	trusts := func(k ed25519.PublicKey) verifier {
		return func(version, goos, goarch, s, sig string) error {
			b, _ := base64.StdEncoding.DecodeString(sig)
			if !ed25519.Verify(k, update.Message(version, goos, goarch, s), b) {
				return errors.New("bad signature")
			}
			return nil
		}
	}
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	if err := run(dir, keyFile, trusts(other)); err == nil || !strings.Contains(err.Error(), "doesn't match a public key") {
		t.Fatalf("signed with a key agents don't trust: %v", err)
	}
	if err := run(dir, keyFile, trusts(pub)); err != nil {
		t.Fatal(err)
	}
	var out struct {
		Files []struct{ Signature string } `json:"files"`
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "builds.json"))
	_ = json.Unmarshal(raw, &out)
	sig, _ := base64.StdEncoding.DecodeString(out.Files[0].Signature)
	if !ed25519.Verify(pub, update.Message("1.2.3", "linux", "amd64", sum), sig) {
		t.Fatal("no valid signature in builds.json")
	}

	if err := os.WriteFile(filepath.Join(dir, "colony-agent-linux-amd64"), []byte("swapped"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := run(dir, keyFile, trusts(pub)); err == nil {
		t.Fatal("signed a file that doesn't match builds.json")
	}
	if err := run(dir, "", trusts(pub)); err == nil {
		t.Fatal("ran without a key")
	}
}

func TestPublicKey(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(priv)
	keyFile := filepath.Join(t.TempDir(), "key.pem")
	_ = os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600)

	out, err := publicKey(keyFile)
	if err != nil {
		t.Fatal(err)
	}
	got, err := update.ParsePublicKey(out)
	if err != nil {
		t.Fatalf("not a key the agent can load: %v\n%s", err, out)
	}
	if !got.Equal(pub) {
		t.Fatal("not the public half of the key")
	}
	if strings.Contains(string(out), "PRIVATE") {
		t.Fatal("printed the private key")
	}
	if _, err := publicKey(""); err == nil {
		t.Fatal("ran without a key")
	}
}
