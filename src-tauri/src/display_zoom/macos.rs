use core_graphics::display::CGDisplay;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSScreen, NSWindow};
use objc2_foundation::{ns_string, NSNumber, NSUserDefaults};
use tauri::menu::{CheckMenuItem, Submenu};

use super::{
    scale::{Display, MAX_PERCENT},
    schedule,
};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

const VIEW_ID: &str = "app.view";
const ZOOM_ID: &str = "app.view.zoom";
const OPTIONS: [(&str, &str, Option<u16>); 6] = [
    ("zoom.auto", "跟随屏幕", None),
    ("zoom.100", "100%", Some(100)),
    ("zoom.110", "110%", Some(110)),
    ("zoom.115", "115%", Some(115)),
    ("zoom.125", "125%", Some(125)),
    ("zoom.135", "135%", Some(MAX_PERCENT)),
];

pub(super) fn screen_pair<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Option<(Display, Option<Display>)> {
    let main_thread = MainThreadMarker::new()?;
    // Tauri retains this NSWindow for the lifetime of the main-thread call.
    let window = unsafe { window.ns_window().ok()?.cast::<NSWindow>().as_ref()? };
    let screen = window.screen()?;
    let display = read_screen(&screen)?;
    let reference = if display.built_in {
        None
    } else {
        NSScreen::screens(main_thread)
            .iter()
            .filter_map(|screen| read_screen(&screen))
            .find(|screen| screen.built_in)
    };
    Some((display, reference))
}

fn read_screen(screen: &NSScreen) -> Option<Display> {
    let number = screen
        .deviceDescription()
        .objectForKey(ns_string!("NSScreenNumber"))?
        .downcast::<NSNumber>()
        .ok()?;
    let display = CGDisplay::new(number.unsignedIntValue());
    let logical = screen.frame().size;
    let physical = display.screen_size();
    Some(Display {
        logical: (logical.width, logical.height),
        millimeters: (physical.width > 0.0 && physical.height > 0.0)
            .then_some((physical.width, physical.height)),
        built_in: display.is_builtin(),
    })
}

pub(super) fn saved_percent() -> Option<u16> {
    let value =
        NSUserDefaults::standardUserDefaults().integerForKey(ns_string!("SondeInterfaceZoom"));
    let value = u16::try_from(value).ok()?;
    OPTIONS
        .iter()
        .find_map(|(_, _, scale)| scale.filter(|scale| *scale == value))
}

pub fn view_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let submenu = Submenu::with_id(app, ZOOM_ID, "界面缩放", true)?;
    let current = saved_percent();
    for (id, title, percent) in OPTIONS {
        submenu.append(&CheckMenuItem::with_id(
            app,
            id,
            title,
            true,
            percent == current,
            None::<&str>,
        )?)?;
    }
    Submenu::with_id_and_items(
        app,
        VIEW_ID,
        "显示",
        true,
        &[
            &tauri::menu::PredefinedMenuItem::fullscreen(app, Some("进入全屏幕"))?,
            &tauri::menu::PredefinedMenuItem::separator(app)?,
            &submenu,
        ],
    )
}

pub fn handle_menu<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let Some((_, _, percent)) = OPTIONS.iter().find(|(option, _, _)| *option == id) else {
        return false;
    };
    let defaults = NSUserDefaults::standardUserDefaults();
    let key = ns_string!("SondeInterfaceZoom");
    if let Some(percent) = percent {
        defaults.setInteger_forKey(*percent as isize, key);
    } else {
        defaults.removeObjectForKey(key);
    }
    if let Some(menu) = app
        .menu()
        .and_then(|menu| menu.get(VIEW_ID))
        .and_then(|view| view.as_submenu()?.get(ZOOM_ID))
    {
        if let Some(zoom_menu) = menu.as_submenu() {
            for (id, _, option) in OPTIONS {
                if let Some(item) = zoom_menu.get(id) {
                    if let Some(check) = item.as_check_menuitem() {
                        let _ = check.set_checked(option == *percent);
                    }
                }
            }
        }
    }
    for label in app.webview_windows().keys() {
        schedule(app, label);
    }
    true
}
