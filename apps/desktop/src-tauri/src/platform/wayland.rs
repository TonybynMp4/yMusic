//! Telling a Wayland session from an X11 one, which only Linux has to.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Whether GTK opens its windows on Wayland. Worked out once from the
/// environment the way GDK does it, because the plugin is built before GTK
/// starts.
pub fn is_wayland() -> bool {
    static IS_WAYLAND: OnceLock<bool> = OnceLock::new();
    *IS_WAYLAND.get_or_init(|| {
        let display = std::env::var("WAYLAND_DISPLAY").ok();
        let runtime_dir = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
        let backend = std::env::var("GDK_BACKEND").ok();
        // GDK falls back to X11 when it cannot connect, as it does with a
        // `WAYLAND_DISPLAY` left over from another session.
        wayland_first(backend.as_deref())
            && wayland_socket(display.as_deref(), runtime_dir.as_deref())
                .is_some_and(|socket| std::os::unix::net::UnixStream::connect(socket).is_ok())
    })
}

/// GDK tries the backends in `GDK_BACKEND` in order, and Wayland first when it
/// is unset or `*`.
fn wayland_first(gdk_backend: Option<&str>) -> bool {
    let first = gdk_backend.and_then(|list| list.split(',').map(str::trim).find(|b| !b.is_empty()));
    matches!(first, None | Some("wayland" | "*"))
}

/// The socket libwayland connects to: `WAYLAND_DISPLAY`, or `wayland-0` when
/// it is unset, under `XDG_RUNTIME_DIR` unless it is absolute. GDK does not
/// try Wayland at all without `XDG_RUNTIME_DIR`.
fn wayland_socket(display: Option<&str>, runtime_dir: Option<&Path>) -> Option<PathBuf> {
    let runtime_dir = runtime_dir?;
    let display = display.unwrap_or("wayland-0");
    if display.is_empty() {
        return None;
    }
    Some(runtime_dir.join(display))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tries_wayland_first_the_way_gdk_does() {
        assert!(wayland_first(None));
        assert!(wayland_first(Some("wayland,x11")));
        assert!(wayland_first(Some("*")));
        assert!(!wayland_first(Some("x11")));
        assert!(!wayland_first(Some("x11,wayland")));
    }

    #[test]
    fn finds_the_socket_libwayland_connects_to() {
        let run = Path::new("/run/user/1000");
        assert_eq!(
            wayland_socket(Some("wayland-1"), Some(run)),
            Some(run.join("wayland-1"))
        );
        assert_eq!(wayland_socket(None, Some(run)), Some(run.join("wayland-0")));
        assert_eq!(
            wayland_socket(Some("/tmp/wl"), Some(run)),
            Some(PathBuf::from("/tmp/wl"))
        );
        assert_eq!(wayland_socket(Some(""), Some(run)), None);
        assert_eq!(wayland_socket(Some("wayland-0"), None), None);
    }
}
