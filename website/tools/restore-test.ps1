# B6-2b: prove a backup restores. Restores the newest backup (or -BackupDir) into the scratch
# database `yb_restore` in the SAME Postgres container, compares per-table row counts with the
# MANIFEST, prints PASS/FAIL per schema, times the restore, appends a line to
# docs/website/security/backup-restore-log.md, then drops the scratch database.
# The live database is never dropped, renamed or written to. Roles are not touched: the service roles
# already exist in the live cluster, so ACLs and RLS policies restore against them (--no-owner).
#   .\tools\restore-test.ps1
#   .\tools\restore-test.ps1 -BackupDir D:\yb-backups\2026-12-06_163941 -NoLog
param([string]$BackupRoot = 'D:\yb-backups', [string]$BackupDir = '', [switch]$NoLog)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'backup-common.ps1')
$scratch = 'yb_restore'          # fixed on purpose: this script never accepts another database name to drop
$tmp = '/tmp/yb-restore'
$total = [System.Diagnostics.Stopwatch]::StartNew()

if (-not $BackupDir) {
    $latest = Get-ChildItem $BackupRoot -Directory -ErrorAction Stop | Where-Object { $_.Name -match $script:StampRe } |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $latest) { throw "no backup folder in $BackupRoot" }
    $BackupDir = $latest.FullName
}
$BackupDir = (Resolve-Path $BackupDir).Path
$manifestPath = Join-Path $BackupDir 'MANIFEST.txt'
if (-not (Test-Path $manifestPath)) { throw "no MANIFEST.txt in $BackupDir" }

$schemas = @(); $files = @(); $expected = @{}; $minio = ''
foreach ($line in Get-Content $manifestPath) {
    $p = $line -split "`t"
    switch ($p[0]) {
        'SCHEMAS' { $schemas = $p[1] -split ',' }
        'MINIO'   { $minio = $p[1] }
        'FILE'    { $files += [pscustomobject]@{ Name = $p[1]; Size = [int64]$p[2]; Sha = $p[3] } }
        'ROWS'    { $expected[$p[1]] = [int64]$p[2] }
    }
}
# The manifest sits in a folder anyone with disk access could edit: the schema names go into `sh -c` inside the
# postgres container, so only plain lower-case identifiers are accepted (L4 of the B6 review).
foreach ($s in $schemas) {
    if ($s -cnotmatch '^[a-z_][a-z0-9_]*$') { throw "MANIFEST.txt: refusing schema name '$s' (must match ^[a-z_][a-z0-9_]*$)" }
}
$failed = $false
function Report([bool]$ok, [string]$text) {
    if (-not $ok) { $script:failed = $true }
    Write-Host ("{0} {1}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $text)
}

# 1. files match the manifest (size + SHA-256)
$badFiles = @()
foreach ($f in $files) {
    $path = Join-Path $BackupDir $f.Name
    if (-not (Test-Path $path) -or (Get-Item $path).Length -ne $f.Size -or (Get-FileHash $path -Algorithm SHA256).Hash.ToLower() -ne $f.Sha) { $badFiles += $f.Name }
}
Report ($badFiles.Count -eq 0) ("files: $($files.Count) listed, size and SHA-256 checked" + $(if ($badFiles) { " (bad: $($badFiles -join ', '))" } else { '' }))

$restoreSeconds = 0.0; $restoreOk = $false
try {
    # 2. fresh scratch database (drop a leftover first)
    Invoke-PgSql "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" | Out-Null
    Invoke-Compose exec -T postgres sh -c "rm -rf $tmp && mkdir -p $tmp" | Out-Null
    Invoke-Compose cp "$BackupDir\." "postgres:$tmp" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'docker compose cp into the container failed' }

    # 3. the timed part: CREATE DATABASE + pg_restore of every schema dump
    $restoreSeconds = (Measure-Command {
        Invoke-PgSql "CREATE DATABASE $scratch" | Out-Null
        # `public` first (its dump re-creates schema public, hence --clean --if-exists), then the extension the
        # EXCLUDE constraint needs (extensions are not part of a per-schema dump), then every other schema.
        $order = @($schemas | Where-Object { $_ -eq 'public' }) + @($schemas | Where-Object { $_ -ne 'public' })
        foreach ($s in $order) {
            $flags = if ($s -eq 'public') { '--clean --if-exists' } else { '' }
            Invoke-Compose exec -T postgres sh -c "pg_restore --no-owner --exit-on-error $flags -U `$POSTGRES_USER -d $scratch $tmp/$s.dump" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "pg_restore failed for schema $s" }
            if ($s -eq 'public') { Invoke-PgSql "CREATE EXTENSION btree_gist" -Database $scratch | Out-Null }
        }
    }).TotalSeconds
    $restoreOk = $true

    # 4. row counts per table, grouped per schema
    $actual = @{}
    foreach ($line in (Invoke-PgSql $script:RowCountSql -Database $scratch | Where-Object { $_ })) {
        $t, $n = $line -split '\|', 2; $actual[$t] = [int64]$n
    }
    foreach ($s in $schemas) {
        $tables = @($expected.Keys | Where-Object { $_ -like "$s.*" } | Sort-Object)
        $diff = @()
        foreach ($t in $tables) {
            if (-not $actual.ContainsKey($t)) { $diff += "$t missing" }
            elseif ($actual[$t] -ne $expected[$t]) { $diff += "$t expected $($expected[$t]) got $($actual[$t])" }
        }
        $extra = @($actual.Keys | Where-Object { $_ -like "$s.*" -and -not $expected.ContainsKey($_) })
        foreach ($t in $extra) { $diff += "$t not in manifest" }
        $rows = ($tables | ForEach-Object { $expected[$_] } | Measure-Object -Sum).Sum
        Report ($diff.Count -eq 0) ("schema $s ($($tables.Count) tables, $rows rows)" + $(if ($diff) { ': ' + ($diff -join '; ') } else { '' }))
    }
} catch {
    Report $false "restore aborted: $($_.Exception.Message)"
} finally {
    # 5. always drop the scratch database and the copied files
    try {
        Invoke-PgSql "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" | Out-Null
        Invoke-Compose exec -T postgres sh -c "rm -rf $tmp" | Out-Null
    } catch { Report $false "cleanup failed: $($_.Exception.Message)" }
}
$left = @(Invoke-PgSql "SELECT datname FROM pg_database WHERE datname = '$scratch'")
Report ($left.Count -eq 0) "scratch database $scratch dropped"

# 6. MinIO archive is readable (tar listing; the volume itself is not restored by this script)
$minioMsg = 'n/a'
if ($minio -eq 'ok') {
    $tarExe = Join-Path $env:SystemRoot 'System32\tar.exe'
    $n = (& $tarExe -tzf (Join-Path $BackupDir 'minio-data.tar.gz') | Measure-Object).Count
    Report ($LASTEXITCODE -eq 0 -and $n -gt 0) "minio-data.tar.gz readable ($n entries)"
    $minioMsg = "$n entries"
}

$total.Stop()
$sizeBytes = (Get-ChildItem $BackupDir -File | Measure-Object Length -Sum).Sum
$result = if ($failed) { 'FAIL' } else { 'PASS' }
Write-Host ("RESULT {0}: restore {1:N1}s, total {2:N1}s, backup {3} bytes" -f $result, $restoreSeconds, $total.Elapsed.TotalSeconds, $sizeBytes)

if (-not $NoLog) {
    $log = Join-Path (Split-Path -Parent $script:WebsiteRoot) 'docs\website\security\backup-restore-log.md'
    if (-not (Test-Path $log)) {
        Set-Content -Path $log -Encoding utf8 -Value @(
            '# Backup and restore log', '',
            'One line per run of `website/tools/restore-test.ps1` (appended by the script; real measurements only).', '',
            '| Date | Backup folder | Backup size (bytes) | Restore (s) | Total (s) | Row counts | Result |',
            '|---|---|---|---|---|---|---|')
    }
    $counts = $schemas.Count
    Add-Content -Path $log -Encoding utf8 -Value ("| {0} | {1} | {2} | {3:N1} | {4:N1} | {5} schemas compared with MANIFEST | {6} |" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'), (Split-Path -Leaf $BackupDir), $sizeBytes, $restoreSeconds, $total.Elapsed.TotalSeconds, $counts, $result)
}
if ($failed) { exit 1 }
