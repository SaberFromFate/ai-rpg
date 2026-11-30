import { Button, type Translate } from '@airpg/ui'
import type { DemoContent } from '../lib/demo'

interface LibraryScreenProps {
  t: Translate
  content: DemoContent
  onOpen: (campaignId: string) => void
  onNew: () => void
  onImport: () => void
}

export function LibraryScreen({ t, content, onOpen, onNew, onImport }: LibraryScreenProps) {
  return (
    <div className="screen library">
      <header className="screen__head">
        <div>
          <h1 className="screen__title">{t('library.title')}</h1>
          <p className="screen__subtitle">{t('library.subtitle')}</p>
        </div>
        <div className="screen__actions">
          <Button icon="import" onClick={onImport}>
            {t('library.importBook')}
          </Button>
          <Button variant="primary" icon="plus" onClick={onNew}>
            {t('library.newCampaign')}
          </Button>
        </div>
      </header>

      <div className="campaign-grid">
        {content.campaigns.map((campaign) => (
          <button
            key={campaign.id}
            type="button"
            className="campaign"
            onClick={() => onOpen(campaign.id)}
            title={campaign.title}
          >
            <div className={`campaign__cover cover--${campaign.cover}`}>
              <span className="campaign__initial" aria-hidden="true">
                {campaign.title.charAt(0)}
              </span>
              <span className="campaign__badge">
                {campaign.mode === 'book' ? t('library.mode.book') : t('library.mode.original')}
              </span>
              <span className="campaign__demo">{t('library.demoBadge')}</span>
            </div>
            <div className="campaign__body">
              <h2 className="campaign__title">{campaign.title}</h2>
              <p className="campaign__meta">{t('library.turns', { count: campaign.turns })}</p>
              <span className="campaign__cta">
                {t('library.continue')}
                <span aria-hidden="true">→</span>
              </span>
            </div>
          </button>
        ))}
      </div>

      <p className="stage-note">{t('library.stageNote')}</p>
    </div>
  )
}
