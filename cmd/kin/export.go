package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

type exportManifest struct {
	Version   int               `json:"version"`
	CreatedAt int64             `json:"created_at"`
	Files     map[string]string `json:"files"`
}

func runExport(args []string) error {
	if len(args) != 2 || args[0] != "--output" || strings.TrimSpace(args[1]) == "" {
		return fmt.Errorf("usage: kin export --output <path.zip>")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	stateDir := filepath.Join(home, ".kin")
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer st.Close()
	tmp, err := os.MkdirTemp("", "kin-export-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := st.ExportDirectory(context.Background(), tmp); err != nil {
		return err
	}
	for _, dir := range []string{"artifacts", "projects"} {
		if err := store.CopyOwnedTree(filepath.Join(stateDir, dir), filepath.Join(tmp, dir), 64<<20); err != nil {
			return fmt.Errorf("copy %s: %w", dir, err)
		}
	}
	fsys := os.DirFS(tmp)
	manifest := exportManifest{Version: 1, CreatedAt: time.Now().UnixMilli(), Files: map[string]string{}}
	if err := fs.WalkDir(fsys, ".", func(rel string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		f, err := fsys.Open(rel)
		if err != nil {
			return err
		}
		defer f.Close()
		h := sha256.New()
		if _, err := io.Copy(h, f); err != nil {
			return err
		}
		manifest.Files[rel] = hex.EncodeToString(h.Sum(nil))
		return nil
	}); err != nil {
		return err
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmp, "manifest.json"), append(data, '\n'), 0o600); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(args[1]), 0o700); err != nil {
		return err
	}
	out, err := os.OpenFile(args[1], os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	archive := zip.NewWriter(out)
	err = archive.AddFS(fsys)
	if closeErr := archive.Close(); err == nil {
		err = closeErr
	}
	return err
}
