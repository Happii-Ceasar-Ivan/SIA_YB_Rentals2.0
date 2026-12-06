# Shared helpers for backup.ps1 and restore-test.ps1 (dot-sourced). B6-2b.
# Everything runs through `docker compose exec -T postgres`; credentials come from the container's own
# environment (POSTGRES_USER / POSTGRES_DB), so no secret is read or printed on the host.

$script:WebsiteRoot = Split-Path -Parent $PSScriptRoot
$script:ComposeBase = Join-Path $script:WebsiteRoot 'docker-compose.yml'
$script:StampRe = '^\d{4}-\d{2}-\d{2}_\d{6}$'

# One line per table: "schema.table|rowcount" (exact count(*), as the admin role, so forced RLS does not hide rows).
$script:RowCountSql = @"
SELECT n.nspname || '.' || c.relname || '|' ||
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
ORDER BY 1
"@

function Invoke-Compose {
    # docker compose against the base file; the test override is not needed for exec/cp.
    Push-Location $script:WebsiteRoot
    try { $input | & docker compose -f $script:ComposeBase @args } finally { Pop-Location }
}

function Invoke-PgSql {
    # Run SQL text (stdin) with psql inside the postgres container. -At: bare rows, '|' separated.
    param([Parameter(Mandatory)][string]$Sql, [string]$Database = '')
    $db = if ($Database) { "-d $Database" } else { '-d $POSTGRES_DB' }
    $Sql | Invoke-Compose exec -T postgres sh -c "psql -X -At -F '|' -v ON_ERROR_STOP=1 -U `$POSTGRES_USER $db"
    if ($LASTEXITCODE -ne 0) { throw "psql failed (exit $LASTEXITCODE)" }
}

function Get-DbSchemas {
    # Non-system schemas of the application database, read from the database (never a fixed list).
    Invoke-PgSql "SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY 1" |
        Where-Object { $_ -cmatch '^[a-z_][a-z0-9_]*$' }
}
