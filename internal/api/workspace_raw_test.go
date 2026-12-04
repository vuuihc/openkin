package api

import (
	"bytes"
	"net/http"
	neturl "net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

var rawPNG = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

func TestWorkspaceRawPreviewDownloadAndBounds(t *testing.T) {
	t.Run("raw image inline, non-drawable attachments, and filename escaping", func(t *testing.T) {
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		root := t.TempDir()
		mustWriteBytes(t, filepath.Join(root, "shot.png"), rawPNG)
		mustWriteBytes(t, filepath.Join(root, "my shot.png"), rawPNG)
		mustWriteBytes(t, filepath.Join(root, `say "hi".png`), rawPNG)
		mustWriteFile(t, filepath.Join(root, "logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
		mustWriteBytes(t, filepath.Join(root, "dump.bin"), []byte{0x00, 0x01})
		taskID := insertWorkspaceTask(t, s.Store, root)
		ws := insertRawGeneration(t, s, taskID, root, nil)
		base := "/api/tasks/" + taskID + "/workspaces/" + ws.ID + "/file?path="

		mustStatus(t, doHTTP(t, h, http.MethodGet, base+"shot.png", token, nil), http.StatusBadRequest)
		rec := doHTTP(t, h, http.MethodGet, base+"shot.png&raw=1", token, nil)
		mustStatus(t, rec, http.StatusOK)
		if !bytes.Equal(rec.Body.Bytes(), rawPNG) ||
			rec.Header().Get("Content-Type") != "image/png" ||
			rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
			rec.Header().Get("Cache-Control") != "no-store" ||
			rec.Header().Get("Content-Length") != strconv.Itoa(len(rawPNG)) ||
			rec.Header().Get("Content-Disposition") != "inline; filename=shot.png" {
			t.Fatalf("raw png headers=%v len=%d", rec.Header(), rec.Body.Len())
		}

		for _, name := range []string{"logo.svg", "dump.bin"} {
			r := doHTTP(t, h, http.MethodGet, base+name+"&raw=1", token, nil)
			mustStatus(t, r, http.StatusOK)
			if r.Header().Get("Content-Type") != "application/octet-stream" ||
				r.Header().Get("Content-Disposition") != "attachment; filename="+name {
				t.Fatalf("%s headers=%v", name, r.Header())
			}
		}

		// Download vs raw disposition & quoted filenames.
		for _, tc := range []struct {
			query, wantType, wantDisp string
		}{
			{"my%20shot.png&raw=1", "image/png", `inline; filename="my shot.png"`},
			{"my%20shot.png&download=1", "image/png", `attachment; filename="my shot.png"`},
			{"my%20shot.png&raw=1&download=1", "image/png", `attachment; filename="my shot.png"`},
			{neturl.QueryEscape(`say "hi".png`) + "&download=1", "image/png", `attachment; filename="say \"hi\".png"`},
		} {
			r := doHTTP(t, h, http.MethodGet, base+tc.query, token, nil)
			mustStatus(t, r, http.StatusOK)
			if r.Header().Get("Content-Type") != tc.wantType || r.Header().Get("Content-Disposition") != tc.wantDisp {
				t.Fatalf("%s type=%q disp=%q", tc.query, r.Header().Get("Content-Type"), r.Header().Get("Content-Disposition"))
			}
		}

		// Source raw & download.
		srcRaw := doHTTP(t, h, http.MethodGet, "/api/tasks/"+taskID+"/source/file?path=shot.png&raw=1", token, nil)
		mustStatus(t, srcRaw, http.StatusOK)
		if !bytes.Equal(srcRaw.Body.Bytes(), rawPNG) || srcRaw.Header().Get("Content-Type") != "image/png" {
			t.Fatalf("source raw headers=%v", srcRaw.Header())
		}
		srcDL := doHTTP(t, h, http.MethodGet, "/api/tasks/"+taskID+"/source/file?path=shot.png&download=1", token, nil)
		mustStatus(t, srcDL, http.StatusOK)
		if !bytes.Equal(srcDL.Body.Bytes(), rawPNG) || srcDL.Header().Get("Content-Disposition") != "attachment; filename=shot.png" {
			t.Fatalf("source dl headers=%v", srcDL.Header())
		}
	})

	t.Run("rawFileType table", func(t *testing.T) {
		for _, tc := range []struct {
			name, wantType string
			wantInline     bool
		}{
			{"shot.png", "image/png", true}, {"SHOT.PNG", "image/png", true},
			{"photo.jpeg", "image/jpeg", true}, {"photo.jpg", "image/jpeg", true},
			{"anim.gif", "image/gif", true}, {"shot.webp", "image/webp", true},
			{"shot.bmp", "image/bmp", true}, {"favicon.ico", "image/x-icon", true},
			{"shot.avif", "image/avif", true}, {"report.pdf", "application/pdf", false},
			{"logo.svg", "application/octet-stream", false}, {"page.html", "application/octet-stream", false},
			{"notes.txt", "application/octet-stream", false}, {"Makefile", "application/octet-stream", false},
			{"archive.tar.gz", "application/octet-stream", false},
		} {
			gotType, gotInline := rawFileType(tc.name)
			if gotType != tc.wantType || gotInline != tc.wantInline {
				t.Fatalf("rawFileType(%q) = %q,%v want %q,%v", tc.name, gotType, gotInline, tc.wantType, tc.wantInline)
			}
		}
	})

	t.Run("caps, traversal bounds, and streaming download", func(t *testing.T) {
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		baseDir := t.TempDir()
		root := filepath.Join(baseDir, "ws")
		mustWriteBytes(t, filepath.Join(root, "huge.png"), make([]byte, 4*1024*1024+1))
		mustWriteBytes(t, filepath.Join(root, "atcap.png"), make([]byte, 4*1024*1024))
		big := bytes.Repeat([]byte{0x1a}, 4*1024*1024+1)
		mustWriteBytes(t, filepath.Join(root, "talk.mp4"), big)
		mustWriteBytes(t, filepath.Join(baseDir, "leak.png"), []byte("LEAKED-CONTENT"))
		if err := os.Symlink(filepath.Join(baseDir, "leak.png"), filepath.Join(root, "escape.png")); err != nil {
			t.Fatal(err)
		}
		taskID := insertWorkspaceTask(t, s.Store, root)
		ws := insertRawGeneration(t, s, taskID, root, nil)
		base := "/api/tasks/" + taskID + "/workspaces/" + ws.ID + "/file?path="

		for _, tc := range []struct {
			path string
			want int
			says string
		}{
			{"huge.png&raw=1", http.StatusBadRequest, "file exceeds"},
			{"../leak.png&raw=1", http.StatusBadRequest, ""},
			{"escape.png&raw=1", http.StatusBadRequest, ""},
			{"talk.mp4&raw=1", http.StatusBadRequest, ""},
		} {
			r := doHTTP(t, h, http.MethodGet, base+tc.path, token, nil)
			mustStatus(t, r, tc.want)
			if strings.Contains(r.Body.String(), "LEAKED-CONTENT") {
				t.Fatalf("leaked on %s", tc.path)
			}
			if tc.says != "" && !strings.Contains(r.Body.String(), tc.says) {
				t.Fatalf("%s=%s", tc.path, r.Body.String())
			}
		}

		if r := doHTTP(t, h, http.MethodGet, base+"atcap.png&raw=1", token, nil); r.Code != http.StatusOK || r.Body.Len() != 4*1024*1024 {
			t.Fatalf("atcap=%d len=%d", r.Code, r.Body.Len())
		}
		dl := doHTTP(t, h, http.MethodGet, base+"talk.mp4&download=1", token, nil)
		mustStatus(t, dl, http.StatusOK)
		if !bytes.Equal(dl.Body.Bytes(), big) || dl.Header().Get("Content-Disposition") != "attachment; filename=talk.mp4" {
			t.Fatalf("dl len=%d disp=%q", dl.Body.Len(), dl.Header().Get("Content-Disposition"))
		}
	})
}

func TestWorkspaceSnapshotRawAndRemoteRejection(t *testing.T) {
	t.Run("snapshot sides and git cap", func(t *testing.T) {
		requireGitBin(t)
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		repo := t.TempDir()
		initRepo(t, repo)
		mustWriteBytes(t, filepath.Join(repo, "shot.png"), rawPNG)
		gitRun(t, repo, "add", "shot.png")
		gitRun(t, repo, "commit", "-m", "add image")
		baseOID := gitOutput(t, repo, "rev-parse", "HEAD")

		editedPNG := append(append([]byte{}, rawPNG...), "\x00\x00\x00\x10IDAT"...)
		atCap := bytes.Repeat([]byte{'a'}, 4*1024*1024)
		overCap := bytes.Repeat([]byte{'b'}, 4*1024*1024+1)
		mustWriteBytes(t, filepath.Join(repo, "shot.png"), editedPNG)
		mustWriteBytes(t, filepath.Join(repo, "atcap.mp4"), atCap)
		mustWriteBytes(t, filepath.Join(repo, "over.mp4"), overCap)
		gitRun(t, repo, "add", "shot.png", "atcap.mp4", "over.mp4")
		gitRun(t, repo, "commit", "-m", "edit and large")
		finalTree := gitOutput(t, repo, "rev-parse", "HEAD^{tree}")

		taskID := insertWorkspaceTask(t, s.Store, repo)
		ws := insertRawGeneration(t, s, taskID, repo, func(ws *store.WorkspaceGeneration) {
			ws.State, ws.BaseOID, ws.FinalTreeOID = store.WorkspaceIntegrated, baseOID, finalTree
		})
		base := "/api/tasks/" + taskID + "/workspaces/" + ws.ID + "/file"

		for side, want := range map[string][]byte{"base": rawPNG, "final": editedPNG} {
			r := doHTTP(t, h, http.MethodGet, base+"?path=shot.png&raw=1&side="+side, token, nil)
			mustStatus(t, r, http.StatusOK)
			if !bytes.Equal(r.Body.Bytes(), want) || r.Header().Get("Content-Type") != "image/png" {
				t.Fatalf("%s mismatch", side)
			}
			both := doHTTP(t, h, http.MethodGet, base+"?path=shot.png&raw=1&download=1&side="+side, token, nil)
			if both.Header().Get("Content-Disposition") != "attachment; filename=shot.png" {
				t.Fatalf("%s raw+download=%q", side, both.Header().Get("Content-Disposition"))
			}
		}
		dlBase := doHTTP(t, h, http.MethodGet, base+"?path=shot.png&download=1&side=base", token, nil)
		if !bytes.Equal(dlBase.Body.Bytes(), rawPNG) || dlBase.Header().Get("Content-Disposition") != "attachment; filename=shot.png" {
			t.Fatalf("dlBase=%v", dlBase.Header())
		}
		dlCap := doHTTP(t, h, http.MethodGet, base+"?side=final&download=1&path=atcap.mp4", token, nil)
		mustStatus(t, dlCap, http.StatusOK)
		if !bytes.Equal(dlCap.Body.Bytes(), atCap) || dlCap.Header().Get("Content-Type") != "application/octet-stream" {
			t.Fatalf("dlCap len=%d", dlCap.Body.Len())
		}
		over := doHTTP(t, h, http.MethodGet, base+"?side=final&download=1&path=over.mp4", token, nil)
		mustStatus(t, over, http.StatusBadRequest)
		if !strings.Contains(over.Body.String(), "too large") {
			t.Fatalf("over=%s", over.Body.String())
		}
	})

	t.Run("remote raw and download refused without asking machine", func(t *testing.T) {
		work, here := twoCheckouts(t)
		mustWriteFile(t, filepath.Join(work, "shot.png"), string(rawPNG))
		s, h, master, deviceID := hubWith(t, nil, nil, filepath.Dir(work))
		tk := remoteTask(t, s, deviceID, here, anchoredAt(t, s, deviceID, work))

		for _, q := range []string{"/source/file?path=shot.png&raw=1", "/source/file?path=shot.png&download=1"} {
			r := doHTTP(t, h, http.MethodGet, "/api/tasks/"+tk.ID+q, master, nil)
			mustStatus(t, r, http.StatusNotImplemented)
			if !strings.Contains(r.Body.String(), "remote") {
				t.Fatalf("%s=%s", q, r.Body.String())
			}
		}
		if r := doHTTP(t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/source/file?path=shot.png", master, nil); r.Code == http.StatusNotImplemented {
			t.Fatalf("text read refused as raw: %s", r.Body.String())
		}
	})
}
