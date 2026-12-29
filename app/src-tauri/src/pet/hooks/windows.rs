//! A local, first-instance-only pipe with a protected DACL for the actual
//! process user. Check the server's user before disclosing a token, too.
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::{
    ffi::OsStrExt,
    fs::OpenOptionsExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use std::path::Path;
use std::ptr::null_mut;
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use windows_sys::Win32::{
    Foundation::{HANDLE, LocalFree},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        DACL_SECURITY_INFORMATION, GetTokenInformation, PROTECTED_DACL_SECURITY_INFORMATION,
        SECURITY_ATTRIBUTES, SetFileSecurityW, TOKEN_QUERY, TOKEN_USER, TokenUser,
    },
    Storage::FileSystem::{SECURITY_ANONYMOUS, SECURITY_SQOS_PRESENT},
    System::{
        Pipes::GetNamedPipeServerProcessId,
        Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
    },
};

fn addr(dir: &Path) -> io::Result<String> {
    let dir = dir.canonicalize()?;
    let hash = Sha256::digest(dir.to_str().ok_or(io::ErrorKind::InvalidData)?.as_bytes());
    Ok(format!(
        r"\\.\pipe\tokenlens-pet-{:016x}",
        u64::from_be_bytes(hash[..8].try_into().unwrap())
    ))
}

fn user(process: HANDLE) -> io::Result<String> {
    // SAFETY: the token handle is owned until both SID conversions finish.
    // The aligned TOKEN_USER buffer is larger than SECURITY_MAX_SID_SIZE
    // plus the fixed header; no pointer is read on an API failure.
    unsafe {
        let mut token = null_mut();
        if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let token = OwnedHandle::from_raw_handle(token);
        let mut buf = [0usize; 128];
        let mut len = 0;
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            size_of_val(&buf) as u32,
            &mut len,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let sid = (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut s = null_mut();
        if ConvertSidToStringSidW(sid, &mut s) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut n = 0;
        while *s.add(n) != 0 {
            n += 1;
        }
        let result = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s.cast());
        Ok(result)
    }
}

fn current() -> io::Result<String> {
    // SAFETY: borrowed pseudo-handle, not to be closed.
    user(unsafe { GetCurrentProcess() })
}

fn with_acl<T>(f: impl FnOnce(&mut SECURITY_ATTRIBUTES) -> io::Result<T>) -> io::Result<T> {
    let dacl: Vec<_> = format!("D:P(A;;GA;;;{})\0", current()?)
        .encode_utf16()
        .collect();
    let mut attrs = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        ..Default::default()
    };
    // SAFETY: NUL-terminated SDDL containing only a system-produced SID.
    // The descriptor is valid throughout the synchronous create/set call.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            dacl.as_ptr(),
            SDDL_REVISION_1,
            &mut attrs.lpSecurityDescriptor,
            null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let result = f(&mut attrs);
        LocalFree(attrs.lpSecurityDescriptor);
        result
    }
}

pub(super) fn protect(path: &Path) -> io::Result<()> {
    let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    with_acl(|attrs| {
        // SAFETY: the path and descriptor remain valid for this call.
        if unsafe {
            SetFileSecurityW(
                path.as_ptr(),
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                attrs.lpSecurityDescriptor,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })
}

fn create(path: &str, first: bool) -> io::Result<NamedPipeServer> {
    with_acl(|attrs| {
        // SAFETY: initialized non-inheritable attributes, owned by with_acl.
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(path, std::ptr::from_mut(attrs).cast())
        }
    })
}

pub(super) struct Listener {
    path: String,
    next: NamedPipeServer,
}

impl Listener {
    pub(super) fn bind(dir: &Path) -> io::Result<Self> {
        let path = addr(dir)?;
        Ok(Self {
            next: create(&path, true)?,
            path,
        })
    }

    pub(super) async fn accept(&mut self) -> io::Result<NamedPipeServer> {
        self.next.connect().await?;
        // Keep the name continuously owned while rotating instances.
        let next = create(&self.path, false)?;
        Ok(std::mem::replace(&mut self.next, next))
    }
}

pub(super) fn connect(dir: &Path) -> Option<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS)
        .open(addr(dir).ok()?)
        .ok()?;
    // SAFETY: GetNamedPipeServerProcessId fills our u32 and the returned
    // process handle (not the pipe handle) is owned by this function.
    unsafe {
        let mut pid = 0;
        if GetNamedPipeServerProcessId(file.as_raw_handle(), &mut pid) == 0 {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(process);
        let mut image = vec![0u16; 32768];
        let mut len = image.len() as u32;
        if QueryFullProcessImageNameW(process.as_raw_handle(), 0, image.as_mut_ptr(), &mut len) == 0
        {
            return None;
        }
        let server = String::from_utf16(image.get(..len as usize)?).ok()?;
        if Path::new(&server).canonicalize().ok()?
            != std::env::current_exe().ok()?.canonicalize().ok()?
            || user(process.as_raw_handle()).ok()? != current().ok()?
        {
            return None;
        }
    }
    Some(file)
}
