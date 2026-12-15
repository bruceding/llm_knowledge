package api

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"llm-knowledge/config"
	"llm-knowledge/db"

	"github.com/labstack/echo/v4"
)

// splitFrontmatter splits a "---\n…\n---\n\n<body>" markdown file into the raw
// frontmatter block (including its fences and trailing blank line) and the body.
// Returns ("", content) when no frontmatter is present.
func splitFrontmatter(content string) (frontmatter, body string) {
	if !strings.HasPrefix(content, "---\n") {
		return "", content
	}
	rest := content[len("---\n"):]
	idx := strings.Index(rest, "\n---\n")
	if idx < 0 {
		return "", content
	}
	head := content[:len("---\n")+idx+len("\n---\n")]
	body = strings.TrimLeft(rest[idx+len("\n---\n"):], "\n")
	// Normalise to a single blank line between the closing fence and the body.
	return head + "\n", body
}

// reextractWebDocument re-runs the HTML→Markdown extraction for a saved web
// document from the index.html snapshot kept at import time. It is the offline
// repair path for clips made before an extractor fix: the snapshot still holds
// the original DOM, so improved rules apply without re-fetching the page (and
// without the browser extension).
//
// The markdown frontmatter is preserved verbatim; only the body is rewritten.
func reextractWebDocument(userDir string, doc *db.Document) (string, error) {
	rawRelPath := StripUserPrefix(doc.RawPath)
	dir := filepath.Join(userDir, rawRelPath)

	htmlBytes, err := os.ReadFile(filepath.Join(dir, "index.html"))
	if err != nil {
		return "", fmt.Errorf("index.html not readable: %w", err)
	}

	parsed, err := ParseHTML(string(htmlBytes))
	if err != nil {
		return "", fmt.Errorf("failed to parse index.html: %w", err)
	}

	content := ExtractContent(parsed)
	if isXTwitterSnapshot(parsed) {
		content = promoteTitleToHeading(content, doc.Title)
	} else {
		content = stripDuplicateBodyTitle(content, doc.Title)
	}
	content = absolutizeLinks(content, doc.SourceURL)
	if isOpenAIURL(doc.SourceURL) {
		content = cleanOpenAINoise(content)
	}

	mdPath := filepath.Join(dir, "paper.md")
	existing, _ := os.ReadFile(mdPath)
	frontmatter, _ := splitFrontmatter(string(existing))
	if frontmatter == "" {
		// No usable frontmatter (or paper.md missing) — rebuild the minimal one
		// the save pipeline writes.
		date := ""
		if !doc.CreatedAt.IsZero() {
			date = doc.CreatedAt.Format("2006-01-02")
		}
		frontmatter = fmt.Sprintf("---\nsource_url: %s\nsource_type: web\ntitle: %s\ndate: %s\n---\n\n",
			doc.SourceURL, yamlQuote(doc.Title), date)
	}

	mdContent := frontmatter + content
	if err := os.WriteFile(mdPath, []byte(mdContent), 0644); err != nil {
		return "", fmt.Errorf("failed to write paper.md: %w", err)
	}
	return content, nil
}

// ReExtractWebSnapshot re-extracts every web document that still has an
// index.html snapshot (admin only). Used once after an extractor improvement
// to repair existing clips in place.
func (h *WebHandler) ReExtractWebSnapshot(c echo.Context) error {
	var docs []db.Document
	if err := db.DB.Where("source_type = ?", "web").Order("id").Find(&docs).Error; err != nil {
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "failed to list documents"})
	}

	type item struct {
		ID    uint   `json:"id"`
		Title string `json:"title"`
		Chars int    `json:"chars,omitempty"`
		Error string `json:"error,omitempty"`
	}
	results := make([]item, 0, len(docs))
	updated, skipped := 0, 0

	for i := range docs {
		doc := &docs[i]
		userDir := config.GetUserDir(h.DataDir, doc.UserID)
		content, err := reextractWebDocument(userDir, doc)
		if err != nil {
			skipped++
			results = append(results, item{ID: doc.ID, Title: doc.Title, Error: err.Error()})
			continue
		}
		updated++
		results = append(results, item{ID: doc.ID, Title: doc.Title, Chars: len(content)})
	}

	return c.JSON(http.StatusOK, echo.Map{
		"total":   len(docs),
		"updated": updated,
		"skipped": skipped,
		"results": results,
	})
}
