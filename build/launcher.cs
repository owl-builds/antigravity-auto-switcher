using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
    private const string PayloadResource = "AGGPAYLOAD";
    private const string VersionResource = "AGGVERSION";
    private const string BuildIdResource = "AGGBUILDID";
    private const string BuildDateResource = "AGGBUILDDATE";
    private const string GitHubUrl = "https://github.com/owl-builds/antigravity-auto-switcher";
    private const string ReleaseApiUrl = "https://api.github.com/repos/owl-builds/antigravity-auto-switcher/releases/latest";
    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "AG+G Switcher";
    private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

    private static Mutex _mutex;

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [STAThread]
    static void Main(string[] args)
    {
        try { SetProcessDPIAware(); } catch { }
        ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2

        Assembly asm = Assembly.GetExecutingAssembly();
        string exePath = asm.Location;
        string version = ReadEmbeddedText(asm, VersionResource);
        if (string.IsNullOrWhiteSpace(version)) version = "2.1.4";
        string buildId = ReadEmbeddedText(asm, BuildIdResource);
        if (string.IsNullOrWhiteSpace(buildId)) buildId = version;
        string buildDate = ReadEmbeddedText(asm, BuildDateResource);

        bool silent = false;
        bool restoreMode = false;
        if (args != null)
        {
            foreach (string a in args)
            {
                if (string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase)) silent = true;
                if (string.Equals(a, "--restore-gemini", StringComparison.OrdinalIgnoreCase)) restoreMode = true;
            }
        }

        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string cacheRoot = Path.Combine(localAppData, "AG+G Switcher", "runtime");
        string verDir = Path.Combine(cacheRoot, buildId);
        string nodeExe = Path.Combine(verDir, "runtime", "node.exe");
        string appEntry = Path.Combine(verDir, "app", "agg_switcher.js");

        try
        {
            if (!File.Exists(nodeExe) || !File.Exists(appEntry))
            {
                ExtractPayload(asm, cacheRoot, verDir);
                CleanupOldVersions(cacheRoot, buildId);
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show("Не удалось распаковать файлы AG+G Switcher: " + ex.Message, "AG+G Switcher",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        if (restoreMode)
        {
            string script = Path.Combine(verDir, "app", "gemini_patch.js");
            ProcessStartInfo rpsi = new ProcessStartInfo(nodeExe, "\"" + script + "\" --restore");
            rpsi.WorkingDirectory = Path.Combine(verDir, "app");
            rpsi.UseShellExecute = false;
            try { Process.Start(rpsi); } catch { }
            return;
        }

        bool createdNew;
        _mutex = new Mutex(true, "Local\\AG_G_Switcher_Tray_Host_v1", out createdNew);
        if (!createdNew)
        {
            if (!silent)
            {
                string verTitle = string.IsNullOrWhiteSpace(buildDate)
                    ? ("AG+G Switcher v" + version)
                    : ("AG+G Switcher v" + version + " · " + buildDate);
                ShowQuickBalloon(exePath, verTitle, "Программа уже запущена и работает в трее.");
            }
            return;
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new TrayHostContext(asm, exePath, version, buildId, buildDate, cacheRoot, verDir, nodeExe, appEntry, silent));

        try { _mutex.ReleaseMutex(); } catch { }
    }

    static void ShowQuickBalloon(string exePath, string title, string text)
    {
        try
        {
            using (NotifyIcon ni = new NotifyIcon())
            {
                try { ni.Icon = Icon.ExtractAssociatedIcon(exePath); } catch { }
                if (ni.Icon == null) ni.Icon = SystemIcons.Application;
                ni.Visible = true;
                ni.ShowBalloonTip(2500, title, text, ToolTipIcon.Info);
                Thread.Sleep(2800);
                ni.Visible = false;
            }
        }
        catch { }
    }

    static string ReadEmbeddedText(Assembly asm, string name)
    {
        using (Stream s = asm.GetManifestResourceStream(name))
        {
            if (s == null) return "";
            using (StreamReader r = new StreamReader(s, Encoding.UTF8))
            {
                return (r.ReadToEnd() ?? "").Trim();
            }
        }
    }

    static void ExtractPayload(Assembly asm, string cacheRoot, string targetDir)
    {
        Directory.CreateDirectory(cacheRoot);
        string tmpId = Guid.NewGuid().ToString("N").Substring(0, 8);
        string tmpZip = Path.Combine(cacheRoot, "_payload_" + tmpId + ".zip");
        string tmpDir = Path.Combine(cacheRoot, "_stage_" + tmpId);

        try
        {
            using (Stream res = asm.GetManifestResourceStream(PayloadResource))
            {
                if (res == null) throw new InvalidOperationException("Missing embedded payload");
                using (FileStream fs = File.Create(tmpZip))
                {
                    res.CopyTo(fs);
                }
            }

            ZipFile.ExtractToDirectory(tmpZip, tmpDir);

            if (Directory.Exists(targetDir))
            {
                try { Directory.Delete(targetDir, true); } catch { }
            }
            if (!Directory.Exists(targetDir))
            {
                Directory.Move(tmpDir, targetDir);
            }
        }
        finally
        {
            try { if (File.Exists(tmpZip)) File.Delete(tmpZip); } catch { }
            try { if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true); } catch { }
        }
    }

    static void CleanupOldVersions(string cacheRoot, string currentBuildId)
    {
        try
        {
            foreach (string dir in Directory.GetDirectories(cacheRoot))
            {
                string name = Path.GetFileName(dir);
                if (string.Equals(name, currentBuildId, StringComparison.OrdinalIgnoreCase)) continue;
                try { Directory.Delete(dir, true); } catch { }
            }
        }
        catch { }
    }

    static int CompareVersions(string a, string b)
    {
        string sa = (a ?? "").TrimStart('v', 'V').Split('-')[0];
        string sb = (b ?? "").TrimStart('v', 'V').Split('-')[0];
        string[] pa = sa.Split('.');
        string[] pb = sb.Split('.');
        int n = Math.Max(pa.Length, pb.Length);
        for (int i = 0; i < n; i++)
        {
            int x = 0, y = 0;
            if (i < pa.Length) int.TryParse(pa[i], out x);
            if (i < pb.Length) int.TryParse(pb[i], out y);
            if (x != y) return x > y ? 1 : -1;
        }
        return 0;
    }

    static bool IsUpdateAvailable(string localVersion, bool isDevBuild, string remoteVersion, bool remoteIsPrerelease, bool hasExeAsset)
    {
        if (remoteIsPrerelease || !hasExeAsset) return false;
        string loc = (localVersion ?? "").Trim().TrimStart('v', 'V');
        string rem = (remoteVersion ?? "").Trim().TrimStart('v', 'V');
        if (string.IsNullOrEmpty(loc) || string.IsNullOrEmpty(rem)) return false;
        int cmp = CompareVersions(rem, loc);
        if (cmp > 0) return true;
        if (cmp == 0) return isDevBuild;
        return false;
    }

    /* =========================================================================
     * Кастомное frameless popup-меню в стиле Windows 11 / AG+G Switcher
     * (полный пиксельный контроль, без артефактов ContextMenuStrip)
     * ========================================================================= */
    private sealed class TrayPopupForm : Form
    {
        [DllImport("dwmapi.dll", PreserveSig = true)]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll")]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        private const uint SWP_NOSIZE = 0x0001;
        private const uint SWP_NOMOVE = 0x0002;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private const int SW_HIDE = 0;
        private const uint WM_ACTIVATE = 0x0006;
        private const uint WM_CANCELMODE = 0x001F;
        private const int WH_MOUSE_LL = 14;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_RBUTTONDOWN = 0x0204;
        private const int WM_MBUTTONDOWN = 0x0207;
        private const int WS_EX_TOOLWINDOW = 0x00000080;

        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_ROUND = 2;
        private const int CS_DROPSHADOW = 0x00020000;

        // Палитра 1 в 1 с оверлеями AG+G Switcher
        private static readonly Color ColBg = Color.FromArgb(26, 27, 30);
        private static readonly Color ColCard = Color.FromArgb(36, 38, 43);
        private static readonly Color ColHover = Color.FromArgb(46, 49, 58);
        private static readonly Color ColDangerHover = Color.FromArgb(68, 34, 38);
        private static readonly Color ColBorder = Color.FromArgb(54, 57, 66);
        private static readonly Color ColSep = Color.FromArgb(44, 47, 55);
        private static readonly Color ColFg = Color.FromArgb(236, 238, 242);
        private static readonly Color ColMuted = Color.FromArgb(148, 154, 166);
        private static readonly Color ColAccent = Color.FromArgb(168, 199, 250);
        private static readonly Color ColAccentBg = Color.FromArgb(36, 168, 199, 250);
        private static readonly Color ColGreen = Color.FromArgb(80, 250, 123);
        private static readonly Color ColWarn = Color.FromArgb(241, 250, 140);
        private static readonly Color ColWarnBg = Color.FromArgb(30, 241, 250, 140);
        private static readonly Color ColWarnHover = Color.FromArgb(48, 241, 250, 140);
        private static readonly Color ColDanger = Color.FromArgb(255, 118, 118);
        private static readonly Color ColTrackOff = Color.FromArgb(70, 74, 84);

        private sealed class HitZone
        {
            public string Id;
            public Rectangle Rect;
            public Action OnClick;
            public bool CloseAfter;
        }

        private readonly TrayHostContext _host;
        private readonly Icon _appIcon;
        private readonly float _dpiScale;
        private readonly Font _fontTitle;
        private readonly Font _fontBody;
        private readonly Font _fontSmall;
        private readonly Font _fontBadge;

        private readonly List<HitZone> _zones = new List<HitZone>();
        private string _hoverId = "";
        private DateTime _hiddenAt = DateTime.MinValue;
        private IntPtr _mouseHook = IntPtr.Zero;
        private readonly LowLevelMouseProc _mouseHookProc;

        private int S(int v) { return (int)Math.Round(v * _dpiScale); }
        private Rectangle SR(int x, int y, int w, int h) { return new Rectangle(S(x), S(y), S(w), S(h)); }

        private const int BaseW = 286;
        private const int BaseH = 346;
        private readonly int _logicW;

        public TrayPopupForm(TrayHostContext host, Icon appIcon)
        {
            _host = host;
            _appIcon = appIcon;
            _mouseHookProc = MouseHookCallback;

            using (Graphics dg = CreateGraphics())
                _dpiScale = Math.Max(1f, dg.DpiX / 96f);

            bool hasBuildDate = !string.IsNullOrEmpty(_host.BuildDate);
            _fontTitle = new Font("Segoe UI Semibold", 13.5f * _dpiScale, FontStyle.Bold, GraphicsUnit.Pixel);
            _fontBody = new Font("Segoe UI", 12.8f * _dpiScale, FontStyle.Regular, GraphicsUnit.Pixel);
            _fontSmall = new Font("Segoe UI", 11.2f * _dpiScale, FontStyle.Regular, GraphicsUnit.Pixel);
            _fontBadge = new Font("Segoe UI Semibold", (hasBuildDate ? 10.4f : 11.2f) * _dpiScale, FontStyle.Bold, GraphicsUnit.Pixel);

            using (Graphics dg = CreateGraphics())
            {
                Size titleSz = TextRenderer.MeasureText(dg, "AG+G Switcher", _fontTitle,
                    new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
                Size verSz = TextRenderer.MeasureText(dg, GetVersionBadgeText(), _fontBadge,
                    new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
                int badgeW = Math.Max(S(48), verSz.Width + S(14));
                int requiredPx = S(46) + titleSz.Width + S(14) + badgeW + S(14);
                _logicW = Math.Max(BaseW, (int)Math.Ceiling(requiredPx / _dpiScale));
            }

            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            DoubleBuffered = true;
            BackColor = ColBg;
            ClientSize = new Size(S(_logicW), S(BaseH));
            KeyPreview = true;

            BuildZones();

            MouseMove += OnMouseMovePopup;
            MouseLeave += (s, e) => { if (_hoverId != "") { _hoverId = ""; Invalidate(); } };
            MouseDown += OnMouseDownPopup;
            KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) HidePopup(); };
            Deactivate += (s, e) => HidePopup();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= CS_DROPSHADOW;
                cp.ExStyle |= WS_EX_TOOLWINDOW;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int pref = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
            }
            catch { }
        }

        private HitZone FindZone(string id)
        {
            foreach (HitZone z in _zones)
                if (z.Id == id) return z;
            return null;
        }

        private string GetVersionBadgeText()
        {
            return string.IsNullOrEmpty(_host.BuildDate)
                ? "v" + _host.Version
                : "v" + _host.Version + " · " + _host.BuildDate;
        }

        private void BuildZones()
        {
            _zones.Clear();
            bool warnAg = _host.AgEnabled && _host.AgNoCdp;
            bool warnGem = _host.GeminiEnabled && _host.GeminiHasProblem;
            bool hasGemReason = warnGem && !string.IsNullOrWhiteSpace(_host.GeminiStatusReason);
            int gemWarnH = hasGemReason ? 48 : 32;
            int dy = (warnAg ? 42 : 0) + (warnGem ? (gemWarnH + 10) : 0);
            ClientSize = new Size(S(_logicW), S(BaseH + dy));

            // Быстрые тумблеры модулей (y = 66, h = 32)
            int pillGap = 8;
            int pillW1 = (_logicW - 24 - pillGap) / 2;
            int pillW2 = (_logicW - 24 - pillGap) - pillW1;
            _zones.Add(new HitZone { Id = "mod_ag", Rect = SR(12, 66, pillW1, 32), CloseAfter = false, OnClick = () => { _host.ToggleModuleFromTray("ag"); BuildZones(); } });
            _zones.Add(new HitZone { Id = "mod_gem", Rect = SR(12 + pillW1 + pillGap, 66, pillW2, 32), CloseAfter = false, OnClick = () => { _host.ToggleModuleFromTray("gemini"); BuildZones(); } });

            int wy = 106;
            if (warnAg)
            {
                _zones.Add(new HitZone { Id = "restart_ag", Rect = SR(12, wy, _logicW - 24, 32), CloseAfter = true, OnClick = () => _host.RestartAntigravityFromTray() });
                wy += 42;
            }
            if (warnGem)
            {
                _zones.Add(new HitZone { Id = "restart_gem", Rect = SR(12, wy, _logicW - 24, gemWarnH), CloseAfter = true, OnClick = () => _host.ReconnectOrRestartGeminiFromTray() });
                wy += gemWarnH + 10;
            }

            // Основные пункты (симметричный отступ 8px слева и справа)
            _zones.Add(new HitZone { Id = "autostart", Rect = SR(8, 112 + dy, _logicW - 16, 36), CloseAfter = false, OnClick = () => _host.ToggleAutostart() });
            _zones.Add(new HitZone { Id = "update", Rect = SR(8, 150 + dy, _logicW - 16, 36), CloseAfter = false, OnClick = () => _host.OnUpdateRowClickFromTray() });
            _zones.Add(new HitZone { Id = "github", Rect = SR(8, 188 + dy, _logicW - 16, 36), CloseAfter = true, OnClick = () => _host.OpenGitHub() });

            // Нижние действия
            _zones.Add(new HitZone { Id = "restart", Rect = SR(8, 236 + dy, _logicW - 16, 34), CloseAfter = true, OnClick = () => _host.RestartDaemon() });
            _zones.Add(new HitZone { Id = "uninstall", Rect = SR(8, 270 + dy, _logicW - 16, 34), CloseAfter = true, OnClick = () => _host.UninstallCompletely() });
            _zones.Add(new HitZone { Id = "exit", Rect = SR(8, 304 + dy, _logicW - 16, 34), CloseAfter = true, OnClick = () => _host.ExitAll() });
        }

        private void InstallOutsideClickHook()
        {
            if (_mouseHook != IntPtr.Zero) return;
            try
            {
                IntPtr hMod = GetModuleHandle(null);
                _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseHookProc, hMod, 0);
            }
            catch { }
        }

        private void RemoveOutsideClickHook()
        {
            if (_mouseHook == IntPtr.Zero) return;
            try { UnhookWindowsHookEx(_mouseHook); } catch { }
            _mouseHook = IntPtr.Zero;
        }

        private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && Visible)
            {
                int msg = wParam.ToInt32();
                if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN)
                {
                    MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                    if (!Bounds.Contains(info.pt.X, info.pt.Y))
                    {
                        try { BeginInvoke((Action)HidePopup); } catch { }
                    }
                }
            }
            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private void DismissTrayOverflow()
        {
            try
            {
                IntPtr win32Ov = FindWindow("NotifyIconOverflowWindow", null);
                if (win32Ov != IntPtr.Zero && IsWindowVisible(win32Ov))
                {
                    PostMessage(win32Ov, WM_ACTIVATE, IntPtr.Zero, IntPtr.Zero);
                    ShowWindow(win32Ov, SW_HIDE);
                }
                IntPtr xamlOv = FindWindow("TopLevelWindowForOverflowXamlIsland", null);
                if (xamlOv != IntPtr.Zero && IsWindowVisible(xamlOv))
                {
                    PostMessage(xamlOv, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                    PostMessage(xamlOv, WM_ACTIVATE, IntPtr.Zero, IntPtr.Zero);
                }
            }
            catch { }
        }

        private Rectangle GetVisibleOverflowRect()
        {
            string[] classes = new[] { "TopLevelWindowForOverflowXamlIsland", "NotifyIconOverflowWindow" };
            foreach (string cls in classes)
            {
                try
                {
                    IntPtr h = FindWindow(cls, null);
                    if (h != IntPtr.Zero && IsWindowVisible(h))
                    {
                        RECT r;
                        if (GetWindowRect(h, out r) && r.Right > r.Left && r.Bottom > r.Top)
                            return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
                    }
                }
                catch { }
            }
            return Rectangle.Empty;
        }

        public void ToggleNearCursor()
        {
            ToggleNearCursor(Cursor.Position);
        }

        public void ToggleNearCursor(Point anchor)
        {
            if (Visible)
            {
                HidePopup();
                return;
            }
            if ((DateTime.UtcNow - _hiddenAt).TotalMilliseconds < 320) return;

            _host.RefreshModuleFlags();
            BuildZones();
            DismissTrayOverflow();

            Rectangle wa = Screen.FromPoint(anchor).WorkingArea;
            int w = ClientSize.Width;
            int h = ClientSize.Height;
            int x = anchor.X - w / 2;
            int y = anchor.Y - h - S(12);

            Rectangle ov = GetVisibleOverflowRect();
            if (!ov.IsEmpty)
            {
                Rectangle cand = new Rectangle(x, y, w, h);
                if (cand.IntersectsWith(ov))
                {
                    int aboveY = ov.Top - h - S(8);
                    if (aboveY >= wa.Top + S(8))
                    {
                        y = aboveY;
                        x = Math.Min(ov.Right - w, wa.Right - w - S(8));
                    }
                    else
                    {
                        x = ov.Left - w - S(8);
                        y = Math.Min(ov.Bottom - h, wa.Bottom - h - S(8));
                    }
                }
            }

            if (x + w > wa.Right - S(8)) x = wa.Right - w - S(8);
            if (x < wa.Left + S(8)) x = wa.Left + S(8);
            if (y < wa.Top + S(8)) y = anchor.Y + S(12);
            if (y + h > wa.Bottom - S(8)) y = wa.Bottom - h - S(8);

            Location = new Point(x, y);
            _hoverId = "";
            Show();
            SetWindowPos(Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            BringWindowToTop(Handle);
            SetForegroundWindow(Handle);
            Activate();
            InstallOutsideClickHook();
            Invalidate();
        }

        public void RefreshLayoutAndRepaint()
        {
            BuildZones();
            Invalidate();
        }

        public void HidePopup()
        {
            RemoveOutsideClickHook();
            if (!Visible) return;
            _hiddenAt = DateTime.UtcNow;
            Hide();
        }

        protected override void Dispose(bool disposing)
        {
            RemoveOutsideClickHook();
            base.Dispose(disposing);
        }

        private HitZone HitTest(Point pt)
        {
            foreach (HitZone z in _zones)
                if (z.Rect.Contains(pt)) return z;
            return null;
        }

        private void OnMouseMovePopup(object sender, MouseEventArgs e)
        {
            HitZone z = HitTest(e.Location);
            string next = z != null ? z.Id : "";
            Cursor = z != null ? Cursors.Hand : Cursors.Default;
            if (next != _hoverId)
            {
                _hoverId = next;
                Invalidate();
            }
        }

        private void OnMouseDownPopup(object sender, MouseEventArgs e)
        {
            if (e.Button != MouseButtons.Left) return;
            HitZone z = HitTest(e.Location);
            if (z == null) return;
            if (z.CloseAfter) HidePopup();
            if (z.OnClick != null) z.OnClick();
            if (!z.CloseAfter && Visible) Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            // Фон и тонкая рамка
            using (SolidBrush bg = new SolidBrush(ColBg))
                g.FillRectangle(bg, ClientRectangle);
            using (Pen bp = new Pen(ColBorder, 1f))
                g.DrawRectangle(bp, 0, 0, Width - 1, Height - 1);

            // 1. Шапка (y = 0..56)
            bool hasBuildDate = !string.IsNullOrEmpty(_host.BuildDate);
            string verText = GetVersionBadgeText();
            Size verSz = TextRenderer.MeasureText(g, verText, _fontBadge,
                new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
            int bw = Math.Max(S(48), verSz.Width + S(14));
            int badgeY = hasBuildDate ? S(12) : S(16);
            int badgeH = hasBuildDate ? S(20) : S(22);
            Rectangle badgeRect = new Rectangle(Width - bw - S(14), badgeY, bw, badgeH);

            if (_appIcon != null)
            {
                g.DrawIcon(_appIcon, SR(14, 15, 24, 24));
            }
            int titleW = Math.Max(S(60), badgeRect.Left - S(46) - S(10));
            TextRenderer.DrawText(g, "AG+G Switcher", _fontTitle,
                new Rectangle(S(46), S(12), titleW, S(20)), ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            bool warnAg = _host.AgEnabled && _host.AgNoCdp;
            bool warnGem = _host.GeminiEnabled && _host.GeminiHasProblem;
            bool hasGemReason = warnGem && !string.IsNullOrWhiteSpace(_host.GeminiStatusReason);
            int gemWarnH = hasGemReason ? 48 : 32;
            bool anyWarn = warnAg || warnGem;
            int dy = (warnAg ? 42 : 0) + (warnGem ? (gemWarnH + 10) : 0);

            string gemShortStatus = "Нужен перезапуск Gemini";
            if (_host.GeminiStatusState == "no_target") gemShortStatus = "Gemini: нет главного окна";
            else if (_host.GeminiStatusState == "inject_failed") gemShortStatus = "Gemini: оверлей не смонтирован";

            string statusText = "Работает в фоне";
            if (warnAg && warnGem) statusText = "Проблема AG и Gemini";
            else if (warnAg) statusText = "Нужен перезапуск AG";
            else if (warnGem) statusText = gemShortStatus;

            using (SolidBrush dot = new SolidBrush(anyWarn ? ColWarn : ColGreen))
                g.FillEllipse(dot, S(47), S(38), S(6), S(6));
            int statusW = hasBuildDate
                ? (Width - S(58) - S(14))
                : Math.Max(S(80), badgeRect.Left - S(58) - S(8));
            TextRenderer.DrawText(g, statusText, _fontSmall,
                new Rectangle(S(58), S(33), statusW, S(16)),
                anyWarn ? ColWarn : ColMuted,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis);

            // Бейдж версии справа в шапке
            using (GraphicsPath gp = RoundedRect(badgeRect, S(6)))
            using (SolidBrush bb = new SolidBrush(ColAccentBg))
            using (Pen bpen = new Pen(Color.FromArgb(90, 168, 199, 250), 1f))
            {
                g.FillPath(bb, gp);
                g.DrawPath(bpen, gp);
            }
            TextRenderer.DrawText(g, verText, _fontBadge, badgeRect, ColAccent,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            DrawSep(g, S(56));

            // 2. Быстрые тумблеры оверлеев (Antigravity / Gemini)
            DrawModulePill(g, FindZone("mod_ag").Rect, "Antigravity", _host.AgEnabled, _hoverId == "mod_ag", warnAg);
            DrawModulePill(g, FindZone("mod_gem").Rect, "Gemini", _host.GeminiEnabled, _hoverId == "mod_gem", warnGem);

            if (warnAg)
            {
                HitZone zAg = FindZone("restart_ag");
                if (zAg == null) { BuildZones(); zAg = FindZone("restart_ag"); }
                Rectangle rAg = zAg.Rect;
                bool agHover = _hoverId == "restart_ag";
                using (GraphicsPath gp = RoundedRect(rAg, S(7)))
                using (SolidBrush fb = new SolidBrush(agHover ? ColWarnHover : ColWarnBg))
                using (Pen bp = new Pen(Color.FromArgb(120, 241, 250, 140), 1f))
                {
                    g.FillPath(fb, gp);
                    g.DrawPath(bp, gp);
                }
                DrawIconRefresh(g, rAg.X + S(10), rAg.Y + (rAg.Height - S(16)) / 2, ColWarn);
                TextRenderer.DrawText(g, "Перезапустить Antigravity с панелью", _fontSmall,
                    new Rectangle(rAg.X + S(32), rAg.Y, rAg.Width - S(40), rAg.Height), ColWarn,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            }

            if (warnGem)
            {
                HitZone zGem = FindZone("restart_gem");
                if (zGem == null) { BuildZones(); zGem = FindZone("restart_gem"); }
                Rectangle rGem = zGem.Rect;
                bool gemHover = _hoverId == "restart_gem";
                using (GraphicsPath gp = RoundedRect(rGem, S(7)))
                using (SolidBrush fb = new SolidBrush(gemHover ? ColWarnHover : ColWarnBg))
                using (Pen bp = new Pen(Color.FromArgb(120, 241, 250, 140), 1f))
                {
                    g.FillPath(fb, gp);
                    g.DrawPath(bp, gp);
                }
                string gemBtnTitle = (_host.GeminiStatusState == "no_target" || _host.GeminiStatusState == "inject_failed")
                    ? "Переподключить / перезапустить Gemini"
                    : "Перезапустить Gemini с панелью";
                DrawIconRefresh(g, rGem.X + S(10), rGem.Y + (rGem.Height - S(16)) / 2, ColWarn);
                if (hasGemReason)
                {
                    TextRenderer.DrawText(g, gemBtnTitle, _fontSmall,
                        new Rectangle(rGem.X + S(32), rGem.Y + S(6), rGem.Width - S(40), S(16)), ColWarn,
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis);
                    TextRenderer.DrawText(g, _host.GeminiStatusReason, _fontBadge,
                        new Rectangle(rGem.X + S(32), rGem.Y + S(24), rGem.Width - S(40), S(16)), ColMuted,
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis);
                }
                else
                {
                    TextRenderer.DrawText(g, gemBtnTitle, _fontSmall,
                        new Rectangle(rGem.X + S(32), rGem.Y, rGem.Width - S(40), rGem.Height), ColWarn,
                        TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis);
                }
            }

            DrawSep(g, S(105 + dy));

            // 3. Основные пункты меню
            Rectangle rAuto = FindZone("autostart").Rect;
            DrawRowBase(g, rAuto, _hoverId == "autostart", false);
            DrawIconBolt(g, S(20), rAuto.Y + (rAuto.Height - S(16)) / 2, ColMuted);
            TextRenderer.DrawText(g, "Автозапуск с Windows", _fontBody,
                new Rectangle(S(44), rAuto.Y, Width - S(108), rAuto.Height), ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            DrawToggle(g, Width - S(50), rAuto.Y + (rAuto.Height - S(18)) / 2, _host.AutostartEnabled);

            Rectangle rUpd = FindZone("update").Rect;
            DrawRowBase(g, rUpd, _hoverId == "update", false);
            DrawIconDownload(g, S(20), rUpd.Y + (rUpd.Height - S(16)) / 2, _host.UpdateAvailable ? ColAccent : ColMuted);
            TextRenderer.DrawText(g, "Обновления", _fontBody,
                new Rectangle(S(44), rUpd.Y, S(118), rUpd.Height), ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            string updRight = _host.UpdateStatusText;
            Color updCol = _host.UpdateAvailable ? ColAccent : ColMuted;
            TextRenderer.DrawText(g, updRight, _fontSmall,
                new Rectangle(S(154), rUpd.Y, Width - S(172), rUpd.Height), updCol,
                TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            Rectangle rGh = FindZone("github").Rect;
            DrawRowBase(g, rGh, _hoverId == "github", false);
            DrawIconGlobe(g, S(20), rGh.Y + (rGh.Height - S(16)) / 2, ColMuted);
            TextRenderer.DrawText(g, "Страница на GitHub", _fontBody,
                new Rectangle(S(44), rGh.Y, Width - S(86), rGh.Height), ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
            TextRenderer.DrawText(g, "↗", _fontSmall,
                new Rectangle(Width - S(36), rGh.Y, S(18), rGh.Height), ColMuted,
                TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            DrawSep(g, S(230 + dy));

            // 4. Перезапуск, Удаление и Выход
            Rectangle rRes = FindZone("restart").Rect;
            DrawRowBase(g, rRes, _hoverId == "restart", false);
            DrawIconRefresh(g, S(20), rRes.Y + (rRes.Height - S(16)) / 2, ColMuted);
            TextRenderer.DrawText(g, "Перезапустить со сбросом кэша", _fontBody,
                new Rectangle(S(44), rRes.Y, Width - S(62), rRes.Height), ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            Rectangle rUn = FindZone("uninstall").Rect;
            bool unHover = _hoverId == "uninstall";
            DrawRowBase(g, rUn, unHover, true);
            DrawIconTrash(g, S(20), rUn.Y + (rUn.Height - S(16)) / 2, unHover ? ColDanger : ColMuted);
            TextRenderer.DrawText(g, "Удалить полностью…", _fontBody,
                new Rectangle(S(44), rUn.Y, Width - S(62), rUn.Height), unHover ? ColDanger : ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            Rectangle rEx = FindZone("exit").Rect;
            bool exitHover = _hoverId == "exit";
            DrawRowBase(g, rEx, exitHover, true);
            DrawIconPower(g, S(20), rEx.Y + (rEx.Height - S(16)) / 2, exitHover ? ColDanger : ColMuted);
            TextRenderer.DrawText(g, "Выход", _fontBody,
                new Rectangle(S(44), rEx.Y, Width - S(62), rEx.Height), exitHover ? ColDanger : ColFg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }

        private void DrawSep(Graphics g, int y)
        {
            using (Pen p = new Pen(ColSep, 1f))
                g.DrawLine(p, S(12), y, Width - S(12), y);
        }

        private void DrawRowBase(Graphics g, Rectangle r, bool hovered, bool danger)
        {
            if (!hovered) return;
            using (GraphicsPath gp = RoundedRect(r, S(7)))
            using (SolidBrush b = new SolidBrush(danger ? ColDangerHover : ColHover))
                g.FillPath(b, gp);
        }

        private void DrawModulePill(Graphics g, Rectangle r, string label, bool active, bool hovered, bool warn)
        {
            Color fill = active
                ? (hovered ? Color.FromArgb(52, 168, 199, 250) : ColAccentBg)
                : (hovered ? ColHover : ColCard);
            Color border = active ? Color.FromArgb(110, 168, 199, 250) : ColBorder;
            Color fg = active ? ColAccent : ColMuted;

            using (GraphicsPath gp = RoundedRect(r, S(7)))
            using (SolidBrush fb = new SolidBrush(fill))
            using (Pen bp = new Pen(border, 1f))
            {
                g.FillPath(fb, gp);
                g.DrawPath(bp, gp);
            }
            int ds = S(7);
            Color dotCol = !active ? Color.FromArgb(96, 102, 114) : (warn ? ColWarn : ColGreen);
            using (SolidBrush db = new SolidBrush(dotCol))
                g.FillEllipse(db, r.X + S(11), r.Y + (r.Height - ds) / 2, ds, ds);

            TextRenderer.DrawText(g, label, _fontBody,
                new Rectangle(r.X + S(24), r.Y, r.Width - S(30), r.Height), fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }

        private void DrawToggle(Graphics g, int x, int y, bool on)
        {
            int w = S(32), h = S(18);
            using (GraphicsPath gp = RoundedRect(new Rectangle(x, y, w, h), h / 2))
            using (SolidBrush tb = new SolidBrush(on ? ColAccent : ColTrackOff))
                g.FillPath(tb, gp);

            int knob = S(12);
            int pad = S(3);
            int kx = on ? (x + w - knob - pad) : (x + pad);
            int ky = y + (h - knob) / 2;
            using (SolidBrush kb = new SolidBrush(on ? Color.FromArgb(20, 22, 26) : Color.FromArgb(228, 232, 238)))
                g.FillEllipse(kb, kx, ky, knob, knob);
        }

        // Чёткие векторные иконки 16x16 с учётом DPI
        private Pen IconPen(Color c)
        {
            Pen p = new Pen(c, 1.5f * _dpiScale);
            p.StartCap = LineCap.Round;
            p.EndCap = LineCap.Round;
            p.LineJoin = LineJoin.Round;
            return p;
        }

        private void DrawIconBolt(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawLines(p, new[] {
                    new Point(x + S(9), y + S(1)), new Point(x + S(3), y + S(9)), new Point(x + S(8), y + S(9)),
                    new Point(x + S(7), y + S(15)), new Point(x + S(13), y + S(7)), new Point(x + S(8), y + S(7)), new Point(x + S(9), y + S(1))
                });
            }
        }

        private void DrawIconDownload(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawLine(p, x + S(8), y + S(2), x + S(8), y + S(10));
                g.DrawLines(p, new[] { new Point(x + S(5), y + S(7)), new Point(x + S(8), y + S(10)), new Point(x + S(11), y + S(7)) });
                g.DrawLine(p, x + S(3), y + S(13), x + S(13), y + S(13));
            }
        }

        private void DrawIconGlobe(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawEllipse(p, x + S(2), y + S(2), S(12), S(12));
                g.DrawLine(p, x + S(2), y + S(8), x + S(14), y + S(8));
                g.DrawEllipse(p, x + S(5), y + S(2), S(6), S(12));
            }
        }

        private void DrawIconRefresh(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawArc(p, x + S(2), y + S(2), S(12), S(12), 45, 290);
                g.DrawLines(p, new[] { new Point(x + S(11), y + S(2)), new Point(x + S(14), y + S(2)), new Point(x + S(14), y + S(5)) });
            }
        }

        private void DrawIconTrash(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawLine(p, x + S(3), y + S(4), x + S(13), y + S(4));
                g.DrawLine(p, x + S(6), y + S(2), x + S(10), y + S(2));
                g.DrawLines(p, new[] {
                    new Point(x + S(4), y + S(4)), new Point(x + S(5), y + S(14)),
                    new Point(x + S(11), y + S(14)), new Point(x + S(12), y + S(4))
                });
            }
        }

        private void DrawIconPower(Graphics g, int x, int y, Color c)
        {
            using (Pen p = IconPen(c))
            {
                g.DrawLine(p, x + S(8), y + S(2), x + S(8), y + S(7));
                g.DrawArc(p, x + S(2), y + S(3), S(12), S(12), -55, 290);
            }
        }

        private static GraphicsPath RoundedRect(Rectangle r, int radius)
        {
            int d = radius * 2;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }

    private sealed class TrayHostContext : ApplicationContext
    {
        private readonly Assembly _asm;
        private readonly string _exePath;
        private readonly string _version;
        private readonly string _buildId;
        private readonly string _buildDate;
        private readonly string _cacheRoot;
        private readonly string _verDir;
        private readonly string _nodeExe;
        private readonly string _appEntry;
        private readonly string _swDir;
        private readonly string _configFile;
        private readonly string _autostartFlagFile;
        private readonly string _shutdownFlagFile;
        private readonly string _checkUpdFlagFile;
        private readonly string _doUpdFlagFile;
        private readonly string _reloadCfgFlagFile;
        private readonly string _agNoCdpFlagFile;
        private readonly string _restartAgFlagFile;
        private readonly string _geminiNoCdpFlagFile;
        private readonly string _geminiStatusFile;
        private readonly string _restartGeminiFlagFile;
        private readonly string _reconnectGeminiFlagFile;
        private readonly NotifyIcon _tray;
        private readonly TrayPopupForm _popup;
        private readonly System.Windows.Forms.Timer _popupTimer;
        private readonly System.Windows.Forms.Timer _statusTimer;
        private Point _pendingPopupAnchor;
        private readonly SynchronizationContext _uiCtx;

        private Process _daemon;
        private bool _restarting;
        private bool _exiting;
        private bool _checkingUpdate;
        private bool _updatingNow;
        private bool _notifiedUpdateFound;
        private int _updateCheckSeq;
        private long _lastUpdateCheckTicks;

        public string Version { get { return _version; } }
        public string BuildDate { get { return _buildDate; } }
        public bool AutostartEnabled { get; private set; }
        public bool AgEnabled { get; private set; }
        public bool AgNoCdp { get; private set; }
        public bool GeminiEnabled { get; private set; }
        public bool GeminiNoCdp { get; private set; }
        public string GeminiStatusState { get; private set; }
        public string GeminiStatusReason { get; private set; }
        public bool GeminiHasProblem
        {
            get
            {
                if (!GeminiEnabled) return false;
                if (GeminiNoCdp) return true;
                return GeminiStatusState == "nocdp" || GeminiStatusState == "no_target" || GeminiStatusState == "inject_failed";
            }
        }
        public bool UpdateAvailable { get; private set; }
        public string UpdateStatusText { get; private set; }

        public TrayHostContext(Assembly asm, string exePath, string version, string buildId, string buildDate, string cacheRoot, string verDir, string nodeExe, string appEntry, bool silent)
        {
            _asm = asm;
            _exePath = exePath;
            _version = version;
            _buildId = buildId;
            _buildDate = buildDate ?? "";
            _cacheRoot = cacheRoot;
            _verDir = verDir;
            _nodeExe = nodeExe;
            _appEntry = appEntry;
            _uiCtx = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            _swDir = Path.Combine(appData, "AG+G Switcher");
            Directory.CreateDirectory(_swDir);
            _configFile = Path.Combine(_swDir, "config.json");
            _autostartFlagFile = Path.Combine(_swDir, "autostart.init");
            _shutdownFlagFile = Path.Combine(_swDir, "cmd.shutdown");
            _checkUpdFlagFile = Path.Combine(_swDir, "cmd.check_update");
            _doUpdFlagFile = Path.Combine(_swDir, "cmd.do_update");
            _reloadCfgFlagFile = Path.Combine(_swDir, "cmd.reload_config");
            _agNoCdpFlagFile = Path.Combine(_swDir, "ag.nocdp");
            _restartAgFlagFile = Path.Combine(_swDir, "cmd.restart_ag");
            _geminiNoCdpFlagFile = Path.Combine(_swDir, "gemini.nocdp");
            _geminiStatusFile = Path.Combine(_swDir, "gemini.status.json");
            _restartGeminiFlagFile = Path.Combine(_swDir, "cmd.restart_gemini");
            _reconnectGeminiFlagFile = Path.Combine(_swDir, "cmd.reconnect_gemini");
            GeminiStatusState = "";
            GeminiStatusReason = "";

            AutostartEnabled = InitAutostart();
            UpdateStatusText = "Проверить";
            RefreshModuleFlags();

            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(_exePath); } catch { }
            if (appIcon == null) appIcon = SystemIcons.Application;

            _popup = new TrayPopupForm(this, appIcon);
            _popupTimer = new System.Windows.Forms.Timer();
            _popupTimer.Interval = 30;
            _popupTimer.Tick += (s, e) =>
            {
                _popupTimer.Stop();
                if (!_exiting && !_popup.IsDisposed)
                {
                    _popup.ToggleNearCursor(_pendingPopupAnchor);
                }
            };

            _tray = new NotifyIcon();
            _tray.Icon = appIcon;
            UpdateTrayTooltip();
            _tray.Visible = true;
            _statusTimer = new System.Windows.Forms.Timer();
            _statusTimer.Interval = 3000;
            _statusTimer.Tick += (s, e) =>
            {
                if (_exiting) return;
                RefreshModuleFlags();
                UpdateTrayTooltip();
                if (_popup != null && !_popup.IsDisposed && _popup.Visible) _popup.RefreshLayoutAndRepaint();
            };
            _statusTimer.Start();
            _tray.MouseUp += (s, e) =>
            {
                if (e.Button == MouseButtons.Left || e.Button == MouseButtons.Right)
                {
                    if (_popup.Visible)
                    {
                        _popupTimer.Stop();
                        _popup.HidePopup();
                        return;
                    }
                    // Даём Explorer 30мс завершить MouseUp в NotifyIconOverflowWindow,
                    // иначе Explorer перехватит фокус обратно поверх нашего popup
                    _pendingPopupAnchor = Cursor.Position;
                    _popupTimer.Stop();
                    _popupTimer.Start();
                }
            };

            StartDaemon();

            // Тихая фоновая проверка обновлений через 6 сек (уведомление — только если найдена новая версия)
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Thread.Sleep(6000);
                _uiCtx.Post(__ =>
                {
                    if (!_exiting) CheckUpdatesFromTray(false);
                }, null);
            });

            if (!silent)
            {
                string launchTitle = string.IsNullOrEmpty(_buildDate)
                    ? ("AG+G Switcher v" + _version + " запущен")
                    : ("AG+G Switcher v" + _version + " · " + _buildDate + " запущен");
                _tray.ShowBalloonTip(
                    3000,
                    launchTitle,
                    "Работает в трее. Панели появятся в окнах Antigravity и Gemini Desktop.",
                    ToolTipIcon.Info
                );
            }
        }

        private static string UnescapeJsonString(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            return Regex.Replace(raw, @"\\(u[0-9a-fA-F]{4}|.)", m =>
            {
                string g = m.Groups[1].Value;
                if (g.StartsWith("u") && g.Length == 5)
                {
                    int code;
                    if (int.TryParse(g.Substring(1), System.Globalization.NumberStyles.HexNumber, null, out code))
                        return ((char)code).ToString();
                }
                if (g == "n") return " ";
                if (g == "r") return "";
                if (g == "t") return " ";
                return g;
            });
        }

        public void UpdateTrayTooltip()
        {
            if (_tray == null) return;
            string baseTip = string.IsNullOrEmpty(_buildDate)
                ? "AG+G Switcher v" + _version
                : "AG+G Switcher v" + _version + " · " + _buildDate;
            string suffix = "";
            if (AgEnabled && AgNoCdp && GeminiHasProblem) suffix = " · Проблема AG/Gemini";
            else if (AgEnabled && AgNoCdp) suffix = " · AG: нужен перезапуск";
            else if (GeminiHasProblem)
            {
                if (GeminiStatusState == "no_target") suffix = " · Gemini: нет гл. окна";
                else if (GeminiStatusState == "inject_failed") suffix = " · Gemini: сбой оверлея";
                else suffix = " · Gemini: нужен перезапуск";
            }
            string tip = baseTip + suffix;
            if (tip.Length > 63) tip = tip.Substring(0, 63);
            try { if (_tray.Text != tip) _tray.Text = tip; } catch { }
        }

        public void RefreshModuleFlags()
        {
            AgEnabled = true;
            GeminiEnabled = true;
            try
            {
                if (File.Exists(_configFile))
                {
                    string txt = File.ReadAllText(_configFile, Encoding.UTF8);
                    Match mAg = Regex.Match(txt, "\"ag\"\\s*:\\s*(true|false)", RegexOptions.IgnoreCase);
                    Match mGem = Regex.Match(txt, "\"gemini\"\\s*:\\s*(true|false)", RegexOptions.IgnoreCase);
                    if (mAg.Success) AgEnabled = string.Equals(mAg.Groups[1].Value, "true", StringComparison.OrdinalIgnoreCase);
                    if (mGem.Success) GeminiEnabled = string.Equals(mGem.Groups[1].Value, "true", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { }
            try { AgNoCdp = AgEnabled && File.Exists(_agNoCdpFlagFile); }
            catch { AgNoCdp = false; }
            try { GeminiNoCdp = GeminiEnabled && File.Exists(_geminiNoCdpFlagFile); }
            catch { GeminiNoCdp = false; }

            GeminiStatusState = "";
            GeminiStatusReason = "";
            try
            {
                if (GeminiEnabled && File.Exists(_geminiStatusFile))
                {
                    string stTxt = File.ReadAllText(_geminiStatusFile, Encoding.UTF8);
                    Match mSt = Regex.Match(stTxt, "\"state\"\\s*:\\s*\"([^\"]*)\"");
                    Match mRe = Regex.Match(stTxt, "\"reason\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"");
                    if (mSt.Success) GeminiStatusState = mSt.Groups[1].Value.Trim();
                    if (mRe.Success) GeminiStatusReason = UnescapeJsonString(mRe.Groups[1].Value).Trim();
                }
                else if (GeminiNoCdp)
                {
                    GeminiStatusState = "nocdp";
                    try
                    {
                        string raw = File.ReadAllText(_geminiNoCdpFlagFile, Encoding.UTF8).Trim();
                        if (!string.IsNullOrEmpty(raw) && raw != "1") GeminiStatusReason = raw;
                    }
                    catch { }
                }
            }
            catch { }
        }

        public void RestartAntigravityFromTray()
        {
            try
            {
                File.WriteAllText(_restartAgFlagFile, "1", Utf8NoBom);
                AgNoCdp = false;
            }
            catch { }
        }

        public void RestartGeminiFromTray()
        {
            try
            {
                File.WriteAllText(_restartGeminiFlagFile, "1", Utf8NoBom);
                GeminiNoCdp = false;
                GeminiStatusState = "";
                GeminiStatusReason = "";
            }
            catch { }
        }

        public void ReconnectOrRestartGeminiFromTray()
        {
            try
            {
                bool canReconnect = GeminiStatusState == "no_target" || GeminiStatusState == "inject_failed";
                File.WriteAllText(canReconnect ? _reconnectGeminiFlagFile : _restartGeminiFlagFile, "1", Utf8NoBom);
                GeminiNoCdp = false;
                GeminiStatusState = "";
                GeminiStatusReason = "";
                UpdateTrayTooltip();
            }
            catch { }
        }

        public void ToggleModuleFromTray(string modName)
        {
            RefreshModuleFlags();
            bool nextAg = modName == "ag" ? !AgEnabled : AgEnabled;
            bool nextGem = modName == "gemini" ? !GeminiEnabled : GeminiEnabled;
            // Не даём случайно выключить оба модуля из пилюль (для полного выхода есть кнопка Выход)
            if (!nextAg && !nextGem) return;

            try
            {
                string txt = File.Exists(_configFile)
                    ? File.ReadAllText(_configFile, Encoding.UTF8).TrimStart('\uFEFF')
                    : "{\n  \"modules\": {\n    \"ag\": true,\n    \"gemini\": true\n  }\n}";
                txt = Regex.Replace(txt, "(\"ag\"\\s*:\\s*)(true|false)", "$1" + (nextAg ? "true" : "false"), RegexOptions.IgnoreCase);
                txt = Regex.Replace(txt, "(\"gemini\"\\s*:\\s*)(true|false)", "$1" + (nextGem ? "true" : "false"), RegexOptions.IgnoreCase);
                File.WriteAllText(_configFile, txt, Utf8NoBom);
                File.WriteAllText(_reloadCfgFlagFile, "1", Utf8NoBom);
                AgEnabled = nextAg;
                GeminiEnabled = nextGem;
            }
            catch { }
        }

        public void ToggleAutostart()
        {
            bool next = !AutostartEnabled;
            SetAutostart(next);
            AutostartEnabled = next;
        }

        public void OpenGitHub()
        {
            try { Process.Start(new ProcessStartInfo(GitHubUrl) { UseShellExecute = true }); } catch { }
        }

        public void OnUpdateRowClickFromTray()
        {
            if (_updatingNow) return;
            if (UpdateAvailable)
            {
                _updatingNow = true;
                UpdateStatusText = "Обновляю…";
                if (_popup != null && !_popup.IsDisposed && _popup.Visible) _popup.Invalidate();
                try { File.WriteAllText(_doUpdFlagFile, "1", Utf8NoBom); } catch { }
                return;
            }
            CheckUpdatesFromTray(true);
        }

        public void CheckUpdatesFromTray()
        {
            CheckUpdatesFromTray(true);
        }

        public void CheckUpdatesFromTray(bool manual)
        {
            if (_updatingNow) return;
            if (!manual && _checkingUpdate) return;

            int mySeq = Interlocked.Increment(ref _updateCheckSeq);
            _checkingUpdate = true;
            if (manual)
            {
                _lastUpdateCheckTicks = 0;
                UpdateAvailable = false;
                UpdateStatusText = "Проверяю…";
                if (_popup != null && !_popup.IsDisposed && _popup.Visible) _popup.Invalidate();
                try { File.WriteAllText(_checkUpdFlagFile, "1", Utf8NoBom); } catch { }
            }

            ThreadPool.QueueUserWorkItem(_ =>
            {
                string status = manual ? "Ошибка сети" : UpdateStatusText;
                bool hasUpd = false;
                string tipTitle = "";
                string tipText = "";
                try
                {
                    string apiUrl = manual ? (ReleaseApiUrl + "?_=" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) : ReleaseApiUrl;
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(apiUrl);
                    req.UserAgent = "AG-G-Switcher/" + _version;
                    req.Accept = "application/vnd.github+json";
                    req.Headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
                    req.Headers["Pragma"] = "no-cache";
                    req.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.BypassCache);
                    req.Timeout = 10000;
                    using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                    using (StreamReader sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = sr.ReadToEnd();
                        _lastUpdateCheckTicks = DateTime.UtcNow.Ticks;
                        bool isDraft = Regex.IsMatch(body, "\"draft\"\\s*:\\s*true", RegexOptions.IgnoreCase);
                        bool isPre = Regex.IsMatch(body, "\"prerelease\"\\s*:\\s*true", RegexOptions.IgnoreCase);
                        bool remoteIsPrerelease = isDraft || isPre;
                        Match m = Regex.Match(body, "\"tag_name\"\\s*:\\s*\"([^\"]+)\"");
                        if (!remoteIsPrerelease && m.Success)
                        {
                            string remote = m.Groups[1].Value.TrimStart('v', 'V');
                            int cmp = CompareVersions(remote, _version);
                            bool isDevBuild = !string.IsNullOrWhiteSpace(_buildDate);
                            bool isSameDevUpgrade = (cmp == 0 && isDevBuild);
                            bool hasExeAsset = Regex.IsMatch(body, "\"browser_download_url\"\\s*:\\s*\"[^\"]+\\.exe\"", RegexOptions.IgnoreCase);

                            if (IsUpdateAvailable(_version, isDevBuild, remote, remoteIsPrerelease, hasExeAsset))
                            {
                                hasUpd = true;
                                status = "Установить v" + remote;
                                tipTitle = isSameDevUpgrade
                                    ? ("Доступен официальный релиз v" + remote)
                                    : ("Доступно обновление v" + remote);
                                tipText = "Нажмите «Установить» в меню трея или «Обновить» в панели для автоматической установки.";
                            }
                            else if ((cmp > 0 || isSameDevUpgrade) && !hasExeAsset)
                            {
                                status = "Нет файла";
                            }
                            else
                            {
                                status = "Актуально ✓";
                            }
                        }
                        else if (remoteIsPrerelease)
                        {
                            status = "Актуально ✓";
                        }
                    }
                }
                catch { }

                _uiCtx.Post(__ =>
                {
                    if (mySeq != _updateCheckSeq) return;
                    _checkingUpdate = false;
                    UpdateAvailable = hasUpd;
                    UpdateStatusText = status;
                    bool popupOpen = _popup != null && !_popup.IsDisposed && _popup.Visible;
                    if (popupOpen) _popup.Invalidate();
                    // Уведомление — только при фоновой находке (когда трей закрыт) и максимум 1 раз за запуск
                    if (!_exiting && !manual && !popupOpen && hasUpd && !_notifiedUpdateFound)
                    {
                        _notifiedUpdateFound = true;
                        try { _tray.ShowBalloonTip(3500, tipTitle, tipText, ToolTipIcon.Info); } catch { }
                    }
                }, null);
            });
        }

        private bool InitAutostart()
        {
            bool hasFlag = File.Exists(_autostartFlagFile);
            bool regOn = IsAutostartEnabled();
            if (!hasFlag)
            {
                SetAutostart(true);
                try { File.WriteAllText(_autostartFlagFile, "1", Utf8NoBom); } catch { }
                return true;
            }
            if (regOn) SetAutostart(true);
            return regOn;
        }

        private bool IsAutostartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(RunValueName);
                    return val != null && !string.IsNullOrWhiteSpace(Convert.ToString(val));
                }
            }
            catch { return false; }
        }

        private void SetAutostart(bool enable)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null) return;
                    if (enable) key.SetValue(RunValueName, "\"" + _exePath + "\" --silent");
                    else key.DeleteValue(RunValueName, false);
                }
            }
            catch { }
        }

        private void StartDaemon()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(_nodeExe, "\"" + _appEntry + "\"");
                psi.WorkingDirectory = Path.GetDirectoryName(_appEntry);
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.EnvironmentVariables["AGG_LAUNCHER_EXE"] = _exePath;
                psi.EnvironmentVariables["AGG_VERSION"] = _version;
                psi.EnvironmentVariables["AGG_BUILD_DATE"] = _buildDate ?? "";
                psi.EnvironmentVariables["AGG_TRAY_PID"] = Process.GetCurrentProcess().Id.ToString();

                Process p = new Process();
                p.StartInfo = psi;
                p.EnableRaisingEvents = true;
                p.Exited += (s, e) =>
                {
                    if (!_restarting && !_exiting)
                    {
                        _uiCtx.Post(_ => ExitAll(), null);
                    }
                };
                p.Start();
                _daemon = p;
            }
            catch { }
        }

        private void StopDaemonGracefully()
        {
            Process p = _daemon;
            _daemon = null;
            if (p == null) return;
            try
            {
                if (!p.HasExited)
                {
                    try { File.WriteAllText(_shutdownFlagFile, "1", Utf8NoBom); } catch { }
                    if (!p.WaitForExit(3000))
                    {
                        try { p.Kill(); p.WaitForExit(2000); } catch { }
                    }
                }
            }
            catch { }
            finally
            {
                try { if (File.Exists(_shutdownFlagFile)) File.Delete(_shutdownFlagFile); } catch { }
                try { p.Dispose(); } catch { }
            }
        }

        private void ClearCaches()
        {
            string[] files = new[]
            {
                Path.Combine(_swDir, "ag_cache.json"),
                Path.Combine(_swDir, "gemini_quotas.json"),
                Path.Combine(_swDir, "panel.pid"),
            };
            foreach (string f in files)
                try { if (File.Exists(f)) File.Delete(f); } catch { }

            string[] dirs = new[]
            {
                Path.Combine(_swDir, ".handoff_tmp"),
                Path.Combine(_swDir, "update"),
            };
            foreach (string d in dirs)
                try { if (Directory.Exists(d)) Directory.Delete(d, true); } catch { }

            try
            {
                if (Directory.Exists(_verDir)) Directory.Delete(_verDir, true);
                ExtractPayload(_asm, _cacheRoot, _verDir);
                CleanupOldVersions(_cacheRoot, _buildId);
            }
            catch { }
        }

        public void RestartDaemon()
        {
            _restarting = true;
            StopDaemonGracefully();
            ClearCaches();
            Thread.Sleep(250);
            StartDaemon();
            _restarting = false;
        }

        public void UninstallCompletely()
        {
            DialogResult res = MessageBox.Show(
                "Полностью удалить AG+G Switcher с этого компьютера?\n\n" +
                "Будут выполнены следующие действия:\n" +
                "• остановка фонового процесса и закрытие панелей в Antigravity и Gemini;\n" +
                "• восстановление оригинальных файлов Gemini Desktop из резервной копии;\n" +
                "• удаление сохранённых аккаунтов, токенов, настроек и кэша;\n" +
                "• удаление записи автозапуска из реестра Windows и файла AG+G Switcher.exe.\n\n" +
                "Из самих приложений Antigravity и Gemini при необходимости выйдите отдельно.",
                "Удалить AG+G Switcher",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2
            );
            if (res != DialogResult.Yes) return;

            _exiting = true;
            // 1. Снимаем оверлеи и останавливаем node.exe
            StopDaemonGracefully();

            // 2. Убираем автозапуск из реестра
            SetAutostart(false);

            // 3. Откатываем 2-байтный патч Gemini Desktop из .bak (пока node.exe ещё в кэше)
            try
            {
                string patchScript = Path.Combine(Path.GetDirectoryName(_appEntry), "gemini_patch.js");
                if (File.Exists(_nodeExe) && File.Exists(patchScript))
                {
                    ProcessStartInfo rpsi = new ProcessStartInfo(_nodeExe, "\"" + patchScript + "\" --restore");
                    rpsi.WorkingDirectory = Path.GetDirectoryName(_appEntry);
                    rpsi.CreateNoWindow = true;
                    rpsi.UseShellExecute = false;
                    rpsi.WindowStyle = ProcessWindowStyle.Hidden;
                    using (Process rp = Process.Start(rpsi))
                    {
                        if (rp != null) rp.WaitForExit(10000);
                    }
                }
            }
            catch { }

            // 4. Удаляем все пользовательские данные и токены в %APPDATA%\AG+G Switcher
            try { if (Directory.Exists(_swDir)) Directory.Delete(_swDir, true); } catch { }

            // 5. Убираем иконку из трея
            try
            {
                if (_statusTimer != null) { _statusTimer.Stop(); _statusTimer.Dispose(); }
                _popupTimer.Stop();
                _popupTimer.Dispose();
                _popup.HidePopup();
                _popup.Dispose();
                _tray.Visible = false;
                _tray.Dispose();
            }
            catch { }

            // 6. Запускаем detached-скрипт, который дождётся выхода процесса, сотрёт %LOCALAPPDATA%\AG+G Switcher и сам .exe
            try
            {
                string localRoot = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "AG+G Switcher"
                );
                int myPid = Process.GetCurrentProcess().Id;
                string ps =
                    "$ErrorActionPreference='SilentlyContinue'; " +
                    "try { Wait-Process -Id " + myPid + " -Timeout 15 } catch {}; " +
                    "Start-Sleep -Milliseconds 500; " +
                    "Remove-Item -LiteralPath '" + localRoot.Replace("'", "''") + "' -Recurse -Force; " +
                    "Remove-Item -LiteralPath '" + _swDir.Replace("'", "''") + "' -Recurse -Force; " +
                    "Remove-Item -LiteralPath '" + _exePath.Replace("'", "''") + "' -Force";

                ProcessStartInfo dpsi = new ProcessStartInfo("powershell.exe",
                    "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command \"" + ps.Replace("\"", "\\\"") + "\"");
                dpsi.CreateNoWindow = true;
                dpsi.UseShellExecute = false;
                dpsi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(dpsi);
            }
            catch { }

            ExitThread();
        }

        public void ExitAll()
        {
            if (_exiting) return;
            _exiting = true;
            StopDaemonGracefully();
            try
            {
                if (_statusTimer != null) { _statusTimer.Stop(); _statusTimer.Dispose(); }
                _popupTimer.Stop();
                _popupTimer.Dispose();
                _popup.HidePopup();
                _popup.Dispose();
                _tray.Visible = false;
                _tray.Dispose();
            }
            catch { }
            ExitThread();
        }
    }
}
