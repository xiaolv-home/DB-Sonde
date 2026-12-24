use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

const MAX_EXPORT_BYTES: usize = 100 * 1024 * 1024;

pub(crate) fn safe_base_name(input: &str) -> String {
    let value: String = input
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            character if character.is_control() => '_',
            character => character,
        })
        .take(80)
        .collect();
    let value = value.trim().trim_matches('.');
    if value.is_empty() {
        "query-result".to_string()
    } else {
        value.to_string()
    }
}

fn available_path(directory: &Path, base_name: &str, extension: &str) -> PathBuf {
    let first = directory.join(format!("{base_name}.{extension}"));
    if !first.exists() {
        return first;
    }
    for suffix in 2..10_000 {
        let candidate = directory.join(format!("{base_name}-{suffix}.{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    directory.join(format!(
        "{base_name}-{}.{}",
        chrono::Utc::now().format("%Y%m%d%H%M%S"),
        extension
    ))
}

/// 图片 / 视频(PNG、动图 GIF、MP4)走 base64 文本传过来,这里解回二进制再写,并核对文件头 ——
/// 写出去的东西扩展名和内容对不上,微信、PPT 打开就是一张裂图。
fn export_bytes(format: &str, content: String) -> AppResult<Vec<u8>> {
    let (magic, offset, kind): (&[&[u8]], usize, &str) = match format {
        "png" => (&[b"\x89PNG\r\n\x1a\n"], 0, "PNG"),
        "gif" => (&[b"GIF89a", b"GIF87a"], 0, "GIF"),
        // MP4 开头 4 个字节是 ftyp 盒子的长度,后面才是 "ftyp"
        "mp4" => (&[b"ftyp"], 4, "MP4"),
        // XLSX 本质是 OOXML ZIP 包,头 4 字节必须是本地文件头魔数 PK\x03\x04
        "xlsx" => (&[b"PK\x03\x04"], 0, "XLSX"),
        _ => return Ok(content.into_bytes()),
    };
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content.trim())
        .map_err(|_| AppError::msg("导出文件二进制数据损坏,导出失败"))?;
    if !magic.iter().any(|m| bytes.get(offset..).is_some_and(|rest| rest.starts_with(m))) {
        return Err(AppError::msg(format!("导出文件格式校验未通过({kind}),导出失败")));
    }
    Ok(bytes)
}

// 在线程池里跑,不占界面线程(同步命令默认在主线程执行,跑多久界面就卡多久)
#[tauri::command(async)]
pub fn save_export(
    app: AppHandle,
    suggested_name: String,
    format: String,
    content: String,
) -> AppResult<String> {
    let extension = match format.as_str() {
        "csv" => "csv",
        "json" => "json",
        "xlsx" => "xlsx",
        "svg" => "svg",
        // 图片/二进制走 base64 文本传过来,这里解回二进制再写
        "png" => "png",
        "gif" => "gif",
        "mp4" => "mp4",
        "html" => "html",
        _ => return Err(AppError::msg("Only CSV, JSON, XLSX, SVG, PNG, GIF, MP4 and HTML exports are supported.")),
    };
    if content.len() > MAX_EXPORT_BYTES {
        return Err(AppError::msg("The export exceeds the 100 MB safety limit."));
    }
    let bytes = export_bytes(&format, content)?;

    let directory = app
        .path()
        .download_dir()
        .map_err(|error| AppError::msg(format!("cannot resolve Downloads folder: {error}")))?;
    std::fs::create_dir_all(&directory)?;
    let path = available_path(&directory, &safe_base_name(&suggested_name), extension);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_names_are_sanitized_and_never_overwritten() {
        assert_eq!(safe_base_name("../../sales:daily"), "_.._sales_daily");
        let directory =
            std::env::temp_dir().join(format!("sonde-export-test-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let first = directory.join("sales.csv");
        std::fs::write(&first, "existing").unwrap();
        assert_eq!(
            available_path(&directory, "sales", "csv"),
            directory.join("sales-2.csv")
        );
        std::fs::remove_file(first).ok();
        std::fs::remove_dir(directory).ok();
    }

    #[test]
    fn image_exports_are_decoded_and_checked() {
        assert_eq!(export_bytes("svg", "<svg/>".into()).unwrap(), b"<svg/>");
        // 1x1 透明 PNG
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
        assert!(export_bytes("png", png.into()).unwrap().starts_with(b"\x89PNG"));
        assert!(export_bytes("png", "not base64!".into()).is_err());
        assert!(export_bytes("png", "aGVsbG8=".into()).is_err(), "解出来不是 PNG 也要拒");
        // GIF 文件头(后面的内容这里不管)
        let gif = "R0lGODlhAQABAAAAACw=";
        assert!(export_bytes("gif", gif.into()).unwrap().starts_with(b"GIF89a"));
        assert!(export_bytes("gif", png.into()).is_err(), "PNG 冒充 GIF 也要拒");
        // MP4 文件头:[盒子长度 4 字节]ftypisom
        let mp4 = "AAAAIGZ0eXBpc29t";
        assert!(export_bytes("mp4", mp4.into()).is_ok());
        assert!(export_bytes("mp4", gif.into()).is_err(), "GIF 冒充 MP4 也要拒");
        assert!(export_bytes("mp4", "AAA=".into()).is_err(), "太短的也要拒,不能越界");
    }
}
