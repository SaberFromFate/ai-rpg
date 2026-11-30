/**
 * English messages — the source of truth for the message shape.
 * Russian must implement the exact same keys (checked by the compiler).
 */
export const en = {
  'app.name': 'AI RPG',
  'app.tagline': 'Stories that answer to your choices',

  'nav.library': 'Library',
  'nav.game': 'Game',
  'nav.settings': 'Settings',

  'window.minimize': 'Minimize',
  'window.maximize': 'Maximize',
  'window.restore': 'Restore',
  'window.close': 'Close',

  'menu.file': 'File',
  'menu.edit': 'Edit',
  'menu.game': 'Game',
  'menu.view': 'View',
  'menu.help': 'Help',
  'menu.newCampaign': 'New campaign',
  'menu.importBook': 'Import book',
  'menu.quit': 'Quit',
  'menu.undo': 'Undo',
  'menu.redo': 'Redo',
  'menu.cut': 'Cut',
  'menu.copy': 'Copy',
  'menu.paste': 'Paste',
  'menu.selectAll': 'Select all',
  'menu.save': 'Save game',
  'menu.rewind': 'Rewind turn',
  'menu.proceed': 'Continue',
  'menu.themeDark': 'Dark theme',
  'menu.themeLight': 'Light theme',
  'menu.themeSepia': 'Sepia theme',
  'menu.fullscreen': 'Full screen',
  'menu.devtools': 'Developer tools',
  'menu.about': 'About AI RPG',

  'library.title': 'Library',
  'library.subtitle': 'Pick up a story where you left it, or begin a new one.',
  'library.newCampaign': 'New campaign',
  'library.importBook': 'Import book',
  'library.continue': 'Continue',
  'library.empty': 'No campaigns yet. Start a new story, or import a book to follow.',
  'library.turns': '{count} turns',
  'library.mode.original': 'Original story',
  'library.mode.book': 'Following a book',
  'library.demoBadge': 'demo',
  'library.stageNote': 'Stage 0 — interface skeleton. Campaigns are placeholders.',

  'game.back': 'Library',
  'game.chapters': 'Chapters',
  'game.choices': 'What do you do?',
  'game.freePlaceholder': 'Describe your own action…',
  'game.send': 'Send',
  'game.playerAction': 'You',
  'game.systemReply':
    'Stage 0 — the turn engine is not connected yet. The narration you see is a layout sample.',
  'game.continueHint': 'Ctrl+Enter to send',

  'sidebar.character': 'Character',
  'sidebar.level': 'Level {level}',
  'sidebar.hp': 'Vitality',
  'sidebar.stats': 'Attributes',
  'sidebar.inventory': 'Inventory',
  'sidebar.journal': 'Journal',
  'sidebar.empty': 'Nothing here yet',

  'settings.title': 'Settings',
  'settings.tab.appearance': 'Appearance',
  'settings.tab.language': 'Language',
  'settings.tab.about': 'About',

  'settings.appearance.theme': 'Theme',
  'settings.appearance.themeHint': 'Sepia is tuned for long reading sessions.',
  'settings.appearance.proseSize': 'Narration text size',
  'settings.appearance.measure': 'Column width',
  'settings.appearance.preview':
    'The lantern guttered, and for a heartbeat the road ahead was only a rumour of a road — a dark seam between the pines.',

  'settings.theme.dark': 'Dark',
  'settings.theme.light': 'Light',
  'settings.theme.sepia': 'Sepia',

  'settings.language.title': 'Interface language',
  'settings.language.hint':
    'Changes the menus and controls. The language of a campaign is chosen separately, when the campaign is created.',
  'settings.language.ru': 'Русский',
  'settings.language.en': 'English',

  'settings.about.version': 'Version',
  'settings.about.platform': 'Platform',
  'settings.about.stage': 'Development stage',
  'settings.about.stageValue': 'Stage 0 — desktop shell',
  'settings.about.description':
    'A desktop narrative RPG: a language model writes the story, the engine keeps the state honest. One provider connection works for both a cloud API key and a local server address.',

  'common.comingSoon': 'Coming in a later stage',
  'common.reset': 'Reset',
  'common.close': 'Close',

  'toast.newCampaign': 'Campaign creation arrives with the game engine (stage 2).',
  'toast.importBook': 'Book import arrives in stage 4.',
  'toast.save': 'Saves arrive with the turn engine (stage 2).',
  'toast.rewind': 'Rewind arrives with the turn engine (stage 2).',
  'toast.proceed': 'Nothing to continue yet — the engine is not connected.',
  'toast.about': 'AI RPG · stage 0',
}

export type Messages = typeof en
export type MessageKey = keyof Messages
