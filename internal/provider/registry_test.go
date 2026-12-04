package provider

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/secret"
	"github.com/vuuihc/openkin/internal/store"
)

func TestRegistryLifecycleAndLegacyMigration(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)

	// Legacy SaveConfig migrates cleanly into LoadRegistry and LoadConfig.
	if err := SaveConfig(ctx, st, Config{Kind: "openai-compatible", BaseURL: "https://legacy.example/v1", APIKey: "sk-legacy", Model: "m0", Stream: true}, false); err != nil {
		t.Fatal(err)
	}
	reg, err := LoadRegistry(ctx, st)
	if err != nil || len(reg.Entries) != 1 || reg.ActiveID == "" {
		t.Fatalf("migrated reg=%+v err=%v", reg, err)
	}
	cfg, err := LoadConfig(ctx, st)
	if err != nil || cfg.APIKey != "sk-legacy" || !cfg.Stream {
		t.Fatalf("migrated cfg=%+v err=%v", cfg, err)
	}

	// Upsert, preserve masked key, SetActive, Public masking, DeleteEntry fallback & last delete.
	reg, err = UpsertEntry(ctx, st, Entry{ID: "p1", Name: "Primary", BaseURL: "https://p1.example/v1", APIKey: "sk-111111111111", Model: "m1"}, true)
	if err != nil || reg.ActiveID != "p1" {
		t.Fatalf("upsert p1=%+v err=%v", reg, err)
	}
	masked := MaskAPIKey("sk-111111111111")
	reg, err = UpsertEntry(ctx, st, Entry{ID: "p1", Name: "Primary", BaseURL: "https://p1.example/v1", APIKey: masked, Model: "m1-v2"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if p1, ok := reg.ByID("p1"); !ok || p1.APIKey != "sk-111111111111" || p1.Model != "m1-v2" {
		t.Fatalf("masked update=%+v", p1)
	}
	if _, err := SetActive(ctx, st, "missing"); err == nil {
		t.Fatal("expected missing active error")
	}
	if pub := reg.Public(); len(pub) != 2 || pub[0].APIKey == "sk-legacy" {
		t.Fatalf("public=%+v", pub)
	}
	if _, err := DeleteEntry(ctx, st, "p1"); err != nil {
		t.Fatal(err)
	}
	reg, err = DeleteEntry(ctx, st, reg.Entries[0].ID)
	if err != nil || len(reg.Entries) != 0 {
		t.Fatalf("delete remaining=%+v err=%v", reg, err)
	}
}

func TestRegistryAtomicityAndStorageErrors(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	if err := SaveRegistry(ctx, st, Registry{ActiveID: "old", Entries: []Entry{{ID: "old", Name: "Old", Kind: "openai-compatible", BaseURL: "https://old.example/v1", APIKey: "old-key", Model: "old-model"}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB().Exec(`CREATE TRIGGER fail_provider_model BEFORE UPDATE OF value ON settings WHEN OLD.key = 'provider.model' AND NEW.value = 'new-model' BEGIN SELECT RAISE(ABORT, 'injected'); END`); err != nil {
		t.Fatal(err)
	}
	if err := SaveRegistry(ctx, st, Registry{ActiveID: "new", Entries: []Entry{{ID: "new", Name: "New", Kind: "openai-compatible", BaseURL: "https://new.example/v1", APIKey: "new-key", Model: "new-model"}}}); err == nil {
		t.Fatal("expected rollback error")
	}
	if v, _ := st.GetSetting(ctx, KeyModel); v != "old-model" {
		t.Fatalf("rolled back model=%q", v)
	}

	st2 := openTestStore(t)
	_ = SaveConfig(ctx, st2, Config{Kind: "openai-compatible", BaseURL: "https://legacy.example/v1", Model: "legacy-model"}, false)
	if _, err := st2.DB().Exec(`CREATE TRIGGER fail_provider_migration BEFORE INSERT ON settings WHEN NEW.key = 'providers' BEGIN SELECT RAISE(ABORT, 'injected'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadRegistry(ctx, st2); err == nil || !strings.Contains(err.Error(), "persist legacy provider migration") {
		t.Fatalf("migration error=%v", err)
	}
	if _, err := st2.GetSetting(ctx, KeyProviders); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("providers should not survive: %v", err)
	}
	_ = st2.Close()
	if _, err := LoadRegistry(ctx, st2); err == nil {
		t.Fatal("expected closed-store error")
	}
}

func TestSecretsAndMetadataIsolation(t *testing.T) {
	ctx := context.Background()
	st, sec := metadataTestStore(t)

	if _, err := UpsertEntry(ctx, st, Entry{ID: "p1", Name: "P1", BaseURL: "https://p1.example/v1", APIKey: "sk-secret", Model: "m1"}, true); err != nil {
		t.Fatal(err)
	}
	_ = st.SetSetting(ctx, KeyActiveProvider, "dangling")
	cfg, err := LoadConfigMetadata(ctx, st)
	if err != nil || cfg.Model != "m1" || sec.readCount() != 0 {
		t.Fatalf("metadata cfg=%+v reads=%d err=%v", cfg, sec.readCount(), err)
	}
	full, err := LoadConfig(ctx, st)
	if err != nil || full.APIKey != "sk-secret" || sec.readCount() == 0 {
		t.Fatalf("hydrated cfg=%+v reads=%d err=%v", full, sec.readCount(), err)
	}

	_ = st.SetSetting(ctx, KeyProviders, "{not json")
	if _, err := LoadConfigMetadata(ctx, st); err == nil {
		t.Fatal("expected malformed KeyProviders error")
	}

	// FileStore externalizes key out of SQLite and Clear/Delete removes it.
	fs, err := secret.NewFileStore(filepath.Join(t.TempDir(), "secrets"))
	if err != nil {
		t.Fatal(err)
	}
	SetSecretStore(fs)
	st3 := openTestStore(t)
	if _, err := UpsertEntry(ctx, st3, Entry{ID: "ext", Name: "Ext", BaseURL: "https://ext.example/v1", APIKey: "sk-file", Model: "m"}, true); err != nil {
		t.Fatal(err)
	}
	raw, _ := st3.GetSetting(ctx, KeyProviders)
	if strings.Contains(raw, "sk-file") {
		t.Fatal("plaintext leaked to sqlite")
	}
	if _, err := ClearEntryAPIKey(ctx, st3, "ext"); err != nil {
		t.Fatal(err)
	}
	if _, err := fs.Get(secretReference("ext")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected cleared secret, got %v", err)
	}
}
