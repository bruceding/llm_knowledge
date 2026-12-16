# X/Twitter 抓取页可读性修复 — 实施记录

日期：2026-12-15
分支：`fix/x-twitter-clip-readability`

## 背景

`https://wiki.bruceding.me/documents/1379`（用浏览器插件从
`https://x.com/0xjmori/status/2131733742292963674` 抓取的长文）页面样式很乱。
根因不在 CSS 泄漏，而在两处：

1. **抓取/提取链路对 X 的 DOM 完全失配**（占大头）
   - 扩展「最长文本胜出」把整棵 `<main>`（含顶部导航、回复框、右侧「当前趋势」+ 广告）抓进正文
   - 通用提取不认识 X 的 `data-testid` 语义：11 条嵌入式引用推文被拍扁成普通段落
   - 头像 / 14px 组织徽标被当正文大图下载渲染（73×73 块级）
   - 真正的文章标题在 X 里是普通段落 → 降级成 `<p>`，而 `aria-hidden` 的列标题「对话/文章/当前趋势」抢走 `<h1>`/`<h2>`
   - 29 处 `<span style="font-weight: bold;">` 加粗语义丢失
   - 25 个包裹图片的相对链接（`/0xjmori/...`）未被绝对化，点击 404
2. **前端阅读排版层不够精细**
   - 正文列 896px 过宽；无外链新标签页；长链接/宽表会撑宽页面
   - `pdfjs-dist/web/pdf_viewer.css` 全局 `:root{color-scheme:light dark}` 泄漏到亮色应用

利好：`index.html` 快照里完整保留原始 DOM，存量文档可离线重提取修复。

## 实施分三个阶段

### Phase 1 — 前端阅读排版（`76a166f`）

- `frontend/src/components/DocDetail.tsx`
  - 阅读列 `max-w-4xl` → `max-w-3xl`（768px），移动端/桌面端分级 padding
  - 外链 `target="_blank" rel="noopener noreferrer nofollow"`
  - `table` 外层包 `overflow-x-auto` 容器
  - `img` 加 `loading="lazy" decoding="async"`，限制在列内
- `frontend/src/index.css`
  - `html:root { color-scheme: light }` 压住 pdfjs 的 `:root { color-scheme: light dark }`
  - `.doc-prose`：17px/1.8 长文阅读字号；`overflow-wrap: anywhere` 防长链撑宽
  - 引用块按卡片样式渲染（左侧色条 + 圆角 + 浅底），去掉 typography 插件的装饰引号
  - 代码块列内横滚，行内代码可断行

### Phase 2 — 后端 X 专用提取（`1263401`）

- 新增 `backend/api/xtwitter.go`
  - `extractXTwitterContent`：按 `data-testid`（`tweetText` / `tweet` / `primaryColumn`）
    识别 X 快照；`ExtractContent` 顶部 dispatch，非 X 页面返回空串不受影响
  - `cleanXTwitterNoise`：清掉 script/style/svg/button、`nav/header/footer/aside`、
    `sidebarColumn/Trends/placementTracking`、`aria-hidden` 列标题（对话/文章/当前趋势）、
    操作栏 `[role=group]`、`socialContext`、回复框（contenteditable）、
    头像容器与组织徽标、Show more；头像是按「不在 tweetPhoto/card 容器内且不是
    pbs.twimg.com/media 或本地 assets/」判掉的；twemoji `<img>` 还原成 alt 字符
  - `xTwitterRoot`：取第一帖（后续 tweet article 是回复，删掉并连带不下载其图片）；
    若文章正文在 tweet article 之外（首帖文本不足列文本一半）则回退到 primaryColumn
  - `pruneToSelection`：把文档裁到只剩 focal 节点，后续图片下载/落库不再看见噪声
  - `quoteCardsToBlockquotes`：嵌套 `tweetText` → 最近的含 `User-Name` 的祖先卡片
    → 改写成 `<blockquote>`（`**作者 @handle**` + 原文 + 媒体）
  - `promoteTitleToHeading`：正文前 8 行内与文档标题逐字相等的一行提升为 `# 标题`
    （X Article 标题在 DOM 里是普通 div）
- `backend/api/web.go`
  - `ExtractContent` 接入 X 提取分支
  - `absolutizeLinks` 支持 `[![alt](img)](/path)` 图片链接，只绝对化外层 href
  - `saveWebDocument`：X 文档走标题提升而不是 `stripDuplicateBodyTitle`
- `backend/api/rss.go`
  - `<span style="font-weight: bold;">` → `**加粗**`（600+ 数字权重同样识别，
    空白留在标记外，祖先已有 strong/b 则不重复包裹）
  - 嵌套 `strong/b`、`em/i` 不再叠加成 `*****`

### Phase 3 — 存量修复与扩展侧（`c4f10b3`）

- `backend/api/web_reextract.go`
  - `reextractWebDocument`：读 `index.html` → 重新提取 → 保留原 frontmatter
    重写 `paper.md`（无 frontmatter 时按 doc 字段合成）
  - `POST /api/documents/:id/re-extract` 支持 `sourceType=web`（原先只支持 PDF）
  - `POST /api/admin/reextract-web`：批量重提取全部 web 文档（一次性修复存量）
- `extension/content.js`
  - x.com / twitter.com 上抓取前先剥离侧栏/趋势/头像/操作栏/回复框/按钮/图标，
    上传体积更小、也不会把头像当正文图片下载

## 验证

- `cd backend && go test ./... -count=1`：全绿
  （含新增 `xtwitter_test.go` / `web_reextract_test.go`）
- `cd frontend && npm run build`：通过

## 已知边界（需在线上确认）

- 本机无法登录 `wiki.bruceding.me`，未拿到 #1379 的真实 `index.html`；X 专用提取
  以 X 老版 React DOM（`data-testid` + 内联 `font-weight`）为目标，用结构仿真的
  DOM 快照覆盖上述全部症状。上线后先用
  `POST /api/documents/1379/re-extract` 单篇验证，再跑 `POST /api/admin/reextract-web`。
- X 新版 SSR 页面（Tailwind 类名、无 `data-testid`）走通用提取分支不受影响，
  但不会享受引用推文/加粗等 X 专用规则。
- 被 X 折叠为「显示更多」的引用推文尾部文本不在快照里，需要重抓或 `fxtwitter` 补全。
