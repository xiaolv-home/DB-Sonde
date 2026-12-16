//! Windows DPAPI key protection. Publish a reference only after a verified round trip.
use crate::error::{AppError, AppResult};
use ring::rand::{SecureRandom, SystemRandom};
use std::{fs, path::Path};

#[cfg(not(test))]
pub fn load(dir: &Path, create: bool) -> AppResult<[u8; 32]> {
    load_with(dir, create, protect, recover)
}

fn load_with(
    dir: &Path,
    create: bool,
    store: impl Fn(&[u8; 32]) -> AppResult<Vec<u8>>,
    retrieve: impl Fn(&[u8]) -> AppResult<Vec<u8>>,
) -> AppResult<[u8; 32]> {
    let legacy = dir.join("local.key");
    let marker = dir.join("key.reference");
    for path in [&legacy, &marker] {
        if path.is_symlink() {
            return Err(AppError::msg("凭据路径不能是符号链接"));
        }
    }
    // Lock the directory's key lifecycle across simultaneous application instances.
    let lock_path = dir.join("key.lock");
    if lock_path.is_symlink() {
        return Err(AppError::msg("无效的凭据锁"));
    }
    let _lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path)?;
    _lock.lock()?;
    let invalid = || AppError::msg("凭据密钥不可用，已保留原文件");
    let old: Option<[u8; 32]> = if legacy.try_exists()? {
        Some(fs::read(&legacy)?.try_into().map_err(|_| invalid())?)
    } else {
        None
    };
    let bytes = if marker.try_exists()? {
        let bytes: [u8; 32] = retrieve(&fs::read(&marker)?)?
            .try_into()
            .map_err(|_| invalid())?;
        if old.is_some_and(|key| key != bytes) {
            return Err(invalid());
        }
        bytes
    } else {
        let bytes = match old {
            Some(bytes) => bytes,
            None if create => {
                let mut bytes = [0; 32];
                SystemRandom::new()
                    .fill(&mut bytes)
                    .map_err(|_| invalid())?;
                bytes
            }
            None => return Err(invalid()),
        };
        let reference = store(&bytes)?;
        if retrieve(&reference)? != bytes {
            return Err(invalid());
        }
        crate::persistence::write_atomic(&marker, &reference)?;
        if fs::read(&marker)? != reference {
            return Err(invalid());
        }
        bytes
    };
    if old.is_some() {
        fs::remove_file(legacy)?;
    }
    Ok(bytes)
}

#[cfg(all(windows, not(test)))]
fn dpapi(input: &[u8], encrypt: bool) -> AppResult<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let source = CRYPT_INTEGER_BLOB {
        cbData: input
            .len()
            .try_into()
            .map_err(|_| AppError::msg("密钥长度无效"))?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: source remains live for the synchronous call. DPAPI owns the output
    // buffer until it is copied and freed with LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &source,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let result = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}
#[cfg(all(windows, not(test)))]
fn protect(key: &[u8; 32]) -> AppResult<Vec<u8>> {
    dpapi(key, true)
}
#[cfg(all(windows, not(test)))]
fn recover(reference: &[u8]) -> AppResult<Vec<u8>> {
    dpapi(reference, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migration_is_recoverable_and_never_replaces_a_missing_key() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let old = root.join("local.key");
        fs::write(&old, [7u8; 32]).unwrap();
        let store = |_: &[u8; 32]| Ok(vec![42]);
        let read = |_: &[u8]| Ok(vec![7; 32]);
        assert!(load_with(&root, true, store, |_| Ok(vec![3; 32])).is_err());
        assert_eq!(fs::read(&old).unwrap(), [7u8; 32]);
        assert_eq!(load_with(&root, false, store, read).unwrap(), [7u8; 32]);
        assert!(!old.exists());
        assert_eq!(fs::read(root.join("key.reference")).unwrap(), [42]);
        assert!(load_with(&root, true, store, |_| Err(AppError::msg("denied"))).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
