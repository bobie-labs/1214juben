//! Offline adapter for testing the same Shelf that will serve the desktop commands.
//! A single request on stdin avoids putting manuscript text in process arguments.
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::{env, io, path::PathBuf, process::ExitCode};
use studio_work::adapters::files::{Backup, Dependency, Edit, EpisodeDraft, Error, ExactEpisode, Shelf};
use studio_work::work::history::Market;
use studio_work::work::{Draft, Reference, Revision, Target};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Create {
        title: String,
        market: Market,
    },
    List,
    Catalog,
    Backup {
        project: Uuid,
    },
    InspectBackup {
        backup: Backup,
    },
    ImportCopy {
        backup: Backup,
        title: String,
    },
    ImportDrafts {
        title: String,
        market: Market,
        episodes: Vec<EpisodeDraft>,
    },
    ImportExact {
        title: String,
        market: Market,
        project: Uuid,
        season: u64,
        expected_episodes: Vec<u64>,
        episodes: Vec<ExactEpisode>,
    },
    Episodes {
        project: Uuid,
    },
    Manuscripts {
        project: Uuid,
    },
    Sources {
        project: Uuid,
        operations: Vec<Uuid>,
    },
    Read {
        target: Target,
    },
    LegacySnapshot {
        source: Target,
        target: Target,
    },
    History {
        target: Target,
    },
    Lookup {
        target: Target,
        operation: Uuid,
    },
    Save {
        target: Target,
        operation: Uuid,
        base: Revision,
        text: String,
        #[serde(default)]
        dependencies: Vec<Dependency>,
        #[serde(default)]
        references: Vec<Reference>,
    },
    Revise {
        project: Uuid,
        edits: Vec<Edit>,
        basis: Option<Uuid>,
        #[serde(default)]
        dependencies: Vec<Dependency>,
    },
    Restore {
        target: Target,
        operation: Uuid,
        base: Revision,
        from: u64,
    },
    CanonicalSha256 {
        value: Value,
    },
}

fn run() -> Result<Value, Error> {
    let mut args = env::args_os().skip(1);
    let (Some(root), None) = (args.next(), args.next()) else {
        return Err(Error {
            code: "root",
            message: "请指定一个已存在的作品库目录".into(),
        });
    };
    let shelf = Shelf::open(&PathBuf::from(root))?;
    let request = serde_json::from_reader(io::stdin().lock())?;
    let response = match request {
        Request::Create { title, market } => json!(shelf.create(title, market)?),
        Request::List => json!(shelf.list()?),
        Request::Catalog => json!(shelf.catalog()?),
        Request::Backup { project } => json!(shelf.backup(project)?),
        Request::InspectBackup { backup } => json!(backup.inspect()?),
        Request::ImportCopy { backup, title } => json!(shelf.import_copy(backup, title)?),
        Request::ImportDrafts {
            title,
            market,
            episodes,
        } => json!(shelf.import_drafts(title, market, episodes)?),
        Request::ImportExact {
            title,
            market,
            project,
            season,
            expected_episodes,
            episodes,
        } => json!(shelf.import_exact(title, market, project, season, expected_episodes, episodes)?),
        Request::Episodes { project } => json!(shelf.episodes(project)?),
        Request::Manuscripts { project } => json!(shelf.manuscripts(project)?),
        Request::Sources {
            project,
            operations,
        } => json!(shelf.sources(project, operations)?),
        Request::Read { target } => json!(shelf.read(target)?),
        Request::LegacySnapshot { source, target } => json!(shelf.legacy_snapshot(source, target)?),
        Request::History { target } => json!(shelf.history(target)?),
        Request::Lookup { target, operation } => json!(shelf.lookup(target, operation)?),
        Request::Save {
            target,
            operation,
            base,
            text,
            dependencies,
            references,
        } => json!(shelf.save(
            target,
            operation,
            Draft { base, text },
            &dependencies,
            &references
        )?),
        Request::Revise {
            project,
            edits,
            basis,
            dependencies,
        } => json!(shelf.revise(project, edits, &dependencies, basis)?),
        Request::Restore {
            target,
            operation,
            base,
            from,
        } => json!(shelf.restore(target, operation, base, from)?),
        Request::CanonicalSha256 { value } => {
            let bytes = serde_jcs::to_vec(&value).map_err(|error| Error { code: "format", message: error.to_string() })?;
            json!(format!("{:x}", sha2::Sha256::digest(bytes)))
        }
    };
    Ok(response)
}

fn main() -> ExitCode {
    let (response, exit) = match run() {
        Ok(value) => (value, ExitCode::SUCCESS),
        Err(error) => (json!(error), ExitCode::FAILURE),
    };
    if let Err(error) = serde_json::to_writer(io::stdout().lock(), &response) {
        eprintln!("输出结果失败，请按原操作编号核对。{error}");
        return ExitCode::FAILURE;
    }
    exit
}
