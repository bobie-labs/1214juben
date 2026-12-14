use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

// Only the shelf root is chosen by the caller. Below it all names come from
// IDs or fixed constants. In particular a project title never becomes a path.
fn check(path: &Path, directory: bool) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT, including junctions
    };
    #[cfg(not(windows))]
    let linked = meta.file_type().is_symlink();
    let expected = if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    if linked || !expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("作品路径异常 {}", path.display()),
        ));
    }
    Ok(())
}

pub(super) fn folder(path: &Path) -> io::Result<()> {
    check(path, true)
}

pub(super) fn read(path: &Path) -> io::Result<Vec<u8>> {
    check(path, false)?;
    fs::read(path)
}

pub(super) fn lock(dir: &Path) -> io::Result<File> {
    let path = dir.join("writer.lock");
    check(&path, false)?;
    let file = File::options().read(true).write(true).open(path)?;
    file.lock()?;
    Ok(file)
}

fn sync_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

pub(super) fn initialize<'a>(
    root: &Path,
    id: Uuid,
    manifest: &[u8],
    bodies: impl Iterator<Item = (Uuid, &'a [u8])>,
) -> io::Result<()> {
    let dir = root.join(format!(".creating-{id}"));
    fs::create_dir(&dir)?;
    fs::create_dir(dir.join("texts"))?;
    write_new(&dir.join("writer.lock"), b"")?;
    for (operation, text) in bodies {
        preserve(&dir, operation, text)?;
    }
    write_new(&dir.join("project.json"), manifest)?;
    sync_dir(&dir)?;
    fs::rename(dir, root.join(id.to_string()))?;
    sync_dir(root)
}

// The only mutable file is the project index. Readers see the old or the new
// index. A crash before publication leaves the original document accessible.
pub(super) fn publish(dir: &Path, manifest: &[u8]) -> io::Result<()> {
    let temp = dir.join(format!(".index-{}", Uuid::new_v4()));
    write_new(&temp, manifest)?;
    fs::rename(temp, dir.join("project.json"))?;
    sync_dir(dir)
}

fn body(dir: &Path, id: Uuid) -> io::Result<PathBuf> {
    let texts = dir.join("texts");
    folder(&texts)?;
    Ok(texts.join(format!("{id}.md")))
}

pub(super) fn read_body(dir: &Path, id: Uuid) -> io::Result<Vec<u8>> {
    read(&body(dir, id)?)
}

pub(super) fn preserve(dir: &Path, id: Uuid, text: &[u8]) -> io::Result<()> {
    let path = body(dir, id)?;
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            // A previous attempt may have saved its body but failed before publishing.
            if read(&path)? != text {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "操作已有不同的正文，保留原文件",
                ));
            }
            return Ok(());
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let texts = dir.join("texts");
    let temp = texts.join(format!(".draft-{}", Uuid::new_v4()));
    write_new(&temp, text)?;
    if read(&temp)? != text {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "写后核对正文失败",
        ));
    }
    fs::rename(temp, path)?;
    sync_dir(&texts)
}
