# B6: bring the local TEST stack up or down: base docker-compose.yml + docker-compose.test.yml
# (service, Postgres, Redis, RabbitMQ, MinIO console ports on 127.0.0.1; test drivers on).
# The integration tests expect this stack. Never use it on a shared deployment.
#   .\tools\test-stack.ps1            # up -d (recreates only what changed)
#   .\tools\test-stack.ps1 -Build     # up -d --build
#   .\tools\test-stack.ps1 -Down      # down (volumes kept)
param([switch]$Build, [switch]$Down)

$root = Split-Path -Parent $PSScriptRoot
$files = @('-f', (Join-Path $root 'docker-compose.yml'), '-f', (Join-Path $root 'docker-compose.test.yml'))
Push-Location $root
try {
    if ($Down) {
        docker compose @files down
    } elseif ($Build) {
        docker compose @files up -d --build
    } else {
        docker compose @files up -d
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
