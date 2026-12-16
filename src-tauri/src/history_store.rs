//! Local atomic persistence for SQL execution history (`query-history.json`).
//!
//! Keeping query history in `app_config_dir` instead of `localStorage` avoids eating
//! into the 5 MB WebView storage quota when users run hundreds of multi-line warehouse queries.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::Value;
use tauri::AppHandle;

use crate::error::{AppError, AppResult};

const MAX_HISTORY_BYTES: usize = 10 * 1024 * 1024;
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

const MAGIC: &[u8] = b"SONDE-HISTORY-1\n";

fn encode(cipher: &aead::LessSafeKey, mut bytes: Vec<u8>) -> AppResult<Vec<u8>> {
    let mut nonce = [0; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| AppError::msg("历史加密失败"))?;
    cipher
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(MAGIC),
            &mut bytes,
        )
        .map_err(|_| AppError::msg("历史加密失败"))?;
    Ok([MAGIC, &nonce, bytes.as_slice()].concat())
}

fn decode(cipher: &aead::LessSafeKey, bytes: &mut [u8]) -> AppResult<Value> {
    let invalid = || AppError::msg("无法校验历史记录，未覆盖原文件");
    if !bytes.starts_with(MAGIC) || bytes.len() < MAGIC.len() + 12 {
        return Err(invalid());
    }
    let (nonce, data) = bytes[MAGIC.len()..].split_at_mut(12);
    let nonce = aead::Nonce::try_assume_unique_for_key(nonce).map_err(|_| invalid())?;
    let plain = cipher
        .open_in_place(nonce, aead::Aad::from(MAGIC), data)
        .map_err(|_| invalid())?;
    Ok(serde_json::from_slice(plain)?)
}

#[cfg(any(not(windows), test))]
pub(crate) fn has_encrypted_history(root: &std::path::Path) -> AppResult<bool> {
    use std::io::Read;
    let path = root.join("query-history.json");
    crate::credentials::plain_file(&path)?;
    if !path.try_exists()? {
        return Ok(false);
    }
    if !path.is_file() {
        return Err(AppError::msg("历史文件类型异常，保留原文件"));
    }
    let mut header = Vec::with_capacity(MAGIC.len());
    std::fs::File::open(path)?
        .take(MAGIC.len() as u64)
        .read_to_end(&mut header)?;
    Ok(header == MAGIC)
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn verify_legacy_key(
    root: &std::path::Path,
    cipher: &aead::LessSafeKey,
) -> AppResult<()> {
    if has_encrypted_history(root)? {
        let path = root.join("query-history.json");
        let mut bytes = read_history(&path)?;
        decode(cipher, &mut bytes)?;
    }
    Ok(())
}

fn lock_history() -> MutexGuard<'static, ()> {
    HISTORY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn read_history(path: &std::path::Path) -> AppResult<Vec<u8>> {
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.len() > (MAX_HISTORY_BYTES + MAGIC.len() + 28) as u64 {
        return Err(AppError::msg("历史文件类型或大小异常，保留原文件"));
    }
    Ok(std::fs::read(path)?)
}

fn history_file(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = crate::credentials::storage_root(app)?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join("query-history.json"))
}

#[tauri::command(async)]
pub fn load_query_history(app: AppHandle) -> AppResult<Option<Value>> {
    let _guard = lock_history();
    let path = history_file(&app)?;
    if !path.try_exists()? {
        return Ok(None);
    }
    let mut bytes = read_history(&path)?;
    if bytes.starts_with(MAGIC) {
        return decode(
            &crate::credentials::history_cipher(&app, false)?,
            &mut bytes,
        )
        .map(Some);
    }
    // Upgrade existing plaintext only after decoding it and verifying the sealed result.
    let legacy: Value = serde_json::from_slice(&bytes)?;
    if !legacy.is_array() {
        return Err(AppError::msg("历史格式无效，保留原文件"));
    }
    let cipher = crate::credentials::history_cipher(&app, true)?;
    let encrypted = encode(&cipher, bytes)?;
    if decode(&cipher, &mut encrypted.clone())? != legacy {
        return Err(AppError::msg("历史校验失败"));
    }
    crate::persistence::write_atomic(&path, &encrypted)?;
    Ok(Some(legacy))
}

#[tauri::command(async)]
pub fn save_query_history(app: AppHandle, entries: Value) -> AppResult<()> {
    let _guard = lock_history();
    if !entries.is_array() {
        return Err(AppError::msg("历史格式无效，保留原文件"));
    }
    let encoded = serde_json::to_vec(&entries)?;
    if encoded.len() > MAX_HISTORY_BYTES {
        return Err(AppError::msg("SQL 执行历史超过 10 MB 安全上限"));
    }
    let path = history_file(&app)?;
    if path.is_symlink() {
        return Err(AppError::msg("历史文件不能是符号链接"));
    }
    let create = !path.try_exists()?;
    let cipher = crate::credentials::history_cipher(&app, create)?;
    crate::persistence::write_atomic(&path, &encode(&cipher, encoded)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn history_only_upgrade_verifies_the_key_before_publishing() {
        use crate::credentials::history_key;
        use crate::local_store::{load, select_root};
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = root.join("credentials");
        crate::credentials::private_dir(&dir).unwrap();
        let master = [5; 32];
        let sample = json!([{"sql": "SELECT 1"}]);
        let sealed = encode(
            &history_key(&master).unwrap(),
            serde_json::to_vec(&sample).unwrap(),
        )
        .unwrap();
        std::fs::write(root.join("query-history.json"), &sealed).unwrap();
        std::fs::write(dir.join("key.reference"), uuid::Uuid::new_v4().to_string()).unwrap();
        assert!(select_root(&root, |_| Some([3; 32]), || panic!()).is_err());
        assert!(!dir.join("local.key").exists());
        assert_eq!(
            select_root(&root, |_| Some(master), || panic!()).unwrap(),
            root
        );
        let key = load(&dir, false).unwrap();
        let mut bytes = read_history(&root.join("query-history.json")).unwrap();
        assert_eq!(bytes, sealed);
        assert_eq!(
            decode(&history_key(&key).unwrap(), &mut bytes).unwrap(),
            sample
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn history_roundtrip_hides_sql_and_rejects_tampering() {
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, &[7; 32]).unwrap();
        let cipher = aead::LessSafeKey::new(key);
        let sample = json!([{
            "id": "h1",
            "sql": "SELECT 1",
            "connId": "c1",
            "connName": "Local",
            "executedAt": 1700000000000u64,
            "elapsedMs": 12,
            "rowCount": 1,
            "status": "ok"
        }]);
        let mut bytes = encode(&cipher, serde_json::to_vec(&sample).unwrap()).unwrap();
        assert!(!bytes.windows(6).any(|chunk| chunk == b"SELECT"));
        assert_eq!(decode(&cipher, &mut bytes.clone()).unwrap(), sample);
        *bytes.last_mut().unwrap() ^= 1;
        assert!(decode(&cipher, &mut bytes).is_err());
    }
}
