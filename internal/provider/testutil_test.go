package provider

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "kin.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func useFastBackoff(t *testing.T) {
	t.Helper()
	orig := chatBackoffFn
	chatBackoffFn = func(int) time.Duration { return time.Millisecond }
	t.Cleanup(func() { chatBackoffFn = orig })
}

func newTestClient(t *testing.T, stream bool, h http.HandlerFunc) (*httptest.Server, Client) {
	t.Helper()
	useFastBackoff(t)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	c, err := NewClient(Config{
		Kind: "openai-compatible", BaseURL: srv.URL + "/v1", APIKey: "sk-test", Model: "gpt-4o-mini", Stream: stream,
	})
	if err != nil {
		t.Fatal(err)
	}
	return srv, c
}

type recordingSecrets struct {
	mu     sync.Mutex
	reads  []string
	writes map[string]string
}

func (r *recordingSecrets) Get(ref string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.reads = append(r.reads, ref)
	if v, ok := r.writes[ref]; ok {
		return v, nil
	}
	return "", errors.New("no secret stored")
}

func (r *recordingSecrets) Put(ref, value string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.writes == nil {
		r.writes = map[string]string{}
	}
	r.writes[ref] = value
	return nil
}

func (r *recordingSecrets) Delete(ref string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.writes, ref)
	return nil
}

func (r *recordingSecrets) readCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.reads)
}

func metadataTestStore(t *testing.T) (*store.Store, *recordingSecrets) {
	t.Helper()
	st := openTestStore(t)
	sec := &recordingSecrets{}
	SetSecretStore(sec)
	t.Cleanup(func() { SetSecretStore(nil) })
	return st, sec
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func testChatCtx() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 5*time.Second)
}
