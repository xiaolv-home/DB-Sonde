//! File-backed master key. Only the one-time macOS upgrade path knows about
//! Keychain. Normal reads, writes and new installations never consult it.
use crate::credentials::plain_file;
use crate::error::{AppError, AppResult};
use ring::rand::{SecureRandom, SystemRandom};
use std::{fs, path::Path};

fn lock(dir: &Path) -> AppResult<fs::File> {
    let path = dir.join("key.lock");
    plain_file(&path)?;
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(false).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path)?;
    file.lock()?;
    Ok(file)
}

fn read_key(path: &Path) -> AppResult<[u8; 32]> {
    plain_file(path)?;
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() != 32 {
        return Err(AppError::msg("本地凭据密钥损坏，已保留原文件"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
    }
    fs::read(path)?
        .try_into()
        .map_err(|_| AppError::msg("本地凭据密钥损坏"))
}

fn publish(path: &Path, bytes: &[u8; 32]) -> AppResult<()> {
    plain_file(path)?;
    if path.try_exists()? {
        return Err(AppError::msg("本地密钥已存在，未覆盖"));
    }
    crate::persistence::write_atomic(path, bytes)?;
    if read_key(path)? != *bytes {
        return Err(AppError::msg("本地密钥校验失败，已保留原文件"));
    }
    Ok(())
}

pub(crate) fn load(dir: &Path, create: bool) -> AppResult<[u8; 32]> {
    let path = dir.join("local.key");
    plain_file(&path)?;
    if path.try_exists()? {
        return read_key(&path);
    }
    let missing = || AppError::msg("本地凭据密钥不可用，未覆盖原文件");
    if !create {
        return Err(missing());
    }
    let _guard = lock(dir)?;
    if path.try_exists()? {
        return read_key(&path);
    }
    // An empty password vault does not imply an empty SQL history.
    if dir.join("key.reference").try_exists()?
        || crate::history_store::has_encrypted_history(dir.parent().ok_or_else(missing)?)?
    {
        return Err(missing());
    }
    let mut key = [0; 32];
    SystemRandom::new()
        .fill(&mut key)
        .map_err(|_| AppError::msg("无法生成凭据密钥"))?;
    publish(&path, &key)?;
    Ok(key)
}

#[cfg(target_os = "macos")]
static NEW_STORE_NOTICE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "macos")]
pub(crate) fn take_notice() -> bool {
    NEW_STORE_NOTICE.swap(false, std::sync::atomic::Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
pub(crate) fn storage_root(root: &Path) -> AppResult<std::path::PathBuf> {
    select_root(root, read_legacy_silently, || {
        NEW_STORE_NOTICE.store(true, std::sync::atomic::Ordering::Relaxed);
    })
}

#[cfg(all(target_os = "macos", not(test)))]
fn read_legacy_silently(account: &str) -> Option<[u8; 32]> {
    use security_framework::{
        item::{ItemClass, ItemSearchOptions, SearchResult},
        os::macos::keychain::SecKeychain,
    };
    // Traditional login keychains can use legacy ACL dialogs. Suppress UI
    // for this process during the single lookup, restoring the prior state
    // on every exit. Never fall back to an interactive lookup.
    let _quiet = if SecKeychain::user_interaction_allowed().ok()? {
        Some(SecKeychain::disable_user_interaction().ok()?)
    } else {
        None
    };
    let mut matches = ItemSearchOptions::new()
        .class(ItemClass::generic_password())
        .service("com.u35.dbsonde.vault")
        .account(account)
        .skip_authenticated_items(true)
        .load_data(true)
        .search()
        .ok()?;
    match matches.pop()? {
        SearchResult::Data(bytes) => bytes.try_into().ok(),
        _ => None,
    }
}

#[cfg(all(target_os = "macos", test))]
fn read_legacy_silently(_: &str) -> Option<[u8; 32]> {
    panic!("tests must never read the system keychain")
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn select_root(
    root: &Path,
    lookup: impl FnOnce(&str) -> Option<[u8; 32]>,
    notify: impl FnOnce(),
) -> AppResult<std::path::PathBuf> {
    use crate::credentials::{private_dir, verify_legacy_key};
    let dir = root.join("credentials");
    let marker = dir.join("key.reference");
    let local = dir.join("local.key");
    let fresh = root.join("local-store-v1");
    // A separate directory is a durable choice, including after a restart.
    // It keeps both old ciphertexts intact if this build lacks access.
    let selected = || -> AppResult<Option<std::path::PathBuf>> {
        plain_file(&fresh)?;
        if fresh.try_exists()? {
            if !fresh.is_dir() {
                return Err(AppError::msg("本地存储目录无效，未覆盖原文件"));
            }
            return Ok(Some(fresh.clone()));
        }
        plain_file(&dir)?;
        plain_file(&local)?;
        plain_file(&marker)?;
        Ok((local.try_exists()? || !marker.try_exists()?).then(|| root.to_owned()))
    };
    if let Some(path) = selected()? {
        return Ok(path);
    }
    private_dir(&dir)?;
    let _guard = lock(&dir)?;
    // Other windows or another process may already have completed the upgrade.
    if let Some(path) = selected()? {
        return Ok(path);
    }
    let invalid = || AppError::msg("旧凭据引用无效，未覆盖原文件");
    let meta = fs::symlink_metadata(&marker)?;
    if !meta.is_file() || meta.len() != 36 {
        return Err(invalid());
    }
    let account = fs::read_to_string(&marker)?;
    let id = uuid::Uuid::parse_str(&account).map_err(|_| invalid())?;
    if id.to_string() != account {
        return Err(invalid());
    }
    if let Some(key) = lookup(&account) {
        verify_legacy_key(root, &key)?;
        publish(&local, &key)?;
        return Ok(root.to_owned());
    }
    private_dir(&fresh)?;
    notify();
    Ok(fresh)
}
