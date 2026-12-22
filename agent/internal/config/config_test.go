package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestNormalizeServer(t *testing.T) {
	cases := map[string]string{
		"https://10.0.0.5:8080/":         "https://10.0.0.5:8080",
		"http://10.0.0.5:8080":           "https://10.0.0.5:8080",
		"wss://colony.example.com/agent": "https://colony.example.com",
		"10.0.0.5:8080":                  "https://10.0.0.5:8080",
	}
	for in, want := range cases {
		got, err := NormalizeServer(in)
		if err != nil || got != want {
			t.Errorf("NormalizeServer(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "ftp://x", "https://"} {
		if _, err := NormalizeServer(bad); err == nil {
			t.Errorf("NormalizeServer(%q) should fail", bad)
		}
	}
}

func TestNormalizeFingerprint(t *testing.T) {
	want := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	for _, in := range []string{
		want,
		"sha256:0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF",
		"01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef",
	} {
		if got, err := NormalizeFingerprint(in); err != nil || got != want {
			t.Errorf("NormalizeFingerprint(%q) = %q, %v", in, got, err)
		}
	}
	if _, err := NormalizeFingerprint("abc"); err == nil {
		t.Error("short fingerprint should fail")
	}
}

func TestSaveLoad(t *testing.T) {
	p := filepath.Join(t.TempDir(), "sub", "agent.json")
	if _, err := Load(p); err != ErrNotEnrolled {
		t.Fatalf("missing file: got %v", err)
	}
	c := &Config{Server: "https://h:8080", AgentID: "a1", Credential: "secret"}
	if err := c.Save(p); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(p)
		if st.Mode().Perm() != 0o600 {
			t.Errorf("mode = %v, want 0600", st.Mode().Perm())
		}
	}
	got, err := Load(p)
	if err != nil || *got != *c {
		t.Fatalf("Load = %+v, %v", got, err)
	}
}

func TestEffective(t *testing.T) {
	off, on := false, true
	for _, c := range []struct {
		name               string
		cfg                Config
		dc                 bool
		selfUpdate, action bool
	}{
		{"defaults", Config{}, false, true, false},
		{"actions allowed at install", Config{AllowActions: true}, false, true, true},
		{"self-update off at install", Config{SelfUpdate: &off}, false, false, false},
		{"domain controller: install flags don't count", Config{AllowActions: true, SelfUpdate: &on}, true, false, false},
		{"domain controller: set on the host", Config{AllowActions: true, SelfUpdate: &on, SetOnHost: true}, true, true, true},
		{"domain controller: set on the host, partly", Config{SelfUpdate: &on, SetOnHost: true}, true, true, false},
	} {
		su, ac := c.cfg.Effective(c.dc)
		if su != c.selfUpdate || ac != c.action {
			t.Errorf("%s: got self-update %v, actions %v", c.name, su, ac)
		}
	}
}

func TestPolicyOf(t *testing.T) {
	off, on := false, true
	for _, c := range []struct {
		set  *bool
		dc   bool
		want Policy
	}{{nil, false, Auto}, {&on, false, Allowed}, {&off, false, Refused}, {nil, true, Refused}, {&on, true, Allowed}} {
		if got := PolicyOf(c.set, c.dc); got != c.want {
			t.Errorf("PolicyOf(%v, %v) = %v, want %v", c.set, c.dc, got, c.want)
		}
	}
}

// Installing again (a new config) must not undo what the host chose.
func TestKeepCollectors(t *testing.T) {
	off, on := false, true
	prev := &Config{Server: "https://a", Speedtest: &on, UPS: &on, Disks: &off}
	same := &Config{Server: "https://a"}
	same.KeepCollectors(prev)
	if same.Speedtest != &on || same.UPS != &on || same.Disks != &off {
		t.Errorf("same Colony: %+v", same)
	}
	other := &Config{Server: "https://b"}
	other.KeepCollectors(prev)
	if other.Speedtest != nil || other.UPS != nil || other.Disks != &off {
		t.Errorf("another Colony: only the refusal holds, got %+v", other)
	}
	same.KeepCollectors(nil)
}
