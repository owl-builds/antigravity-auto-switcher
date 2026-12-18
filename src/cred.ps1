param(
    [Parameter(Mandatory = $true)][string]$cmd,
    [string]$file,
    [string]$outFile
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AgCred
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref CREDENTIAL credential, uint flags);

    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    private const string TargetUnified = "gemini:antigravity-unified";
    private const string UserUnified = "antigravity-unified";
    private const string TargetLegacy = "gemini:antigravity";
    private const string UserLegacy = "antigravity";
    private const string TestPrefix = "gemini:antigravity-test-";

    private static bool TryRead(string target, out string json, out int err)
    {
        json = null;
        err = 0;
        IntPtr ptr;
        if (!CredRead(target, 1, 0, out ptr))
        {
            err = Marshal.GetLastWin32Error();
            return false;
        }
        try
        {
            CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
            byte[] bytes = new byte[c.CredentialBlobSize];
            if (c.CredentialBlobSize > 0)
            {
                Marshal.Copy(c.CredentialBlob, bytes, 0, (int)c.CredentialBlobSize);
            }
            json = Encoding.UTF8.GetString(bytes);
            return true;
        }
        finally
        {
            CredFree(ptr);
        }
    }

    private static bool Exists(string target)
    {
        IntPtr ptr;
        if (!CredRead(target, 1, 0, out ptr))
        {
            return false;
        }
        CredFree(ptr);
        return true;
    }

    public static string Read(out string usedTarget)
    {
        string json;
        int err;
        // Сначала пробуем актуальную запись Antigravity, при её отсутствии откатываемся на старую
        if (TryRead(TargetUnified, out json, out err))
        {
            usedTarget = TargetUnified;
            return json;
        }
        if (err == 1168 && TryRead(TargetLegacy, out json, out err))
        {
            usedTarget = TargetLegacy;
            return json;
        }
        throw new Exception("CredRead failed: " + err);
    }

    public static string Read()
    {
        string usedTarget;
        return Read(out usedTarget);
    }

    public static string ReadTarget(string target)
    {
        string json;
        int err;
        if (TryRead(target, out json, out err))
        {
            return json;
        }
        throw new Exception("CredRead(" + target + ") failed: " + err);
    }

    public static string Write(string json, string explicitTarget)
    {
        string target = TargetUnified;
        string user = UserUnified;
        if (!string.IsNullOrEmpty(explicitTarget))
        {
            if (explicitTarget == TargetLegacy)
            {
                target = TargetLegacy;
                user = UserLegacy;
            }
            else if (explicitTarget.StartsWith(TestPrefix, StringComparison.Ordinal))
            {
                target = explicitTarget;
                user = "antigravity-test";
            }
            else
            {
                target = TargetUnified;
                user = UserUnified;
            }
        }
        else if (!Exists(TargetUnified) && Exists(TargetLegacy))
        {
            target = TargetLegacy;
            user = UserLegacy;
        }

        byte[] bytes = Encoding.UTF8.GetBytes(json);
        IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, blob, bytes.Length);
        try
        {
            CREDENTIAL c = new CREDENTIAL();
            c.Type = 1;
            c.TargetName = target;
            c.CredentialBlobSize = (uint)bytes.Length;
            c.CredentialBlob = blob;
            c.Persist = 2;
            c.UserName = user;
            if (!CredWrite(ref c, 0))
            {
                throw new Exception("CredWrite failed: " + Marshal.GetLastWin32Error());
            }
            return target;
        }
        finally
        {
            Marshal.FreeHGlobal(blob);
        }
    }

    public static void Write(string json)
    {
        Write(json, null);
    }

    public static bool DeleteTest(string target)
    {
        if (string.IsNullOrEmpty(target) || !target.StartsWith(TestPrefix, StringComparison.Ordinal))
        {
            throw new Exception("DeleteTest allowed only for " + TestPrefix + "*");
        }
        return CredDelete(target, 1, 0);
    }
}
"@

Add-Type -TypeDefinition $src -Language CSharp

function ConvertTo-SafeHashtable($obj) {
    $ht = [ordered]@{}
    if ($null -eq $obj) { return $ht }
    if ($obj -is [System.Collections.IDictionary]) {
        foreach ($k in $obj.Keys) { $ht[$k] = $obj[$k] }
        return $ht
    }
    foreach ($p in $obj.PSObject.Properties) {
        $ht[$p.Name] = $p.Value
    }
    return $ht
}

function Parse-IsoUtc($val) {
    if ($null -eq $val) { return $null }
    if ($val -is [DateTimeOffset]) { return $val.ToUniversalTime() }
    if ($val -is [DateTime]) { return ([DateTimeOffset]$val).ToUniversalTime() }
    $s = [string]$val
    if ([string]::IsNullOrWhiteSpace($s)) { return $null }
    try {
        return [DateTimeOffset]::Parse($s, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
    } catch {
        return $null
    }
}

if ($cmd -eq 'read') {
    if (-not [string]::IsNullOrWhiteSpace($file)) {
        [Console]::Out.Write([AgCred]::ReadTarget($file))
    } else {
        [Console]::Out.Write([AgCred]::Read())
    }
}
elseif ($cmd -eq 'read-meta') {
    $usedTarget = ''
    $raw = if (-not [string]::IsNullOrWhiteSpace($file)) {
        $usedTarget = $file
        [AgCred]::ReadTarget($file)
    } else {
        [AgCred]::Read([ref]$usedTarget)
    }
    $credObj = $raw | ConvertFrom-Json
    $resp = [ordered]@{
        ok = $true
        target = $usedTarget
        cred = $credObj
    }
    [Console]::Out.Write(($resp | ConvertTo-Json -Depth 16 -Compress))
}
elseif ($cmd -eq 'write') {
    $json = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    $explicitTarget = if ([string]::IsNullOrWhiteSpace($outFile)) { $null } else { $outFile }
    $writtenTarget = [AgCred]::Write($json, $explicitTarget)
    $resp = [ordered]@{ ok = $true; target = $writtenTarget }
    [Console]::Out.Write(($resp | ConvertTo-Json -Compress))
}
elseif ($cmd -eq 'patch-token') {
    # Атомарный read-modify-write: не затирает чужой аккаунт, более свежий токен и поля unified
    $patchRaw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    $patch = $patchRaw | ConvertFrom-Json
    $explicitTarget = if ($patch.PSObject.Properties.Name -contains 'target' -and -not [string]::IsNullOrWhiteSpace([string]$patch.target)) { [string]$patch.target } else { $null }

    $usedTarget = ''
    $curRaw = if ($explicitTarget) {
        $usedTarget = $explicitTarget
        [AgCred]::ReadTarget($explicitTarget)
    } else {
        [AgCred]::Read([ref]$usedTarget)
    }
    $curObj = $curRaw | ConvertFrom-Json
    $curHt = ConvertTo-SafeHashtable $curObj

    $curEmail = if ($curHt.Contains('id_token_email') -and $curHt['id_token_email']) { [string]$curHt['id_token_email'] } else { '' }
    $expEmail = if ($patch.PSObject.Properties.Name -contains 'expected_email' -and $patch.expected_email) { [string]$patch.expected_email } else { '' }

    if ($expEmail -and ($curEmail.ToLowerInvariant() -ne $expEmail.ToLowerInvariant())) {
        $resp = [ordered]@{
            ok = $true
            updated = $false
            skipped = $true
            reason = 'email_mismatch'
            target = $usedTarget
            current_email = $curEmail
        }
        [Console]::Out.Write(($resp | ConvertTo-Json -Depth 16 -Compress))
        exit 0
    }

    $tokHt = ConvertTo-SafeHashtable $curHt['token']
    $curExpiryVal = if ($tokHt.Contains('expiry')) { $tokHt['expiry'] } else { $null }
    $newExpiryStr = if ($patch.PSObject.Properties.Name -contains 'expiry' -and $patch.expiry) { [string]$patch.expiry } else { '' }
    $forceWrite = ($patch.PSObject.Properties.Name -contains 'force') -and [bool]$patch.force

    $curDt = Parse-IsoUtc $curExpiryVal
    $newDt = Parse-IsoUtc $newExpiryStr

    $hasPatchUnified = ($patch.PSObject.Properties.Name -contains 'unified') -and ($null -ne $patch.unified)
    $hasCurUnified = $curHt.Contains('unified') -and ($null -ne $curHt['unified'])
    $unifiedDiff = $hasPatchUnified -and ((-not $hasCurUnified) -or (([bool]$curHt['unified']) -ne ([bool]$patch.unified)))

    $credIsFresher = (-not $forceWrite) -and ($null -ne $curDt) -and ($null -ne $newDt) -and ($curDt -ge $newDt.AddSeconds(-30))

    if ($credIsFresher -and (-not $unifiedDiff)) {
        # В Credential Manager уже лежит более свежий токен и флаг unified совпадает — ничего не перезаписываем
        $resp = [ordered]@{
            ok = $true
            updated = $false
            skipped = $true
            reason = 'cred_is_fresher'
            target = $usedTarget
            cred = $curObj
        }
        [Console]::Out.Write(($resp | ConvertTo-Json -Depth 16 -Compress))
        exit 0
    }

    if (-not $credIsFresher) {
        if ($patch.PSObject.Properties.Name -contains 'access_token' -and -not [string]::IsNullOrWhiteSpace([string]$patch.access_token)) {
            $tokHt['access_token'] = [string]$patch.access_token
        }
        if (-not [string]::IsNullOrWhiteSpace($newExpiryStr)) {
            $tokHt['expiry'] = $newExpiryStr
        }
        $tokHt['token_type'] = 'Bearer'
        if ($patch.PSObject.Properties.Name -contains 'refresh_token' -and -not [string]::IsNullOrWhiteSpace([string]$patch.refresh_token)) {
            $tokHt['refresh_token'] = [string]$patch.refresh_token
        }
        if ($tokHt.Contains('expires_in') -and $null -ne $newDt) {
            $sec = [int][Math]::Max(60, [Math]::Round(($newDt - [DateTimeOffset]::UtcNow).TotalSeconds))
            $tokHt['expires_in'] = $sec
        }
        $curHt['token'] = $tokHt
    }

    if ($hasPatchUnified) {
        $curHt['unified'] = [bool]$patch.unified
    }

    $outJson = $curHt | ConvertTo-Json -Depth 16 -Compress
    $writtenTarget = [AgCred]::Write($outJson, $usedTarget)
    $resp = [ordered]@{
        ok = $true
        updated = $true
        skipped = $false
        unified_fixed = [bool]$unifiedDiff
        token_updated = [bool](-not $credIsFresher)
        target = $writtenTarget
        cred = $curHt
    }
    [Console]::Out.Write(($resp | ConvertTo-Json -Depth 16 -Compress))
}
elseif ($cmd -eq 'protect') {
    Add-Type -AssemblyName System.Security
    $raw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($raw)
    $enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $payload = 'DPAPI1:' + [Convert]::ToBase64String($enc)
    $target = if ([string]::IsNullOrWhiteSpace($outFile)) { $file } else { $outFile }
    [System.IO.File]::WriteAllText($target, $payload, [System.Text.Encoding]::UTF8)
    [Console]::Out.Write('{"ok":true}')
}
elseif ($cmd -eq 'unprotect') {
    Add-Type -AssemblyName System.Security
    $txt = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8).Trim()
    if ($txt.StartsWith('DPAPI1:')) {
        $enc = [Convert]::FromBase64String($txt.Substring(7))
        $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($dec))
    }
    else {
        [Console]::Out.Write($txt)
    }
}
elseif ($cmd -eq 'delete-test') {
    $ok = [AgCred]::DeleteTest($file)
    $resp = [ordered]@{ ok = $true; deleted = [bool]$ok }
    [Console]::Out.Write(($resp | ConvertTo-Json -Compress))
}
else {
    [Console]::Out.Write('{"ok":false,"error":"unknown command"}')
}
