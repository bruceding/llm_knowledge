package api

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFetchFullArticleContent(t *testing.T) {
	// Create temp assets dir
	tmpDir, err := os.MkdirTemp("", "rss-test")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmpDir)

	assetsDir := tmpDir + "/assets"
	os.MkdirAll(assetsDir, 0755)

	// Test fetching a real article
	content, imgs, errs, err := fetchFullArticleContent(
		"https://internals-for-interns.com/posts/zfs-filesystem/",
		assetsDir,
	)

	if err != nil {
		t.Logf("Fetch error: %v", err)
		// Don't fail on network errors, just log
		return
	}

	// Check content is substantial (not just excerpt)
	if len(content) < 500 {
		t.Errorf("Expected substantial content (>500 chars), got %d chars: %s", len(content), content[:200])
	}

	// Should contain key sections from the article
	if !strings.Contains(content, "block pointer") {
		t.Errorf("Expected content about 'block pointer', got: %s", content[:300])
	}

	t.Logf("Success: got %d chars, %d images downloaded, %d image errors", len(content), imgs, errs)
}

func TestClaudeBlogRSSLayout(t *testing.T) {
	const source = "https://claude.dev/blog/example/"
	const markup = `<div class="wrap"><div class="hero"><span>Playbooks</span><h1>Duplicate title</h1><p class="standfirst">The real introduction.</p></div>
	<div class="body-grid"><aside>Jump to section</aside><div id="body" class="prose">
	<section><h2>Results</h2><p>First <a href="#results">paragraph</a>.</p>
	<figure><div class="fig-draw" aria-label="Chess match results">
	<svg id="chess-engine-matches" class="art-diagram-wide"><text>Opponent</text><text>Won</text><text>Drawn</text><text>Lost</text><text>Opus 5.5</text><text>98</text><text>2</text><text>0</text><text>Fable</text><text>93</text><text>6</text><text>1</text></svg>
	<svg class="art-diagram-narrow"><text>Duplicate SVG</text></svg></div><figcaption><span>FIG A</span> Chess engines</figcaption></figure>
	<figure><div class="art-anim-box"><video src="/media/example.mp4" poster="assets/poster.jpg"></video><img src="assets/poster.jpg" alt="Poster"><button>Play video</button></div><figcaption>Demo caption</figcaption></figure>
	<figure><video><source src="/media/another.mp4" type="video/mp4"></video></figure>
	<figure><video src="javascript:alert(1)"></video></figure>
	<pre><code class="language-go">fmt.Println(1)</code></pre><button>CopyCopied</button></section></div></div>
	<div class="more-sec">Related posts</div></div>`
	doc, err := ParseHTML(markup)
	if err != nil {
		t.Fatal(err)
	}
	md, _, _, err := renderRSSArticle(doc, t.TempDir(), source)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"The real introduction.\n\n", "## Results", source + "#results", "| Opponent | Won | Drawn | Lost |", "| Opus 5.5 | 98 | 2 | 0 |", "![Poster](assets/poster.jpg)", "[Watch video](https://claude.dev/media/example.mp4)", "[Watch video](https://claude.dev/media/another.mp4)", "FIG A Chess engines", "Demo caption", "```go\nfmt.Println(1)"} {
		if !strings.Contains(md, want) {
			t.Errorf("missing %q in:\n%s", want, md)
		}
	}
	for _, noise := range []string{"Duplicate title", "Jump to section", "Related posts", "Duplicate SVG", "Play video", "CopyCopied", "javascript:"} {
		if strings.Contains(md, noise) {
			t.Errorf("unexpected %q in:\n%s", noise, md)
		}
	}
	if count := strings.Count(md, "assets/poster.jpg"); count != 1 {
		t.Errorf("expected one poster, got %d", count)
	}
}

func TestRewriteRSSBody(t *testing.T) {
	path := filepath.Join(t.TempDir(), "article.md")
	const header = "# A title\n\n**Source:** A feed\n\n![cover](assets/cover.jpg)\n\n## Content\n\n"
	const old = header + "Old body\n\n"
	if err := os.WriteFile(path, []byte(old), 0644); err != nil {
		t.Fatal(err)
	}
	assertSaved := func(want string) {
		t.Helper()
		got, err := os.ReadFile(path)
		if err != nil || string(got) != want {
			t.Fatalf("saved markdown = %q, err = %v; want %q", got, err, want)
		}
	}
	fetchErr := errors.New("fetch failed")
	if _, err := rewriteRSSBody(path, func() (string, error) { return "", fetchErr }); !errors.Is(err, fetchErr) {
		t.Fatalf("expected fetch error, got %v", err)
	}
	assertSaved(old)
	if _, err := rewriteRSSBody(path, func() (string, error) { return " \n", nil }); err == nil {
		t.Fatal("empty extraction should not replace the saved article")
	}
	assertSaved(old)
	const updated = header + "New body\n\n"
	got, err := rewriteRSSBody(path, func() (string, error) { return "New body", nil })
	if err != nil || got != updated {
		t.Fatalf("re-extract = %q, err = %v; want %q", got, err, updated)
	}
	assertSaved(updated)
}

func TestRSSHandlerExists(t *testing.T) {
	h := RSSHandler{DataDir: "/tmp"}
	if h.DataDir != "/tmp" {
		t.Error("Expected DataDir")
	}
}

func TestSanitizeFilename(t *testing.T) {
	tests := []struct{ input, want string }{
		{"simple", "simple"},
		{"hello world", "hello-world"},
		{"a/b\\c:d", "a-b-c-d"},
		{"it's", "its"},
		{"  trim  ", "trim"},
		{strings.Repeat("a", 150), strings.Repeat("a", 100)},
		{"file<name>test", "file-name-test"},
		{"pipe|star*quest?", "pipe-star-quest-"},
		{"\"quoted\"", "-quoted-"},
	}
	for _, tt := range tests {
		if got := sanitizeFilename(tt.input); got != tt.want {
			t.Errorf("sanitizeFilename(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

func TestProcessHTMLToMarkdown_PreTagIndentation(t *testing.T) {
	// Test that syntax-highlighted HTML with indentation is cleaned up.
	// Note: no Go-source indentation inside the raw string — whitespace in <pre> is meaningful.
	html := `<div class="codehilite"><pre><span></span><code><span class="p">...</span>
<span class="k">union</span><span class="w"> </span><span class="k">all</span>
<span class="k">select</span>
<span class="w">  </span><span class="n">id</span><span class="p">,</span>
<span class="w">  </span><span class="s1">&#39;beat&#39;</span><span class="w"> </span><span class="k">as</span><span class="w"> </span><span class="k">type</span>
</code></pre></div>`

	result, _, _ := processHTMLToMarkdown(html, "/tmp", "http://example.com")

	// Check that it's properly formatted as a code block
	if !strings.Contains(result, "```") {
		t.Error("Expected code block syntax")
	}

	// Top-level lines (union, select) should have no leading indentation
	if strings.Contains(result, "    union") {
		t.Errorf("Top-level code lines should not have excessive indentation, got: %s", result)
	}

	// Relative indentation (e.g. 2 spaces before "id,") should be preserved
	if !strings.Contains(result, "  id,") {
		t.Errorf("Relative indentation should be preserved, got: %s", result)
	}
}

func TestProcessHTMLToMarkdown_BasicElements(t *testing.T) {
	tests := []struct {
		name    string
		html    string
		want    string
		notWant string
	}{
		{
			name: "paragraph",
			html: "<p>Hello World</p>",
			want: "Hello World",
		},
		{
			name: "heading",
			html: "<h2>Title</h2>",
			want: "## Title",
		},
		{
			name: "link",
			html: `<a href="https://example.com">Link</a>`,
			want: "[Link](https://example.com)",
		},
		{
			name: "blockquote",
			html: "<blockquote><p>Quote text</p></blockquote>",
			want: "> Quote text",
		},
		{
			name: "inline code",
			html: "<code>inline code</code>",
			want: "`inline code`",
		},
		{
			name: "bold",
			html: "<strong>bold text</strong>",
			want: "**bold text**",
		},
		{
			name: "italic",
			html: "<em>italic text</em>",
			want: "*italic text*",
		},
		{
			name:    "inline code with surrounding text",
			html:    "<p>Use the <code>fmt</code> package.</p>",
			want:    "Use the `fmt` package.",
			notWant: "Use the`fmt`",
		},
		{
			name:    "italic with surrounding text",
			html:    "<p>This is <em>important</em> news.</p>",
			want:    "This is *important* news.",
			notWant: "This is*important*",
		},
		{
			name:    "bold with surrounding text",
			html:    "<p>This is <strong>critical</strong> information.</p>",
			want:    "This is **critical** information.",
			notWant: "This is**critical**",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result, _, _ := processHTMLToMarkdown(tt.html, "/tmp", "http://example.com")
			if !strings.Contains(result, tt.want) {
				t.Errorf("Expected '%s' in result, got: %s", tt.want, result)
			}
			if tt.notWant != "" && strings.Contains(result, tt.notWant) {
				t.Errorf("Did not expect '%s' in result, got: %s", tt.notWant, result)
			}
		})
	}
}
