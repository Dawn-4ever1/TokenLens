//! macOS app menu. Cmd+Q only closes the window (D020); quitting is the
//! tray menu's job, because quitting stops collection.

pub const CLOSE_WINDOW: &str = "app-close-window";

#[cfg(target_os = "macos")]
pub fn build(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    let close = MenuItem::with_id(
        app,
        CLOSE_WINDOW,
        crate::i18n::current().close_dashboard(),
        true,
        Some("CmdOrCtrl+Q"),
    )?;
    let about = PredefinedMenuItem::about(app, Some(crate::i18n::current().about()), None)?;
    let app_menu = Submenu::with_items(
        app,
        "TokenLens",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(crate::i18n::current().hide()))?,
            &PredefinedMenuItem::hide_others(app, Some(crate::i18n::current().hide_others()))?,
            &PredefinedMenuItem::show_all(app, Some(crate::i18n::current().show_all()))?,
            &PredefinedMenuItem::separator(app)?,
            &close,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        crate::i18n::current().edit(),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(crate::i18n::current().undo()))?,
            &PredefinedMenuItem::redo(app, Some(crate::i18n::current().redo()))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(crate::i18n::current().cut()))?,
            &PredefinedMenuItem::copy(app, Some(crate::i18n::current().copy()))?,
            &PredefinedMenuItem::paste(app, Some(crate::i18n::current().paste()))?,
            &PredefinedMenuItem::select_all(app, Some(crate::i18n::current().select_all()))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        crate::i18n::current().window(),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(crate::i18n::current().minimize()))?,
            &PredefinedMenuItem::maximize(app, Some(crate::i18n::current().zoom()))?,
            &PredefinedMenuItem::fullscreen(app, Some(crate::i18n::current().fullscreen()))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some(crate::i18n::current().close()))?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit, &window])
}
