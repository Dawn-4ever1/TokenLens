//! Only process identity crosses IPC. Never invoke a script interpreter or
//! read a terminal's command line, environment, buffer or window contents.
use serde::{Deserialize, Serialize};

use super::super::tasks::JumpTarget;

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Host {
    pub host_is_t3: bool,
    pid: Option<u32>,
    bundle: Option<String>,
}

impl Host {
    #[cfg(test)]
    pub(super) fn t3() -> Self {
        Self {
            host_is_t3: true,
            ..Default::default()
        }
    }
    pub(super) fn valid(&self) -> bool {
        self.pid.is_none_or(|pid| pid > 1 && pid <= i32::MAX as u32)
            && self.bundle.as_deref().is_none_or(|s| {
                !s.is_empty()
                    && s.len() <= 180
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            })
            && (!self.host_is_t3 || (self.pid.is_none() && self.bundle.is_none()))
    }

    pub(super) fn jump(&self, project: Option<String>) -> JumpTarget {
        if self.host_is_t3 {
            JumpTarget::T3App
        } else {
            JumpTarget::TerminalHost {
                host_pid: self.pid,
                bundle_id: self.bundle.clone(),
                project_hint: project,
            }
        }
    }
}

fn t3_env(key: &str, nonempty: bool) -> bool {
    nonempty
        && (key.starts_with("T3CODE_")
            || matches!(
                key,
                "T3_ACP_MCP_NODE" | "T3_ACP_MCP_CALL" | "T3_ACP_MCP_ENTRYPOINT"
            ))
}

fn t3_process(path: &str) -> bool {
    path.split(['/', '\\']).any(|part| {
        let name = part.to_ascii_lowercase();
        let name = name
            .strip_suffix(".exe")
            .or_else(|| name.strip_suffix(".app"))
            .unwrap_or(&name);
        matches!(name, "t3 code" | "t3 code (beta)" | "com.t3tools.t3code")
    })
}

pub(super) fn capture(project: Option<&str>) -> Host {
    if std::env::vars_os().any(|(k, v)| t3_env(&k.to_string_lossy(), !v.is_empty())) {
        return Host {
            host_is_t3: true,
            ..Default::default()
        };
    }
    platform::capture(project)
}

pub(super) fn foreground(target: &JumpTarget) -> bool {
    match target {
        JumpTarget::TerminalHost {
            host_pid,
            bundle_id,
            project_hint,
        } => platform::window(
            *host_pid,
            bundle_id.as_deref(),
            project_hint.as_deref(),
            false,
        ),
        _ => false,
    }
}

pub(in crate::pet) fn focus_terminal_host(target: &JumpTarget) -> bool {
    match target {
        JumpTarget::TerminalHost {
            host_pid,
            bundle_id,
            project_hint,
        } => platform::window(
            *host_pid,
            bundle_id.as_deref(),
            project_hint.as_deref(),
            true,
        ),
        _ => false,
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::{
        NSApplicationActivationOptions, NSApplicationActivationPolicy, NSRunningApplication,
        NSWorkspace,
    };

    fn info(pid: i32) -> Option<(i32, String)> {
        let mut data = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let len = size_of::<libc::proc_bsdinfo>() as i32;
        let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: both buffers are writable for exactly the lengths supplied.
        // Only inspect initialized bytes after checking the kernel's result.
        unsafe {
            if libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                data.as_mut_ptr().cast(),
                len,
            ) != len
            {
                return None;
            }
            let data = data.assume_init();
            let count = libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32);
            let bytes = if count > 0 {
                &path[..count as usize]
            } else {
                std::slice::from_raw_parts(data.pbi_name.as_ptr().cast(), data.pbi_name.len())
            };
            Some((
                data.pbi_ppid as i32,
                String::from_utf8_lossy(bytes)
                    .trim_end_matches('\0')
                    .to_string(),
            ))
        }
    }

    pub fn capture(_: Option<&str>) -> Host {
        // SAFETY: getppid takes no arguments.
        let mut pid = unsafe { libc::getppid() };
        let mut gui = Vec::new();
        for level in 0..6 {
            if pid <= 1 {
                break;
            }
            let Some((ppid, path)) = info(pid) else {
                break;
            };
            if level < 4 && t3_process(&path) {
                return Host {
                    host_is_t3: true,
                    ..Default::default()
                };
            }
            if path.contains(".app/Contents/MacOS/") {
                gui.push(pid);
            }
            pid = ppid;
        }
        autoreleasepool(|_| {
            for pid in gui {
                if let Some(app) =
                    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                    && let Some(id) = app.bundleIdentifier()
                {
                    if t3_process(&id.to_string()) {
                        return Host {
                            host_is_t3: true,
                            ..Default::default()
                        };
                    }
                    // Electron helpers have their own .app and PID, but
                    // cannot activate a terminal window.
                    if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
                        continue;
                    }
                    let host = Host {
                        pid: Some(pid as u32),
                        bundle: Some(id.to_string()),
                        host_is_t3: false,
                    };
                    if host.valid() {
                        return host;
                    }
                }
            }
            Host::default()
        })
    }

    pub fn window(pid: Option<u32>, bundle: Option<&str>, _: Option<&str>, focus: bool) -> bool {
        if pid.is_none() && bundle.is_none() {
            return false;
        }
        autoreleasepool(|_| {
            let matches = |app: &NSRunningApplication| {
                bundle.is_none_or(|id| app.bundleIdentifier().is_some_and(|s| s.to_string() == id))
            };
            let ws = NSWorkspace::sharedWorkspace();
            if !focus {
                return ws.frontmostApplication().is_some_and(|app| {
                    matches(&app)
                        && (bundle.is_some() || pid == Some(app.processIdentifier() as u32))
                });
            }
            let target = pid
                .and_then(|p| {
                    NSRunningApplication::runningApplicationWithProcessIdentifier(p as i32)
                })
                .filter(|app| matches(app))
                .or_else(|| {
                    bundle.and_then(|_| ws.runningApplications().iter().find(|app| matches(app)))
                });
            target.is_some_and(|app| {
                app.isActive() || app.activateWithOptions(NSApplicationActivationOptions::empty())
            })
        })
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, INVALID_HANDLE_VALUE, LPARAM},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible, SW_RESTORE, SetForegroundWindow, ShowWindowAsync,
        },
    };

    fn processes() -> std::collections::HashMap<u32, (u32, String)> {
        let mut map = std::collections::HashMap::new();
        // SAFETY: one owned snapshot; initialize dwSize before enumeration.
        unsafe {
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if handle == INVALID_HANDLE_VALUE {
                return map;
            }
            let mut e = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut ok = Process32FirstW(handle, &mut e);
            while ok != 0 {
                let n = e
                    .szExeFile
                    .iter()
                    .position(|c| *c == 0)
                    .unwrap_or(e.szExeFile.len());
                map.insert(
                    e.th32ProcessID,
                    (
                        e.th32ParentProcessID,
                        String::from_utf16_lossy(&e.szExeFile[..n]),
                    ),
                );
                ok = Process32NextW(handle, &mut e);
            }
            CloseHandle(handle);
        }
        map
    }

    struct Search<'a> {
        pids: &'a [u32],
        project: Option<&'a str>,
        best: Option<(bool, usize, HWND, u32)>,
    }

    unsafe extern "system" fn visit(hwnd: HWND, arg: LPARAM) -> i32 {
        // SAFETY: EnumWindows invokes synchronously with our live Search.
        unsafe {
            let search = &mut *(arg as *mut Search<'_>);
            let mut pid = 0;
            if IsWindowVisible(hwnd) == 0 || GetWindowThreadProcessId(hwnd, &mut pid) == 0 {
                return 1;
            }
            let Some(index) = search.pids.iter().position(|p| *p == pid) else {
                return 1;
            };
            let mut buf = [0u16; 512];
            let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            let matched = search.project.is_some_and(|s| {
                String::from_utf16_lossy(&buf[..n as usize])
                    .to_lowercase()
                    .contains(&s.to_lowercase())
            });
            if search
                .best
                .is_none_or(|(m, i, _, _)| (!matched, index) < (!m, i))
            {
                search.best = Some((matched, index, hwnd, pid));
            }
            1
        }
    }

    fn find(pids: &[u32], project: Option<&str>) -> Option<(HWND, u32)> {
        let mut search = Search {
            pids,
            project,
            best: None,
        };
        // SAFETY: search lives until enumeration returns.
        unsafe {
            EnumWindows(Some(visit), (&mut search as *mut Search<'_>) as LPARAM);
        }
        search.best.map(|(_, _, hwnd, pid)| (hwnd, pid))
    }

    pub fn capture(project: Option<&str>) -> Host {
        let map = processes();
        let mut pid = std::process::id();
        let mut pids = Vec::new();
        for level in 0..6 {
            let Some(&(parent, _)) = map.get(&pid) else {
                break;
            };
            let Some((_, name)) = map.get(&parent) else {
                break;
            };
            if level < 4 && t3_process(name) {
                return Host {
                    host_is_t3: true,
                    ..Default::default()
                };
            }
            if !name.eq_ignore_ascii_case("explorer.exe") {
                pids.push(parent);
            }
            pid = parent;
        }
        if std::env::var_os("WT_SESSION").is_some_and(|v| !v.is_empty()) {
            pids.extend(
                map.iter()
                    .filter(|(_, (_, name))| name.eq_ignore_ascii_case("WindowsTerminal.exe"))
                    .map(|(&pid, _)| pid),
            );
        }
        Host {
            pid: find(&pids, project).map(|(_, pid)| pid),
            ..Default::default()
        }
    }

    pub fn window(pid: Option<u32>, _: Option<&str>, project: Option<&str>, focus: bool) -> bool {
        let Some(pid) = pid else {
            return false;
        };
        // SAFETY: all handles are borrowed from user32; no ownership transfer.
        unsafe {
            if !focus {
                let mut fg = 0;
                GetWindowThreadProcessId(GetForegroundWindow(), &mut fg);
                return pid == fg;
            }
            let Some((hwnd, _)) = find(&[pid], project) else {
                return false;
            };
            if IsIconic(hwnd) != 0 {
                ShowWindowAsync(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd) != 0
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::*;
    pub fn capture(_: Option<&str>) -> Host {
        let mut pid = std::process::id();
        for _ in 0..4 {
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
                break;
            };
            let Some(parent) = stat
                .rsplit_once(')')
                .and_then(|(_, rest)| rest.split_whitespace().nth(1)?.parse::<u32>().ok())
            else {
                break;
            };
            pid = parent;
            if std::fs::read_link(format!("/proc/{pid}/exe"))
                .is_ok_and(|p| t3_process(&p.to_string_lossy()))
                || std::fs::read_to_string(format!("/proc/{pid}/comm"))
                    .is_ok_and(|s| t3_process(s.trim()))
            {
                return Host {
                    host_is_t3: true,
                    ..Default::default()
                };
            }
        }
        Host::default()
    }
    pub fn window(_: Option<u32>, _: Option<&str>, _: Option<&str>, _: bool) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn t3_fences() {
        for name in [
            "T3_ACP_MCP_NODE",
            "T3_ACP_MCP_CALL",
            "T3_ACP_MCP_ENTRYPOINT",
            "T3CODE_HOME",
            "T3CODE_FUTURE",
        ] {
            assert!(t3_env(name, true));
            assert!(!t3_env(name, false));
        }
        for path in [
            "/Applications/T3 Code (Beta).app/Contents/MacOS/helper",
            "com.t3tools.t3code",
            r"C:\Users\test\T3 Code.exe",
        ] {
            assert!(t3_process(path));
        }
        assert!(!t3_process("Other T3 Code"));
    }
}
