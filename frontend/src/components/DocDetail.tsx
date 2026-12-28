import { useState, useEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/github.css'
import { useTranslation } from 'react-i18next'
import { fetchDocument, updateDocument, publishDocument, deleteDocument, refreshRSSContent, regenerateSummary, getPagesStatus, fetchSettings, checkPDFTranslationStatus, translatePDF, checkMarkdownTranslationStatus, translateMarkdown, fetchDocNotes, deleteDocNote, pushNoteToWiki, type DocNote, getAuthHeaders } from '../api'
import { useConfirm } from '../hooks/useConfirm'
import { useIsMobile } from '../hooks/useIsMobile'
import type { Document, SSEEvent, UserSettings } from '../types'
import PDFViewer from './PDFViewer'
import PDFTranslationView from './PDFTranslationView'
import DocumentChatPanel from './DocumentChatPanel'
import DualPDFViewer from './DualPDFViewer'
import PaperSectionsView from './PaperSectionsView'
import { useMobileShell } from './Layout/MobileShellStore'
import DocChatBottomSheet from './DocChatBottomSheet'

// Helper to properly encode URL path segments (encode special chars but keep /)
// Note: encodeURIComponent doesn't encode '!' which can cause issues with some servers
function encodeURIPath(path: string): string {
  return path.split('/').map(segment => encodeURIComponent(segment).replace(/!/g, '%21')).join('/')
}

// Helper to add token query param for static resources (images, PDFs)
function addTokenParam(url: string): string {
  const token = localStorage.getItem('token')
  if (!token) return url
  return `${url}?token=${encodeURIComponent(token)}`
}

// Helper to strip YAML frontmatter from markdown content
function stripYamlFrontmatter(content: string): string {
  if (content.startsWith('---')) {
    const endIndex = content.indexOf('---', 3)
    if (endIndex !== -1) {
      return content.substring(endIndex + 3).trim()
    }
  }
  return content
}

export default function DocDetail() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const { confirm, dialog: confirmDialog } = useConfirm()
  const contentScrollRef = useRef<HTMLDivElement | null>(null)
  const [document, setDocument] = useState<Document | null>(null)
  const [wikiContent, setWikiContent] = useState<string>('')
  const [rawContent, setRawContent] = useState<string>('') // For RSS/web markdown content
  const [htmlContent, setHtmlContent] = useState<string>('') // For newsletter HTML rendering
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshingRSS, setRefreshingRSS] = useState(false)
  const [rssRefreshFailed, setRSSRefreshFailed] = useState(false)

  // Editable fields
  const [editTitle, setEditTitle] = useState('')
  const [editTags, setEditTags] = useState<string[]>([])
  const [editStatus, setEditStatus] = useState<string>('')
  const [tagInput, setTagInput] = useState('')

  // Translation state (for existing translations)
  const [translationContent, setTranslationContent] = useState('')
  const [translationLang, setTranslationLang] = useState<string>('')
  const [totalPages, setTotalPages] = useState(0)

  // PDF Translation state
  const [settings, setSettings] = useState<UserSettings | null>(null)
  const [pdfTranslationStatus, setPdfTranslationStatus] = useState<{ exists: boolean; path?: string; targetLang?: string } | null>(null)
  const [pdfTranslating, setPdfTranslating] = useState(false)
  const [pdfTranslationProgress, setPdfTranslationProgress] = useState('')
  const [translatedPdfPath, setTranslatedPdfPath] = useState<string | null>(null)

  // Markdown translation state (for Web/RSS documents)
  const [markdownTranslationStatus, setMarkdownTranslationStatus] = useState<{ exists: boolean; path?: string; targetLang?: string } | null>(null)
  const [markdownTranslating, setMarkdownTranslating] = useState(false)
  const [bilingualContent, setBilingualContent] = useState('')

  // View mode - default set based on sourceType after document loads
  const [viewMode, setViewMode] = useState<'wiki' | 'translation' | 'bilingual' | 'pdf' | 'dual-pdf' | 'raw' | 'html' | 'sections'>('raw')

  // Summary regeneration state
  const [regeneratingSummary, setRegeneratingSummary] = useState(false)

  // Metadata panel tab state
  const [metadataTab, setMetadataTab] = useState<'metadata' | 'chat' | 'notes'>('metadata')

  // Notes state
  const [notes, setNotes] = useState<DocNote[]>([])
  const [notesLoading, setNotesLoading] = useState(false)

  // Panel width state - responsive default based on screen size
  const [panelWidth, setPanelWidth] = useState(() => {
    const width = window.innerWidth
    if (width >= 1920) return 480
    if (width >= 1440) return 400
    return 320
  })
  const [isResizing, setIsResizing] = useState(false)
  const [panelHidden, setPanelHidden] = useState(false)

  // Publish state
  const [publishing, setPublishing] = useState(false)

  // Mobile support
  const isMobile = useIsMobile()
  const setMobileTitle = useMobileShell((s) => s.setTitle)
  const setRightSlot = useMobileShell((s) => s.setRightSlot)
  const setLeftSlot = useMobileShell((s) => s.setLeftSlot)
  const [chatSheetOpen, setChatSheetOpen] = useState(false)

  // Keyboard shortcut: 'o' to open original URL for web/rss/newsletter documents
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'o' || !document?.sourceUrl) return
      if (document.sourceType !== 'web' && document.sourceType !== 'rss' && document.sourceType !== 'newsletter' && document.sourceType !== 'blog') return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
      e.preventDefault()
      window.open(document.sourceUrl, '_blank')
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [document])

  // Keyboard shortcut: 'd' to delete current document
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.key !== 'd' || !document) return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
      e.preventDefault()
      const confirmed = await confirm({
        title: t('common.delete'),
        message: t('docDetail.deleteConfirm'),
      })
      if (!confirmed) return
      deleteDocument(document.id).then(() => navigate('/'))
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [document, navigate, t, confirm])

  // Vim-like scroll shortcuts on the content area: j/k line scroll (with hold acceleration), g/G to top/bottom
  useEffect(() => {
    const SCROLL_BASE = 50      // first press step (px)
    const SCROLL_GROWTH = 15    // additional px per held repeat
    const SCROLL_MAX = 220      // cap so it never feels runaway
    let repeatCount = 0
    let lastRepeatKey = ''

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const el = contentScrollRef.current
      if (!el) return

      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault()
        if (e.repeat && lastRepeatKey === e.key) {
          repeatCount++
        } else {
          repeatCount = 0
          lastRepeatKey = e.key
        }
        const step = Math.min(SCROLL_BASE + repeatCount * SCROLL_GROWTH, SCROLL_MAX)
        const dir = e.key === 'j' ? 1 : -1
        // Smooth on initial press; instant on held repeats so animations don't queue and lag behind input
        el.scrollBy({ top: dir * step, behavior: e.repeat ? 'auto' : 'smooth' })
        return
      }

      switch (e.key) {
        case 'g':
          e.preventDefault()
          el.scrollTo({ top: 0, behavior: 'smooth' })
          break
        case 'G':
          e.preventDefault()
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
          break
      }
    }
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === lastRepeatKey) {
        repeatCount = 0
        lastRepeatKey = ''
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [])

  // Load document and content
  useEffect(() => {
    if (!id) return
    loadDocument()
  }, [id])

  const loadDocument = async () => {
    setLoading(true)
    setError(null)
    try {
      const doc = await fetchDocument(parseInt(id!))
      setDocument(doc)
      setEditTitle(doc.title)
      setEditTags(doc.tags.map((t) => t.name))
      setEditStatus(doc.status)

      // Set default view mode based on sourceType
      if (doc.sourceType === 'pdf') {
        setViewMode('pdf')
      } else {
        setViewMode('raw')
      }

      // Load settings
      try {
        const s = await fetchSettings()
        setSettings(s)
      } catch (err) {
        console.error('Failed to load settings:', err)
      }

      // Load wiki content
      if (doc.wikiPath) {
        const wikiRes = await fetch(`/data/${encodeURIPath(doc.wikiPath)}`, { headers: getAuthHeaders() })
        if (wikiRes.ok) {
          setWikiContent(await wikiRes.text())
        }
      }

      // Load raw content for RSS/web/newsletter/blog documents (markdown files)
      if (doc.sourceType === 'rss' || doc.sourceType === 'web' || doc.sourceType === 'newsletter' || doc.sourceType === 'blog') {
        if (doc.rawPath) {
          // RSS / Blog: rawPath is the .md file directly
          // Web: rawPath is directory, need to load paper.md
          let rawFilePath = doc.rawPath
          if (doc.sourceType === 'web') {
            rawFilePath = `${doc.rawPath}/paper.md`
          }
          const rawRes = await fetch(`/data/${encodeURIPath(rawFilePath)}`, { headers: getAuthHeaders() })
          if (rawRes.ok) {
            let content = await rawRes.text()
            // Strip YAML frontmatter (content between --- markers at the beginning)
            if (content.startsWith('---')) {
              const endIndex = content.indexOf('---', 3)
              if (endIndex !== -1) {
                content = content.substring(endIndex + 3).trim()
              }
            }
            setRawContent(content)
          }
        }

        // Load HTML version for newsletter rich rendering
        if (doc.sourceType === 'newsletter' && doc.rawPath) {
          const htmlPath = doc.rawPath.replace(/\.md$/, '.html')
          try {
            const htmlRes = await fetch(`/data/${encodeURIPath(htmlPath)}`, { headers: getAuthHeaders() })
            if (htmlRes.ok) {
              let html = await htmlRes.text()
              const parentDir = doc.rawPath.substring(0, doc.rawPath.lastIndexOf('/'))
              // First replace assets path, then add token to each resource URL
              html = html.replace(
                /(src|href)=(["'])assets\/([^"']+)/g,
                (_match, attr, quote, filename) => {
                  const fullPath = `/data/${encodeURIPath(parentDir)}/assets/${filename}`
                  return `${attr}=${quote}${addTokenParam(fullPath)}`
                }
              )
              setHtmlContent(html)
              setViewMode('html')
            }
          } catch {
            // HTML file not available, fall back to markdown
          }
        }

        // Check markdown translation status for Web/RSS/Blog/Newsletter documents
        if (doc.sourceType === 'rss' || doc.sourceType === 'web' || doc.sourceType === 'newsletter' || doc.sourceType === 'blog') {
          try {
            const mdStatus = await checkMarkdownTranslationStatus(doc.id)
            setMarkdownTranslationStatus(mdStatus)
            if (mdStatus.exists && mdStatus.path) {
              // Load bilingual content - path is /data/... so need to encode properly
              const relativePath = mdStatus.path.replace('/data/', '')
              const encodedPath = `/data/${encodeURIPath(relativePath)}`
              const bilingualRes = await fetch(encodedPath, { headers: getAuthHeaders() })
              if (bilingualRes.ok) {
                setBilingualContent(stripYamlFrontmatter(await bilingualRes.text()))
              }
            }
          } catch (err) {
            console.error('Failed to check markdown translation status:', err)
          }
        }
      }

      // Load existing translation if available (PDF documents)
      if (doc.rawPath && doc.sourceType === 'pdf') {
        // Check for Chinese translation
        const zhRes = await fetch(`/data/${encodeURIPath(doc.rawPath)}/paper_zh.md`, { headers: getAuthHeaders() })
        if (zhRes.ok) {
          const zhContent = await zhRes.text()
          if (zhContent.trim()) {
            setTranslationContent(zhContent)
            setTranslationLang('zh')
          }
        }

        // Check for English translation (if original is Chinese)
        if (!translationContent && doc.language === 'zh') {
          const enRes = await fetch(`/data/${encodeURIPath(doc.rawPath)}/paper_en.md`, { headers: getAuthHeaders() })
          if (enRes.ok) {
            const enContent = await enRes.text()
            if (enContent.trim()) {
              setTranslationContent(enContent)
              setTranslationLang('en')
            }
          }
        }

        // Load page count for PDF documents
        try {
          const pagesStatus = await getPagesStatus(doc.id)
          if (pagesStatus.exists) {
            setTotalPages(pagesStatus.page_count)
          }
        } catch (err) {
          console.error('Failed to get pages status:', err)
        }

        // Check PDF translation status
        try {
          const pdfStatus = await checkPDFTranslationStatus(doc.id)
          setPdfTranslationStatus(pdfStatus)
          if (pdfStatus.exists && pdfStatus.path) {
            setTranslatedPdfPath(pdfStatus.path)
          }
        } catch (err) {
          console.error('Failed to check PDF translation status:', err)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load document')
    } finally {
      setLoading(false)
    }
  }

  const loadNotes = async () => {
    if (!document) return
    setNotesLoading(true)
    try {
      const n = await fetchDocNotes(document.id)
      setNotes(n)
    } catch {
      // Silently fail
    } finally {
      setNotesLoading(false)
    }
  }

  const handleNoteSaved = () => {
    loadNotes()
  }

  const handleDeleteNote = async (noteId: number) => {
    try {
      await deleteDocNote(document!.id, noteId)
      setNotes(prev => prev.filter(n => n.id !== noteId))
    } catch {
      // Silently fail
    }
  }

  const handlePushToWiki = async (noteId: number) => {
    try {
      await pushNoteToWiki(document!.id, noteId)
      setNotes(prev => prev.map(n =>
        n.id === noteId ? { ...n, wikiPushed: true, wikiPushedAt: new Date().toISOString() } : n
      ))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to push to wiki')
    }
  }

  // Load notes on mobile (desktop loads lazily when notes tab is clicked)
  useEffect(() => {
    if (isMobile && document) {
      loadNotes()
    }
  }, [isMobile, document?.id])

  // Handle panel resize
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return
      const newWidth = window.innerWidth - e.clientX
      // Clamp width between 240 and 600
      setPanelWidth(Math.max(240, Math.min(600, newWidth)))
    }

    const handleMouseUp = () => {
      setIsResizing(false)
    }

    if (isResizing) {
      window.document.addEventListener('mousemove', handleMouseMove)
      window.document.addEventListener('mouseup', handleMouseUp)
    }

    return () => {
      window.document.removeEventListener('mousemove', handleMouseMove)
      window.document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [isResizing])

  const startResizing = () => {
    setIsResizing(true)
  }

  const handleSave = async (overrideStatus?: string) => {
    if (!document) return
    try {
      const updated = await updateDocument(document.id, {
        title: editTitle,
        status: overrideStatus ?? editStatus,
        tagNames: editTags,
      })
      setDocument(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save')
    }
  }

  const handlePublish = async () => {
    if (!document) return
    setPublishing(true)
    try {
      await publishDocument(document.id)
      await loadDocument() // Refresh to get wikiPath
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish')
    } finally {
      setPublishing(false)
    }
  }

  const handleDelete = async () => {
    if (!document) return
    const confirmed = await confirm({
      title: t('common.delete'),
      message: t('docDetail.deleteConfirm'),
    })
    if (!confirmed) return
    try {
      await deleteDocument(document.id)
      navigate('/')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete')
    }
  }

  const handleAddTag = () => {
    const tag = tagInput.trim()
    if (tag && !editTags.includes(tag)) {
      setEditTags([...editTags, tag])
      setTagInput('')
    }
  }

  const handleRemoveTag = (tag: string) => {
    setEditTags(editTags.filter((t) => t !== tag))
  }

  // PDF Translation handler (layout-preserving)
  const handlePDFTranslate = useCallback(async (targetLang?: string) => {
    if (!document || !settings?.translationEnabled) return

    const lang = targetLang || (document.language === 'zh' ? 'en' : 'zh')
    setPdfTranslating(true)
    setPdfTranslationProgress(t('docDetail.translationProgress'))

    try {
      await translatePDF(document.id, (event: SSEEvent) => {
        if (event.type === 'progress') {
          setPdfTranslationProgress(typeof event.message === 'string' ? event.message : 'Processing...')
        } else if (event.type === 'error') {
          setError(event.error || 'Translation failed')
          setPdfTranslating(false)
        } else if (event.type === 'complete') {
          setPdfTranslating(false)
          if (event.translatedPdf) {
            setTranslatedPdfPath(event.translatedPdf)
            setPdfTranslationStatus({ exists: true, path: event.translatedPdf, targetLang: lang })
            setViewMode(isMobile ? 'translation' : 'dual-pdf')
          }
        }
      }, lang)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to translate PDF')
      setPdfTranslating(false)
    }
  }, [document, settings, t, isMobile])

  // Markdown Translation handler (for Web/RSS)
  const handleMarkdownTranslate = useCallback(async (targetLang?: string) => {
    if (!document || !settings?.translationEnabled) return

    const lang = targetLang || (document.language === 'zh' ? 'en' : 'zh')
    setMarkdownTranslating(true)

    try {
      await translateMarkdown(document.id, lang, (event: SSEEvent) => {
        if (event.type === 'error') {
          setError(event.error || 'Translation failed')
          setMarkdownTranslating(false)
        } else if (event.type === 'complete') {
          setMarkdownTranslating(false)
          if (event.path) {
            setMarkdownTranslationStatus({ exists: true, path: event.path, targetLang: lang })
            setViewMode(isMobile ? 'translation' : 'bilingual')
            // Load bilingual content - path is /data/... so need to encode properly
            const relativePath = event.path.replace('/data/', '')
            const encodedPath = `/data/${encodeURIPath(relativePath)}`
            fetch(encodedPath, { headers: getAuthHeaders() }).then(res => res.text()).then(text => setBilingualContent(stripYamlFrontmatter(text)))
          }
        }
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to translate markdown')
      setMarkdownTranslating(false)
    }
  }, [document, settings, isMobile])

  // Mobile header configuration
  useEffect(() => {
    if (!isMobile || !document) return

    setMobileTitle(document.title || '')

    setLeftSlot(
      <button onClick={() => navigate(-1)} aria-label="back" className="p-1 -ml-1 text-gray-700">
        <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>
    )

    const translateDisabled =
      !settings?.translationEnabled || pdfTranslating || markdownTranslating

    setRightSlot(
      <button
        onClick={() => {
          if (!document) return
          if (document.sourceType === 'pdf') {
            handlePDFTranslate()
          } else {
            handleMarkdownTranslate()
          }
        }}
        aria-label="translate"
        className="p-2 text-sm text-blue-600 disabled:text-gray-400 disabled:cursor-not-allowed"
        disabled={translateDisabled}
      >
        {t('mobile.docDetail.translate')}
      </button>
    )

    return () => {
      setMobileTitle('')
      setLeftSlot(null)
      setRightSlot(null)
    }
  }, [isMobile, document?.title, document?.id, document?.sourceType, t, navigate, setMobileTitle, setLeftSlot, setRightSlot, handlePDFTranslate, handleMarkdownTranslate, settings?.translationEnabled, pdfTranslating, markdownTranslating])

  const getDisplayContent = (mode?: typeof viewMode) => {
    const m = mode ?? viewMode
    switch (m) {
      case 'wiki':
        return wikiContent
      case 'translation':
        // PDF docs populate translationContent (paper_zh.md / paper_en.md);
        // RSS/blog/newsletter/web populate bilingualContent only — fall back so
        // mobile's post-translate viewMode='translation' isn't blank for them.
        return translationContent || bilingualContent
      case 'bilingual':
        return bilingualContent || rawContent
      case 'html':
        return null // Newsletter HTML is rendered in iframe
      case 'pdf':
        return null // PDF is rendered in iframe
      case 'dual-pdf':
        return null // Dual PDF view renders separately
      case 'raw':
        return rawContent
      default:
        return wikiContent || rawContent
    }
  }

  // Calculate image base path for markdown rendering
  // For PDF/Web: rawPath is directory, images are relative to it (assets/)
  // For RSS: rawPath is .md file, images are relative to parent directory
  // Returns pure path without token - token is added in img component
  const getImageBasePath = () => {
    if (!document?.rawPath) return ''
    if (document.sourceType === 'pdf' || document.sourceType === 'web') {
      return `/data/${encodeURIPath(document.rawPath)}`
    }
    // For RSS (.md files), get parent directory
    const lastSlash = document.rawPath.lastIndexOf('/')
    if (lastSlash > 0) {
      return `/data/${encodeURIPath(document.rawPath.substring(0, lastSlash))}`
    }
    return `/data/${encodeURIPath(document.rawPath)}`
  }

  // Check if PDF file exists (only for PDF sourceType)
  const pdfUrl = document?.sourceType === 'pdf' && document?.rawPath
    ? addTokenParam(`/data/${encodeURIPath(document.rawPath)}/paper.pdf`)
    : null
  const imageBasePath = getImageBasePath()

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
      </div>
    )
  }

  if (error && !document) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700">
          {error}
          <button onClick={loadDocument} className="ml-4 text-red-800 underline">
            {t('docDetail.retry')}
          </button>
        </div>
      </div>
    )
  }

  if (!document) {
    return (
      <div className="p-6">
        <div className="text-gray-500">{t('docDetail.documentNotFound')}</div>
      </div>
    )
  }

  const isPDF = document.sourceType === 'pdf'
  const canRefreshRSS = document.sourceType === 'rss' && /^https:\/\/claude\.dev\/blog\/[^/?#]/.test(document.sourceUrl || '')
  const rssRefreshAction = canRefreshRSS ? (
    <div>
      <button
        type="button"
        disabled={refreshingRSS}
        className="px-3 py-1.5 text-sm text-gray-600 rounded-lg hover:bg-gray-100 disabled:opacity-50"
        onClick={async () => {
          setRefreshingRSS(true)
          setRSSRefreshFailed(false)
          try {
            const { content } = await refreshRSSContent(document.id)
            setRawContent(content)
            setViewMode('raw')
          } catch {
            setRSSRefreshFailed(true)
          } finally {
            setRefreshingRSS(false)
          }
        }}
      >
        {t(refreshingRSS ? 'docDetail.refreshingRSSContent' : 'docDetail.refreshRSSContent')}
      </button>
      {rssRefreshFailed && <p role="alert" className="px-3 text-xs text-red-700">{t('docDetail.refreshRSSFailed')}</p>}
    </div>
  ) : null

  // On mobile, restrict viewMode to allowed set
  const mobileAllowedModes = ['raw', 'translation', 'pdf'] as const
  const effectiveViewMode = isMobile && !mobileAllowedModes.includes(viewMode as typeof mobileAllowedModes[number])
    ? (isPDF ? 'pdf' : 'raw')
    : viewMode

  // Shared content renderer (used by both mobile and desktop)
  const renderContent = (mode: typeof viewMode) => {
    if (mode === 'sections') {
      return (
        <PaperSectionsView
          key={document.id}
          docId={document.id}
          summary={document.summary}
          onAskPaper={() => { setPanelHidden(false); setMetadataTab('chat') }}
        />
      )
    }
    if (mode === 'html' && htmlContent) {
      return (
        <iframe
          srcDoc={htmlContent}
          sandbox="allow-same-origin"
          title="Newsletter HTML"
          className="w-full border-0"
          style={{ minHeight: '100%' }}
          onLoad={(e) => {
            const iframe = e.target as HTMLIFrameElement
            if (!iframe.contentDocument) return
            const resizeIframe = () => {
              const height = iframe.contentDocument!.documentElement.scrollHeight
              iframe.style.height = height + 'px'
            }
            resizeIframe()
            const observer = new ResizeObserver(resizeIframe)
            observer.observe(iframe.contentDocument.documentElement)

            // Forward iframe keydown to parent window so window-level shortcuts (j/k/g/G/o/d) still fire
            iframe.contentDocument.addEventListener('keydown', (ke) => {
              window.dispatchEvent(new KeyboardEvent('keydown', {
                key: ke.key,
                code: ke.code,
                shiftKey: ke.shiftKey,
                ctrlKey: ke.ctrlKey,
                altKey: ke.altKey,
                metaKey: ke.metaKey,
              }))
            })
          }}
        />
      )
    }
    if (mode === 'pdf' && pdfUrl) {
      return (
        <div className="h-full">
          <PDFViewer url={pdfUrl} />
        </div>
      )
    }
    if (mode === 'dual-pdf' && pdfUrl && translatedPdfPath) {
      return <DualPDFViewer originalUrl={pdfUrl} translatedUrl={addTokenParam(translatedPdfPath)} />
    }
    if (mode === 'bilingual' && isPDF && document?.rawPath) {
      return (
        <PDFTranslationView
          rawPath={document.rawPath}
          translatedContent={translationContent}
          totalPages={totalPages}
        />
      )
    }
    return (
      <article className="doc-prose prose prose-slate mx-auto w-full max-w-3xl px-4 py-5 sm:px-6 sm:py-8">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
          components={{
            a: ({ href, children }) => {
              if (href?.startsWith('wiki://')) {
                const wikiPath = href.replace('wiki://', '')
                return (
                  <a
                    href={`/wiki/${wikiPath}`}
                    className="text-blue-600 hover:underline"
                    onClick={(e) => {
                      e.preventDefault()
                      navigate(`/wiki/${wikiPath}`)
                    }}
                  >
                    {children}
                  </a>
                )
              }
              // Clipped articles are full of outbound links: open them in a new
              // tab so the reader does not lose their scroll position.
              const isExternal = !!href && /^https?:\/\//i.test(href)
              return (
                <a
                  href={href}
                  className="text-blue-600 hover:underline"
                  {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
                >
                  {children}
                </a>
              )
            },
            img: ({ src, alt }) => {
              if (src && !src.startsWith('/') && !src.startsWith('http')) {
                src = addTokenParam(`${imageBasePath}/${src}`)
              }
              return (
                <img
                  src={src}
                  alt={alt}
                  loading="lazy"
                  decoding="async"
                  className="mx-auto my-6 h-auto max-w-full rounded-lg border border-gray-100"
                />
              )
            },
            // Wide tables (tweet comparisons, pricing grids) must scroll inside
            // the column instead of widening the whole reader.
            table: ({ children }) => (
              <div className="my-5 w-full overflow-x-auto">
                <table className="w-full">{children}</table>
              </div>
            ),
          }}
        >
          {getDisplayContent(mode) || t('docDetail.noContent')}
        </ReactMarkdown>
      </article>
    )
  }

  // Mobile branch
  if (isMobile) {
    const translatingProgress = pdfTranslating
      ? (pdfTranslationProgress || t('docDetail.translationProgress'))
      : markdownTranslating
        ? t('docDetail.translating')
        : null
    return (
      <div className="flex flex-col h-full relative">
        {confirmDialog}
        {translatingProgress && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 px-3 py-2 bg-purple-50 border-b border-purple-100 text-purple-700 text-sm"
          >
            <div className="animate-spin h-4 w-4 border-2 border-purple-500 rounded-full border-t-transparent" />
            <span className="truncate">{translatingProgress}</span>
          </div>
        )}
        {rssRefreshAction}
        <div className="flex-1 overflow-auto">
          {renderContent(effectiveViewMode)}
          {/* Notes (read-only) */}
          {notes.length > 0 && (
            <section className="mt-6 px-3 pb-20" aria-label="document notes">
              <h2 className="text-sm font-semibold text-gray-700 mb-2">
                {t('docDetail.notesTab') || 'Notes'}
              </h2>
              <ul className="space-y-2">
                {notes.map(note => (
                  <li key={note.id} className="bg-gray-50 border border-gray-200 rounded p-3 text-sm text-gray-800">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{note.content}</ReactMarkdown>
                    <div className="mt-1 text-xs text-gray-500">{new Date(note.createdAt).toLocaleString()}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* FAB */}
        <button
          onClick={() => setChatSheetOpen(true)}
          aria-label="open chat"
          className="fixed bottom-4 right-4 z-30 w-14 h-14 rounded-full bg-blue-500 text-white shadow-lg flex items-center justify-center"
        >
          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
          </svg>
        </button>

        <DocChatBottomSheet
          docId={document.id}
          open={chatSheetOpen}
          onClose={() => setChatSheetOpen(false)}
          onNoteSaved={handleNoteSaved}
        />
      </div>
    )
  }

  // Desktop branch
  return (
    <>
    <div className="flex h-full">
      {/* Left: Markdown content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header with view mode toggle */}
        <div className="p-4 border-b border-gray-200 flex items-center justify-between">
          <div className="flex items-center gap-4">
            {/* Back button */}
            <button
              onClick={() => navigate('/documents')}
              className="p-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
              title="Back to documents list"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            {/* Raw content button - label depends on sourceType */}
            {isPDF ? (
              <>
                <button
                  onClick={() => setViewMode('pdf')}
                  className={`px-3 py-1.5 rounded-lg text-sm ${
                    viewMode === 'pdf' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  PDF
                </button>
                <button
                  onClick={() => setViewMode('sections')}
                  data-testid="paper-sections-tab"
                  className={`px-3 py-1.5 rounded-lg text-sm ${
                    viewMode === 'sections' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {t('paperSections.tab')}
                </button>
              </>
            ) : (
              <>
                {htmlContent && document?.sourceType === 'newsletter' && (
                  <button
                    onClick={() => setViewMode('html')}
                    className={`px-3 py-1.5 rounded-lg text-sm ${
                      viewMode === 'html' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    HTML
                  </button>
                )}
                <button
                  onClick={() => setViewMode('raw')}
                  className={`px-3 py-1.5 rounded-lg text-sm ${
                    viewMode === 'raw' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {t('docDetail.rawContent')}
                </button>
              </>
            )}
            {wikiContent && (
              <button
                onClick={() => setViewMode('wiki')}
                className={`px-3 py-1.5 rounded-lg text-sm ${
                  viewMode === 'wiki' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {t('docDetail.wikiContent')}
              </button>
            )}
            {translationContent && isPDF && (
              <button
                onClick={() => setViewMode('bilingual')}
                className={`px-3 py-1.5 rounded-lg text-sm ${
                  viewMode === 'bilingual' ? 'bg-blue-100 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {t('docDetail.translation')} ({translationLang.toUpperCase()})
              </button>
            )}
            {pdfTranslationStatus?.exists && (
              <button
                onClick={() => setViewMode('dual-pdf')}
                className={`px-3 py-1.5 rounded-lg text-sm ${
                  viewMode === 'dual-pdf' ? 'bg-purple-100 text-purple-700' : 'text-gray-600 hover:bg-gray-100'
                }`}
              >
                {t('docDetail.dualPdfView')}
              </button>
            )}
          </div>

          {/* Article actions */}
          <div className="flex items-center gap-2">
            {rssRefreshAction}
            {/* PDF translate buttons */}
            {isPDF && settings?.translationEnabled && !pdfTranslationStatus?.exists && !pdfTranslating && (
              <button
                onClick={() => handlePDFTranslate()}
                className="px-3 py-1.5 text-sm bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200"
              >
                {t('docDetail.translatePdf')}
              </button>
            )}
            {pdfTranslating && (
              <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-50 rounded-lg">
                <div className="animate-spin h-4 w-4 border-2 border-purple-500 rounded-full border-t-transparent"></div>
                <span className="text-sm text-purple-700">{pdfTranslationProgress}</span>
              </div>
            )}
            {/* Markdown translate buttons - for Web/RSS/Blog/Newsletter */}
            {!isPDF && (document.sourceType === 'rss' || document.sourceType === 'web' || document.sourceType === 'blog' || document.sourceType === 'newsletter') && settings?.translationEnabled && (
              <>
                {!markdownTranslationStatus?.exists && !markdownTranslating && (
                  <button
                    onClick={() => handleMarkdownTranslate()}
                    className="px-3 py-1.5 text-sm bg-purple-100 text-purple-700 rounded-lg hover:bg-purple-200"
                  >
                    {t('docDetail.translate')}
                  </button>
                )}
                {markdownTranslating && (
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-50 rounded-lg">
                    <div className="animate-spin h-4 w-4 border-2 border-purple-500 rounded-full border-t-transparent"></div>
                    <span className="text-sm text-purple-700">{t('docDetail.translating')}</span>
                  </div>
                )}
                {markdownTranslationStatus?.exists && (
                  <button
                    onClick={() => setViewMode('bilingual')}
                    className={`px-3 py-1.5 rounded-lg text-sm ${
                      viewMode === 'bilingual' ? 'bg-purple-100 text-purple-700' : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    {t('docDetail.bilingual')} ({markdownTranslationStatus.targetLang?.toUpperCase()})
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Content area */}
        <div ref={contentScrollRef} className="flex-1 overflow-auto" data-testid="doc-content-scroll">
          {renderContent(viewMode)}
        </div>
      </div>

      {/* Show panel button when hidden */}
      {panelHidden && (
        <button
          onClick={() => setPanelHidden(false)}
          className="fixed right-4 top-20 z-50 p-2 bg-white border border-gray-300 rounded-lg shadow-md hover:bg-gray-100 transition-colors"
          title="Show panel"
        >
          <svg className="w-5 h-5 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
          </svg>
        </button>
      )}

      {/* Right: Metadata panel */}
      {!panelHidden && (
      <div
        style={{ width: panelWidth }}
        className="border-l border-gray-200 bg-gray-50 flex flex-col overflow-hidden relative"
      >
        {/* Resize handle */}
        <div
          onMouseDown={startResizing}
          className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-400 transition-colors"
          style={{ backgroundColor: isResizing ? '#60a5fa' : 'transparent' }}
        />

        {/* Tab bar with hide button */}
        <div className="flex border-b border-gray-200 bg-white items-center">
          <button
            onClick={() => setMetadataTab('metadata')}
            className={`flex-1 px-3 py-1.5 text-xs font-medium ${
              metadataTab === 'metadata'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {t('docDetail.metadataTab')}
          </button>
          <button
            onClick={() => setMetadataTab('chat')}
            className={`flex-1 px-3 py-1.5 text-xs font-medium ${
              metadataTab === 'chat'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {t('docDetail.chatTab')}
          </button>
          <button
            onClick={() => {
              setMetadataTab('notes')
              loadNotes()
            }}
            className={`flex-1 px-3 py-1.5 text-xs font-medium ${
              metadataTab === 'notes'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            Notes
          </button>
          <button
            onClick={() => setPanelHidden(true)}
            className="p-1 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded"
            title="Hide panel"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Metadata tab content - CSS hidden/show */}
        <div className={`flex-1 overflow-auto ${metadataTab === 'metadata' ? '' : 'hidden'}`}>
          <div className="p-3 space-y-2">
          {/* Title */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-0.5">{t('documentsList.titleColumn')}</label>
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          {/* Summary */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-0.5">Summary</label>
            <div className="px-2 py-1 bg-white border border-gray-200 rounded text-gray-600 text-xs min-h-[40px]">
              {document.summary || 'No summary generated'}
            </div>
            <button
              onClick={async () => {
                if (!document) return
                setRegeneratingSummary(true)
                try {
                  const result = await regenerateSummary(document.id)
                  setDocument({ ...document, summary: result.summary })
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Failed to regenerate summary')
                } finally {
                  setRegeneratingSummary(false)
                }
              }}
              disabled={regeneratingSummary}
              className="mt-1 w-full px-2 py-1 text-xs bg-gray-100 text-gray-600 rounded hover:bg-gray-200 disabled:opacity-50"
            >
              {regeneratingSummary ? 'Generating...' : 'Regenerate'}
            </button>
          </div>

          {/* Status */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-0.5">{t('docDetail.status')}</label>
            <select
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value)}
              className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="inbox">{t('docDetail.inbox')}</option>
              <option value="later">{t('docDetail.laterStatus')}</option>
              <option value="published">{t('documentsList.published')}</option>
              <option value="archived">{t('docDetail.archivedStatus')}</option>
            </select>
          </div>

          {/* Tags */}
          <div>
            <label className="block text-xs font-medium text-gray-500 mb-0.5">{t('docDetail.tags')}</label>
            <div className="flex flex-wrap gap-1 mb-1">
              {editTags.map((tag) => (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 text-xs bg-blue-100 text-blue-700 rounded-full flex items-center gap-0.5"
                >
                  {tag}
                  <button
                    onClick={() => handleRemoveTag(tag)}
                    className="w-3 h-3 text-blue-500 hover:text-blue-700"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-1">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                placeholder={t('docDetail.addTagPlaceholder')}
                className="flex-1 px-2 py-1 text-xs border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddTag()
                }}
              />
              <button
                onClick={handleAddTag}
                className="px-2 py-1 text-xs bg-blue-500 text-white rounded hover:bg-blue-600"
              >
                +
              </button>
            </div>
          </div>

          {/* Source info */}
          {document.sourceType !== 'pdf' && document.metadata && (
            <div className="pt-2 border-t border-gray-200">
              <label className="block text-xs font-medium text-gray-500 mb-0.5">Source</label>
              <div className="px-2 py-1 bg-white border border-gray-200 rounded text-gray-600 text-xs">
                {(() => {
                  try {
                    const meta = JSON.parse(document.metadata)
                    return (
                      <div className="space-y-0.5">
                        {meta.feedName && <div>Feed: {meta.feedName}</div>}
                        {meta.author && <div>Author: {meta.author}</div>}
                        {meta.published && <div>Published: {meta.published}</div>}
                        {meta.categories && (
                          <div className="flex flex-wrap gap-0.5 pt-0.5">
                            {meta.categories.split(',').filter((c: string) => c.trim()).map((cat: string) => (
                              <span key={cat.trim()} className="px-1 py-0.5 bg-green-50 text-green-700 rounded text-[10px]">
                                {cat.trim()}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  } catch {
                    return document.sourceType
                  }
                })()}
              </div>
            </div>
          )}

          {/* Dates */}
          <div className="text-xs text-gray-500 pt-2 border-t border-gray-200">
            <div className="flex justify-between">
              <span>Created:</span>
              <span>{new Date(document.createdAt).toLocaleDateString(i18n.language === 'zh' ? 'zh-CN' : 'en-US')}</span>
            </div>
            <div className="flex justify-between mt-0.5">
              <span>Updated:</span>
              <span>{new Date(document.updatedAt).toLocaleDateString(i18n.language === 'zh' ? 'zh-CN' : 'en-US')}</span>
            </div>
          </div>
          </div>
        </div>

        {/* Chat tab content - CSS hidden/show */}
        <div className={`flex-1 overflow-hidden ${metadataTab === 'chat' ? '' : 'hidden'}`}>
          <DocumentChatPanel docId={document.id} active={metadataTab === 'chat'} onNoteSaved={handleNoteSaved} />
        </div>

        {/* Notes tab content - CSS hidden/show */}
        <div className={`flex-1 overflow-auto ${metadataTab === 'notes' ? '' : 'hidden'}`}>
          <div className="p-2 space-y-2">
            {notesLoading && (
              <div className="text-center text-gray-400 text-xs py-8">
                <div className="animate-spin inline-block w-4 h-4 border border-gray-300 border-t-blue-500 rounded-full"></div>
              </div>
            )}
            {!notesLoading && notes.length === 0 && (
              <div className="text-center text-gray-400 text-xs py-8">
                No notes saved yet. Save notes from the chat tab.
              </div>
            )}
            {notes.map((note) => (
              <div key={note.id} className="bg-white border border-gray-200 rounded p-2 space-y-1">
                <div className="prose prose-sm prose-slate max-w-none text-xs [&_p]:my-1 [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0 [&_code]:text-xs [&_pre]:my-1 [&_pre]:bg-gray-800 [&_pre]:text-gray-100 [&_pre]:rounded [&_pre]:p-2 [&_blockquote]:border-l-3 [&_blockquote]:border-blue-400 [&_blockquote]:pl-3 [&_blockquote]:text-gray-600 [&_strong]:text-gray-900 [&_a]:text-blue-500 [&_a]:underline">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {note.content}
                  </ReactMarkdown>
                </div>
                <div className="flex items-center justify-between">
                  <div className="text-[10px] text-gray-400">
                    {new Date(note.createdAt).toLocaleDateString(i18n.language === 'zh' ? 'zh-CN' : 'en-US')}
                  </div>
                  <div className="flex items-center gap-1">
                    {note.wikiPushed ? (
                      <span className="text-[10px] text-green-600">In Wiki</span>
                    ) : (
                      <button
                        onClick={() => handlePushToWiki(note.id)}
                        className="text-[10px] text-blue-500 hover:text-blue-700"
                      >
                        → Wiki
                      </button>
                    )}
                    <button
                      onClick={() => handleDeleteNote(note.id)}
                      className="text-[10px] text-gray-400 hover:text-red-500"
                    >
                      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Action buttons - only show in metadata tab */}
        <div className={`p-2 border-t border-gray-200 space-y-1 ${metadataTab === 'metadata' ? '' : 'hidden'}`}>
          {error && (
            <div className="text-xs text-red-600 mb-1">{error}</div>
          )}
          <button
            onClick={() => handleSave()}
            className="w-full px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors"
          >
            {t('docDetail.saveChanges')}
          </button>
          {document.status !== 'published' && !(document.status === 'archived' && document.wikiPath) && (
            <button
              onClick={handlePublish}
              disabled={publishing}
              className="w-full px-3 py-1.5 text-sm bg-green-500 text-white rounded hover:bg-green-600 disabled:opacity-50 transition-colors"
            >
              {publishing ? 'Publishing...' : t('docDetail.publish')}
            </button>
          )}
          {document.status === 'inbox' && (
            <button
              onClick={() => handleSave('later')}
              className="w-full px-3 py-1.5 text-sm bg-blue-500 text-white rounded hover:bg-blue-600 transition-colors"
            >
              {t('docDetail.moveToLater')}
            </button>
          )}
          {document.status !== 'archived' && (
            <button
              onClick={() => handleSave('archived')}
              className="w-full px-3 py-1.5 text-sm bg-gray-500 text-white rounded hover:bg-gray-600 transition-colors"
            >
              {t('docDetail.archive')}
            </button>
          )}
          <button
            onClick={handleDelete}
            className="w-full px-3 py-1.5 text-sm bg-red-500 text-white rounded hover:bg-red-600 transition-colors"
          >
            {t('docDetail.delete')}
          </button>
        </div>
      </div>
      )}
      {confirmDialog}
    </div>
    </>
  )
}