//! Scale the application WebViews in logical desktop units. WebView page zoom
//! keeps layout, canvas, popovers and mouse hit targets in the same coordinate space.
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

#[cfg(target_os = "macos")]
pub mod macos;
mod scale;

use scale::{automatic_percent, Display};
#[derive(Default)]
pub struct DisplayZoom {
    applied: Mutex<HashMap<String, u16>>,
}

impl DisplayZoom {
    pub fn forget(&self, label: &str) {
        self.applied.lock().unwrap().remove(label);
    }
}

pub fn schedule<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if !crate::ipc_access::application_window(label) {
        return;
    }
    let app = app.clone();
    let label = label.to_owned();
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(window) = app.get_webview_window(&label) {
            apply(window);
        }
    });
}

fn apply<R: Runtime>(window: WebviewWindow<R>) {
    let Some(state) = window.try_state::<DisplayZoom>() else {
        return;
    };
    #[cfg(target_os = "macos")]
    let fixed = macos::saved_percent();
    #[cfg(not(target_os = "macos"))]
    let fixed: Option<u16> = None;
    let percent = if let Some(percent) = fixed {
        percent
    } else {
        let Some((display, reference)) = current_display(&window) else {
            return;
        };
        let (Ok(size), Ok(dpi)) = (window.inner_size(), window.scale_factor()) else {
            return;
        };
        let logical = size.to_logical::<f64>(dpi);
        automatic_percent(display, reference, (logical.width, logical.height))
    };
    let label = window.label();
    let mut applied = state.applied.lock().unwrap();
    if applied.get(label) != Some(&percent) && window.set_zoom(f64::from(percent) / 100.0).is_ok() {
        applied.insert(label.to_owned(), percent);
    }
}

fn current_display<R: Runtime>(window: &WebviewWindow<R>) -> Option<(Display, Option<Display>)> {
    #[cfg(target_os = "macos")]
    if let Some(displays) = macos::screen_pair(window) {
        return Some(displays);
    }
    let monitor = window.current_monitor().ok()??;
    let area = monitor
        .work_area()
        .size
        .to_logical::<f64>(monitor.scale_factor());
    Some((
        Display {
            logical: (area.width, area.height),
            millimeters: None,
            built_in: false,
        },
        None,
    ))
}
