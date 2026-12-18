package main

import "testing"

func TestVersionSet(t *testing.T) {
	if version == "" {
		t.Fatal("version must not be empty")
	}
}

func TestServiceDependencies(t *testing.T) {
	for platform, want := range map[string][]string{
		"linux-systemd":   {"Wants=network-online.target", "After=network-online.target"},
		"linux-openrc":    {"need net"},
		"windows-service": nil, // systemd lines here made Windows refuse to start the service
		"freebsd":         nil,
		"unix-systemv":    nil,
	} {
		got := serviceDependencies(platform)
		if len(got) != len(want) {
			t.Fatalf("%s: got %q, want %q", platform, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s: got %q, want %q", platform, got, want)
			}
		}
	}
}
