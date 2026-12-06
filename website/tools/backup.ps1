# B6-2b: back up the running stack. One pg_dump (custom format) per schema, all taken from ONE
# consistent snapshot, plus row counts from the same snapshot, plus the MinIO data volume.
#   .\tools\backup.ps1                       # -> D:\yb-backups\<yyyy-MM-dd_HHmmss>\
#   .\tools\backup.ps1 -OutDir <folder>      # parent folder of the timestamped folder
# The folder holds personal data (RA 10173): private, never committed, delete or encrypt it off-site.
# Roles/globals are NOT dumped (pg_dumpall --globals carries password hashes); see README "Backup and restore".
param([string]$OutDir = 'D:\yb-backups', [int]$Keep = 7)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'backup-common.ps1')

$null = New-Item -ItemType Directory -Force -Path $OutDir
$OutDir = (Resolve-Path $OutDir).Path
if ($OutDir -match '^[A-Za-z]:\\?$') { throw "refusing to use a drive root as backup folder: $OutDir" }
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$dest = Join-Path $OutDir $stamp
$null = New-Item -ItemType Directory -Path $dest
$started = Get-Date

$schemas = @(Get-DbSchemas)
if ($schemas.Count -lt 2) { throw "expected the application schemas, got: $($schemas -join ',')" }

# One psql session holds a REPEATABLE READ transaction, exports its snapshot, and runs every
# pg_dump (--snapshot) and the row count inside it, so files and counts describe the same instant.
$tmp = '/tmp/yb-backup'
$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("\set ON_ERROR_STOP on")
[void]$sb.AppendLine("BEGIN ISOLATION LEVEL REPEATABLE READ;")
[void]$sb.AppendLine("SELECT pg_export_snapshot() AS snap \gset")
[void]$sb.AppendLine("\setenv YB_SNAP :snap")
[void]$sb.AppendLine("\! rm -rf $tmp && mkdir -p $tmp")
foreach ($s in $schemas) {
    [void]$sb.AppendLine("\! pg_dump -Fc -U `$POSTGRES_USER -d `$POSTGRES_DB --snapshot=`$YB_SNAP -n $s -f $tmp/$s.dump")
}
$oneLine = ($script:RowCountSql -replace '\s*\r?\n\s*', ' ')
[void]$sb.AppendLine("\copy ($oneLine) TO '$tmp/rowcounts.txt'")
[void]$sb.AppendLine("COMMIT;")
$sb.ToString().Replace("`r`n", "`n") | Invoke-Compose exec -T postgres sh -c 'psql -X -q -U $POSTGRES_USER -d $POSTGRES_DB' | Out-Null
if ($LASTEXITCODE -ne 0) { throw "snapshot dump session failed (exit $LASTEXITCODE)" }

Invoke-Compose cp "postgres:$tmp/." $dest | Out-Null
if ($LASTEXITCODE -ne 0) { throw "docker compose cp failed" }
Invoke-Compose exec -T postgres sh -c "rm -rf $tmp" | Out-Null

foreach ($s in $schemas) {
    $f = Join-Path $dest "$s.dump"
    if (-not (Test-Path $f) -or (Get-Item $f).Length -eq 0) { throw "dump missing or empty: $s.dump" }
}
$rowFile = Join-Path $dest 'rowcounts.txt'
if (-not (Test-Path $rowFile) -or (Get-Item $rowFile).Length -eq 0) { throw 'row counts missing' }

# MinIO: the chainguard image has no shell or mc, and reading it through the S3 API would need the root
# key on a command line. Instead tar the data volume read-only through a throwaway container (no secrets).
$minioId = (Invoke-Compose ps -q minio | Select-Object -First 1)
$minioNote = 'skipped (minio not running)'
if ($minioId) {
    $mounts = docker inspect --format '{{json .Mounts}}' $minioId | ConvertFrom-Json
    $vol = ($mounts | Where-Object { $_.Destination -eq '/data' -and $_.Type -eq 'volume' }).Name
    if (-not $vol) { throw 'cannot find the MinIO data volume' }
    docker run --rm --entrypoint tar -v "${vol}:/data:ro" -v "${dest}:/backup" postgres:16-alpine czf /backup/minio-data.tar.gz -C /data .
    if ($LASTEXITCODE -ne 0) { throw 'minio volume tar failed' }
    $minioNote = 'ok'
}

# MANIFEST.txt: tab-separated, one record per line (FILE name size sha256 / ROWS table count).
$m = New-Object System.Collections.Generic.List[string]
$m.Add("# YB Rental backup manifest (contains personal data in the files it lists: keep private)")
$m.Add("CREATED`t$($started.ToString('o'))")
$m.Add("SCHEMAS`t$($schemas -join ',')")
$m.Add("MINIO`t$minioNote")
foreach ($f in (Get-ChildItem $dest -File | Where-Object { $_.Name -ne 'MANIFEST.txt' -and $_.Name -ne 'rowcounts.txt' } | Sort-Object Name)) {
    $m.Add("FILE`t$($f.Name)`t$($f.Length)`t$((Get-FileHash $f.FullName -Algorithm SHA256).Hash.ToLower())")
}
foreach ($line in (Get-Content $rowFile | Where-Object { $_ })) {
    $t, $n = $line -split '\|', 2
    $m.Add("ROWS`t$t`t$n")
}
[System.IO.File]::WriteAllLines((Join-Path $dest 'MANIFEST.txt'), $m)
Remove-Item $rowFile

# Retention: keep the newest $Keep timestamped folders inside $OutDir; nothing else is touched.
$old = Get-ChildItem $OutDir -Directory | Where-Object { $_.Name -match $script:StampRe } | Sort-Object Name -Descending | Select-Object -Skip $Keep
foreach ($d in $old) {
    if ($d.FullName.StartsWith($OutDir + '\')) { Remove-Item $d.FullName -Recurse -Force; Write-Host "retention: removed $($d.Name)" }
}

$size = (Get-ChildItem $dest -File | Measure-Object Length -Sum).Sum
Write-Host ("backup ok: {0} schemas, {1} bytes, {2:N1}s" -f $schemas.Count, $size, ((Get-Date) - $started).TotalSeconds)
Write-Host "BACKUP_DIR=$dest"
