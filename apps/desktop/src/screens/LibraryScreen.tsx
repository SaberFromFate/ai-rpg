import { Button, Icon, Segmented, type Translate } from '@airpg/ui'
import type { BookSummary, CampaignSummary, Snapshot } from '../lib/library'

export type LibraryTab = 'campaigns' | 'books'

interface LibraryScreenProps {
  t: Translate
  snapshot: Snapshot
  tab: LibraryTab
  onTab: (tab: LibraryTab) => void
  onOpenCampaign: (id: string) => void
  onOpenBook: (id: string) => void
  onNew: () => void
  onImport: () => void
  onDeleteCampaign: (campaign: CampaignSummary) => void
  onCopyCampaign: (campaign: CampaignSummary) => void
  onDeleteBook: (book: BookSummary) => void
  onProfileBook: (book: BookSummary) => void
  busy: string | null
  ready: boolean
}

function formatWords(value: number): string {
  return new Intl.NumberFormat().format(value)
}

export function LibraryScreen({
  t,
  snapshot,
  tab,
  onTab,
  onOpenCampaign,
  onOpenBook,
  onNew,
  onImport,
  onDeleteCampaign,
  onCopyCampaign,
  onDeleteBook,
  onProfileBook,
  busy,
  ready,
}: LibraryScreenProps) {
  const { campaigns, books } = snapshot

  return (
    <div className="screen library">
      <header className="screen__head">
        <div>
          <h1 className="screen__title">{t('library.title')}</h1>
          <p className="screen__subtitle">{t('library.subtitle')}</p>
        </div>
        <div className="screen__actions">
          <Button icon="import" onClick={onImport} disabled={busy !== null}>
            {busy ?? t('library.importBook')}
          </Button>
          <Button variant="primary" icon="plus" onClick={onNew}>
            {t('library.newCampaign')}
          </Button>
        </div>
      </header>

      <div className="library__tabs">
        <Segmented
          value={tab}
          onChange={onTab}
          ariaLabel={t('library.title')}
          options={[
            { value: 'campaigns', label: `${t('library.tab.campaigns')} · ${campaigns.length}` },
            { value: 'books', label: `${t('library.tab.books')} · ${books.length}` },
          ]}
        />
      </div>

      {!ready ? <p className="empty-note">{t('library.loading')}</p> : null}

      {ready && tab === 'campaigns' ? (
        campaigns.length === 0 ? (
          <div className="empty">
            <h2 className="empty__title">{t('library.empty')}</h2>
            <p className="empty__hint">{t('library.emptyHint')}</p>
            <Button variant="primary" icon="plus" onClick={onNew}>
              {t('library.newCampaign')}
            </Button>
          </div>
        ) : (
          <div className="campaign-grid">
            {campaigns.map((campaign) => (
              <div key={campaign.id} className="card-wrap">
                <button
                  type="button"
                  className="campaign"
                  onClick={() => onOpenCampaign(campaign.id)}
                  title={campaign.title}
                >
                  <div className={`campaign__cover cover--${campaign.mode === 'book' ? 'book' : 'ash'}`}>
                    <span className="campaign__initial" aria-hidden="true">
                      {campaign.title.charAt(0)}
                    </span>
                    <span className="campaign__badge">
                      {campaign.mode === 'book' ? t('library.mode.book') : t('library.mode.original')}
                    </span>
                  </div>
                  <div className="campaign__body">
                    <h2 className="campaign__title">{campaign.title}</h2>
                    <p className="campaign__meta">
                      {campaign.bookTitle && campaign.bookTitle !== campaign.title
                        ? campaign.bookTitle
                        : campaign.mode === 'book'
                          ? t('library.mode.book')
                          : t('library.mode.original')}{' '}
                      · {t('library.turns', { count: campaign.turns })}
                    </p>
                    <span className="campaign__cta">
                      {t('library.continue')}
                      <span aria-hidden="true">→</span>
                    </span>
                  </div>
                </button>
                <button
                  type="button"
                  className="card-delete card-action--copy"
                  title={t('library.copySetup')}
                  aria-label={t('library.copySetup')}
                  disabled={busy !== null}
                  onClick={() => onCopyCampaign(campaign)}
                >
                  <Icon name="copy" size={13} />
                </button>
                <button
                  type="button"
                  className="card-delete"
                  title={t('common.delete')}
                  aria-label={t('common.delete')}
                  onClick={() => onDeleteCampaign(campaign)}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            ))}
          </div>
        )
      ) : null}

      {ready && tab === 'books' ? (
        books.length === 0 ? (
          <div className="empty">
            <h2 className="empty__title">{t('library.noBooks')}</h2>
            <p className="empty__hint">{t('library.noBooksHint')}</p>
            <Button icon="import" onClick={onImport}>
              {t('library.importBook')}
            </Button>
          </div>
        ) : (
          <div className="campaign-grid">
            {books.map((book) => {
              const progress =
                book.progressChapter !== null && book.chapters > 0
                  ? Math.round(((book.progressChapter + 1) / book.chapters) * 100)
                  : null
              return (
                <div key={book.id} className="card-wrap">
                  <button
                    type="button"
                    className="campaign book-card"
                    onClick={() => onOpenBook(book.id)}
                    title={book.title}
                  >
                    <div className="campaign__cover cover--book">
                      <span className="campaign__initial" aria-hidden="true">
                        {book.title.charAt(0)}
                      </span>
                      <span className="campaign__badge">{book.format}</span>
                      {progress !== null ? <span className="campaign__demo">{progress}%</span> : null}
                      {book.hasProfile ? (
                        <span className="campaign__profile" title={t('library.profileExists')}>
                          {t('library.profileBadge')}
                        </span>
                      ) : null}
                    </div>
                    <div className="campaign__body">
                      <h2 className="campaign__title">{book.title}</h2>
                      <p className="campaign__meta">
                        {book.author ?? t('library.unknownAuthor')} · {t('library.chaptersCount', { count: book.chapters })}
                      </p>
                      <p className="campaign__meta">{t('library.wordsCount', { count: formatWords(book.words) })}</p>
                      <span className="campaign__cta">
                        {progress !== null ? t('library.readContinue') : t('library.read')}
                        <span aria-hidden="true">→</span>
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className="card-delete card-action--profile"
                    title={t('library.profileAction')}
                    aria-label={t('library.profileAction')}
                    disabled={busy !== null}
                    onClick={() => onProfileBook(book)}
                  >
                    <Icon name="spark" size={13} />
                  </button>
                  <button
                    type="button"
                    className="card-delete"
                    title={t('common.delete')}
                    aria-label={t('common.delete')}
                    onClick={() => onDeleteBook(book)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              )
            })}
          </div>
        )
      ) : null}
    </div>
  )
}
