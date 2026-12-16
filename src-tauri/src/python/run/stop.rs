use super::{lock_unpoisoned, Arc, Child, Mutex};
#[cfg(windows)]
use std::process::{Command, Stdio};
#[cfg(unix)]
use std::time::{Duration, Instant};

/// Unix 上先 SIGTERM，宽限期内还在就 SIGKILL（含整个子进程组）。
/// 宽限放在后台线程里，这个命令本身马上返回，不占界面线程。
#[cfg(unix)]
pub(super) const STOP_GRACE: Duration = Duration::from_secs(2);

/// 停掉脚本进程及其整个进程组。
#[cfg(unix)]
pub(super) fn stop_shared_child(shared: &Arc<Mutex<Child>>) -> Result<(), String> {
    let mut child = lock_unpoisoned(shared);
    if child.try_wait().map_err(|e| e.to_string())?.is_some() {
        return Ok(());
    }
    let pid = child.id();
    if let Err(err) = signal_tree(pid, libc::SIGTERM) {
        if err.raw_os_error() == Some(libc::ESRCH) {
            return Ok(());
        }
        return Err(format!("发送停止信号失败:{err}"));
    }
    drop(child);
    let shared = Arc::clone(shared);
    std::thread::spawn(move || {
        let deadline = Instant::now() + STOP_GRACE;
        loop {
            let mut child = lock_unpoisoned(&shared);
            if !matches!(child.try_wait(), Ok(None)) {
                let _ = signal_tree(pid, libc::SIGKILL);
                return;
            }
            if Instant::now() >= deadline {
                // 退出线程还拿着这个 Child 去 try_wait，这里发 SIGKILL 给进程组 + 子进程，不 wait。
                let _ = signal_tree(pid, libc::SIGKILL);
                let _ = child.kill();
                return;
            }
            drop(child);
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    Ok(())
}

/// 应用退出时立即终止脚本及其孙进程。
#[cfg(unix)]
pub(crate) fn force_kill_shared_child(shared: &Arc<Mutex<Child>>) {
    let mut child = lock_unpoisoned(shared);
    let pid = child.id();
    let _ = signal_tree(pid, libc::SIGKILL);
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(windows)]
pub(crate) fn force_kill_shared_child(shared: &Arc<Mutex<Child>>) {
    let _ = stop_shared_child(shared);
    let mut child = lock_unpoisoned(shared);
    let _ = child.wait();
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn force_kill_shared_child(shared: &Arc<Mutex<Child>>) {
    let mut child = lock_unpoisoned(shared);
    let _ = child.kill();
    let _ = child.wait();
}

/// 优先向独立进程组 `-pid` 发信号（连孙进程一起终止）；若目标不是进程组长（如测试直接起的子进程），
/// 则回退到向单个 `pid` 发信号。
#[cfg(unix)]
fn signal_tree(pid: u32, sig: i32) -> std::io::Result<()> {
    let raw = pid as libc::pid_t;
    if raw <= 1 {
        return Err(std::io::Error::from_raw_os_error(libc::EINVAL));
    }
    // SAFETY: `configure_process_group` 为脚本创建了 pgid == pid 的独立进程组；
    // 若该 pid 不是进程组长，`kill(-raw, sig)` 返回 ESRCH，不会误伤当前应用进程组。
    let group_rc = unsafe { libc::kill(-raw, sig) };
    if group_rc == 0 {
        return Ok(());
    }
    let group_err = std::io::Error::last_os_error();
    if group_err.raw_os_error() != Some(libc::ESRCH) {
        return Err(group_err);
    }
    let single_rc = unsafe { libc::kill(raw, sig) };
    if single_rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// Windows 没有 `kill`。`taskkill /T` 连子进程一起结束（pip / playwright 会再起进程）；
/// 命令本身失败时退回 `Child::kill`，只结束这一支。
#[cfg(windows)]
pub(super) fn stop_shared_child(shared: &Arc<Mutex<Child>>) -> Result<(), String> {
    let mut child = lock_unpoisoned(shared);
    if child.try_wait().map_err(|e| e.to_string())?.is_some() {
        return Ok(());
    }
    let pid = child.id();
    use std::os::windows::process::CommandExt;
    let killed = Command::new("taskkill")
        .creation_flags(0x0800_0000)
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    match killed {
        Ok(status) if status.success() || status.code() == Some(128) => Ok(()),
        Ok(status) => {
            child
                .kill()
                .map_err(|e| format!("没能停掉这个脚本(进程 {pid}, taskkill {status}):{e}"))?;
            Ok(())
        }
        Err(e) => {
            child
                .kill()
                .map_err(|kill_err| format!("没能停掉这个脚本(进程 {pid}):{e}; {kill_err}"))?;
            Ok(())
        }
    }
}

#[cfg(not(any(unix, windows)))]
pub(super) fn stop_shared_child(shared: &Arc<Mutex<Child>>) -> Result<(), String> {
    let mut child = lock_unpoisoned(shared);
    child.kill().map_err(|e| format!("发送停止信号失败:{e}"))?;
    Ok(())
}
