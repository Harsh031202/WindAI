# A window for the tests to click and type in, so that they stay out of the user's apps.
# Writes one line per event into the file, and closes by itself.
param([Parameter(Mandatory)][string]$Log, [int]$Seconds = 60, [switch]$Frozen, [int]$X = 200, [int]$Y = 200, [string]$Title = 'WindAI stand-in')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Win -Name Dpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(System.IntPtr c);'
[void][Win.Dpi]::SetProcessDpiAwarenessContext([IntPtr]-4)
$script:log = $Log
# Without a mark at the start, and no error for half of an emoji.
$script:utf8 = New-Object Text.UTF8Encoding $false, $false
function Add-Line($line) { [IO.File]::AppendAllText($script:log, "$line`n", $script:utf8) }

$form = New-Object Windows.Forms.Form -Property @{ Text = $Title; StartPosition = 'Manual'; Left = $X; Top = $Y; Width = 460; Height = 420; TopMost = $true; KeyPreview = $true }
$file = New-Object Windows.Forms.MenuItem 'File'
$saveAs = New-Object Windows.Forms.MenuItem 'Save as'
$saveAs.add_Click({ Add-Line 'click Save as' })
$save = New-Object Windows.Forms.MenuItem 'Save'
$save.add_Click({ Add-Line 'click menu Save' })
[void]$file.MenuItems.Add($save)
[void]$file.MenuItems.Add($saveAs)
$form.Menu = New-Object Windows.Forms.MainMenu
[void]$form.Menu.MenuItems.Add($file)
$form.add_MenuStart({ Add-Line 'menu open' })
$form.add_MenuComplete({ Add-Line 'menu closed' })

$top = 10
foreach ($name in 'Send', 'Save', 'Reply', 'Reply') {
  $button = New-Object Windows.Forms.Button -Property @{ Text = $name; Left = 10; Top = $top; Width = 120; Height = 34 }
  $button.add_MouseUp({ param($b, $e) Add-Line "$(if ($e.Button -eq 'Right') { 'right-click' } else { 'click' }) $($b.Text) $($b.Top)" })
  $form.Controls.Add($button); $top += 44
}
$check = New-Object Windows.Forms.CheckBox -Property @{ Text = 'Remember me'; Left = 10; Top = $top; Width = 180 }
$check.add_CheckedChanged({ Add-Line "tick $($check.Checked)" })
$form.Controls.Add($check)
$top = 10
foreach ($name in 'Message', 'Search', 'Password') {
  $box = New-Object Windows.Forms.TextBox -Property @{ AccessibleName = $name; Name = $name; Left = 200; Top = $top; Width = 220; UseSystemPasswordChar = ($name -eq 'Password') }
  $box.add_TextChanged({ param($b) Add-Line "text $($b.Name) $($b.Text)" })
  $box.add_KeyDown({ param($b, $e) Add-Line "key $($b.Name) $($e.KeyCode)" })
  $form.Controls.Add($box); $top += 44
}
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = $Seconds * 1000 }
$timer.add_Tick({ $form.Close() })
$timer.Start()
$form.add_Shown({
  $form.Activate()
  Add-Line "ready $($form.Handle)"
  if ($Frozen) { [Threading.Thread]::Sleep($Seconds * 1000); $form.Close() }
})
[void]$form.ShowDialog()
Add-Line 'closed'
