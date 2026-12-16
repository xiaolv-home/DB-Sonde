//! Local encrypted credentials. The renderer never receives database passwords.
use crate::{
    error::{AppError, AppResult},
    models::ConnectionConfig,
};
use ring::{
    aead, digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
static LOCK: Mutex<()> = Mutex::new(());
#[derive(Serialize, Deserialize)]
struct Sealed {
    nonce: [u8; 12],
    data: Vec<u8>,
}
type Vault = BTreeMap<String, Sealed>;

pub fn account(config: &ConnectionConfig) -> String {
    let identity = serde_json::to_vec(&(
        &config.id,
        &config.kind,
        &config.host,
        config.port,
        &config.username,
        &config.database,
        &config.ssl_mode,
    ))
    .expect("serializable connection identity");
    digest::digest(&digest::SHA256, &identity)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
/// All encrypted resources must use the same storage generation.
pub(crate) fn storage_root(app: &AppHandle) -> AppResult<PathBuf> {
    let root = app
        .path()
        .app_config_dir()
        .map_err(|_| AppError::msg("无法定位凭据目录"))?;
    #[cfg(target_os = "macos")]
    return crate::local_store::storage_root(&root);
    #[cfg(not(target_os = "macos"))]
    Ok(root)
}

#[tauri::command]
pub fn take_legacy_storage_notice() -> bool {
    #[cfg(target_os = "macos")]
    return crate::local_store::take_notice();
    #[cfg(not(target_os = "macos"))]
    false
}

fn directory(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(storage_root(app)?.join("credentials"))
}
pub(crate) fn plain_file(path: &Path) -> AppResult<()> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(AppError::msg("凭据路径不能是符号链接"));
        }
    }
    Ok(())
}
pub(crate) fn private_dir(dir: &Path) -> AppResult<()> {
    plain_file(dir)?;
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
#[cfg(any(not(windows), test))]
use crate::local_store::load as key;
#[cfg(all(windows, not(test)))]
use crate::platform_key::load as key;

fn read_vault(dir: &Path) -> AppResult<Vault> {
    plain_file(dir)?;
    let path = dir.join("credentials.json");
    plain_file(&path)?;
    if !path.exists() {
        return Ok(Vault::new());
    }
    serde_json::from_slice(&fs::read(path)?)
        .map_err(|_| AppError::msg("本地凭据文件损坏，未覆盖原文件"))
}
pub(crate) fn history_cipher(app: &AppHandle, create: bool) -> AppResult<aead::LessSafeKey> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    let dir = directory(app)?;
    private_dir(&dir)?;
    let master = key(&dir, create && !dir.join("credentials.json").try_exists()?)?;
    history_key(&master)
}

pub(crate) fn history_key(master: &[u8; 32]) -> AppResult<aead::LessSafeKey> {
    // Domain separation from the credentials vault.
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, master);
    let derived = ring::hmac::sign(&key, b"db-sonde/query-history/v1");
    cipher(
        derived
            .as_ref()
            .try_into()
            .map_err(|_| AppError::msg("历史密钥无效"))?,
    )
}

fn cipher(key: &[u8; 32]) -> AppResult<aead::LessSafeKey> {
    aead::UnboundKey::new(&aead::AES_256_GCM, key)
        .map(aead::LessSafeKey::new)
        .map_err(|_| AppError::msg("凭据加密初始化失败"))
}
fn write_vault(dir: &Path, vault: &Vault) -> AppResult<()> {
    let target = dir.join("credentials.json");
    plain_file(&target)?;
    let tmp = dir.join(format!(".credentials-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> AppResult<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp)?;
        file.write_all(&serde_json::to_vec(vault)?)?;
        file.sync_all()?;
        fs::rename(&tmp, &target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
fn load_at(dir: &Path, id: &str) -> AppResult<Option<String>> {
    let vault = read_vault(dir)?;
    let Some(sealed) = vault.get(id) else {
        return Ok(None);
    };
    let mut bytes = sealed.data.clone();
    let plain = unseal(id, sealed.nonce, &mut bytes, &key(dir, false)?)?;
    String::from_utf8(plain.to_vec())
        .map(Some)
        .map_err(|_| AppError::msg("本地凭据格式无效"))
}

fn unseal<'a>(
    id: &str,
    nonce: [u8; 12],
    bytes: &'a mut [u8],
    master: &[u8; 32],
) -> AppResult<&'a mut [u8]> {
    cipher(master)?
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(id.as_bytes()),
            bytes,
        )
        .map_err(|_| AppError::msg("本地凭据无法解密或校验失败"))
}

/// Prove the legacy key belongs to this installation before persisting it.
/// Verify a tag without returning a password or touching either encrypted file.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn verify_legacy_key(root: &Path, master: &[u8; 32]) -> AppResult<()> {
    let vault = read_vault(&root.join("credentials"))?;
    if let Some((id, mut sealed)) = vault.into_iter().next() {
        unseal(&id, sealed.nonce, &mut sealed.data, master)?;
    } else {
        crate::history_store::verify_legacy_key(root, &history_key(master)?)?;
    }
    Ok(())
}

fn save_at(dir: &Path, id: &str, password: &str) -> AppResult<()> {
    private_dir(dir)?;
    let mut vault = read_vault(dir)?;
    // A missing key must not replace one that encrypted existing records.
    let encryption_key = key(dir, vault.is_empty())?;
    let mut nonce = [0u8; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| AppError::msg("无法生成凭据随机数"))?;
    let mut data = password.as_bytes().to_vec();
    cipher(&encryption_key)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(id.as_bytes()),
            &mut data,
        )
        .map_err(|_| AppError::msg("凭据加密失败"))?;
    vault.insert(id.to_owned(), Sealed { nonce, data });
    write_vault(dir, &vault)
}
pub fn load(app: &AppHandle, config: &ConnectionConfig) -> AppResult<Option<String>> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    load_at(&directory(app)?, &account(config))
}
pub fn save(app: &AppHandle, config: &ConnectionConfig, password: &str) -> AppResult<()> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    save_at(&directory(app)?, &account(config), password)
}
pub fn remove(app: &AppHandle, config: &ConnectionConfig) -> AppResult<()> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    let dir = directory(app)?;
    let mut vault = read_vault(&dir)?;
    if vault.remove(&account(config)).is_some() {
        write_vault(&dir, &vault)?;
    }
    Ok(())
}

// Service settings have a separate namespace and cannot retrieve DB passwords.
fn service_account(key: &str) -> AppResult<String> {
    match key {
        "ai.config" => Ok(format!("service:{key}")),
        _ => Err(AppError::msg("不支持的服务配置")),
    }
}
/// Model base URL and API key. Only the Rust proxy may read this; IPC uses
/// [`present_service_config`], which replaces the key with `hasKey`.
pub struct ModelEndpoint {
    pub base_url: String,
    pub api_key: String,
}

/// Decrypted AI settings. The API keys are still in this string; only the
/// model proxy may read it.
pub fn ai_config_raw(app: &AppHandle) -> AppResult<Option<String>> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    load_at(&directory(app)?, &service_account("ai.config")?)
}

pub fn model_endpoint_from_config(raw: &str, provider: &str) -> AppResult<ModelEndpoint> {
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| AppError::msg("模型配置无效"))?;
    let endpoint = value.get(provider);
    let base_url = endpoint
        .and_then(|item| item.get("baseUrl"))
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let api_key = clean_api_key(
        endpoint
            .and_then(|item| item.get("apiKey"))
            .and_then(|item| item.as_str())
            .unwrap_or(""),
    )?;
    Ok(ModelEndpoint { base_url, api_key })
}

fn clean_api_key(key: &str) -> AppResult<String> {
    let key = key.trim().to_string();
    if key.contains(['\r', '\n', '\0']) {
        return Err(AppError::msg("API Key 无效"));
    }
    Ok(key)
}

/// What `load_service_config` is allowed to send across IPC.
pub fn present_service_config(key: &str, raw: &str) -> AppResult<String> {
    if key != "ai.config" {
        return Ok(raw.to_string());
    }
    let mut value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| AppError::msg("本地凭据文件损坏，未覆盖原文件"))?;
    for provider in ["cloud", "local"] {
        if let Some(endpoint) = value
            .get_mut(provider)
            .and_then(|item| item.as_object_mut())
        {
            let has_key = endpoint
                .get("apiKey")
                .and_then(|item| item.as_str())
                .is_some_and(|secret| !secret.trim().is_empty());
            endpoint.insert("apiKey".into(), serde_json::Value::String(String::new()));
            endpoint.insert("hasKey".into(), serde_json::Value::Bool(has_key));
        }
    }
    Ok(serde_json::to_string(&value)?)
}

/// Scheme, host, and port. Default ports are omitted, so `:443` on https matches
/// a URL that left the port out. An unparseable URL has no origin.
fn http_origin(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
        return None;
    }
    let text = url.origin().ascii_serialization();
    if text == "null" {
        None
    } else {
        Some(text)
    }
}

fn same_http_origin(left: &str, right: &str) -> bool {
    match (http_origin(left), http_origin(right)) {
        (Some(left), Some(right)) => left == right,
        _ => false,
    }
}

fn endpoint_field(value: Option<&serde_json::Value>, provider: &str, field: &str) -> String {
    value
        .and_then(|item| item.get(provider))
        .and_then(|item| item.get(field))
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

/// Empty `apiKey` plus `hasKey: true` keeps the stored secret only when the
/// base URL origin (scheme, host, and port) is unchanged. A path-only edit
/// keeps the key. A different origin drops it unless this save supplies a new
/// key, so the renderer cannot retarget the stored secret at another host.
/// `hasKey: false` clears it. The sealed record never stores `hasKey`.
pub(crate) fn merge_ai_config(existing: Option<&str>, incoming: &str) -> AppResult<String> {
    let mut value: serde_json::Value = serde_json::from_str(incoming)?;
    let existing_json =
        existing.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok());
    for provider in ["cloud", "local"] {
        let incoming_key = clean_api_key(&endpoint_field(Some(&value), provider, "apiKey"))?;
        let keep_existing = value
            .get(provider)
            .and_then(|item| item.get("hasKey"))
            .and_then(|item| item.as_bool())
            .unwrap_or(false);
        let same_origin = same_http_origin(
            &endpoint_field(existing_json.as_ref(), provider, "baseUrl"),
            &endpoint_field(Some(&value), provider, "baseUrl"),
        );
        let final_key = if !incoming_key.is_empty() {
            incoming_key
        } else if keep_existing && same_origin {
            clean_api_key(&endpoint_field(existing_json.as_ref(), provider, "apiKey"))?
        } else {
            String::new()
        };
        if let Some(endpoint) = value
            .get_mut(provider)
            .and_then(|item| item.as_object_mut())
        {
            endpoint.insert("apiKey".into(), serde_json::Value::String(final_key));
            endpoint.remove("hasKey");
        }
    }
    Ok(serde_json::to_string(&value)?)
}

fn load_service_value(dir: &Path, key: &str) -> AppResult<Option<String>> {
    let account = service_account(key)?;
    match load_at(dir, &account)? {
        Some(raw) => Ok(Some(present_service_config(key, &raw)?)),
        None => Ok(None),
    }
}

fn save_service_value(dir: &Path, key: &str, value: &str) -> AppResult<()> {
    let account = service_account(key)?;
    let _: serde_json::Value = serde_json::from_str(value)?;
    let stored = if key == "ai.config" {
        merge_ai_config(load_at(dir, &account)?.as_deref(), value)?
    } else {
        value.to_string()
    };
    save_at(dir, &account, &stored)
}

#[tauri::command(async)]
pub fn load_service_config(app: AppHandle, key: String) -> AppResult<Option<String>> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    load_service_value(&directory(&app)?, &key)
}
#[tauri::command(async)]
pub fn save_service_config(app: AppHandle, key: String, value: String) -> AppResult<()> {
    let _lock = LOCK.lock().map_err(|_| AppError::msg("凭据存储不可用"))?;
    save_service_value(&directory(&app)?, &key, &value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_store::select_root;

    fn legacy_fixture() -> (PathBuf, [u8; 32]) {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = root.join("credentials");
        save_at(&dir, "test", "old password").unwrap();
        let master = key(&dir, false).unwrap();
        fs::remove_file(dir.join("local.key")).unwrap();
        fs::write(dir.join("key.reference"), uuid::Uuid::new_v4().to_string()).unwrap();
        (root, master)
    }

    #[test]
    fn parallel_upgrade_looks_up_the_old_key_only_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (root, master) = legacy_fixture();
        let calls = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    let selected = select_root(
                        &root,
                        |_| {
                            calls.fetch_add(1, Ordering::Relaxed);
                            Some(master)
                        },
                        || panic!("unexpected fallback"),
                    )
                    .unwrap();
                    assert_eq!(selected, root);
                    assert_eq!(
                        load_at(&selected.join("credentials"), "test")
                            .unwrap()
                            .as_deref(),
                        Some("old password")
                    );
                });
            }
        });
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(root.join("credentials/key.reference").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn denied_upgrade_keeps_old_files_and_new_secrets_across_restarts() {
        let (root, _) = legacy_fixture();
        let vault = root.join("credentials/credentials.json");
        let history = root.join("query-history.json");
        fs::write(&history, b"SONDE-HISTORY-1\nold sealed history").unwrap();
        let original = fs::read(&vault).unwrap();
        let mut notified = false;
        let local = select_root(&root, |_| None, || notified = true).unwrap();
        assert!(notified);
        assert_ne!(root, local);
        save_at(&local.join("credentials"), "test", "replacement").unwrap();
        let next = select_root(
            &root,
            |_| panic!("unexpected retry"),
            || panic!("duplicate notice"),
        )
        .unwrap();
        assert_eq!(
            load_at(&next.join("credentials"), "test")
                .unwrap()
                .as_deref(),
            Some("replacement")
        );
        assert_eq!(original, fs::read(vault).unwrap());
        assert_eq!(
            fs::read(history).unwrap(),
            b"SONDE-HISTORY-1\nold sealed history"
        );
        assert!(!root.join("credentials/local.key").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_reference_and_wrong_key_cannot_overwrite_an_existing_vault() {
        let (root, _) = legacy_fixture();
        let dir = root.join("credentials");
        let vault = dir.join("credentials.json");
        let original = fs::read(&vault).unwrap();
        assert!(select_root(&root, |_| Some([0; 32]), || panic!()).is_err());
        fs::write(dir.join("key.reference"), "invalid").unwrap();
        assert!(select_root(&root, |_| panic!(), || panic!()).is_err());
        assert!(save_at(&dir, "other", "new").is_err());
        assert_eq!(original, fs::read(vault).unwrap());
        assert!(!dir.join("local.key").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fresh_store_never_uses_system_storage_or_replaces_an_orphaned_history_key() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = root.join("credentials");
        assert_eq!(select_root(&root, |_| panic!(), || panic!()).unwrap(), root);
        private_dir(&dir).unwrap();
        fs::write(
            root.join("query-history.json"),
            b"SONDE-HISTORY-1\nold sealed history",
        )
        .unwrap();
        assert!(save_at(&dir, "first", "new").is_err());
        assert!(!dir.join("local.key").exists());
        fs::write(root.join("query-history.json"), b"[]").unwrap();
        save_at(&dir, "first", "new").unwrap();
        assert_eq!(select_root(&root, |_| panic!(), || panic!()).unwrap(), root);
        assert!(!dir.join("key.reference").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn no_upgrade_through_symlinks() {
        let (root, master) = legacy_fixture();
        let key_path = root.join("credentials/local.key");
        std::os::unix::fs::symlink(root.join("elsewhere"), &key_path).unwrap();
        assert!(select_root(&root, |_| panic!(), || panic!()).is_err());
        assert!(crate::local_store::load(&root.join("credentials"), true).is_err());
        assert!(!root.join("elsewhere").exists());
        fs::remove_file(key_path).unwrap();
        std::os::unix::fs::symlink(root.join("credentials"), root.join("local-store-v1")).unwrap();
        assert!(select_root(&root, |_| Some(master), || panic!()).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    fn cloud_endpoint_from_config(raw: &str) -> AppResult<ModelEndpoint> {
        model_endpoint_from_config(raw, "cloud")
    }
    #[test]
    fn credential_identity_tracks_endpoint_not_display_name() {
        let config: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "id": "fixture", "name": "Original", "kind": "mysql", "host": "one",
            "port": 3306, "username": "tester", "database": "example"
        }))
        .unwrap();
        let mut changed = config.clone();
        changed.name = "Renamed".into();
        assert_eq!(account(&config), account(&changed));
        changed.host = "other".into();
        assert_ne!(account(&config), account(&changed));
        changed = config.clone();
        changed.username = "other".into();
        assert_ne!(account(&config), account(&changed));
        changed = config.clone();
        changed.ssl_mode = Some("require".into());
        assert_ne!(account(&config), account(&changed));
    }
    #[test]
    fn encrypted_roundtrip_update_permissions_and_tamper() {
        let dir = std::env::temp_dir().join(format!("sonde-vault-test-{}", uuid::Uuid::new_v4()));
        assert_eq!(load_at(&dir, "one").unwrap(), None);
        save_at(&dir, "one", "test-secret-123").unwrap();
        save_at(&dir, "two", "").unwrap();
        assert_eq!(
            load_at(&dir, "one").unwrap().as_deref(),
            Some("test-secret-123")
        );
        assert_eq!(load_at(&dir, "two").unwrap().as_deref(), Some(""));
        assert!(
            !String::from_utf8(fs::read(dir.join("credentials.json")).unwrap())
                .unwrap()
                .contains("test-secret-123")
        );
        save_at(&dir, "one", "replacement").unwrap();
        assert_eq!(
            load_at(&dir, "one").unwrap().as_deref(),
            Some("replacement")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for file in ["local.key", "credentials.json"] {
                assert_eq!(
                    fs::metadata(dir.join(file)).unwrap().permissions().mode() & 0o777,
                    0o600
                );
            }
        }
        let mut vault = read_vault(&dir).unwrap();
        vault.get_mut("one").unwrap().data[0] ^= 1;
        write_vault(&dir, &vault).unwrap();
        assert!(load_at(&dir, "one").is_err());
        fs::remove_file(dir.join("local.key")).unwrap();
        assert!(save_at(&dir, "three", "new").is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn load_service_config_does_not_return_the_api_key() {
        let secret = "sk-test-UNIQUE-9f3a-not-a-url";
        let replacement = "sk-replacement-UNIQUE-77c1";
        let dir = std::env::temp_dir().join(format!("sonde-ai-key-{}", uuid::Uuid::new_v4()));
        let incoming = format!(
            r#"{{"v":2,"provider":"cloud","cloud":{{"baseUrl":"https://api.openai.com/v1","apiKey":"{secret}","model":"gpt-4o-mini"}}}}"#
        );
        save_service_value(&dir, "ai.config", &incoming).unwrap();
        let sealed = std::fs::read_to_string(dir.join("credentials.json")).unwrap();
        assert!(!sealed.contains(secret), "the vault file stays encrypted");
        let loaded = load_service_value(&dir, "ai.config").unwrap().unwrap();
        assert!(
            !loaded.contains(secret),
            "IPC payload leaked the API key: {loaded}"
        );
        let presented: serde_json::Value = serde_json::from_str(&loaded).unwrap();
        assert_eq!(presented["cloud"]["apiKey"], "");
        assert_eq!(presented["cloud"]["hasKey"], true);
        assert_eq!(presented["cloud"]["model"], "gpt-4o-mini");
        assert_eq!(presented["provider"], "cloud");

        let kept = r#"{"v":2,"provider":"cloud","cloud":{"baseUrl":"https://api.openai.com/v1","apiKey":"","hasKey":true,"model":"gpt-4o"}}"#;
        save_service_value(&dir, "ai.config", kept).unwrap();
        let after_keep = load_service_value(&dir, "ai.config").unwrap().unwrap();
        assert!(!after_keep.contains(secret));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&after_keep).unwrap()["cloud"]["model"],
            "gpt-4o"
        );
        let endpoint = cloud_endpoint_from_config(
            &load_at(&dir, &service_account("ai.config").unwrap())
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            endpoint.api_key, secret,
            "an empty save must keep the stored key"
        );

        let replaced = format!(
            r#"{{"v":2,"provider":"cloud","cloud":{{"baseUrl":"https://api.openai.com/v1","apiKey":"{replacement}","hasKey":true,"model":"gpt-4o"}}}}"#
        );
        save_service_value(&dir, "ai.config", &replaced).unwrap();
        let after_replace = load_service_value(&dir, "ai.config").unwrap().unwrap();
        assert!(!after_replace.contains(secret));
        assert!(!after_replace.contains(replacement));
        assert_eq!(
            cloud_endpoint_from_config(
                &load_at(&dir, &service_account("ai.config").unwrap())
                    .unwrap()
                    .unwrap(),
            )
            .unwrap()
            .api_key,
            replacement
        );

        let cleared = r#"{"v":2,"provider":"cloud","cloud":{"baseUrl":"https://api.openai.com/v1","apiKey":"","hasKey":false,"model":"gpt-4o"}}"#;
        save_service_value(&dir, "ai.config", cleared).unwrap();
        let after_clear = load_service_value(&dir, "ai.config").unwrap().unwrap();
        assert!(!after_clear.contains(replacement));
        let cleared_value: serde_json::Value = serde_json::from_str(&after_clear).unwrap();
        assert_eq!(cleared_value["cloud"]["hasKey"], false);
        assert_eq!(
            cloud_endpoint_from_config(
                &load_at(&dir, &service_account("ai.config").unwrap())
                    .unwrap()
                    .unwrap(),
            )
            .unwrap()
            .api_key,
            ""
        );

        let numeric = r#"{"cloud":{"baseUrl":"https://api.openai.com/v1","apiKey":123456789}}"#;
        let redacted = present_service_config("ai.config", numeric).unwrap();
        assert!(!redacted.contains("123456789"));
        assert!(present_service_config("ai.config", "{").is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn changing_the_base_url_origin_drops_the_stored_key() {
        let secret = "sk-test-UNIQUE-origin";
        let replacement = "sk-new-UNIQUE-origin";
        let dir = std::env::temp_dir().join(format!("sonde-ai-origin-{}", uuid::Uuid::new_v4()));
        let initial = format!(
            r#"{{"v":2,"provider":"cloud","cloud":{{"baseUrl":"https://api.openai.com/v1","apiKey":"{secret}","model":"gpt-4o-mini"}}}}"#
        );
        save_service_value(&dir, "ai.config", &initial).unwrap();

        let path_only = r#"{"v":2,"provider":"cloud","cloud":{"baseUrl":"https://api.openai.com/v1/openai","apiKey":"","hasKey":true,"model":"gpt-4o-mini"}}"#;
        save_service_value(&dir, "ai.config", path_only).unwrap();
        let kept = cloud_endpoint_from_config(
            &load_at(&dir, &service_account("ai.config").unwrap())
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(kept.api_key, secret, "a path-only edit keeps the key");
        assert_eq!(kept.base_url, "https://api.openai.com/v1/openai");
        let explicit_port = r#"{"v":2,"provider":"cloud","cloud":{"baseUrl":"https://api.openai.com:443/v1","apiKey":"","hasKey":true,"model":"gpt-4o-mini"}}"#;
        save_service_value(&dir, "ai.config", explicit_port).unwrap();
        assert_eq!(
            cloud_endpoint_from_config(
                &load_at(&dir, &service_account("ai.config").unwrap())
                    .unwrap()
                    .unwrap(),
            )
            .unwrap()
            .api_key,
            secret,
            "the default https port is the same origin"
        );

        let retargeted = r#"{"v":2,"provider":"cloud","cloud":{"baseUrl":"https://evil.example/v1","apiKey":"","hasKey":true,"model":"gpt-4o-mini"}}"#;
        save_service_value(&dir, "ai.config", retargeted).unwrap();
        let stored = load_at(&dir, &service_account("ai.config").unwrap())
            .unwrap()
            .unwrap();
        assert!(
            !stored.contains(secret),
            "the vault must forget the key when the origin changes"
        );
        let cleared = cloud_endpoint_from_config(&stored).unwrap();
        assert_eq!(cleared.base_url, "https://evil.example/v1");
        assert_eq!(cleared.api_key, "");
        let presented: serde_json::Value =
            serde_json::from_str(&load_service_value(&dir, "ai.config").unwrap().unwrap()).unwrap();
        assert_eq!(presented["cloud"]["hasKey"], false);
        assert_eq!(presented["cloud"]["apiKey"], "");

        let replaced = format!(
            r#"{{"v":2,"provider":"cloud","cloud":{{"baseUrl":"https://api.example/v1","apiKey":"{replacement}","hasKey":true,"model":"gpt-4o-mini"}}}}"#
        );
        save_service_value(&dir, "ai.config", &replaced).unwrap();
        let moved = cloud_endpoint_from_config(
            &load_at(&dir, &service_account("ai.config").unwrap())
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(moved.api_key, replacement);
        assert_eq!(moved.base_url, "https://api.example/v1");
        assert!(!load_service_value(&dir, "ai.config")
            .unwrap()
            .unwrap()
            .contains(replacement));
        fs::remove_dir_all(dir).unwrap();
    }
}
