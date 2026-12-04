import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Icon, type Translate } from '@airpg/ui'
import {
  bookChapter,
  bookDetail,
  saveBookProgress,
  type BookDetail,
  type BookText,
} from '../lib/library'

interface ReaderScreenProps {
  t: Translate
  bookId: string
  onBack: () => void
}

export function ReaderScreen({ t, bookId, onBack }: ReaderScreenProps) {
  const [detail, setDetail] = useState<BookDetail | null>(null)
  const [chapter, setChapter] = useState<BookText | null>(null)
  const [error, setError] = useState<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const pendingScroll = useRef<number | null>(null)
  const saveTimer = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    void bookDetail(bookId)
      .then((value) => {
        if (cancelled) return
        setDetail(value)
        const start = value.book.progressChapter ?? 0
        pendingScroll.current = value.book.progressScroll ?? 0
        return bookChapter(bookId, start)
      })
      .then((text) => {
        if (!cancelled && text) setChapter(text)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [bookId])

  // Restore the saved scroll offset once the chapter is painted.
  useEffect(() => {
    if (!chapter || !bodyRef.current) return
    const offset = pendingScroll.current
    pendingScroll.current = null
    if (offset) bodyRef.current.scrollTop = offset
  }, [chapter])

  const openChapter = useCallback(
    (idx: number) => {
      if (!chapter) return
      const clamped = Math.max(0, Math.min(chapter.chapters - 1, idx))
      if (clamped === chapter.idx) return
      pendingScroll.current = 0
      void bookChapter(bookId, clamped)
        .then((text) => {
          setChapter(text)
          void saveBookProgress(bookId, text.idx, 0)
        })
        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
    },
    [bookId, chapter],
  )

  const onScroll = useCallback(() => {
    if (!chapter || !bodyRef.current) return
    const scroll = bodyRef.current.scrollTop
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      void saveBookProgress(bookId, chapter.idx, scroll)
    }, 500)
  }, [bookId, chapter])

  /** Leaving the reader must record the position even if the user never scrolled. */
  const leave = useCallback(() => {
    if (chapter) {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
      void saveBookProgress(bookId, chapter.idx, bodyRef.current?.scrollTop ?? 0)
    }
    onBack()
  }, [bookId, chapter, onBack])

  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === 'PageDown' || event.key === 'ArrowRight') {
        if (chapter) openChapter(chapter.idx + 1)
      } else if (event.key === 'PageUp' || event.key === 'ArrowLeft') {
        if (chapter) openChapter(chapter.idx - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chapter, openChapter])

  if (error) {
    return (
      <div className="screen">
        <button type="button" className="backlink" onClick={onBack}>
          <Icon name="back" size={15} />
          {t('library.title')}
        </button>
        <p className="form-error">{error}</p>
      </div>
    )
  }

  if (!detail || !chapter) {
    return <div className="screen empty-note">{t('library.loading')}</div>
  }

  return (
    <div className="game reader">
      <aside className="game__chapters">
        <button type="button" className="backlink" onClick={leave}>
          <Icon name="back" size={15} />
          {t('library.title')}
        </button>
        <div className="reader__meta">
          <h1 className="reader__bookTitle">{detail.book.title}</h1>
          <p className="reader__bookAuthor">
            {detail.book.author ?? t('library.unknownAuthor')} · {detail.book.format.toUpperCase()}
          </p>
        </div>
        <h2 className="game__chaptersTitle">{t('reader.chapters')}</h2>
        <ol className="chapters">
          {detail.chapters.map((item) => (
            <li key={item.idx}>
              <button
                type="button"
                className={`chapter chapter--button ${item.idx === chapter.idx ? 'is-current' : item.idx < chapter.idx ? 'is-past' : 'is-future'}`}
                onClick={() => openChapter(item.idx)}
              >
                <span className="chapter__index">{String(item.idx + 1).padStart(2, '0')}</span>
                <span className="chapter__title">{item.title}</span>
              </button>
            </li>
          ))}
        </ol>
      </aside>

      <section className="game__stage reader__stage">
        <div className="reader__head">
          <div>
            <div className="reader__chapterTitle">{chapter.title}</div>
            <div className="reader__chapterMeta">
              {t('reader.chapterOf', { current: chapter.idx + 1, total: chapter.chapters })}
            </div>
          </div>
          <div className="reader__nav">
            <Button
              variant="ghost"
              disabled={chapter.idx === 0}
              onClick={() => openChapter(chapter.idx - 1)}
            >
              {t('reader.prev')}
            </Button>
            <Button
              variant="ghost"
              disabled={chapter.idx >= chapter.chapters - 1}
              onClick={() => openChapter(chapter.idx + 1)}
            >
              {t('reader.next')}
            </Button>
          </div>
        </div>
        <div className="reader__body" ref={bodyRef} onScroll={onScroll}>
          <div className="reader__prose">
            {chapter.body
              .split(/\n{2,}/)
              .filter((paragraph) => paragraph.trim())
              .map((paragraph, index) => (
                <p key={index} className="prose">
                  {paragraph.split('\n').map((line, lineIndex, all) => (
                    <span key={lineIndex}>
                      {line}
                      {lineIndex < all.length - 1 ? <br /> : null}
                    </span>
                  ))}
                </p>
              ))}
          </div>
        </div>
      </section>
    </div>
  )
}
