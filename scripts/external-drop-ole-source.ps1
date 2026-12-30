param([Parameter(Mandatory)][string]$File,[Parameter(Mandatory)][int]$X,[Parameter(Mandatory)][int]$Y)
# Independent same-session OLE source. No FileLane IPC or Explorer control.
$ErrorActionPreference = 'Stop'
$path = (Get-Item -LiteralPath $File).FullName
$run = [IO.Directory]::GetParent([IO.Path]::GetDirectoryName($path))
if ($run.Parent.FullName -ne ([IO.Path]::GetTempPath().TrimEnd('\')) -or
    $run.Name -notlike 'filelane-focus-acceptance-*' -or
    [IO.Path]::GetFileName($path) -notlike 'DROP-*.txt') { throw 'Not an isolated drop fixture' }
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class FixtureDpi {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
  [DllImport("user32.dll")] static extern System.IntPtr GetAncestor(System.IntPtr h, uint mode);
  [DllImport("user32.dll")] static extern System.IntPtr WindowFromPoint(Point p);
  public static System.IntPtr RootAt(int x,int y) { return GetAncestor(WindowFromPoint(new Point {X=x,Y=y}),2); }
  [DllImport("user32.dll",EntryPoint="SetWindowLongPtrW")] public static extern System.IntPtr SetWindowLongPtr(System.IntPtr hwnd,int index,System.IntPtr val);
  [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h,int show);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr hwnd, System.IntPtr after,int x,int y,int cx,int cy,uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h,out uint pid);
}
'@
[void][FixtureDpi]::SetThreadDpiAwarenessContext([IntPtr](-4))
$form = New-Object Windows.Forms.Form
$form.Text = 'FileLane isolated OLE source'
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.Location = New-Object Drawing.Point($X,$Y)
$form.ClientSize = New-Object Drawing.Size(132,54)
$form.TopMost = $true
$form.ShowInTaskbar = $false
$label = New-Object Windows.Forms.Label
$label.Dock = 'Fill'
$label.TextAlign = 'MiddleCenter'
$label.BackColor = [Drawing.Color]::LightBlue
$label.Text = 'DRAG THIS FILE'
$form.Controls.Add($label)
# OLE is forbidden from dropping anywhere except the already verified target app,
# even if the desktop user overrides the mouse or switches windows mid-gesture.
$allowedTarget = [FixtureDpi]::RootAt(($X+230),($Y+26))
[uint32]$destPid = 0
[void][FixtureDpi]::GetWindowThreadProcessId($allowedTarget, [ref]$destPid)
if ($destPid -eq 0 -or (Get-Process -Id $destPid).ProcessName -ne 'filelane') {throw 'Target is not FileLane; OLE source canceled'}
$label.Add_QueryContinueDrag({
    param($sender,$ev)
    if ($script:commandDrag) {
        $pt = [Windows.Forms.Cursor]::Position
        if ($ev.EscapePressed -or $script:commandClock.Elapsed.TotalSeconds -gt 12 -or
            [FixtureDpi]::RootAt($pt.X,$pt.Y) -ne $allowedTarget) { $ev.Action=[Windows.Forms.DragAction]::Cancel }
        elseif ([IO.File]::Exists($path+'.release')) { $ev.Action=[Windows.Forms.DragAction]::Drop }
        else { $ev.Action=[Windows.Forms.DragAction]::Continue }
        return
    }
    if ($ev.Action -eq [Windows.Forms.DragAction]::Drop) {
        $pt = [Windows.Forms.Cursor]::Position
        if ([FixtureDpi]::RootAt($pt.X,$pt.Y) -ne $allowedTarget) { $ev.Action = [Windows.Forms.DragAction]::Cancel }
    }
})
$label.Add_MouseDown({
    param($sender,$ev)
    if ($ev.Button -ne [Windows.Forms.MouseButtons]::Left) { return }
    $payload = New-Object Windows.Forms.DataObject
    $payload.SetData([Windows.Forms.DataFormats]::FileDrop, $true, [string[]]@($path))
    $effect = $label.DoDragDrop($payload,[Windows.Forms.DragDropEffects]::Copy)
    Write-Output ("OLE_RESULT " + $effect) | Out-Host
    $form.Close()
})
# Keyboard-accessible/command-initiated path for hosts that won't put the fixture
# in front. Still a REAL OLE DoDragDrop into WebView2, never an IPC/DOM event.
# The test moves the true pointer inside the verified target; only our DropSource's
# release condition differs from the normal mouse-down/up path.
$timer=New-Object Windows.Forms.Timer
$timer.Interval=55
$timer.Add_Tick({
    if (-not [IO.File]::Exists($path+'.arm')) { return }
    $timer.Stop()
    $script:commandDrag=$true
    $script:commandClock=[Diagnostics.Stopwatch]::StartNew()
    $payload=New-Object Windows.Forms.DataObject
    $payload.SetData([Windows.Forms.DataFormats]::FileDrop,$true,[string[]]@($path))
    [IO.File]::WriteAllText($path+'.started','actual-DoDragDrop')
    $effect=$label.DoDragDrop($payload,[Windows.Forms.DragDropEffects]::Copy)
    Write-Output ('OLE_RESULT '+$effect) | Out-Host
    $form.Close()
})
$form.Add_Shown({
    # Owned popup remains above only this private test window without stealing foreground.
    [void][FixtureDpi]::SetWindowLongPtr($form.Handle,-8,$allowedTarget)
    [void][FixtureDpi]::ShowWindow($form.Handle,8)
    [void][FixtureDpi]::SetWindowPos($form.Handle,[IntPtr](-1),$X,$Y,132,54,0x50)
    $form.Activate()
    $timer.Start()
    $marker = $path + '.source-ready'
    $info = @{ pid=$PID; hwnd=$form.Handle.ToInt64() }
    [IO.File]::WriteAllText($marker,($info | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
})
try { [Windows.Forms.Application]::Run($form) } finally { $form.Dispose() }
