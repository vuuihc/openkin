package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProvidersCRUDSettingsSyncAndModels(t *testing.T) {
	t.Run("CRUD activate delete fallback and blank id", func(t *testing.T) {
		_, token := newTestServer(t)
		s, token := newTestServer(t)
		h := s.Handler()

		empty := doJSON[providersResponse](t, h, http.MethodGet, "/api/providers", token, nil, http.StatusOK)
		if empty.ActiveID != "" || len(empty.Providers) != 0 {
			t.Fatalf("want empty, got %+v", empty)
		}

		list := doJSON[providersResponse](t, h, http.MethodPost, "/api/providers", token,
			`{"name":"OpenAI","base_url":"https://api.openai.com/v1","api_key":"sk-openai","model":"gpt-4o"}`, http.StatusCreated)
		firstID := list.ActiveID
		if len(list.Providers) != 1 || firstID == "" || list.Providers[0].APIKey == "sk-openai" {
			t.Fatalf("after create1: %+v", list)
		}

		list = doJSON[providersResponse](t, h, http.MethodPost, "/api/providers", token,
			`{"name":"Ollama","base_url":"http://127.0.0.1:11434/v1","model":"llama3","active":false}`, http.StatusCreated)
		if list.ActiveID != firstID || len(list.Providers) != 2 {
			t.Fatalf("after create2: %+v", list)
		}
		var secondID string
		for _, p := range list.Providers {
			if p.ID != firstID {
				secondID = p.ID
			}
		}

		list = doJSON[providersResponse](t, h, http.MethodPost, "/api/providers/"+secondID+"/activate", token, nil, http.StatusOK)
		if list.ActiveID != secondID {
			t.Fatalf("active=%q want %q", list.ActiveID, secondID)
		}
		settings := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
		if settings["provider.model"] != "llama3" || settings["provider.active_id"] != secondID {
			t.Fatalf("settings=%#v", settings)
		}

		list = doJSON[providersResponse](t, h, http.MethodDelete, "/api/providers/"+secondID, token, nil, http.StatusOK)
		if list.ActiveID != firstID || len(list.Providers) != 1 {
			t.Fatalf("after delete: %+v", list)
		}

		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/providers/%20", token, nil), http.StatusBadRequest)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/providers/%20/activate", token, nil), http.StatusBadRequest)
		_ = s
	})

	t.Run("legacy sync, clear api key, stream flag, and malformed registry", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()

		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token,
			`{"provider.kind":"openai-compatible","provider.base_url":"https://api.openai.com/v1","provider.api_key":"sk-legacy","provider.model":"gpt-4o"}`), http.StatusOK)
		synced := doJSON[providersResponse](t, h, http.MethodGet, "/api/providers", token, nil, http.StatusOK)
		if len(synced.Providers) != 1 || synced.ActiveID == "" || synced.Providers[0].Model != "gpt-4o" {
			t.Fatalf("synced=%+v", synced)
		}

		// Create with stream=true and key, update omitting stream (kept), clear key, then stream=false.
		created := doJSON[providersResponse](t, h, http.MethodPost, "/api/providers", token,
			`{"name":"S","base_url":"https://api.openai.com/v1","api_key":"sk-secret","model":"m","stream":true}`, http.StatusCreated)
		var id string
		for _, p := range created.Providers {
			if p.Name == "S" {
				id = p.ID
				if !p.Stream {
					t.Fatalf("stream=%v", p.Stream)
				}
			}
		}
		updated := doJSON[providersResponse](t, h, http.MethodPut, "/api/providers/"+id, token,
			`{"name":"S","base_url":"https://api.openai.com/v1","model":"m2","clear_api_key":true}`, http.StatusOK)
		for _, p := range updated.Providers {
			if p.ID == id && (!p.Stream || p.Model != "m2") {
				t.Fatalf("after omitted stream update: %+v", p)
			}
		}
		updated = doJSON[providersResponse](t, h, http.MethodPut, "/api/providers/"+id, token,
			`{"name":"S","base_url":"https://api.openai.com/v1","model":"m2","stream":false}`, http.StatusOK)
		for _, p := range updated.Providers {
			if p.ID == id && p.Stream {
				t.Fatalf("after stream=false: %+v", p)
			}
		}
		settings := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
		if settings["provider.api_key"] != "" || settings["provider.stream"] != "false" {
			t.Fatalf("settings=%#v", settings)
		}

		if err := s.Store.SetSetting(t.Context(), "providers", `{"entries":`); err != nil {
			t.Fatal(err)
		}
		bad := doHTTP(t, h, http.MethodGet, "/api/settings", token, nil)
		mustStatus(t, bad, http.StatusInternalServerError)
		if !strings.Contains(bad.Body.String(), "parse providers") {
			t.Fatalf("body=%s", bad.Body.String())
		}
	})

	t.Run("list provider models", func(t *testing.T) {
		_, token := newTestServer(t)
		s, token := newTestServer(t)
		h := s.Handler()
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1/models" || r.Header.Get("Authorization") != "Bearer sk-real" {
				t.Fatalf("upstream %s auth=%q", r.URL.Path, r.Header.Get("Authorization"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"id": "model-a"}, {"id": "model-b"}}})
		}))
		defer upstream.Close()

		list := doJSON[providersResponse](t, h, http.MethodPost, "/api/providers", token,
			fmt.Sprintf(`{"name":"P","base_url":%q,"api_key":"sk-real","model":"model-a"}`, upstream.URL+"/v1"), http.StatusCreated)
		res := doJSON[providerModelsResponse](t, h, http.MethodPost, "/api/providers/models", token,
			fmt.Sprintf(`{"id":%q,"base_url":%q,"api_key":%q}`, list.ActiveID, upstream.URL+"/v1", list.Providers[0].APIKey), http.StatusOK)
		if len(res.Models) != 2 || res.Models[0] != "model-a" || res.Models[1] != "model-b" {
			t.Fatalf("models=%v", res.Models)
		}
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/providers/models", token,
			fmt.Sprintf(`{"base_url":%q,"api_key":"sk-real"}`, upstream.URL+"/v1")), http.StatusOK)
		_ = s
	})
}
