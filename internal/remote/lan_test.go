package remote

import (
	"strings"
	"testing"
)

func TestLANURL(t *testing.T) {
	ip := PrimaryLANIP()
	if ip == "" {
		t.Fatal("PrimaryLANIP empty")
	}
	if got := LANURL(7777, "abc123token"); !strings.HasPrefix(got, "http://") ||
		!strings.Contains(got, ":7777/?token=abc123token") || !strings.Contains(got, ip) {
		t.Fatalf("LANURL(7777) = %q", got)
	}
	if got := LANURL(0, "tok"); !strings.Contains(got, ":7777/") {
		t.Fatalf("LANURL(0) = %q", got)
	}
}
