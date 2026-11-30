use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Wry};

/// All menu labels, in one place per language, so the native menu can follow
/// the interface language without restarting the app.
struct Labels {
    file: &'static str,
    edit: &'static str,
    game: &'static str,
    view: &'static str,
    help: &'static str,
    new_campaign: &'static str,
    import_book: &'static str,
    quit: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    save: &'static str,
    rewind: &'static str,
    proceed: &'static str,
    theme: &'static str,
    theme_dark: &'static str,
    theme_light: &'static str,
    theme_sepia: &'static str,
    fullscreen: &'static str,
    about: &'static str,
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    devtools: &'static str,
}

fn labels(lang: &str) -> Labels {
    if lang == "en" {
        Labels {
            file: "File",
            edit: "Edit",
            game: "Game",
            view: "View",
            help: "Help",
            new_campaign: "New campaign",
            import_book: "Import book",
            quit: "Quit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select all",
            save: "Save game",
            rewind: "Rewind turn",
            proceed: "Continue",
            theme: "Theme",
            theme_dark: "Dark",
            theme_light: "Light",
            theme_sepia: "Sepia",
            fullscreen: "Full screen",
            about: "About AI RPG",
            devtools: "Developer tools",
        }
    } else {
        Labels {
            file: "Файл",
            edit: "Правка",
            game: "Игра",
            view: "Вид",
            help: "Справка",
            new_campaign: "Новая кампания",
            import_book: "Импорт книги",
            quit: "Выход",
            undo: "Отменить",
            redo: "Повторить",
            cut: "Вырезать",
            copy: "Копировать",
            paste: "Вставить",
            select_all: "Выделить всё",
            save: "Сделать сейв",
            rewind: "Откатить ход",
            proceed: "Продолжить",
            theme: "Тема",
            theme_dark: "Тёмная",
            theme_light: "Светлая",
            theme_sepia: "Сепия",
            fullscreen: "Полный экран",
            about: "О программе AI RPG",
            devtools: "Инструменты разработчика",
        }
    }
}

pub fn build(app: &AppHandle<Wry>, lang: &str) -> tauri::Result<Menu<Wry>> {
    let l = labels(lang);

    let file = SubmenuBuilder::new(app, l.file)
        .item(
            &MenuItemBuilder::with_id("new_campaign", l.new_campaign)
                .accelerator("CmdOrCtrl+N")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("import_book", l.import_book)
                .accelerator("CmdOrCtrl+O")
                .build(app)?,
        )
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some(l.quit))?)
        .build()?;

    let edit = SubmenuBuilder::new(app, l.edit)
        .item(&PredefinedMenuItem::undo(app, Some(l.undo))?)
        .item(&PredefinedMenuItem::redo(app, Some(l.redo))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(l.cut))?)
        .item(&PredefinedMenuItem::copy(app, Some(l.copy))?)
        .item(&PredefinedMenuItem::paste(app, Some(l.paste))?)
        .item(&PredefinedMenuItem::select_all(app, Some(l.select_all))?)
        .build()?;

    let game = SubmenuBuilder::new(app, l.game)
        .item(
            &MenuItemBuilder::with_id("save", l.save)
                .accelerator("CmdOrCtrl+S")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("rewind", l.rewind)
                .accelerator("CmdOrCtrl+Shift+Z")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id("proceed", l.proceed)
                .accelerator("CmdOrCtrl+Enter")
                .build(app)?,
        )
        .build()?;

    let theme = SubmenuBuilder::new(app, l.theme)
        .item(&MenuItemBuilder::with_id("theme_dark", l.theme_dark).build(app)?)
        .item(&MenuItemBuilder::with_id("theme_light", l.theme_light).build(app)?)
        .item(&MenuItemBuilder::with_id("theme_sepia", l.theme_sepia).build(app)?)
        .build()?;

    let mut view = SubmenuBuilder::new(app, l.view)
        .item(&theme)
        .separator()
        .item(
            &MenuItemBuilder::with_id("fullscreen", l.fullscreen)
                .accelerator("CmdOrCtrl+Shift+F")
                .build(app)?,
        )
        .separator();

    #[cfg(debug_assertions)]
    {
        let devtools = MenuItemBuilder::with_id("devtools", l.devtools)
            .accelerator("F12")
            .build(app)?;
        view = view.item(&devtools);
    }

    let view = view.build()?;

    let help = SubmenuBuilder::new(app, l.help)
        .item(&MenuItemBuilder::with_id("about", l.about).build(app)?)
        .build()?;

    MenuBuilder::new(app)
        .item(&file)
        .item(&edit)
        .item(&game)
        .item(&view)
        .item(&help)
        .build()
}
