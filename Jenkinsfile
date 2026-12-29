pipeline {
  agent any

  options {
    disableConcurrentBuilds()
    timestamps()
    timeout(time: 15, unit: 'MINUTES')
  }

  triggers {
    // Poll GitHub every 1 minute (local Jenkins cannot receive GitHub webhooks directly)
    pollSCM('* * * * *')
  }

  environment {
    TARGET_HOST   = '192.168.1.251'
    APP_DIR       = 'C:\\erp\\single_line_status'
    PM2_NAME      = 'Single_Line_Status'
    PM2_HOME      = 'C:\\Users\\Senthil\\.pm2'
    PM2_CMD       = 'C:\\Users\\Senthil\\AppData\\Roaming\\npm\\pm2.cmd'
    APP_PORT      = '5050'
    NODE_FALLBACK = 'C:\\Program Files\\nodejs\\node.exe'
    NPM_FALLBACK  = 'C:\\Program Files\\nodejs\\npm.cmd'
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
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

    stage('Package Release') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $stageDir = Join-Path $env:WORKSPACE '_release_stage'
          $zipPath  = Join-Path $env:WORKSPACE 'release.zip'

          if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
          if (Test-Path $zipPath)  { Remove-Item $zipPath -Force }
          New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

          foreach ($folder in @('server', 'public')) {
            $dest = Join-Path $stageDir $folder
            & robocopy $folder $dest /MIR /NFL /NDL /NJH /NJS /NC /NS | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "robocopy staging failed for $folder (exit code $LASTEXITCODE)" }
          }
          foreach ($file in @('package.json', 'package-lock.json', 'README.md')) {
            if (Test-Path $file) {
              Copy-Item -Path $file -Destination (Join-Path $stageDir $file) -Force
            }
          }
          $global:LASTEXITCODE = 0

          Compress-Archive -Path (Join-Path $stageDir '*') -DestinationPath $zipPath -Force
          Remove-Item $stageDir -Recurse -Force
          $sizeMB = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
          Write-Host "Created release.zip ($sizeMB MB)."
        '''
      }
    }

    stage('Deploy to 192.168.1.251 (PM2)') {
      steps {
        withCredentials([
          usernamePassword(credentialsId: 'winrm-251', usernameVariable: 'WINRM_USER', passwordVariable: 'WINRM_PASS')
        ]) {
          powershell '''
            $ErrorActionPreference = 'Stop'
            $targetHost  = $env:TARGET_HOST
            $appDir      = $env:APP_DIR
            $pm2Name     = $env:PM2_NAME
            $pm2Home     = $env:PM2_HOME
            $pm2Cmd      = $env:PM2_CMD
            $appPort     = [int]$env:APP_PORT
            $localZip    = Join-Path $env:WORKSPACE 'release.zip'
            $remoteTmp   = 'C:\\Temp\\single_line_status_deploy'
            $remoteZip   = Join-Path $remoteTmp 'release.zip'
            $remoteStage = Join-Path $remoteTmp 'extracted'

            $secPass = ConvertTo-SecureString $env:WINRM_PASS -AsPlainText -Force
            Write-Host "Jenkins running as: $([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)"

            $rawUser = $env:WINRM_USER.Trim()
            $candidates = @()
            if ($rawUser.Contains([char]92) -or $rawUser.Contains('@')) {
              $candidates += $rawUser
            } else {
              $candidates += "win2019\\$rawUser"
              $candidates += "$targetHost\\$rawUser"
              $candidates += $rawUser
            }

            $session = $null
            $lastErr = $null
            foreach ($u in $candidates) {
              try {
                Write-Host "Trying WinRM Negotiate as '$u' -> $targetHost ..."
                $cred = New-Object System.Management.Automation.PSCredential ($u, $secPass)
                $session = New-PSSession -ComputerName $targetHost -Credential $cred -Authentication Negotiate -ErrorAction Stop
                Write-Host "Connected via WinRM as '$u'!"
                break
              } catch {
                $lastErr = $_
                Write-Host "Failed as '$u': $($_.Exception.Message)"
              }
            }
            if (-not $session) {
              throw $lastErr
            }
            try {
              # 1. Verify target directory safely before modifying anything
              Invoke-Command -Session $session -ScriptBlock {
                param($appDir, $pm2Cmd, $remoteTmp, $remoteStage)
                $ErrorActionPreference = 'Stop'
                if (-not (Test-Path (Join-Path $appDir 'server\\index.js'))) {
                  throw "Safety stop: $appDir\\server\\index.js not found on target server! Nothing was modified."
                }
                if (-not (Test-Path $pm2Cmd)) {
                  $found = Get-Command pm2.cmd -ErrorAction SilentlyContinue
                  if (-not $found) { throw "pm2.cmd not found at $pm2Cmd or in PATH." }
                }
                if (-not (Test-Path $remoteTmp)) {
                  New-Item -ItemType Directory -Path $remoteTmp -Force | Out-Null
                }
                if (Test-Path $remoteStage) {
                  Remove-Item $remoteStage -Recurse -Force
                }
              } -ArgumentList $appDir, $pm2Cmd, $remoteTmp, $remoteStage

              # 2. Upload release.zip to 192.168.1.251
              Write-Host "Uploading release.zip to $targetHost..."
              Copy-Item -Path $localZip -Destination $remoteZip -ToSession $session -Force

              # 3. Extract, sync code (keeping .env, logs, node_modules), npm ci only if lockfile changed, restart ONLY single_line_status
              Invoke-Command -Session $session -ScriptBlock {
                param($appDir, $pm2Name, $pm2Home, $pm2Cmd, $appPort, $remoteZip, $remoteStage)
                $ErrorActionPreference = 'Stop'
                $env:PM2_HOME = $pm2Home

                if (-not (Test-Path $pm2Cmd)) {
                  $pm2Cmd = (Get-Command pm2.cmd).Source
                }
                $npmCmdObj = Get-Command npm.cmd -ErrorAction SilentlyContinue
                $npmExe = if ($npmCmdObj) { $npmCmdObj.Source } else { 'C:\\Program Files\\nodejs\\npm.cmd' }

                Expand-Archive -Path $remoteZip -DestinationPath $remoteStage -Force

                # Compare package-lock.json hash to avoid unnecessary npm ci
                $oldLock = Join-Path $appDir 'package-lock.json'
                $newLock = Join-Path $remoteStage 'package-lock.json'
                $depsChanged = $true
                if ((Test-Path $oldLock) -and (Test-Path $newLock) -and (Test-Path (Join-Path $appDir 'node_modules'))) {
                  $oldHash = (Get-FileHash -Path $oldLock -Algorithm SHA256).Hash
                  $newHash = (Get-FileHash -Path $newLock -Algorithm SHA256).Hash
                  $depsChanged = ($oldHash -ne $newHash)
                }

                # Sync server/ & public/ (existing .env and logs/ are NEVER touched)
                foreach ($folder in @('server', 'public')) {
                  $src  = Join-Path $remoteStage $folder
                  $dest = Join-Path $appDir $folder
                  & robocopy $src $dest /MIR /NFL /NDL /NJH /NJS /NC /NS | Out-Null
                  if ($LASTEXITCODE -ge 8) { throw "Remote robocopy failed for $folder (exit code $LASTEXITCODE)" }
                }
                foreach ($file in @('package.json', 'package-lock.json', 'README.md')) {
                  $srcFile = Join-Path $remoteStage $file
                  if (Test-Path $srcFile) {
                    Copy-Item -Path $srcFile -Destination (Join-Path $appDir $file) -Force
                  }
                }
                $global:LASTEXITCODE = 0

                if ($depsChanged) {
                  Write-Host 'package-lock.json changed — running npm ci --omit=dev...'
                  Push-Location $appDir
                  try {
                    & $npmExe ci --omit=dev
                    if ($LASTEXITCODE -ne 0) { throw "Remote npm ci failed with exit code $LASTEXITCODE" }
                  } finally {
                    Pop-Location
                  }
                } else {
                  Write-Host 'package-lock.json unchanged — skipping npm ci.'
                }

                $entryScript = (Join-Path $appDir 'server\\index.js').Replace('/', '\\').ToLowerInvariant()
                $nodeCmdObj = Get-Command node.exe -ErrorAction SilentlyContinue
                $nodeExe = if ($nodeCmdObj) { $nodeCmdObj.Source } else { 'C:\\Program Files\\nodejs\\node.exe' }

                # Use pm2 pid + Node.js JSON parsing (avoids PS 5.1 ConvertFrom-Json crash on duplicate Windows env keys like Path/PATH)
                $actualName = $null
                $pidOut = ((& $pm2Cmd pid $pm2Name 2>$null) -join '').Trim()
                $global:LASTEXITCODE = 0
                if ($pidOut -match '^\\d+$') {
                  $actualName = $pm2Name
                } else {
                  $rawJlist = (& $pm2Cmd jlist 2>$null | Out-String)
                  $global:LASTEXITCODE = 0
                  $jStart = $rawJlist.IndexOf('[')
                  $jEnd   = $rawJlist.LastIndexOf(']')
                  if ($jStart -ge 0 -and $jEnd -gt $jStart -and (Test-Path $nodeExe)) {
                    $tmpJson = Join-Path ([System.IO.Path]::GetTempPath()) 'sls_pm2_jlist.json'
                    [System.IO.File]::WriteAllText($tmpJson, $rawJlist.Substring($jStart, $jEnd - $jStart + 1), (New-Object System.Text.UTF8Encoding $false))
                    $foundName = (& $nodeExe -e "const fs=require('fs'),bs=String.fromCharCode(92);const list=JSON.parse(fs.readFileSync(process.argv[1],'utf8').trim());const want=process.argv[2].toLowerCase();const entry=process.argv[3];const hit=list.find(p=>String(p.name||'').toLowerCase()===want)||list.find(p=>p.pm2_env&&String(p.pm2_env.pm_exec_path||'').split('/').join(bs).toLowerCase()===entry);if(hit)console.log(hit.name);" $tmpJson $pm2Name $entryScript 2>$null | Out-String).Trim()
                    $global:LASTEXITCODE = 0
                    Remove-Item $tmpJson -Force -ErrorAction SilentlyContinue
                    if ($foundName) { $actualName = $foundName }
                  }
                }

                if ($actualName) {
                  Write-Host "Restarting ONLY PM2 app '$actualName' (other apps untouched)..."
                  & $pm2Cmd restart $actualName --update-env
                  if ($LASTEXITCODE -ne 0) { throw "pm2 restart $actualName failed with exit code $LASTEXITCODE" }
                } else {
                  Write-Host "PM2 app '$pm2Name' not found under PM2_HOME=$pm2Home."
                  Write-Host "Current PM2 processes under ${pm2Home}:"
                  & $pm2Cmd list
                  $global:LASTEXITCODE = 0

                  $portConn = Get-NetTCPConnection -LocalPort $appPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
                  if ($portConn) {
                    $owner = Get-Process -Id $portConn.OwningProcess -ErrorAction SilentlyContinue
                    throw "Port $appPort is already in use by PID $($portConn.OwningProcess) ($($owner.ProcessName)), not managed under PM2_HOME=$pm2Home. Check which PM2_HOME or service owns it - nothing else was touched."
                  }

                  Write-Host "Starting '$pm2Name' from $appDir\\server\\index.js..."
                  Push-Location $appDir
                  try {
                    & $pm2Cmd start 'server\\index.js' --name $pm2Name --cwd $appDir --update-env
                    if ($LASTEXITCODE -ne 0) { throw "pm2 start $pm2Name failed with exit code $LASTEXITCODE" }
                  } finally {
                    Pop-Location
                  }
                }
                & $pm2Cmd save | Out-Null
                $global:LASTEXITCODE = 0

                # Cleanup staging files on target server
                Remove-Item $remoteZip -Force -ErrorAction SilentlyContinue
                Remove-Item $remoteStage -Recurse -Force -ErrorAction SilentlyContinue
              } -ArgumentList $appDir, $pm2Name, $pm2Home, $pm2Cmd, $appPort, $remoteZip, $remoteStage
            } finally {
              Remove-PSSession $session -ErrorAction SilentlyContinue
              Remove-Item $localZip -Force -ErrorAction SilentlyContinue
            }
          '''
        }
      }
    }

    stage('Health Check (192.168.1.251)') {
      steps {
        powershell '''
          $ErrorActionPreference = 'Stop'
          $url = "http://$($env:TARGET_HOST):$($env:APP_PORT)/api/health"
          $healthy = $false
          for ($i = 1; $i -le 15; $i++) {
            try {
              $res = Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 5
              if ($res.status -eq 'healthy' -and $res.database -eq 'connected' -and $res.mode -eq 'STRICT_READ_ONLY') {
                Write-Host "Health OK on 192.168.1.251 (attempt $i): $($res | ConvertTo-Json -Compress)"
                $healthy = $true
                break
              }
            } catch {
              Write-Host "Attempt $i waiting for $url..."
            }
            Start-Sleep -Seconds 3
          }
          if (-not $healthy) {
            throw "Health check failed at $url"
          }
        '''
      }
    }
  }

  post {
    success {
      echo 'Auto-deploy to 192.168.1.251 (PM2: Single_Line_Status) succeeded and /api/health is healthy!'
    }
    failure {
      echo 'Deploy to 192.168.1.251 failed — check console output above.'
    }
  }
}
