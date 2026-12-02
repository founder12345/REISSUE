# REISSUE engineering ownership

Claude Code owns the production interface, visual identity, and page composition. Backend work owns the database, authorization, domain logic, tests, and versioned API under `/api/v1`. Coordinate breaking changes to shared contracts before implementing them. Keep site pages and legacy actions compatible.

Use dedicated branches and synthetic fixtures. Apply migrations and run checks against disposable PostgreSQL first. Keep production credentials and private data out of source, logs, and fixtures. Retain the current Next.js, PostgreSQL, and authentication infrastructure where it meets the contract.
