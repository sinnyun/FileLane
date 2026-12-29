$ErrorActionPreference = 'Stop'

# This payload is embedded in a single CMD. It refuses ambiguous or redirected files
# rather than expanding the scope of administrator permissions.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

public static class FileLaneRecovery
{
    private const uint READ_ATTRIBUTES = 0x80, READ_CONTROL = 0x20000, WRITE_DAC = 0x40000;
    private const uint GENERIC_READ = 0x80000000;
    private const uint FILE_MASK = 0x10116, DIRECTORY_MASK = 0x40;
    private const uint GENERIC_ALL_OR_WRITE = 0x50000000;
    private const uint REPARSE_POINT = 0x400, DIRECTORY = 0x10;
    private const uint DACL_SECURITY_INFORMATION = 4, SE_FILE_OBJECT = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

    [DllImport("advapi32.dll")]
    private static extern uint GetSecurityInfo(SafeFileHandle handle, uint kind, uint information,
        IntPtr owner, IntPtr group, out IntPtr dacl, IntPtr sacl, out IntPtr descriptor);

    [DllImport("advapi32.dll")]
    private static extern uint SetSecurityInfo(SafeFileHandle handle, uint kind, uint information,
        IntPtr owner, IntPtr group, byte[] dacl, IntPtr sacl);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr ptr);

    // Do not operate on UNC, device paths, volume aliases expressed as directories, or ADS.
    public static string LocalPath(string path)
    {
        if (String.IsNullOrEmpty(path) || path.Length < 3 || !Char.IsLetter(path[0]) ||
            path[1] != ':' || path[2] != '\\' || path.IndexOf(':', 2) >= 0 ||
            path.IndexOfAny(new char[] {'*', '?', '/', '\0'}) >= 0)
            throw new IOException("只支持普通本地 NTFS 盘符路径。");
        string full = Path.GetFullPath(path);
        string root = Path.GetPathRoot(full);
        var drive = new DriveInfo(root);
        if ((drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable) ||
            !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
            throw new IOException("不是受支持的本地 NTFS 磁盘。");
        return full;
    }

    public sealed class PinnedPath : IDisposable
    {
        internal readonly List<SafeFileHandle> Handles = new List<SafeFileHandle>();
        internal SafeFileHandle Leaf { get { return Handles[Handles.Count - 1]; } }
        public void Dispose()
        {
            for (int i = Handles.Count - 1; i >= 0; --i) Handles[i].Dispose();
        }
    }

    private static void OpenPart(PinnedPath pins, string path, bool directory, uint access)
    {
        // Open the object itself, never follow a leaf reparse point. Omitting DELETE share
        // keeps the inspected ancestor and leaf names pinned during the recovery operation.
        var handle = CreateFileW(path, access, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (handle.IsInvalid) {
            int error = Marshal.GetLastWin32Error();
            handle.Dispose();
            throw new Win32Exception(error);
        }
        pins.Handles.Add(handle);
        FileInfo info;
        if (!GetFileInformationByHandle(handle, out info))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        if ((info.Attributes & REPARSE_POINT) != 0)
            throw new IOException("独立恢复不跟随链接、云占位或其他重解析点，请在 FileLane 中核验后操作。");
        if (((info.Attributes & DIRECTORY) != 0) != directory)
            throw new IOException("路径对象类型与归档清单不符。");
        if (!directory && info.Links != 1)
            throw new IOException("文件有硬链接或链接数未知，已保留 ACL。");
    }

    private static PinnedPath OpenChain(string path, bool directory, uint leafAccess)
    {
        string full = LocalPath(path);
        string current = Path.GetPathRoot(full);
        string[] parts = full.Substring(current.Length).Split(new char[] {'\\'}, StringSplitOptions.RemoveEmptyEntries);
        var pins = new PinnedPath();
        try {
            OpenPart(pins, current, true, READ_ATTRIBUTES | (parts.Length == 0 ? leafAccess : 0));
            for (int i = 0; i < parts.Length; ++i) {
                current = Path.Combine(current, parts[i]);
                bool last = i == parts.Length - 1;
                OpenPart(pins, current, !last || directory, READ_ATTRIBUTES | (last ? leafAccess : 0));
            }
            return pins;
        } catch {
            pins.Dispose();
            throw;
        }
    }

    public static PinnedPath PinDirectory(string path) { return OpenChain(path, true, 0); }

    public static string ReadCatalog(string path)
    {
        try {
            using (var pins = OpenChain(path, false, GENERIC_READ))
            using (var stream = new FileStream(pins.Leaf, FileAccess.Read)) {
                if (stream.Length > 64L * 1024 * 1024)
                    throw new IOException("清单超过独立恢复安全读取上限。");
                using (var reader = new StreamReader(stream)) return reader.ReadToEnd();
            }
        } catch (Win32Exception e) {
            if (e.NativeErrorCode == 2 || e.NativeErrorCode == 3) return null;
            throw;
        }
    }

    private static RawAcl ReadDacl(SafeFileHandle handle)
    {
        IntPtr dacl, descriptor;
        uint error = GetSecurityInfo(handle, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            IntPtr.Zero, IntPtr.Zero, out dacl, IntPtr.Zero, out descriptor);
        try {
            if (error != 0) throw new Win32Exception((int)error);
            if (dacl == IntPtr.Zero) return null;
            int size = (ushort)Marshal.ReadInt16(dacl, 2);
            if (size < 8) throw new IOException("无法校验原 ACL。");
            byte[] bytes = new byte[size];
            Marshal.Copy(dacl, bytes, 0, size);
            return new RawAcl(bytes, 0);
        } finally { if (descriptor != IntPtr.Zero) LocalFree(descriptor); }
    }

    private static byte[] AclBytes(RawAcl acl)
    {
        if (acl == null) return null;
        byte[] bytes = new byte[acl.BinaryLength];
        acl.GetBinaryForm(bytes, 0);
        return bytes;
    }

    private static bool SameAcl(RawAcl left, RawAcl right)
    {
        byte[] a = AclBytes(left), b = AclBytes(right);
        if (a == null || b == null) return a == b;
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; ++i) if (a[i] != b[i]) return false;
        return true;
    }

    private static int FindExact(RawAcl acl, uint expected)
    {
        int found = -1;
        if (acl == null) return found;
        for (int i = 0; i < acl.Count; ++i) {
            GenericAce raw = acl[i];
            var ace = raw as QualifiedAce;
            if (ace == null) {
                // An opaque entry cannot safely be classified by this independent tool.
                if (!(raw is KnownAce)) throw new IOException("ACL 包含无法识别的条目，已保留。");
                continue;
            }
            if (ace.AceQualifier != AceQualifier.AccessDenied ||
                ace.SecurityIdentifier.Value != "S-1-1-0") continue;
            if (!(ace is CommonAce) || ace.AceType != AceType.AccessDenied || ace.IsCallback)
                throw new IOException("ACL 包含无法区分来源的对象或条件拒绝规则，已保留。");
            uint mask = unchecked((uint)ace.AccessMask);
            if ((mask & (expected | GENERIC_ALL_OR_WRITE)) == 0) continue;
            if (mask != expected || ace.AceFlags != AceFlags.None || found >= 0)
                throw new IOException("ACL 拒绝规则包含额外权限、继承或重复条目，不能安全解除。");
            found = i;
        }
        return found;
    }

    public static bool Inspect(string path, bool directory)
    {
        using (var pins = OpenChain(path, directory, READ_CONTROL))
            return FindExact(ReadDacl(pins.Leaf), directory ? DIRECTORY_MASK : FILE_MASK) >= 0;
    }

    public static bool UnlockExact(string path, bool directory)
    {
        uint expected = directory ? DIRECTORY_MASK : FILE_MASK;
        using (var readPins = OpenChain(path, directory, READ_CONTROL)) {
            if (FindExact(ReadDacl(readPins.Leaf), expected) < 0) return false;
            using (var pins = OpenChain(path, directory, READ_CONTROL | WRITE_DAC)) {
                RawAcl acl = ReadDacl(pins.Leaf);
                int index = FindExact(acl, expected);
                if (index < 0) return false;
                // Remove only the single precise, explicit, non-inherited ACE. Never remove
                // all Everyone deny entries, reset permissions, take ownership, or grant rights.
                acl.RemoveAce(index);
                uint error = SetSecurityInfo(pins.Leaf, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
                    IntPtr.Zero, IntPtr.Zero, AclBytes(acl), IntPtr.Zero);
                if (error != 0) throw new Win32Exception((int)error);
                RawAcl actual = ReadDacl(pins.Leaf);
                if (FindExact(actual, expected) >= 0 || !SameAcl(acl, actual))
                    throw new IOException("ACL 写回后的校验结果不一致；尚不能视为已解锁。");
                return true;
            }
        }
    }

    private static CommonAce Deny(AceFlags flags, uint mask)
    {
        return new CommonAce(flags, AceQualifier.AccessDenied, unchecked((int)mask),
            new SecurityIdentifier("S-1-1-0"), false, null);
    }

    private static void MustRefuse(RawAcl acl, uint mask)
    {
        try { FindExact(acl, mask); }
        catch (IOException) { return; }
        throw new Exception("应拒绝的 ACL 未被拒绝。");
    }

    // Synthetic in-memory ACLs only; does not call any filesystem ACL API.
    public static string SelfTest()
    {
        var acl = new RawAcl(2, 3);
        acl.InsertAce(0, Deny(AceFlags.None, 0x80));
        acl.InsertAce(1, Deny(AceFlags.None, FILE_MASK));
        if (FindExact(acl, FILE_MASK) != 1) throw new Exception("精确规则未找到。");
        acl.RemoveAce(1);
        if (FindExact(acl, FILE_MASK) != -1 || acl.Count != 1)
            throw new Exception("额外拒绝规则未保留。");
        acl.InsertAce(1, Deny(AceFlags.Inherited, FILE_MASK));
        MustRefuse(acl, FILE_MASK);
        acl.RemoveAce(1);
        acl.InsertAce(1, Deny(AceFlags.None, FILE_MASK | 0x80));
        MustRefuse(acl, FILE_MASK);
        acl.RemoveAce(1);
        acl.InsertAce(1, Deny(AceFlags.None, FILE_MASK));
        acl.InsertAce(2, Deny(AceFlags.None, FILE_MASK));
        MustRefuse(acl, FILE_MASK);
        acl.RemoveAce(2);
        acl.RemoveAce(1);
        acl.InsertAce(1, Deny(AceFlags.None, 0x40000000));
        MustRefuse(acl, FILE_MASK);
        var dir = new RawAcl(2, 1);
        dir.InsertAce(0, Deny(AceFlags.None, DIRECTORY_MASK));
        if (FindExact(dir, DIRECTORY_MASK) != 0) throw new Exception("目录规则未找到。");
        return "PASS: synthetic exact, non-overlap, inherited, mixed, duplicate, generic, directory ACL cases";
    }
}
'@

if ($env:FILELANE_RECOVERY_TARGET -eq '--self-test') {
    Write-Host ([FileLaneRecovery]::SelfTest())
    exit 0
}

try {
    $hex = '__LIBRARY_HEX__'
    $bytes = [byte[]]@([regex]::Matches($hex, '..') | ForEach-Object { [Convert]::ToByte($_.Value, 16) })
    $target = if ($env:FILELANE_RECOVERY_TARGET) { $env:FILELANE_RECOVERY_TARGET } else { [Text.Encoding]::UTF8.GetString($bytes) }
    $library = [FileLaneRecovery]::LocalPath($target)
    $libraryPin = [FileLaneRecovery]::PinDirectory($library)
    try {
        Write-Host 'FileLane 归档防删锁独立恢复工具'
        Write-Host "项目库：$library"
        Write-Host '只恢复可核验清单中精确匹配历史 FileLane 锁的权限；相同第三方签名无法区分。'
        Write-Host '请停止 FileLane、同步工具和其他权限编辑操作。云占位、链接、硬链接、歧义权限将保留。'
        if ((Read-Host '确认恢复此项目库？请键入 YES 继续') -cne 'YES') {
            Write-Host '已取消，未修改权限。'
            exit 2
        }
        $done = 0; $skipped = 0; $changed = 0
        foreach ($project in [IO.Directory]::GetDirectories($library)) {
            if ([IO.Path]::GetFileName($project).StartsWith('.')) { continue }
            $projectPin = $null
            try {
                $projectPin = [FileLaneRecovery]::PinDirectory($project)
                $overlayText = [FileLaneRecovery]::ReadCatalog([IO.Path]::Combine($project, '.filelane', 'archive.json'))
                $originalText = [FileLaneRecovery]::ReadCatalog([IO.Path]::Combine($project, '.folio-meta', 'manifest.json'))
                $overlay = if ($null -ne $overlayText) { ConvertFrom-Json -InputObject $overlayText } else { $null }
                $original = if ($null -ne $originalText) { ConvertFrom-Json -InputObject $originalText } else { $null }
                if (($null -ne $overlayText -and $overlay -isnot [pscustomobject]) -or
                    ($null -ne $originalText -and $original -isnot [pscustomobject]) -or
                    ($null -ne $original.version -and $original.version -ne 1)) {
                    throw '归档清单格式或版本未知，保持权限不变。'
                }
                $archive = if ($null -ne $overlay) { $overlay.archive } else { $original.archive }
                $restored = if ($null -ne $overlay -and $null -ne $overlay.restoredArchive) {
                    $overlay.restoredArchive
                } else { $original.restoredArchive }
                $record = if ($archive.mode -eq 'archived') { $archive } else { $restored }
                $name = $record.archiveFileName
                if (-not $name) {
                    if (@([IO.Directory]::GetFiles($project, '*.zpaq')).Count -gt 0) {
                        throw '存在归档文件但无法确认对应的归档清单，保持权限不变。'
                    }
                    continue
                }
                if ($name -isnot [string] -or $name -notmatch '^.+\.zpaq$' -or
                    $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or
                    $name -ne [IO.Path]::GetFileName($name)) {
                    throw '归档清单中的文件名无效。'
                }
                $stem = $name.Substring(0, $name.Length - 5)
                $pattern = '^' + [regex]::Escape($stem) + '_(?:(?:[0-9]+|index)\.zpaq|(?:(?:[0-9]+|index)_)?backup\.(?:txt|index))$'
                $files = @([IO.Directory]::GetFiles($project) | Where-Object {
                    $file = [IO.Path]::GetFileName($_)
                    $file -ieq $name -or $file -match $pattern
                })
                if ($files.Count -eq 0) { throw '归档分卷未找到，检查同步状态。' }
                $expected = if ($null -ne $record.volumeCount) { [uint64]$record.volumeCount } else { 1 }
                if ($expected -eq 0) { $expected = 1 }
                $single = $false
                $numberPattern = '^' + [regex]::Escape($stem) + '_([0-9]+)\.zpaq$'
                $numbers = @(
                    foreach ($file in $files) {
                        $leaf = [IO.Path]::GetFileName($file)
                        if ($leaf -ieq $name) { $single = $true }
                        elseif ($leaf -match $numberPattern) { [uint64]$Matches[1] }
                    }
                )
                $numbers = @($numbers | Sort-Object)
                if ($single) {
                    if ($numbers.Count -gt 0 -or $expected -gt 1) { throw '单卷归档与清单记录冲突。' }
                } else {
                    if ($numbers.Count -lt $expected -or $numbers.Count -eq 0 -or $numbers[0] -gt 1) {
                        throw '归档分卷缺失，请检查同步状态。'
                    }
                    for ($n = 1; $n -lt $numbers.Count; $n++) {
                        if ($numbers[$n] - $numbers[$n-1] -ne 1) { throw '归档分卷编号不连续或重复。' }
                    }
                }
                # Preflight the entire project before any writes; then recheck each exact
                # rule on its opened handle. Leave the directory locked if a volume fails.
                $null = [FileLaneRecovery]::Inspect($project, $true)
                foreach ($file in $files) { $null = [FileLaneRecovery]::Inspect($file, $false) }
                foreach ($file in $files) {
                    if ([FileLaneRecovery]::UnlockExact($file, $false)) { $changed++ }
                }
                if ([FileLaneRecovery]::UnlockExact($project, $true)) { $changed++ }
                $done++
                Write-Host "[已核验恢复] $project"
            } catch {
                $skipped++
                Write-Host "[未完整恢复] $project - $($_.Exception.Message)" -ForegroundColor Yellow
            } finally { if ($null -ne $projectPin) { $projectPin.Dispose() } }
        }
        Write-Host "完整核验：$done 个项目；实际移除精确锁：$changed 项；未完整恢复：$skipped 个项目。"
        if ($done -eq 0 -or $skipped -gt 0) {
            Write-Host '未确认整库解锁。请在 FileLane 内查看状态，或检查本地同步/权限后重试。需要时可手动以管理员身份运行。' -ForegroundColor Yellow
            exit 1
        }
        exit 0
    } finally { $libraryPin.Dispose() }
} catch {
    Write-Host "无法继续恢复：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '未确认整库解锁。需要时可手动以管理员身份运行。'
    exit 1
}
