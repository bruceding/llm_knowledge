package api

import (
	"strings"
	"testing"
)

// xArticleSnapshot is a trimmed but structurally faithful copy of an X/Twitter
// Article DOM snapshot as captured by the browser extension: screen-reader
// column headings, the author row with avatar/badge/timestamp, a bold span, an
// embedded quoted tweet, a twemoji image, an attached cover photo, the action
// bar, a reply, and the right-hand sidebar.
const xArticleSnapshot = `<!DOCTYPE html>
<html><body>
<div id="react-root">
 <main role="main">
  <div>
   <div data-testid="primaryColumn">
    <div>
     <div><h1 aria-hidden="true">文章</h1></div>
     <div><h2 aria-hidden="true">对话</h2></div>
    </div>
    <div data-testid="cellInnerDiv">
     <article data-testid="tweet" role="article" tabindex="0">
      <div data-testid="Tweet-User-Avatar">
       <a href="/0xjmori"><img alt="" src="https://pbs.twimg.com/profile_images/123/avatar_normal.jpg" width="40" height="40"></a>
      </div>
      <div>
       <div data-testid="User-Name">
        <div><a href="/0xjmori"><span>Mori</span></a></div>
        <div><a href="/0xjmori"><span>@0xjmori</span></a></div>
        <div><span>·</span></div>
        <div><a href="/0xjmori/status/2131733742292963674"><time datetime="2026-12-14T10:00:00Z">2h</time></a></div>
        <img alt="Acme" src="https://pbs.twimg.com/profile_images/999/badge_14.png" width="14" height="14">
       </div>
       <div data-testid="tweetText" lang="en">
        <span>Your agent doesn't need a smarter model</span><br><span>It needs the 3 layers around it</span>
       </div>
       <div data-testid="tweetPhoto">
        <img alt="Cover" src="https://pbs.twimg.com/media/cover.jpg" width="1200" height="630">
       </div>
       <div>Harness, Loop and Graph: How to Build AI Agents That Actually Finish the Job</div>
       <div><span style="font-weight: bold;">Same model, same prompt, completely different agent.</span> Here is what actually changes.</div>
       <div role="link" tabindex="0">
        <div data-testid="User-Name">
         <div><a href="/someone"><span>Someone</span></a></div>
         <div><a href="/someone"><span>@someone</span></a></div>
         <div><span>·</span></div>
         <div><a href="/someone/status/1"><time datetime="2026-12-14T09:00:00Z">3h</time></a></div>
        </div>
        <div data-testid="tweetText" lang="en"><span>Quoted text here</span></div>
        <div data-testid="tweetPhoto"><img alt="Quoted pic" src="https://pbs.twimg.com/media/q1.jpg" width="600" height="400"></div>
       </div>
       <div data-testid="tweetText" lang="en"><span>Emoji test </span><img alt="📣" src="https://abs.twimg.com/emoji/v2/svg/1f4e3.svg" width="20" height="20"></div>
       <div data-testid="tweet-text-show-more-link">Show more</div>
       <div role="group" aria-label="12 replies, 34 likes, 56 views">
        <button aria-label="Like"><svg><path d="M0"/></svg>34</button>
       </div>
       <div contenteditable="true" data-testid="tweetTextarea_0">Post your reply</div>
      </div>
     </article>
    </div>
    <div data-testid="cellInnerDiv">
     <article data-testid="tweet" role="article" tabindex="0">
      <div data-testid="User-Name"><div><span>Random Reply</span></div></div>
      <div data-testid="tweetText"><span>This reply should not be in the clip</span></div>
     </article>
    </div>
    <div><a href="/x"><img src="https://pbs.twimg.com/profile_images/555/whotofollow.jpg"></a><span>Who to follow</span></div>
   </div>
   <div data-testid="sidebarColumn">
    <div><h2 aria-hidden="true">当前趋势</h2></div>
    <div data-testid="Trends">Trending noise</div>
   </div>
  </div>
 </main>
</div>
</body></html>`

func TestExtractXTwitterContent_ArticleSnapshot(t *testing.T) {
	doc, err := ParseHTML(xArticleSnapshot)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if !isXTwitterSnapshot(doc) {
		t.Fatal("snapshot not recognised as X/Twitter")
	}

	got := ExtractContent(doc)

	// --- must keep ---
	wantContains := []string{
		"Your agent doesn't need a smarter model",
		"It needs the 3 layers around it",
		"**Same model, same prompt, completely different agent.**",
		"Harness, Loop and Graph: How to Build AI Agents That Actually Finish the Job",
		"**Mori @0xjmori**",
		"![Cover](https://pbs.twimg.com/media/cover.jpg)",
		"> **Someone @someone**",
		"Quoted text here",
		"![Quoted pic](https://pbs.twimg.com/media/q1.jpg)",
		"📣",
	}
	for _, want := range wantContains {
		if !strings.Contains(got, want) {
			t.Errorf("extracted markdown missing %q\n--- got ---\n%s", want, got)
		}
	}

	// --- must drop ---
	wantAbsent := []string{
		"当前趋势", "Trending noise", // sidebar
		"对话", "文章", // screen-reader headings
		"avatar_normal.jpg", "badge_14.png", // avatar / badge
		"whotofollow.jpg", "Who to follow",
		"1f4e3.svg",
		"Show more",
		"Post your reply",
		"12 replies", "34", "views",
		"This reply should not be in the clip", "Random Reply",
		"2h", "3h",
	}
	for _, bad := range wantAbsent {
		if strings.Contains(got, bad) {
			t.Errorf("extracted markdown still contains noise %q\n--- got ---\n%s", bad, got)
		}
	}

	// The quoted tweet must be inside a blockquote (the quoted text line
	// starts with "> "), not flattened into the surrounding paragraphs.
	for _, line := range strings.Split(got, "\n") {
		if strings.TrimSpace(line) == "Quoted text here" {
			t.Errorf("quoted tweet text leaked outside a blockquote:\n%s", got)
		}
	}

	// Extraction must be idempotent: saveWebDocument calls ExtractContent
	// several times on the same document (lazy images, localized images).
	again := ExtractContent(doc)
	if again != got {
		t.Errorf("ExtractContent is not idempotent:\n--- first ---\n%s\n--- second ---\n%s", got, again)
	}
}

func TestExtractXTwitterContent_LeavesNonXPagesAlone(t *testing.T) {
	doc, err := ParseHTML(`<html><body><article><h1>Hello</h1><p>Plain <span style="font-weight: bold;">page</span>.</p></article></body></html>`)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if isXTwitterSnapshot(doc) {
		t.Fatal("plain article misdetected as X/Twitter snapshot")
	}
	got := ExtractContent(doc)
	if !strings.Contains(got, "**page**") {
		t.Errorf("generic extraction changed unexpectedly: %q", got)
	}
}

func TestPromoteTitleToHeading(t *testing.T) {
	title := "Harness, Loop and Graph: How to Build AI Agents That Actually Finish the Job"
	content := "Mori @0xjmori\n\nYour agent doesn't need a smarter model\n\n" + title + "\n\nBody text."

	got := promoteTitleToHeading(content, title)
	if !strings.Contains(got, "\n# "+title+"\n") {
		t.Errorf("title not promoted to H1:\n%s", got)
	}

	// No match → unchanged.
	if unchanged := promoteTitleToHeading(content, "Something Else Entirely"); unchanged != content {
		t.Errorf("unexpected rewrite when title does not match:\n%s", unchanged)
	}

	// Already a heading → unchanged.
	withHeading := "# " + title + "\n\nbody"
	if unchanged := promoteTitleToHeading(withHeading, title); unchanged != withHeading {
		t.Errorf("already-headed content was rewritten:\n%s", unchanged)
	}
}

func TestAbsolutizeLinks_ImageInLink(t *testing.T) {
	base := "https://x.com/0xjmori/status/2131733742292963674"
	cases := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "image link href is absolutized, image path untouched",
			in:   "[![photo](assets/img_1.png)](/0xjmori/status/2131733742292963674/photo/1)",
			want: "[![photo](assets/img_1.png)](https://x.com/0xjmori/status/2131733742292963674/photo/1)",
		},
		{
			name: "image link with title",
			in:   "[![photo](assets/img_1.png)](/0xjmori/status/1/photo/1 \"pic\")",
			want: "[![photo](assets/img_1.png)](https://x.com/0xjmori/status/1/photo/1 \"pic\")",
		},
		{
			name: "absolute image link left alone",
			in:   "[![photo](assets/img_1.png)](https://x.com/foo/photo/1)",
			want: "[![photo](assets/img_1.png)](https://x.com/foo/photo/1)",
		},
	}
	for _, tc := range cases {
		if got := absolutizeLinks(tc.in, base); got != tc.want {
			t.Errorf("%s:\n got: %s\nwant: %s", tc.name, got, tc.want)
		}
	}
}

func TestConvertNodeToMarkdown_BoldSpanStyle(t *testing.T) {
	doc, err := ParseHTML(`<html><body><p>a <span style="font-weight: bold;">bold text</span> b</p></body></html>`)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	got := ExtractContent(doc)
	if !strings.Contains(got, "a **bold text** b") {
		t.Errorf("font-weight span lost its emphasis: %q", got)
	}

	// Numeric weight, and bold span inside <strong> must not double-wrap.
	doc2, _ := ParseHTML(`<html><body><p><strong><span style="font-weight: 700;">x</span></strong> <span style="font-weight: 400;">y</span></p></body></html>`)
	got2 := ExtractContent(doc2)
	if strings.Contains(got2, "****") {
		t.Errorf("double-wrapped emphasis: %q", got2)
	}
	if !strings.Contains(got2, "y") || strings.Contains(got2, "**y**") {
		t.Errorf("normal-weight span got bolded: %q", got2)
	}
}

// X renders tweet photos as <a href="/user/status/id/photo/1"> wrapping the
// image. The markdown link around the image has to stay absolute after the
// clip is saved (issue: 25 relative image links 404'd in the wiki).
func TestExtractXTwitterContent_PhotoLinkAbsolutized(t *testing.T) {
	snapshot := `<html><body><main><div data-testid="primaryColumn">
<article data-testid="tweet">
  <div data-testid="User-Name"><div><span>Mori</span></div><div><span>@0xjmori</span></div></div>
  <div data-testid="tweetText"><span>Look at this</span></div>
  <a href="/0xjmori/status/2131733742292963674/photo/1">
    <div data-testid="tweetPhoto"><img alt="photo" src="https://pbs.twimg.com/media/abc.jpg"></div>
  </a>
</article>
</div></main></body></html>`

	doc, err := ParseHTML(snapshot)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	content := ExtractContent(doc)
	content = absolutizeLinks(content, "https://x.com/0xjmori/status/2131733742292963674")

	want := "[![photo](https://pbs.twimg.com/media/abc.jpg)](https://x.com/0xjmori/status/2131733742292963674/photo/1)"
	if !strings.Contains(content, want) {
		t.Errorf("photo link not absolutized.\n got: %s\nwant: %s", content, want)
	}
}
