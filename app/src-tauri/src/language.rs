//! Resolve the first tray's language before AppState creates the initialization marker.
use crate::i18n::{self, Lang};
use crate::remote::{CmdResult, CommandError};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Choice {
    System,
    #[serde(rename = "zh-CN")]
    ZhCn,
    En,
}

#[derive(Clone, Copy, Serialize)]
pub struct Reply {
    choice: Choice,
    locale: Lang,
    system: Lang,
}

fn system_language(tag: &str) -> Lang {
    if tag
        .get(..2)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("zh"))
    {
        Lang::ZhCn
    } else {
        Lang::En
    }
}

fn reply(choice: Choice) -> Reply {
    let system = system_language(&sys_locale::get_locale().unwrap_or_default());
    let locale = match choice {
        Choice::System => system,
        Choice::ZhCn => Lang::ZhCn,
        Choice::En => Lang::En,
    };
    Reply {
        choice,
        system,
        locale,
    }
}

pub struct LanguageState {
    path: PathBuf,
    choice: Mutex<Choice>,
}

fn read_choice(dir: &Path) -> Option<Choice> {
    serde_json::from_slice(&std::fs::read(dir.join("ui-language.json")).ok()?).ok()
}

fn initial_choice(dir: &Path) -> Choice {
    read_choice(dir).unwrap_or_else(|| {
        if dir.join("app-initialized").exists() {
            Choice::ZhCn
        } else {
            Choice::System
        }
    })
}

fn save(dir: &Path, choice: Choice) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut temp, &choice)?;
    temp.persist(dir.join("ui-language.json"))?;
    Ok(())
}

impl LanguageState {
    pub fn load(dir: &Path) -> std::io::Result<Self> {
        let choice = initial_choice(dir);
        if read_choice(dir).is_none() {
            save(dir, choice)?;
        }
        i18n::activate(reply(choice).locale);
        Ok(Self {
            path: dir.to_owned(),
            choice: Mutex::new(choice),
        })
    }
}

#[tauri::command]
pub fn ui_language(
    caller: WebviewWindow,
    state: tauri::State<'_, LanguageState>,
) -> CmdResult<Reply> {
    if caller.label() != crate::window::MAIN {
        crate::pet::require_pet_or_card(&caller)?;
    }
    Ok(reply(
        *state.choice.lock().unwrap_or_else(|e| e.into_inner()),
    ))
}

#[tauri::command]
pub fn set_ui_language(app: AppHandle, caller: WebviewWindow, choice: Choice) -> CmdResult<Reply> {
    crate::commands::require_main(&caller)?;
    let state = app.state::<LanguageState>();
    let mut previous = state.choice.lock().unwrap_or_else(|e| e.into_inner());
    let failed = || CommandError::new("ui_language_save");
    save(&state.path, choice).map_err(|_| failed())?;
    *previous = choice;
    let result = reply(choice);
    i18n::activate(result.locale);
    #[cfg(target_os = "macos")]
    app.set_menu(crate::menu::build(&app).map_err(|_| failed())?)
        .map_err(|_| failed())?;
    crate::tray::refresh_language(&app).map_err(|_| failed())?;
    crate::pet::refresh_language(&app);
    app.emit("ui-language-changed", result)
        .map_err(|_| failed())?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(initial_choice(dir.path()), Choice::System);
        std::fs::write(dir.path().join("app-initialized"), []).unwrap();
        assert_eq!(initial_choice(dir.path()), Choice::ZhCn);
        for choice in [Choice::System, Choice::En, Choice::ZhCn] {
            save(dir.path(), choice).unwrap();
            assert_eq!(initial_choice(dir.path()), choice);
        }
        assert_eq!(system_language("zh-Hant-TW"), Lang::ZhCn);
        assert_eq!(system_language("fr-CA"), Lang::En);
    }
}
