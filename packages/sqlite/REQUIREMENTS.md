# sqlite requirements

Stores the review state in an SQLite database. For the ID rules, see [docs/README.md](../../docs/README.md).

- **REQ-SQLITE-CONCURRENT**: Even when several sessions (processes) use the same database at the same time, none of their updates are lost.
- **REQ-SQLITE-PERSIST**: Saved state remains after the process ends and the database is opened again.
- **REQ-SQLITE-COMPATIBLE**: Even when different versions of Stetline use the same database, neither breaks the other's data, and both work.
