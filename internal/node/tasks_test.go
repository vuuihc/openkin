package node

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLocalTaskReaderCarriesTranscriptPaging(t *testing.T) {
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.URL.RequestURI()
		if r.Header.Get("Authorization") != "Bearer master-token" {
			t.Errorf("authorization = %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[]`))
	}))
	defer srv.Close()

	reader := LocalTaskReader(srv.URL+"/", func() string { return "master-token" })
	if _, err := reader.TaskEvents(context.Background(), "t-1", 50, 25); err != nil {
		t.Fatal(err)
	}
	if want := "/api/tasks/t-1/events?limit=25&since_seq=50"; got != want {
		t.Fatalf("path = %q, want %q", got, want)
	}
}
