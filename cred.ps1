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

    private const string TargetUnified = "gemini:antigravity-unified";
    private const string UserUnified = "antigravity-unified";
    private const string TargetLegacy = "gemini:antigravity";
    private const string UserLegacy = "antigravity";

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

    public static string Read()
    {
        string json;
        int err;
        // Сначала пробуем актуальную запись Antigravity, при её отсутствии откатываемся на старую
        if (TryRead(TargetUnified, out json, out err))
        {
            return json;
        }
        if (err == 1168 && TryRead(TargetLegacy, out json, out err))
        {
            return json;
        }
        throw new Exception("CredRead failed: " + err);
    }

    public static void Write(string json)
    {
        string target = TargetUnified;
        string user = UserUnified;
        if (!Exists(TargetUnified) && Exists(TargetLegacy))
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
        }
        finally
        {
            Marshal.FreeHGlobal(blob);
        }
    }
}
"@

Add-Type -TypeDefinition $src -Language CSharp

if ($cmd -eq 'read') {
    [Console]::Out.Write([AgCred]::Read())
}
elseif ($cmd -eq 'write') {
    $json = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    [AgCred]::Write($json)
    [Console]::Out.Write('{"ok":true}')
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
else {
    [Console]::Out.Write('{"ok":false,"error":"unknown command"}')
}
