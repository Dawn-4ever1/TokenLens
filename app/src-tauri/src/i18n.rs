//! Native UI copy. Adding a language makes every message match non-exhaustive.
use std::fmt::Display;

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Lang {
    #[serde(rename = "zh-CN")]
    ZhCn,
    En,
}

pub fn current() -> Lang {
    if ENGLISH.load(Ordering::Acquire) {
        Lang::En
    } else {
        Lang::ZhCn
    }
}

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub(crate) fn activate(lang: Lang) {
    ENGLISH.store(lang == Lang::En, Ordering::Release);
}

macro_rules! labels {
    ($( $(#[$attr:meta])* $name:ident: $zh:literal, $en:literal, )*) => { $(
        $(#[$attr])*
        pub fn $name(self) -> &'static str {
            match self { Self::ZhCn => $zh, Self::En => $en }
        }
    )* };
}

impl Lang {
    #[cfg(target_os = "macos")]
    labels! {
        close_dashboard: "关闭看板窗口", "Close dashboard window",
        about: "关于 TokenLens", "About TokenLens",
        hide: "隐藏 TokenLens", "Hide TokenLens",
        hide_others: "隐藏其他", "Hide Others",
        show_all: "全部显示", "Show All",
        edit: "编辑", "Edit",
        undo: "撤销", "Undo",
        redo: "重做", "Redo",
        cut: "剪切", "Cut",
        copy: "拷贝", "Copy",
        paste: "粘贴", "Paste",
        select_all: "全选", "Select All",
        window: "窗口", "Window",
        minimize: "最小化", "Minimize",
        zoom: "缩放", "Zoom",
        fullscreen: "进入全屏", "Enter Full Screen",
        close: "关闭", "Close",
        all_desktops: "在所有桌面显示", "Show on all desktops",
        limit_reached: "已用完", "Limit reached",
        waiting: "今天还没开工，随时待命", "No work yet today. Ready when you are",
        morning: "早安，今天开工啦", "Morning! Let's get to work",
        record: "今日总量刷新个人纪录！", "New daily record!",
    }

    labels! {
        lensy: "小镜", "Lens",
        unnamed: "未命名的自定义形象", "Unnamed custom character",
        choose_character: "切换形象", "Change character",
        size: "大小", "Size",
        small: "小（75%）", "Small (75%)",
        medium: "中（100%）", "Medium (100%)",
        large: "大（125%）", "Large (125%)",
        pass_through: "鼠标穿透", "Click-through",
        reset_position: "重置位置", "Reset position",
        open_dashboard: "打开看板", "Open dashboard",
        pet_settings: "宠物设置…", "Pet settings…",
        hide_pet: "隐藏桌面宠物", "Hide desktop pet",
        today_empty: "今日 —", "Today —",
        reading: "读取中", "Loading",
        sync: "立即同步", "Sync now",
        pause: "暂停采集", "Pause tracking",
        autostart: "开机启动", "Launch at login",
        show_pet: "显示桌面宠物", "Show desktop pet",
        pet_pass: "宠物鼠标穿透", "Pet click-through",
        quit: "退出 TokenLens", "Quit TokenLens",
        unpaired: "未配对", "Not paired",
        paused: "采集已暂停", "Tracking paused",
        scan_error: "采集出错", "Tracking error",
        stopped: "采集未运行", "Tracking stopped",
        sync_error: "服务器同步出错，本机继续记录", "Server sync failed. Tracking locally.",
        revoked: "凭据失效，需重新配对", "Credentials expired. Pair again.",
        upgrade: "需要升级应用", "App update needed",
        rejected: "上传被服务器拒绝", "Server rejected the upload",
        retry_upload: "等待重试上传", "Waiting to retry upload",
        tracking: "后台采集中", "Tracking in background",
        resume: "恢复采集", "Resume tracking",
        drink: "喝口水", "Time for a drink",
        eat: "吃饭啦", "Time to eat",
        sleepy: "困了，先睡会儿", "Feeling sleepy",
        five_hours: "5 小时", "5-hour",
        weekly: "本周", "Weekly",
        daily: "今天", "Today",
        quota: "订阅额度", "Usage limits",
        sprout: "初见 · 幼苗", "Newcomer · Sprout",
        apprentice: "熟悉 · 学徒", "Familiar · Apprentice",
        partner: "默契 · 搭档", "In sync · Partner",
        master: "资深 · 大师", "Veteran · Master",
        old_friend: "传奇 · 老友", "Legend · Old friend",
        my_space: "我的空间", "My space",
        all_done: "Claude Code、Codex 都做完了", "Claude Code and Codex are both done",
        pet_title: "TokenLens 宠物", "TokenLens pet",
        never: "从未", "never",
        just_now: "刚刚", "just now",
    }

    #[cfg(windows)]
    labels! {
        dashboard_closed: "看板窗口已关闭，TokenLens 仍在后台采集。需要查看数据时，从托盘打开。", "Dashboard closed. TokenLens is still tracking in the background. Open it from the tray to see your usage.",
    }

    #[cfg(any(target_os = "macos", test))]
    labels! {
        all_today: "TokenLens · 今日全部设备 · 包含缓存读取", "TokenLens · All devices today · Includes cache reads",
        local_today: "TokenLens · 今日本机 · 包含缓存读取", "TokenLens · This device today · Includes cache reads",
    }

    #[cfg(target_os = "macos")]
    pub fn usage_percent(self, percent: i64) -> String {
        match self {
            Self::ZhCn => format!("已用 {percent}%"),
            Self::En => format!("{percent}% used"),
        }
    }
    pub fn today_tokens(self, total: impl Display) -> String {
        match self {
            Self::ZhCn => format!("今日 {total} tokens"),
            Self::En => format!("Today {total} tokens"),
        }
    }
    pub fn last_sync(self, label: impl Display, time: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{label} · 最后同步 {time}"),
            Self::En => format!("{label} · Last sync {time}"),
        }
    }
    pub fn tasks_done(self, label: impl Display, count: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{label} 做完了 {count} 个任务"),
            Self::En => format!("{label} finished {count} tasks"),
        }
    }
    pub fn tool_done(self, label: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{label} 做完了"),
            Self::En => format!("{label} is done"),
        }
    }
    pub fn project_done(self, label: impl Display, project: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{label} 做完了 · {project}"),
            Self::En => format!("{label} is done · {project}"),
        }
    }
    pub fn minutes(self, minutes: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{minutes} 分钟"),
            Self::En => format!("{minutes}-minute"),
        }
    }
    pub fn days(self, days: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{days} 天"),
            Self::En => format!("{days}-day"),
        }
    }
    pub fn minutes_ago(self, count: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{count} 分钟前"),
            Self::En => format!("{count} min ago"),
        }
    }
    pub fn hours_ago(self, count: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{count} 小时前"),
            Self::En => format!("{count} hr ago"),
        }
    }
    pub fn days_ago(self, count: impl Display) -> String {
        match self {
            Self::ZhCn => format!("{count} 天前"),
            Self::En => format!("{count} days ago"),
        }
    }
    #[cfg(target_os = "macos")]
    pub fn today_total(self, total: impl Display) -> String {
        match self {
            Self::ZhCn => format!("今日 {total}（含缓存）"),
            Self::En => format!("Today {total} (incl. cache)"),
        }
    }
    #[cfg(target_os = "macos")]
    pub fn streak(self, level: impl Display, days: impl Display) -> String {
        match self {
            Self::ZhCn => format!("Lv.{level} · 已连续 {days} 天"),
            Self::En => format!("Lv.{level} · {days}-day streak"),
        }
    }
    #[cfg(target_os = "macos")]
    pub fn active_days(self, days: impl Display) -> String {
        match self {
            Self::ZhCn => format!("累计活跃 {days} 天"),
            Self::En => format!(
                "{days} active {}",
                if days.to_string() == "1" {
                    "day"
                } else {
                    "days"
                }
            ),
        }
    }
    #[cfg(target_os = "macos")]
    pub fn today_streak(self, total: impl Display, days: impl Display) -> String {
        match self {
            Self::ZhCn => format!("今日 {total} · 连续 {days} 天"),
            Self::En => format!("Today {total} · {days}-day streak"),
        }
    }
    #[cfg(target_os = "macos")]
    pub fn level_up(self, level: impl Display, stage: impl Display) -> String {
        match self {
            Self::ZhCn => format!("升级啦！Lv.{level} {stage}"),
            Self::En => format!("Level up! Lv.{level} {stage}"),
        }
    }
}
