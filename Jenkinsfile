pipeline {
  agent any

  options {
    disableConcurrentBuilds()
    timestamps()
    timeout(time: 15, unit: 'MINUTES')
  }

  environment {
    APP_DIR       = 'C:\\Apps\\Single_Line_Status'
    SERVICE_NAME  = 'SingleLineStatus'
    APP_PORT      = '5050'
    NODE_FALLBACK = 'C:\\Program Files\\nodejs\\node.exe'
    NPM_FALLBACK  = 'C:\\Program Files\\nodejs\\npm.cmd'
    NSSM_FALLBACK = 'C:\\nssm\\nssm.exe'
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
      }
    }

    stage('Verify Tools') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
          $nodeExe = if ($nodeCmd) { $nodeCmd.Source } elseif (Test-Path $env:NODE_FALLBACK) { $env:NODE_FALLBACK } else { throw "node.exe not found in PATH or at $env:NODE_FALLBACK" }

          $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
          $npmExe = if ($npmCmd) { $npmCmd.Source } elseif (Test-Path $env:NPM_FALLBACK) { $env:NPM_FALLBACK } else { throw "npm.cmd not found in PATH or at $env:NPM_FALLBACK" }

          $nssmCmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
          $nssmExe = if ($nssmCmd) { $nssmCmd.Source } elseif (Test-Path $env:NSSM_FALLBACK) { $env:NSSM_FALLBACK } else { throw "nssm.exe not found in PATH or at $env:NSSM_FALLBACK" }

          Write-Host "Node: $nodeExe ($(& $nodeExe -v))"
          Write-Host "npm:  $npmExe"
          Write-Host "NSSM: $nssmExe"
          Write-Host "User: $([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)"
        '''
      }
    }

    stage('Install Dependencies (CI)') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
          $npmExe = if ($npmCmd) { $npmCmd.Source } else { $env:NPM_FALLBACK }
          & $npmExe ci --omit=dev
          if ($LASTEXITCODE -ne 0) { throw "CI npm ci failed with exit code $LASTEXITCODE" }
        '''
      }
    }

    stage('Syntax Check (CI)') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
          $nodeExe = if ($nodeCmd) { $nodeCmd.Source } else { $env:NODE_FALLBACK }
          $files = Get-ChildItem -Path 'server','public\\js' -Filter '*.js' -Recurse
          foreach ($f in $files) {
            & $nodeExe --check $f.FullName
            if ($LASTEXITCODE -ne 0) { throw "Syntax check failed: $($f.FullName)" }
          }
          Write-Host "Syntax OK for $($files.Count) JavaScript files."
        '''
      }
    }

    stage('Deploy to Windows (NSSM)') {
      steps {
        withCredentials([
          string(credentialsId: 'db-server',                  variable: 'DB_SERVER'),
          string(credentialsId: 'db-port',                    variable: 'DB_PORT'),
          string(credentialsId: 'db-name',                    variable: 'DB_NAME'),
          string(credentialsId: 'db-user',                    variable: 'DB_USER'),
          string(credentialsId: 'db-password',                variable: 'DB_PASSWORD'),
          string(credentialsId: 'google-calendar-api-key',    variable: 'GOOGLE_CALENDAR_API_KEY'),
          string(credentialsId: 'google-calendar-id',         variable: 'GOOGLE_CALENDAR_ID'),
          string(credentialsId: 'google-holiday-calendar-id', variable: 'GOOGLE_HOLIDAY_CALENDAR_ID')
        ]) {
          powershell '''
            $ErrorActionPreference = 'Stop'
            $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
            $nodeExe = if ($nodeCmd) { $nodeCmd.Source } else { $env:NODE_FALLBACK }
            $npmCmd  = Get-Command npm.cmd -ErrorAction SilentlyContinue
            $npmExe  = if ($npmCmd) { $npmCmd.Source } else { $env:NPM_FALLBACK }
            $nssmCmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
            $nssmExe = if ($nssmCmd) { $nssmCmd.Source } else { $env:NSSM_FALLBACK }

            $appDir  = $env:APP_DIR
            $svcName = $env:SERVICE_NAME
            $logDir  = Join-Path $appDir 'logs'

            # 1. Ensure target folders exist
            New-Item -ItemType Directory -Path $appDir -Force | Out-Null
            New-Item -ItemType Directory -Path $logDir -Force | Out-Null

            # 2. Stop existing service cleanly (if installed & running)
            $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
            if ($svc -and $svc.Status -ne 'Stopped') {
              Write-Host "Stopping service $svcName..."
              Stop-Service -Name $svcName -Force
              $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
            }

            # 3. Mirror server/ & public/ (preserving .env, logs/, and node_modules/)
            foreach ($folder in @('server', 'public')) {
              $dest = Join-Path $appDir $folder
              & robocopy $folder $dest /MIR /NFL /NDL /NJH /NJS /NC /NS | Out-Null
              if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $folder (exit code $LASTEXITCODE)" }
            }
            foreach ($file in @('package.json', 'package-lock.json', 'README.md')) {
              if (Test-Path $file) {
                Copy-Item -Path $file -Destination (Join-Path $appDir $file) -Force
              }
            }
            $global:LASTEXITCODE = 0

            # 4. Install production dependencies inside target folder
            Push-Location $appDir
            try {
              & $npmExe ci --omit=dev
              if ($LASTEXITCODE -ne 0) { throw "Deploy npm ci failed with exit code $LASTEXITCODE" }
            } finally {
              Pop-Location
            }

            # 5. Render .env securely (UTF-8 without BOM)
            $dbPort = if ([string]::IsNullOrWhiteSpace($env:DB_PORT)) { '1433' } else { $env:DB_PORT.Trim() }
            $lines = @(
              "PORT=$env:APP_PORT",
              "DB_SERVER=$($env:DB_SERVER.Trim())",
              "DB_PORT=$dbPort",
              "DB_NAME=$($env:DB_NAME.Trim())",
              "DB_USER=$($env:DB_USER.Trim())",
              "DB_PASSWORD=$($env:DB_PASSWORD)",
              "GOOGLE_CALENDAR_API_KEY=$($env:GOOGLE_CALENDAR_API_KEY)",
              "GOOGLE_CALENDAR_ID=$($env:GOOGLE_CALENDAR_ID)"
            )
            if (-not [string]::IsNullOrWhiteSpace($env:GOOGLE_HOLIDAY_CALENDAR_ID)) {
              $lines += "GOOGLE_HOLIDAY_CALENDAR_ID=$($env:GOOGLE_HOLIDAY_CALENDAR_ID.Trim())"
            }

            $envPath = Join-Path $appDir '.env'
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText($envPath, ($lines -join "`n") + "`n", $utf8NoBom)

            $curSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            & icacls $envPath /inheritance:r /grant:r "*S-1-5-18:(F)" "*S-1-5-32-544:(F)" "*$($curSid):(F)" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "icacls failed with exit code $LASTEXITCODE" }
            Write-Host "Rendered $envPath securely (contents not logged)."

            # 6. Install or update NSSM Windows service
            $existing = Get-Service -Name $svcName -ErrorAction SilentlyContinue
            if (-not $existing) {
              & $nssmExe install $svcName $nodeExe 'server\\index.js'
              if ($LASTEXITCODE -ne 0) { throw "nssm install failed with exit code $LASTEXITCODE" }
            } else {
              & $nssmExe set $svcName Application $nodeExe
              & $nssmExe set $svcName AppParameters 'server\\index.js'
            }

            & $nssmExe set $svcName AppDirectory $appDir
            & $nssmExe set $svcName DisplayName 'Dinesh Exports Single Line Status Dashboard'
            & $nssmExe set $svcName Description 'Strict Read-Only Textile OTD & Department Dashboard (Node.js/Express)'
            & $nssmExe set $svcName Start SERVICE_AUTO_START
            & $nssmExe set $svcName AppStdout (Join-Path $logDir 'stdout.log')
            & $nssmExe set $svcName AppStderr (Join-Path $logDir 'stderr.log')
            & $nssmExe set $svcName AppStdoutCreationDisposition 4
            & $nssmExe set $svcName AppStderrCreationDisposition 4
            & $nssmExe set $svcName AppRotateFiles 1
            & $nssmExe set $svcName AppRotateOnline 1
            & $nssmExe set $svcName AppRotateBytes 10485760
            & $nssmExe set $svcName AppExit Default Restart
            & $nssmExe set $svcName AppRestartDelay 5000

            Start-Service -Name $svcName
            Write-Host "Service $svcName started."
          '''
        }
      }
    }

    stage('Health Check') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $url = "http://127.0.0.1:$env:APP_PORT/api/health"
          $healthy = $false
          for ($i = 1; $i -le 15; $i++) {
            try {
              $res = Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 5
              if ($res.status -eq 'healthy' -and $res.database -eq 'connected' -and $res.mode -eq 'STRICT_READ_ONLY') {
                Write-Host "Health OK (attempt $i): $($res | ConvertTo-Json -Compress)"
                $healthy = $true
                break
              }
            } catch {
              Write-Host "Attempt $i waiting for $url..."
            }
            Start-Sleep -Seconds 3
          }

          if (-not $healthy) {
            $errLog = Join-Path $env:APP_DIR 'logs\\stderr.log'
            if (Test-Path $errLog) {
              Write-Host '=== Last 40 lines of stderr.log ==='
              Get-Content $errLog -Tail 40
            }
            throw "Health check failed at $url"
          }
        '''
      }
    }
  }

  post {
    success {
      echo 'Deploy succeeded! Dashboard is healthy in STRICT_READ_ONLY mode on port 5050.'
    }
    failure {
      echo 'Pipeline failed — check the console output and C:\\Apps\\Single_Line_Status\\logs\\stderr.log.'
    }
  }
}
