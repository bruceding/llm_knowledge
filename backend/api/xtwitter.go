package api

import (
	stdhtml "html"
	"strings"

	"github.com/PuerkitoBio/goquery"
	"golang.org/x/net/html"
)

// X/Twitter DOM snapshots (captured by the browser extension, or replayed from
// a saved index.html) keep X's data-testid markers, while their class names
// are generated utility classes that change with every deploy. The extractor
// keys off the testids only, so a snapshot stays readable even when X ships a
// new stylesheet.

// xContentImageContainers are the X wrappers that hold a tweet's real media:
// attached photos, link-card thumbnails and article media.
const xContentImageContainers = `[data-testid="tweetPhoto"], [data-testid="card.wrapper"], [data-testid="card.layoutLarge.media"], [data-testid="card.layoutSmall.media"]`

// isXTwitterSnapshot reports whether doc looks like an X/Twitter status or
// article page snapshot.
func isXTwitterSnapshot(doc *goquery.Document) bool {
	if doc == nil {
		return false
	}
	return doc.Find(`article[data-testid="tweet"], [data-testid="tweetText"], [data-testid="primaryColumn"]`).Length() > 0
}

// extractXTwitterContent rewrites an X/Twitter snapshot into clean Markdown
// and returns "" when doc is not an X snapshot (leaving it untouched for the
// generic extractor).
//
// It mutates doc in place: page chrome, sidebars, action bars, avatars and
// badges are removed before extraction, so the image download step only sees
// the article's own media and the saved index.html shrinks to the focal tweet.
func extractXTwitterContent(doc *goquery.Document) string {
	if !isXTwitterSnapshot(doc) {
		return ""
	}

	cleanXTwitterNoise(doc)

	root := xTwitterRoot(doc)
	if root == nil || root.Length() == 0 {
		return ""
	}
	pruneToSelection(root)
	quoteCardsToBlockquotes(root)

	var md strings.Builder
	root.Contents().Each(func(_ int, child *goquery.Selection) {
		md.WriteString(convertNodeToMarkdown(child))
	})
	return strings.TrimSpace(cleanExcessiveWhitespace(md.String()))
}

// cleanXTwitterNoise removes everything on an X page that is not the tweet
// itself: page chrome, the right-hand sidebar ("What's happening"), the reply
// composer, action bars, avatars/badges and the screen-reader-only headings.
func cleanXTwitterNoise(doc *goquery.Document) {
	// Non-rendered or interactive-only nodes.
	doc.Find(`script, style, noscript, template, svg, iframe, button`).Remove()

	// Page chrome. X wraps its column headers and sidebars in these landmark
	// tags; the sidebar column additionally carries trends, ads and
	// "who to follow".
	doc.Find(`nav, header, footer, aside, [role="banner"], [role="navigation"], [role="complementary"]`).Remove()
	doc.Find(`[data-testid="sidebarColumn"], [data-testid="Trends"], [data-testid="placementTracking"]`).Remove()

	// X renders the column titles ("Conversation", "Articles", "What's
	// happening") as visually-hidden h1/h2 for screen readers. They are real
	// heading tags, so they would otherwise steal the heading slots in the
	// Markdown (the focal tweet would read "## 对话").
	doc.Find(`h1[aria-hidden="true"], h2[aria-hidden="true"], h3[aria-hidden="true"], h4[aria-hidden="true"]`).Remove()

	// Action bars (reply / repost / like / bookmark / views), social-proof
	// lines, X's inline prompts and the "Show more" affordance of truncated
	// tweets.
	doc.Find(`article[data-testid="tweet"] [role="group"], [data-testid="socialContext"], [data-testid="inlinePrompt"]`).Remove()
	doc.Find(`[data-testid="tweet-text-show-more-link"], [data-testid="tweet-text-show-less-link"]`).Remove()

	// The reply box ("Post your reply") is a contenteditable element whose
	// placeholder otherwise leaks into the copy.
	doc.Find(`[contenteditable="true"], [data-testid^="tweetTextarea"]`).Remove()

	// Avatars live in their own testid container; the <img> inside is a profile
	// picture, never article content.
	doc.Find(`[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container"]`).Remove()

	// The author row carries a relative timestamp ("· 2h") — meaningless in a
	// saved copy — and splits name / handle / time into separate block divs.
	// Collapse it to one inline author line ("**Name @handle**") and drop the
	// timestamp link and the "·" separators around it.
	doc.Find(`[data-testid="User-Name"]`).Each(func(_ int, s *goquery.Selection) {
		self := s.Get(0)
		s.Find("time").Each(func(_ int, t *goquery.Selection) {
			if p := t.Parent(); p.Length() > 0 && p.Get(0) != self {
				p.Remove()
			} else {
				t.Remove()
			}
		})
		s.Find("div, span").Each(func(_ int, c *goquery.Selection) {
			if c.Children().Length() == 0 && strings.TrimSpace(c.Text()) == "·" {
				c.Remove()
			}
		})
		if author := xQuoteAuthorLine(s); author != "" {
			s.SetHtml("<p><strong>" + stdhtml.EscapeString(author) + "</strong></p>")
		}
	})

	// Remaining <img>: twemoji turn back into their alt character, real photos
	// stay, everything else (avatar, org badge, favicon) goes.
	doc.Find("img").Each(func(_ int, s *goquery.Selection) {
		src, _ := s.Attr("src")
		if isTwemojiURL(src) {
			alt, _ := s.Attr("alt")
			if alt == "" {
				s.Remove()
				return
			}
			s.ReplaceWithHtml(stdhtml.EscapeString(alt))
			return
		}
		if !isXContentImage(s) {
			s.Remove()
		}
	})
}

// xTwitterRoot picks the focal content: the first tweet article on a status
// page (later ones are replies/thread continuations), falling back to the
// primary column when the article body lives outside that article.
func xTwitterRoot(doc *goquery.Document) *goquery.Selection {
	col := doc.Find(`[data-testid="primaryColumn"]`).First()

	tweets := doc.Find(`article[data-testid="tweet"]`)
	if tweets.Length() == 0 {
		if col.Length() > 0 {
			return col
		}
		if main := doc.Find("main").First(); main.Length() > 0 {
			return main
		}
		return doc.Selection
	}

	// Replies and thread continuations live as sibling tweet articles below
	// the focal one; the clipped URL points at a single status, so drop them
	// (they would otherwise be downloaded as images, too).
	if tweets.Length() > 1 {
		tweets.Slice(1, tweets.Length()).Remove()
	}
	first := tweets.First()

	// An X Article's body can be rendered as a sibling of the tweet article
	// rather than inside it. When the focal tweet holds less than half of the
	// column's text, the body lives outside — keep the whole column.
	if col.Length() > 0 {
		colText := len(strings.TrimSpace(col.Text()))
		tweetText := len(strings.TrimSpace(first.Text()))
		if tweetText*2 < colText {
			return col
		}
	}
	return first
}

// pruneToSelection removes every node in the document that is neither an
// ancestor nor a descendant of root. After this the document only contains the
// focal content, which is what later pipeline stages (image download, saved
// index.html) should see.
func pruneToSelection(root *goquery.Selection) {
	if root == nil || root.Length() == 0 {
		return
	}
	node := root.Get(0)
	for ; node != nil && node.Parent != nil; node = node.Parent {
		parent := node.Parent
		for child := parent.FirstChild; child != nil; {
			next := child.NextSibling
			if child != node {
				parent.RemoveChild(child)
			}
			child = next
		}
	}
}

// quoteCardsToBlockquotes turns each embedded quoted-tweet card inside root
// into a blockquote so the reader sees quoted context instead of a flattened
// run-on paragraph. The first tweetText in the document is the focal tweet's
// own text and is left alone.
func quoteCardsToBlockquotes(root *goquery.Selection) {
	if root == nil || root.Length() == 0 {
		return
	}
	texts := root.Find(`[data-testid="tweetText"]`)
	if texts.Length() <= 1 {
		return
	}
	focalNode := texts.Get(0)

	texts.Each(func(_ int, text *goquery.Selection) {
		node := text.Get(0)
		if node == nil || node == focalNode {
			return
		}
		if text.Closest("blockquote").Length() > 0 {
			return // already converted on an earlier pass
		}
		card := quoteCardAncestor(text, focalNode, root)
		if card == nil {
			return
		}
		cardToBlockquote(card, text)
	})
}

// quoteCardAncestor walks up from a quoted tweet's text to the smallest
// ancestor that also holds an author row (User-Name) — that container is the
// quote card. It gives up when it reaches the focal tweet's text or the root.
func quoteCardAncestor(text *goquery.Selection, focalNode *html.Node, root *goquery.Selection) *goquery.Selection {
	rootNode := root.Get(0)
	for p := text.Parent(); p.Length() > 0; p = p.Parent() {
		n := p.Get(0)
		if n == nil || n == rootNode {
			return nil
		}
		if containsNode(n, focalNode) {
			return nil
		}
		if p.Find(`[data-testid="User-Name"]`).Length() > 0 {
			return p
		}
	}
	return nil
}

// cardToBlockquote rewrites the quote card in place: author line + quoted text
// + quoted media, wrapped in a <blockquote> element.
func cardToBlockquote(card, text *goquery.Selection) {
	var b strings.Builder

	if author := xQuoteAuthorLine(card.Find(`[data-testid="User-Name"]`).First()); author != "" {
		b.WriteString("<p><strong>" + stdhtml.EscapeString(author) + "</strong></p>")
	}
	if markup, err := goquery.OuterHtml(text); err == nil {
		b.WriteString(markup)
	}
	card.Find(xContentImageContainers).Each(func(_ int, s *goquery.Selection) {
		// Skip containers nested inside another one we already serialized.
		if s.ParentsFiltered(xContentImageContainers).Length() > 0 {
			return
		}
		if markup, err := goquery.OuterHtml(s); err == nil {
			b.WriteString(markup)
		}
	})

	card.Empty()
	card.SetHtml(b.String())
	if n := card.Get(0); n != nil {
		n.Data = "blockquote"
	}
}

// xQuoteAuthorLine flattens X's User-Name row ("Display Name @handle · 2h")
// to "Display Name @handle".
func xQuoteAuthorLine(userName *goquery.Selection) string {
	if userName == nil || userName.Length() == 0 {
		return ""
	}
	clone := userName.Clone()
	clone.Find("time").Remove()
	txt := collapseWhitespace(clone.Text())
	if i := strings.Index(txt, "·"); i >= 0 {
		txt = strings.TrimSpace(txt[:i])
	}
	return txt
}

// containsNode reports whether target is a descendant of parent.
func containsNode(parent, target *html.Node) bool {
	if parent == nil || target == nil {
		return false
	}
	for c := parent.FirstChild; c != nil; c = c.NextSibling {
		if c == target || containsNode(c, target) {
			return true
		}
	}
	return false
}

// isTwemojiURL reports whether src is an X emoji image. Those are rendered as
// <img alt="📣" src="…/emoji/…"> and must come back as text, not as a <img>
// that the reader shows at full resolution.
func isTwemojiURL(src string) bool {
	return strings.Contains(src, "twimg.com/emoji/")
}

// isXContentImage reports whether an <img> is a real content image (tweet
// photo, link-card thumbnail, article cover). Everything else — avatars,
// organisation badges, favicons — is chrome.
func isXContentImage(s *goquery.Selection) bool {
	if s.Closest(xContentImageContainers).Length() > 0 {
		return true
	}
	src, _ := s.Attr("src")
	// Photos served from pbs.twimg.com/media/... are content even if X renames
	// the wrapper's testid; already-localised assets/... paths come from a
	// previous extraction of the same snapshot.
	return strings.Contains(src, "pbs.twimg.com/media/") || strings.HasPrefix(src, "assets/")
}

// promoteTitleToHeading turns a body line that duplicates the document title
// into an H1 heading. X/Twitter Articles render their title as styled body
// text (not a heading), so the extractor sees it as a plain paragraph; the
// reader would otherwise lose the title hierarchy. Only the first few
// non-empty lines are considered, and the match must be exact after whitespace
// normalisation — if the title cannot be found, content is returned unchanged.
func promoteTitleToHeading(content, title string) string {
	want := collapseWhitespace(title)
	if want == "" || len([]rune(want)) < 8 {
		return content
	}

	const maxScan = 8
	lines := strings.Split(content, "\n")
	seen := 0
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		seen++
		if seen > maxScan {
			break
		}
		// A heading, blockquote or image is never the flattened title.
		if strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, ">") || strings.HasPrefix(trimmed, "!") {
			continue
		}
		if strings.EqualFold(collapseWhitespace(trimmed), want) {
			lines[i] = "# " + trimmed
			return strings.Join(lines, "\n")
		}
	}
	return content
}

// collapseWhitespace folds runs of whitespace (including newlines and
// non-breaking spaces) into single spaces and trims the ends.
func collapseWhitespace(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "\u00a0", " ")), " ")
}
