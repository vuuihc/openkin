package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRunHealthChecksTheDaemonsAnswer(t *testing.T) {
	okSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	defer okSrv.Close()
	if err := runHealth([]string{"--addr", okSrv.URL}); err != nil {
		t.Fatalf("serving daemon = %v, want healthy", err)
	}
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer badSrv.Close()
	if err := runHealth([]string{"--addr", badSrv.URL}); err == nil {
		t.Fatal("a daemon answering 503 was reported healthy")
	}
}

func TestRunHealthChecksTheAddressItWasGiven(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/health" {
			t.Errorf("probed %q, want /api/health", r.URL.Path)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	if err := runHealth([]string{"--addr", srv.URL + "/"}); err != nil {
		t.Fatalf("trailing slash = %v", err)
	}
}
