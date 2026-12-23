//! The catalog only owns logical folders. Waveform sources and caches keep
//! their old names and paths, including legacy cache-only desktop imports.
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Command {
    Sync { names: Vec<String> },
    Create { parent: i64, name: String },
    Rename { id: i64, name: String },
    MoveFolder { id: i64, parent: i64 },
    Remove { id: i64 },
    Assign { name: String, folder: i64 },
    AssignMany { names: Vec<String>, folder: i64 },
    RenameFile { name: String, next: String },
    Forget { name: String },
    ForgetMany { names: Vec<String> },
}

fn sql_error(e: rusqlite::Error) -> String {
    if e.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
        "folder_conflict".into()
    } else {
        e.to_string()
    }
}

fn label(raw: &str) -> Result<&str, String> {
    let name = raw.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || matches!(name, "." | "..")
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err("folder_name".into());
    }
    Ok(name)
}

pub fn execute(root: &Path, command: Command) -> Result<Value, String> {
    let dir = root.join(".waveforms");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut db = Connection::open(dir.join("library.sqlite3")).map_err(sql_error)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(sql_error)?;
    db.execute_batch("PRAGMA foreign_keys=ON;")
        .map_err(sql_error)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql_error)?;
    // A null parent denotes a top-level folder. Folder 1 is permanent.
    tx.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          parent INTEGER REFERENCES folders(id) ON DELETE RESTRICT,
          name TEXT NOT NULL COLLATE NOCASE
        );
        CREATE UNIQUE INDEX IF NOT EXISTS folder_siblings ON folders(IFNULL(parent,0), name);
        INSERT OR IGNORE INTO folders(id, name) VALUES (1, '');
        CREATE TABLE IF NOT EXISTS wave_files (
          name TEXT PRIMARY KEY,
          folder INTEGER NOT NULL DEFAULT 1 REFERENCES folders(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS file_folder ON wave_files(folder);",
    )
    .map_err(sql_error)?;

    let exists = |id: i64| -> Result<bool, String> {
        tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(sql_error)
    };
    let mut created = None;
    let command = match command {
        Command::Assign { name, folder } => Command::AssignMany { names: vec![name], folder },
        Command::Forget { name } => Command::ForgetMany { names: vec![name] },
        other => other,
    };
    match command {
        Command::Sync { names } => {
            // Never replace existing assignments when discovering older files.
            let mut insert = tx
                .prepare("INSERT OR IGNORE INTO wave_files(name) VALUES (?1)")
                .map_err(sql_error)?;
            for name in names {
                insert.execute([name]).map_err(sql_error)?;
            }
        }
        Command::Create { parent, name } => {
            if parent != 0 && !exists(parent)? {
                return Err("folder_missing".into());
            }
            tx.execute(
                "INSERT INTO folders(parent,name) VALUES(NULLIF(?1,0),?2)",
                params![parent, label(&name)?],
            )
            .map_err(sql_error)?;
            created = Some(tx.last_insert_rowid());
        }
        Command::AssignMany { names, folder } => {
            if !exists(folder)? {
                return Err("folder_missing".into());
            }
            let mut assign = tx.prepare(
                "INSERT INTO wave_files(name,folder) VALUES(?1,?2)
                 ON CONFLICT(name) DO UPDATE SET folder=excluded.folder",
            ).map_err(sql_error)?;
            for name in names {
                assign.execute(params![name, folder]).map_err(sql_error)?;
            }
        }
        Command::RenameFile { name, next } => {
            tx.execute(
                "UPDATE OR REPLACE wave_files SET name=?2 WHERE name=?1",
                params![name, next],
            )
            .map_err(sql_error)?;
        }
        Command::ForgetMany { names } => {
            let mut remove = tx.prepare("DELETE FROM wave_files WHERE name=?1").map_err(sql_error)?;
            for name in names {
                remove.execute([name]).map_err(sql_error)?;
            }
        }
        Command::Assign { .. } | Command::Forget { .. } => unreachable!(),
        Command::Rename { id, .. } | Command::MoveFolder { id, .. } | Command::Remove { id }
            if id <= 1 || !exists(id)? =>
        {
            return Err("folder_missing".into());
        }
        Command::Rename { id, name } => {
            tx.execute(
                "UPDATE folders SET name=?2 WHERE id=?1",
                params![id, label(&name)?],
            )
            .map_err(sql_error)?;
        }
        Command::MoveFolder { id, parent } => {
            if parent != 0 && !exists(parent)? {
                return Err("folder_missing".into());
            }
            let cycle: bool = tx
                .query_row(
                    "WITH RECURSIVE chain(id) AS (
                VALUES(?1) UNION SELECT parent FROM folders JOIN chain ON folders.id=chain.id
            ) SELECT EXISTS(SELECT 1 FROM chain WHERE id=?2)",
                    params![parent, id],
                    |r| r.get(0),
                )
                .map_err(sql_error)?;
            if cycle {
                return Err("folder_cycle".into());
            }
            tx.execute(
                "UPDATE folders SET parent=NULLIF(?2,0) WHERE id=?1",
                params![id, parent],
            )
            .map_err(sql_error)?;
        }
        Command::Remove { id } => {
            let used: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM folders WHERE parent=?1)
                    OR EXISTS(SELECT 1 FROM wave_files WHERE folder=?1)",
                    [id],
                    |r| r.get(0),
                )
                .map_err(sql_error)?;
            if used {
                return Err("folder_not_empty".into());
            }
            tx.execute("DELETE FROM folders WHERE id=?1", [id])
                .map_err(sql_error)?;
        }
    }

    let mut folders = Vec::new();
    let mut assignments = Vec::new();
    {
        let mut query = tx
            .prepare("SELECT id,IFNULL(parent,0),name FROM folders ORDER BY id=1 DESC,name,id")
            .map_err(sql_error)?;
        let rows = query.query_map([], |r| Ok(json!({
            "id": r.get::<_,i64>(0)?, "parent": r.get::<_,i64>(1)?, "name": r.get::<_,String>(2)?
        }))).map_err(sql_error)?;
        for row in rows {
            folders.push(row.map_err(sql_error)?);
        }
        // Default is implicit on the wire, so reads stay small for old libraries.
        let mut query = tx
            .prepare("SELECT name,folder FROM wave_files WHERE folder<>1")
            .map_err(sql_error)?;
        let rows = query
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(sql_error)?;
        for row in rows {
            assignments.push(row.map_err(sql_error)?);
        }
    }
    tx.commit().map_err(sql_error)?;
    Ok(json!({"folders":folders, "assignments":assignments, "created":created}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrate_and_organize_without_touching_captures() {
        let root = std::env::temp_dir().join(format!("wv-catalog-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.csv"), "source").unwrap();
        let run = |value: Value| execute(&root, serde_json::from_value(value).unwrap());
        let sync = json!({"op":"sync","names":["a.csv","cached.trc"]});
        let before = run(sync.clone()).unwrap();
        assert_eq!(before["folders"].as_array().unwrap().len(), 1);
        let db = Connection::open(root.join(".waveforms/library.sqlite3")).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM wave_files WHERE folder=1", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            2
        );
        let create = json!({"op":"create","parent":0,"name":"Test"});
        let id = run(create.clone()).unwrap()["created"].as_i64().unwrap();
        assert!(run(create).is_err());
        let sub = run(json!({"op":"create","parent":id,"name":"sub"})).unwrap()["created"]
            .as_i64()
            .unwrap();
        assert!(run(json!({"op":"moveFolder","id":id,"parent":sub})).is_err());
        assert!(run(json!({"op":"remove","id":1})).is_err());
        run(json!({"op":"assign","name":"a.csv","folder":sub})).unwrap();
        assert_eq!(run(sync).unwrap()["assignments"], json!([["a.csv", sub]]));
        assert!(run(json!({"op":"remove","id":sub})).is_err());
        run(json!({"op":"moveFolder","id":sub,"parent":0})).unwrap();
        run(json!({"op":"remove","id":id})).unwrap();
        let renamed = run(json!({"op":"renameFile","name":"a.csv","next":"new.csv"})).unwrap();
        assert_eq!(renamed["assignments"], json!([["new.csv", sub]]));
        run(json!({"op":"forget","name":"new.csv"})).unwrap();
        run(json!({"op":"remove","id":sub})).unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("a.csv")).unwrap(),
            "source"
        );
        drop(db);
        std::fs::remove_dir_all(root).unwrap();
    }
}
