use tokenlens_server::db::{self, DbError, MIGRATIONS, Migration};

const FIRST: Migration = Migration {
    version: 1,
    sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);",
};
const SECOND: Migration = Migration {
    version: 2,
    sql: "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;",
};
const BROKEN: Migration = Migration {
    version: 3,
    sql: "ALTER TABLE missing ADD COLUMN x INTEGER;",
};

fn version_of(path: &std::path::Path) -> u32 {
    let conn = rusqlite::Connection::open(path).expect("open");
    db::schema_version(&conn).expect("version")
}

#[test]
fn a_new_file_gets_the_latest_schema_without_a_backup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("nested").join("server.sqlite");
    let opened = db::open(&path).expect("open");
    assert!(opened.backup.is_none());
    assert_eq!(
        db::schema_version(&opened.conn).expect("version"),
        MIGRATIONS.last().expect("migrations").version
    );
    let mode: String = opened
        .conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .expect("mode");
    assert_eq!(mode, "wal");
    drop(opened);
    let reopened = db::open(&path).expect("reopen");
    assert!(reopened.backup.is_none(), "nothing pending, nothing copied");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).expect("meta").permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[test]
fn pending_migrations_run_after_a_backup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    let first = db::open_with(&path, &[FIRST]).expect("v1");
    first
        .conn
        .execute("INSERT INTO notes (body) VALUES ('kept')", [])
        .expect("insert");
    drop(first);

    let second = db::open_with(&path, &[FIRST, SECOND]).expect("v2");
    let backup = second.backup.clone().expect("backup taken");
    assert!(
        backup
            .file_name()
            .expect("name")
            .to_string_lossy()
            .ends_with(".pre-migration-1.sqlite")
    );
    assert_eq!(db::schema_version(&second.conn).expect("version"), 2);
    drop(second);
    assert_eq!(version_of(&backup), 1);
    let kept: String = rusqlite::Connection::open(&backup)
        .expect("open backup")
        .query_row("SELECT body FROM notes", [], |row| row.get(0))
        .expect("row");
    assert_eq!(kept, "kept");

    // A failing migration leaves the earlier version and the data intact,
    // and never overwrites an existing backup.
    std::fs::write(
        dir.path().join("server.sqlite.pre-migration-2.sqlite"),
        b"older",
    )
    .expect("seed");
    assert!(db::open_with(&path, &[FIRST, SECOND, BROKEN]).is_err());
    assert_eq!(version_of(&path), 2);
    assert_eq!(
        std::fs::read(dir.path().join("server.sqlite.pre-migration-2.sqlite")).expect("read"),
        b"older"
    );
    let backups = std::fs::read_dir(dir.path())
        .expect("list")
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .contains(".pre-migration-2-")
        })
        .count();
    assert_eq!(backups, 1, "a second, timestamped backup was taken");
}

#[test]
fn a_newer_schema_is_refused() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    drop(db::open_with(&path, &[FIRST, SECOND]).expect("v2"));
    match db::open_with(&path, &[FIRST]) {
        Err(DbError::NewerSchema {
            found: 2,
            supported: 1,
        }) => {}
        Err(other) => panic!("unexpected error: {other}"),
        Ok(_) => panic!("an older server opened a newer database"),
    }
}

#[test]
fn v14_migration_updates_indexes_and_verifies_atomic_pre_migration_backup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    let v13 = db::open_with(&path, &MIGRATIONS[..13]).expect("v13");
    let legacy_count: i64 = v13
        .conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_events_ts'",
            [],
            |row| row.get(0),
        )
        .expect("legacy index");
    assert_eq!(legacy_count, 1);
    drop(v13);

    let upgraded = db::open_with(&path, &MIGRATIONS[..14]).expect("upgrade to v14");
    let backup = upgraded.backup.expect("pre-migration backup");
    assert_eq!(db::schema_version(&upgraded.conn).expect("version"), 14);
    let partial_files = std::fs::read_dir(dir.path())
        .expect("list")
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().contains(".partial"))
        .count();
    assert_eq!(partial_files, 0);
    let backup_conn = rusqlite::Connection::open(&backup).expect("open backup");
    let mode: String = backup_conn
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .expect("mode");
    assert_eq!(mode, "delete");
    let check: String = backup_conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .expect("integrity");
    assert_eq!(check, "ok");

    for dropped in [
        "idx_events_ts",
        "idx_events_client_ts",
        "idx_events_model_ts",
        "idx_events_key",
    ] {
        let present: i64 = upgraded
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [dropped],
                |row| row.get(0),
            )
            .expect("query index");
        assert_eq!(present, 0, "{dropped} must be dropped");
    }
    for created in [
        "idx_events_counted_tenant_ts",
        "idx_events_counted_session_parent",
        "idx_events_counted_session_title",
        "idx_tenant_pair_secrets_hash",
    ] {
        let present: i64 = upgraded
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [created],
                |row| row.get(0),
            )
            .expect("query index");
        assert_eq!(present, 1, "{created} must exist");
    }
}

#[test]
fn v15_preserves_accounts_without_enrolling_them_and_keeps_the_v14_backup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    let v14 = db::open_with(&path, &MIGRATIONS[..14]).expect("v14");
    v14.conn
        .execute(
            "INSERT INTO accounts (id, email, tenant_id, created_at)
             VALUES ('existing', 'existing@example.com', 'tenant_personal', 1)",
            [],
        )
        .expect("existing account");
    drop(v14);

    let v15 = db::open_with(&path, &MIGRATIONS[..15]).expect("upgrade to v15");
    assert_eq!(db::schema_version(&v15.conn).expect("version"), 15);
    let backup = v15.backup.expect("pre-migration backup");
    assert_eq!(version_of(&backup), 14);
    let (accounts, memberships): (i64, i64) = v15
        .conn
        .query_row(
            "SELECT (SELECT COUNT(*) FROM accounts WHERE id = 'existing'),
                    (SELECT COUNT(*) FROM leaderboard_memberships)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("account consent state");
    assert_eq!((accounts, memberships), (1, 0));
}

#[test]
fn v16_keeps_v15_anonymous_consent_and_saves_the_old_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("server.sqlite");
    let v15 = db::open_with(&path, &MIGRATIONS[..15]).unwrap();
    v15.conn
        .execute_batch(
            "INSERT INTO accounts (id, email, tenant_id, created_at)
             VALUES ('member', 'member@example.com', 'tenant_personal', 1);
             INSERT INTO leaderboard_memberships (account_id, alias)
             VALUES ('member', 'TL-OLDALIAS0');
             INSERT INTO account_identities
                 (provider, subject, account_id, email, created_at, last_login_at, display_name)
             VALUES ('github', '1', 'member', 'member@example.com', 1, 1, 'old-login');",
        )
        .unwrap();
    drop(v15);

    let v16 = db::open_with(&path, &MIGRATIONS[..16]).unwrap();
    assert_eq!(db::schema_version(&v16.conn).unwrap(), 16);
    let backup = v16.backup.unwrap();
    assert_eq!(version_of(&backup), 15);
    let alias: String = v16
        .conn
        .query_row("SELECT alias FROM leaderboard_memberships", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(alias, "TL-OLDALIAS0");
    for table in [
        "leaderboard_public_ids",
        "leaderboard_profiles",
        "leaderboard_profile_previews",
    ] {
        let count: i64 = v16
            .conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
}

#[test]
fn v18_upgrades_v16_through_decode_timing_and_keeps_existing_members_private_by_default() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("server.sqlite");
    let v16 = db::open_with(&path, &MIGRATIONS[..16]).unwrap();
    let tenant = db::create_tenant(&v16.conn, "second", "Second", 1).unwrap();
    v16.conn
        .execute(
            "INSERT INTO accounts (id, email, tenant_id, created_at)
         VALUES ('a', 'a@example.test', 'tenant_personal', 1), ('b', 'b@example.test', ?1, 1)",
            [tenant],
        )
        .unwrap();
    v16.conn.execute_batch(
        "INSERT INTO leaderboard_memberships (account_id, alias) VALUES ('a', 'TL-A'), ('b', 'TL-B');
         INSERT INTO account_sessions (token_hash, account_id, tenant_id, created_at, expires_at)
            SELECT 'fixture-' || id, id, tenant_id, 1, 1000 FROM accounts;
         INSERT INTO leaderboard_public_ids VALUES ('b', 'TLID-A1B2C3D4E5F6');
         INSERT INTO leaderboard_profiles (account_id, provider, display_name)
            VALUES ('b', 'custom', 'Pine');",
    ).unwrap();
    drop(v16);

    let upgraded = db::open_with(&path, &MIGRATIONS[..18]).unwrap();
    assert_eq!(db::schema_version(&upgraded.conn).unwrap(), 18);
    let backup = upgraded.backup.unwrap();
    assert_eq!(version_of(&backup), 16);
    for conn in [&rusqlite::Connection::open(backup).unwrap(), &upgraded.conn] {
        let sessions: i64 = conn
            .query_row(
                "SELECT count(*) FROM account_sessions WHERE revoked_at IS NULL
                 AND expires_at = 1000 AND token_hash = 'fixture-' || account_id",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sessions, 2);
    }
    upgraded
        .conn
        .prepare("SELECT decode_ms, decode_tokens, ttft_ms, tool_ms FROM usage_events")
        .expect("v17 decode timing must precede v18 tool sharing");
    let public_id: String = upgraded
        .conn
        .query_row(
            "SELECT public_id FROM leaderboard_public_ids WHERE account_id = 'b'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(public_id, "TLID-A1B2C3D4E5F6");
    let rows = upgraded
        .conn
        .prepare(
            "SELECT m.alias, m.share_tools, p.display_name FROM leaderboard_memberships m
         LEFT JOIN leaderboard_profiles p USING (account_id) ORDER BY m.alias",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(
        rows,
        [
            ("TL-A".into(), 0, None),
            ("TL-B".into(), 0, Some("Pine".into()))
        ]
    );
    assert!(
        upgraded
            .conn
            .execute("UPDATE leaderboard_memberships SET share_tools = 2", [])
            .is_err()
    );
}
