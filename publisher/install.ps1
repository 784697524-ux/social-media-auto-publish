$ErrorActionPreference = 'Stop'
$url = 'https://studio.yingxu.art/publisher-assets/0.7.0/7bfa7eb921a5b6298e9994e0f006c39777a26bba65a07b6800f4387ba908009b/install-publisher.ps1'
$tmp = Join-Path $env:TEMP ('yingxu-install-' + [guid]::NewGuid().ToString('N') + '.ps1')
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmp
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $tmp).Hash.ToLowerInvariant() -ne '7bfa7eb921a5b6298e9994e0f006c39777a26bba65a07b6800f4387ba908009b') { throw 'installer checksum mismatch' }
& powershell -NoProfile -ExecutionPolicy Bypass -File $tmp @args
Remove-Item -Force $tmp
