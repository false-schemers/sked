# zip.ps1 - pack a folder into a new zip file, for `nmake /f NMAKEFILE package`
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File zip.ps1 <folder> <zip>
#
# Plain enough for the PowerShell 2 of Windows 7: tar.exe came with Windows 10
# 1803 and Compress-Archive with PowerShell 5. Where .NET 4.5 is not available
# to PowerShell, Explorer's "compressed folder" does the work (-Explorer
# forces that).
param([string]$Folder, [string]$Zip, [switch]$Explorer)
$ErrorActionPreference = 'Stop'

function Get-Files($dir) {
  Get-ChildItem $dir -Recurse -Force | Where-Object { -not $_.PSIsContainer }
}

function Write-WithDotNet($files, $root) {
  $archive = [IO.Compression.ZipFile]::Open($Zip, 'Create')
  try {
    foreach ($f in $files) {
      # the zip format wants "/"; older .NET versions would store "\"
      $name = $f.FullName.Substring($root.Length).TrimStart('\').Replace('\', '/')
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $name, 'Optimal')
    }
  } finally { $archive.Dispose() }
}

function Measure-ZipItems($shellFolder) {
  $n = 0
  foreach ($i in @($shellFolder.Items())) {
    if ($i.IsFolder) { $n += Measure-ZipItems $i.GetFolder } else { $n++ }
  }
  $n
}

function Write-WithExplorer($count) {
  [IO.File]::WriteAllBytes($Zip, [byte[]](@(80, 75, 5, 6) + @(0) * 18)) # an empty zip
  $shell = New-Object -ComObject Shell.Application
  $target = $shell.NameSpace($Zip)
  if (-not $target) { throw "Explorer cannot open $Zip" }
  $target.CopyHere($Folder, 1044) # no progress window, questions or error box
  # CopyHere returns at once: wait until all files are in and the zip is closed
  for ($t = 0; $t -lt 240; $t++) {
    Start-Sleep -Milliseconds 500
    try {
      [IO.File]::Open($Zip, 'Open', 'Read', 'None').Close()
      if ((Measure-ZipItems $shell.NameSpace($Zip)) -eq $count) { return }
    } catch { }
  }
  throw "Explorer did not finish writing $Zip"
}

try {
  $Folder = (Resolve-Path $Folder).ProviderPath
  $Zip = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Zip)
  if (Test-Path $Zip) { Remove-Item $Zip }
  $files = @(Get-Files $Folder)
  if (-not $Explorer) {
    try { Add-Type -AssemblyName System.IO.Compression.FileSystem } catch { $Explorer = $true }
  }
  if ($Explorer) { Write-WithExplorer $files.Count }
  else { Write-WithDotNet $files (Split-Path $Folder) }
} catch {
  Write-Host "Error: cannot write the zip file: $_"
  if ($Zip -and (Test-Path $Zip)) { Remove-Item $Zip -ErrorAction SilentlyContinue }
  exit 1
}
