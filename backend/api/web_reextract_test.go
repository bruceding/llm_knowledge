package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"llm-knowledge/db"
)

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestReextractWebDocument_RepairsXClipFromSnapshot(t *testing.T) {
	userDir := t.TempDir()
	rawRel := "raw/web/harness-loop-graph"
	dir := filepath.Join(userDir, rawRel)
	writeTestFile(t, filepath.Join(dir, "index.html"), xArticleSnapshot)
	writeTestFile(t, filepath.Join(dir, "paper.md"),
		"---\nsource_url: https://x.com/0xjmori/status/2131733742292963674\nsource_type: web\ntitle: \"Harness, Loop and Graph\"\ndate: 2026-12-14\n---\n\n## 对话\n\nold noisy extraction\n")

	doc := &db.Document{
		Title:     "Harness, Loop and Graph",
		RawPath:   "users/1/" + rawRel,
		SourceURL: "https://x.com/0xjmori/status/2131733742292963674",
	}

	content, err := reextractWebDocument(userDir, doc)
	if err != nil {
		t.Fatalf("reextractWebDocument: %v", err)
	}

	for _, want := range []string{
		"**Same model, same prompt, completely different agent.**",
		"> **Someone @someone**",
		"![Cover](https://pbs.twimg.com/media/cover.jpg)",
	} {
		if !strings.Contains(content, want) {
			t.Errorf("re-extracted content missing %q\n%s", want, content)
		}
	}
	for _, bad := range []string{"当前趋势", "对话", "avatar_normal.jpg", "Show more"} {
		if strings.Contains(content, bad) {
			t.Errorf("re-extracted content still has noise %q\n%s", bad, content)
		}
	}

	md, err := os.ReadFile(filepath.Join(dir, "paper.md"))
	if err != nil {
		t.Fatalf("read paper.md: %v", err)
	}
	s := string(md)
	if !strings.HasPrefix(s, "---\nsource_url: https://x.com/0xjmori/status/2131733742292963674\n") {
		t.Errorf("frontmatter was not preserved verbatim:\n%s", s[:min(len(s), 300)])
	}
	if !strings.Contains(s, "**Same model, same prompt, completely different agent.**") {
		t.Errorf("paper.md was not rewritten with the new extraction:\n%s", s)
	}
	if strings.Contains(s, "old noisy extraction") {
		t.Errorf("paper.md still carries the old body:\n%s", s)
	}
}

func TestReextractWebDocument_SynthesizesFrontmatterWhenMissing(t *testing.T) {
	userDir := t.TempDir()
	rawRel := "raw/web/bare"
	dir := filepath.Join(userDir, rawRel)
	writeTestFile(t, filepath.Join(dir, "index.html"), `<html><body><article><p>Hello world</p></article></body></html>`)

	doc := &db.Document{
		Title:     "Bare Page",
		RawPath:   "users/1/" + rawRel,
		SourceURL: "https://example.com/bare",
	}

	if _, err := reextractWebDocument(userDir, doc); err != nil {
		t.Fatalf("reextractWebDocument: %v", err)
	}
	md, err := os.ReadFile(filepath.Join(dir, "paper.md"))
	if err != nil {
		t.Fatalf("read paper.md: %v", err)
	}
	s := string(md)
	if !strings.HasPrefix(s, "---\nsource_url: https://example.com/bare\n") {
		t.Errorf("frontmatter was not synthesized:\n%s", s)
	}
	if !strings.Contains(s, "Hello world") {
		t.Errorf("body missing:\n%s", s)
	}
}

func TestReextractWebDocument_MissingSnapshot(t *testing.T) {
	userDir := t.TempDir()
	doc := &db.Document{
		Title:     "Gone",
		RawPath:   "users/1/raw/web/gone",
		SourceURL: "https://x.com/x/status/1",
	}
	if _, err := reextractWebDocument(userDir, doc); err == nil {
		t.Fatal("expected an error when index.html is missing")
	} else if !strings.Contains(err.Error(), "index.html") {
		t.Fatalf("error should mention index.html, got %v", err)
	}
}

func TestSplitFrontmatter(t *testing.T) {
	fm, body := splitFrontmatter("---\ntitle: T\n---\n\nBody line\n")
	if fm != "---\ntitle: T\n---\n\n" {
		t.Errorf("frontmatter = %q", fm)
	}
	if body != "Body line\n" {
		t.Errorf("body = %q", body)
	}

	fm2, body2 := splitFrontmatter("no frontmatter here")
	if fm2 != "" || body2 != "no frontmatter here" {
		t.Errorf("unexpected split: %q / %q", fm2, body2)
	}
}
