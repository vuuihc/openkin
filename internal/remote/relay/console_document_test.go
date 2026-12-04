package relay

import (
	"io/fs"
	"regexp"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/web"
)

func TestShippedConsoleNamesItsManifestWithCredentials(t *testing.T) {
	sub, err := fs.Sub(web.FS, "dist")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := fs.ReadFile(sub, "index.html")
	if err != nil {
		t.Fatal(err)
	}

	links := regexp.MustCompile(`(?is)<link\b[^>]*\brel\s*=\s*["']?manifest["']?[^>]*>`).
		FindAllString(string(doc), -1)
	if len(links) != 1 {
		t.Fatalf("index.html names %d manifest links, want exactly one: %q", len(links), links)
	}
	if link := links[0]; !strings.Contains(link, `crossorigin="use-credentials"`) {
		t.Fatalf("manifest link %q fetches without credentials: the relay no longer "+
			"rewrites the document, so this request would reach the worker carrying "+
			"neither a cookie nor a query and be refused", link)
	}

	href := regexp.MustCompile(`(?is)\bhref\s*=\s*["']([^"']*)["']`).FindStringSubmatch(links[0])
	if href == nil {
		t.Fatalf("manifest link %q names no href", links[0])
	}
	if !strings.HasPrefix(href[1], "/") || strings.HasPrefix(href[1], "//") {
		t.Fatalf("manifest href %q is not a root-absolute path on the console's own origin", href[1])
	}
	if _, err := fs.Stat(sub, strings.TrimPrefix(href[1], "/")); err != nil {
		t.Fatalf("manifest href %q is not a file the console serves: %v", href[1], err)
	}
}
