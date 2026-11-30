import type { Messages } from './en'

export const ru: Messages = {
  'app.name': 'AI RPG',
  'app.tagline': 'Истории, которые отвечают на твой выбор',

  'nav.library': 'Библиотека',
  'nav.game': 'Игра',
  'nav.settings': 'Настройки',

  'window.minimize': 'Свернуть',
  'window.maximize': 'Развернуть',
  'window.restore': 'Восстановить',
  'window.close': 'Закрыть',

  'menu.file': 'Файл',
  'menu.edit': 'Правка',
  'menu.game': 'Игра',
  'menu.view': 'Вид',
  'menu.help': 'Справка',
  'menu.newCampaign': 'Новая кампания',
  'menu.importBook': 'Импорт книги',
  'menu.quit': 'Выход',
  'menu.undo': 'Отменить',
  'menu.redo': 'Повторить',
  'menu.cut': 'Вырезать',
  'menu.copy': 'Копировать',
  'menu.paste': 'Вставить',
  'menu.selectAll': 'Выделить всё',
  'menu.save': 'Сделать сейв',
  'menu.rewind': 'Откатить ход',
  'menu.proceed': 'Продолжить',
  'menu.themeDark': 'Тёмная тема',
  'menu.themeLight': 'Светлая тема',
  'menu.themeSepia': 'Сепия',
  'menu.fullscreen': 'Полный экран',
  'menu.devtools': 'Инструменты разработчика',
  'menu.about': 'О программе AI RPG',

  'library.title': 'Библиотека',
  'library.subtitle': 'Продолжи историю с того места, где остановился, или начни новую.',
  'library.newCampaign': 'Новая кампания',
  'library.importBook': 'Импорт книги',
  'library.continue': 'Продолжить',
  'library.empty': 'Кампаний пока нет. Начни новую историю или загрузи книгу, чтобы пройти её.',
  'library.turns': 'ходов: {count}',
  'library.mode.original': 'Свободная история',
  'library.mode.book': 'По книге',
  'library.demoBadge': 'демо',
  'library.stageNote': 'Этап 0 — каркас интерфейса. Кампании здесь — заглушки.',

  'game.back': 'Библиотека',
  'game.chapters': 'Главы',
  'game.choices': 'Что ты делаешь?',
  'game.freePlaceholder': 'Опиши своё действие…',
  'game.send': 'Отправить',
  'game.playerAction': 'Ты',
  'game.systemReply':
    'Этап 0 — движок хода ещё не подключён. Текст ниже — образец вёрстки.',
  'game.continueHint': 'Ctrl+Enter — отправить',

  'sidebar.character': 'Персонаж',
  'sidebar.level': 'Уровень {level}',
  'sidebar.hp': 'Жизненные силы',
  'sidebar.stats': 'Характеристики',
  'sidebar.inventory': 'Инвентарь',
  'sidebar.journal': 'Журнал',
  'sidebar.empty': 'Здесь пока пусто',

  'settings.title': 'Настройки',
  'settings.tab.appearance': 'Внешний вид',
  'settings.tab.language': 'Язык',
  'settings.tab.about': 'О программе',

  'settings.appearance.theme': 'Тема',
  'settings.appearance.themeHint': 'Сепия рассчитана на долгое чтение.',
  'settings.appearance.proseSize': 'Размер текста повествования',
  'settings.appearance.measure': 'Ширина колонки',
  'settings.appearance.preview':
    'Фонарь мигнул, и на мгновение дорога впереди стала лишь слухом о дороге — тёмным швом между соснами.',

  'settings.theme.dark': 'Тёмная',
  'settings.theme.light': 'Светлая',
  'settings.theme.sepia': 'Сепия',

  'settings.language.title': 'Язык интерфейса',
  'settings.language.hint':
    'Меняет меню и элементы управления. Язык самой истории выбирается отдельно, при создании кампании.',
  'settings.language.ru': 'Русский',
  'settings.language.en': 'English',

  'settings.about.version': 'Версия',
  'settings.about.platform': 'Платформа',
  'settings.about.stage': 'Этап разработки',
  'settings.about.stageValue': 'Этап 0 — каркас десктопа',
  'settings.about.description':
    'Настольная повествовательная RPG: язык пишет модель, а состояние держит движок. Одно подключение провайдера работает и для облачного API-ключа, и для адреса локального сервера.',

  'common.comingSoon': 'Появится на следующем этапе',
  'common.reset': 'Сбросить',
  'common.close': 'Закрыть',

  'toast.newCampaign': 'Создание кампании появится вместе с движком (этап 2).',
  'toast.importBook': 'Импорт книг появится на этапе 4.',
  'toast.save': 'Сейвы появятся вместе с движком хода (этап 2).',
  'toast.rewind': 'Откат появится вместе с движком хода (этап 2).',
  'toast.proceed': 'Продолжать пока нечего — движок не подключён.',
  'toast.about': 'AI RPG · этап 0',
}
