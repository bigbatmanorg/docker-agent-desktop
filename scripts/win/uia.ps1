# UI Automation helpers for checks on the Windows lab machine: press buttons and fill fields of the
# Docker Agent window through its accessibility tree (no keyboard focus or mouse needed).
#   . C:\docker-agent-test\uia.ps1
#   $w = Get-AppWindow $proc.Id
#   Invoke-Named $w 'Save'; Set-Field $w 'baseUrl' 'http://...'; Test-Text $w 'Runtime ready'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$script:UIA = [System.Windows.Automation.AutomationElement]
$script:TS = [System.Windows.Automation.TreeScope]

function Get-AppWindow([int]$procId, [int]$sec = 30) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::ProcessIdProperty, $procId)
  for ($i = 0; $i -lt $sec * 2; $i++) {
    $w = $UIA::RootElement.FindFirst($TS::Children, $cond)
    if ($w) { return $w }
    Start-Sleep -Milliseconds 500
  }
  throw "no window for process $procId"
}

function Find-Named($w, [string]$name, [int]$sec = 10) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::NameProperty, $name)
  for ($i = 0; $i -lt $sec * 4; $i++) {
    $e = $w.FindFirst($TS::Descendants, $cond)
    if ($e) { return $e }
    Start-Sleep -Milliseconds 250
  }
  throw "element not found: $name"
}

# The first element with that name (or automation id) that supports the pattern; labels and text
# nodes with the same name are skipped.
function Find-WithPattern($w, $prop, [string]$value, $pattern, [int]$sec = 10) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($prop, $value)
  for ($i = 0; $i -lt $sec * 4; $i++) {
    foreach ($e in $w.FindAll($TS::Descendants, $cond)) {
      $pat = $null
      if ($e.TryGetCurrentPattern($pattern, [ref]$pat)) { return $pat }
    }
    Start-Sleep -Milliseconds 250
  }
  throw "no element $value with $($pattern.ProgrammaticName)"
}

# Buttons support Invoke; tabs (role=tab) support SelectionItem; buttons with aria-pressed support
# Toggle, buttons with aria-expanded ExpandCollapse instead.
function Invoke-Named($w, [string]$name, [int]$sec = 10) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($UIA::NameProperty, $name)
  for ($i = 0; $i -lt $sec * 4; $i++) {
    foreach ($e in $w.FindAll($TS::Descendants, $cond)) {
      $pat = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) { $pat.Invoke(); return "invoked: $name" }
      if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pat)) { $pat.Select(); return "selected: $name" }
      if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) { $pat.Toggle(); return "toggled: $name" }
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pat)) {
        if ($pat.Current.ExpandCollapseState -eq 'Collapsed') { $pat.Expand() } else { $pat.Collapse() }
        return "toggled: $name"
      }
    }
    Start-Sleep -Milliseconds 250
  }
  throw "no element $name to invoke"
}

function Set-Field($w, [string]$id, [string]$value) {
  (Find-WithPattern $w $UIA::AutomationIdProperty $id ([System.Windows.Automation.ValuePattern]::Pattern)).SetValue($value)
  "set: $id"
}

function Test-Text($w, [string]$text, [int]$sec = 30) {
  try { $null = Find-Named $w $text $sec; return $true } catch { return $false }
}

# The first element whose name starts with $prefix and supports Invoke (menu items, buttons with a
# keyboard hint in their name, ...).
function Invoke-Like($w, [string]$prefix, [int]$sec = 10) {
  for ($i = 0; $i -lt $sec * 4; $i++) {
    foreach ($e in $w.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
      $n = $e.Current.Name
      if ($n -and $n.StartsWith($prefix)) {
        $pat = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) { $pat.Invoke(); return "invoked: $($e.Current.Name)" }
      }
    }
    Start-Sleep -Milliseconds 250
  }
  throw "no invokable element starting with: $prefix"
}

# Sets the value of the first element with that name that supports Value (for example a textarea
# labelled with aria-label).
function Set-Named($w, [string]$name, [string]$value) {
  (Find-WithPattern $w $UIA::NameProperty $name ([System.Windows.Automation.ValuePattern]::Pattern)).SetValue($value)
  "set: $name"
}
