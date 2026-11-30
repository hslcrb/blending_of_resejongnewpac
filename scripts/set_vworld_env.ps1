param([string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$window = New-Object Windows.Window
$window.Title = 'VWorld API - local secret input'
$window.Width = 520
$window.Height = 310
$window.WindowStartupLocation = 'CenterScreen'
$window.ResizeMode = 'NoResize'
$window.Topmost = $true
$stack = New-Object Windows.Controls.StackPanel
$stack.Margin = '24'
$window.Content = $stack
$label = New-Object Windows.Controls.TextBlock
$label.Text = "VWorld API key (saved only to this project's .env)"
$label.Margin = '0,0,0,10'
$stack.Children.Add($label) | Out-Null
$password = New-Object Windows.Controls.PasswordBox
$password.Height = 32
$stack.Children.Add($password) | Out-Null
$domainLabel = New-Object Windows.Controls.TextBlock
$domainLabel.Text = 'Registered service URL / domain'
$domainLabel.Margin = '0,16,0,6'
$stack.Children.Add($domainLabel) | Out-Null
$domain = New-Object Windows.Controls.TextBox
$domain.Text = 'http://localhost'
$domain.Height = 30
$stack.Children.Add($domain) | Out-Null
$existingEnv = Join-Path $ProjectRoot '.env'
if (Test-Path -LiteralPath $existingEnv) {
    foreach ($line in [IO.File]::ReadAllLines($existingEnv)) {
        if ($line.StartsWith('VWORLD_API_KEY=')) { $password.Password = $line.Substring(15) }
        if ($line.StartsWith('VWORLD_DOMAIN=')) { $domain.Text = $line.Substring(14) }
    }
}
$status = New-Object Windows.Controls.TextBlock
$status.Margin = '0,10,0,6'
$stack.Children.Add($status) | Out-Null
$save = New-Object Windows.Controls.Button
$save.Content = 'Save locally'
$save.Height = 34
$stack.Children.Add($save) | Out-Null
$save.Add_Click({
    $secretValue = $password.Password.Trim()
    $domainValue = $domain.Text.Trim()
    if ($secretValue -notmatch '^[A-Za-z0-9_-]{10,200}$' -or $domainValue -match '[\r\n"'']') {
        $status.Text = 'Please check the key and domain.'
        return
    }
    $envPath = Join-Path $ProjectRoot '.env'
    $lines = @()
    if (Test-Path -LiteralPath $envPath) {
        $lines = @(Get-Content -LiteralPath $envPath | Where-Object { $_ -notmatch '^VWORLD_(API_KEY|DOMAIN)=' })
    }
    $lines += "VWORLD_API_KEY=$secretValue"
    $lines += "VWORLD_DOMAIN=$domainValue"
    [IO.File]::WriteAllLines($envPath, $lines, (New-Object Text.UTF8Encoding($false)))
    $password.Clear()
    $secretValue = $null
    $window.DialogResult = $true
    $window.Close()
})
$window.Add_ContentRendered({$password.Focus() | Out-Null})
$null = $window.ShowDialog()
