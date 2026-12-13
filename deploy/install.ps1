<#
.SYNOPSIS
    מתקין ורושם את סוכן FilterPlus.

.DESCRIPTION
    מבצע פרסום (publish), מעתיק לתיקיית היעד, רושם את השירות,
    מגדיר פעולות התאוששות, מקשיח הרשאות, ויוצר משימה מתוזמנת כשכבת גיבוי.

    יש להריץ מחלון PowerShell עם הרשאות מנהל.

.EXAMPLE
    .\install.ps1 -ServerUrl "https://api.filterplus.co.il" -EnrollToken "ENR-..."
#>

[CmdletBinding()]
param(
    <#
        מה נבחר בהתקנה לגבי אופן ההסרה: self_service או support_only.

        נכתב לקובץ התצורה ונשלח ברישום. הרגע שבו ההורה מחליט הוא
        הרגע שבו הוא מתקין — ביקור עתידי בפורטל הוא רגע אחר לגמרי,
        שבו הוא כבר לא עומד מול המחשב.
    #>
    [ValidateSet('self_service', 'support_only', '')]
    [string] $UninstallPolicy = '',
    [string] $NetworkFloor = '',

    [string] $InstallPath = "$env:ProgramFiles\FilterPlus",
    [string] $ServerUrl   = "https://api.filterplus.co.il",
    # מרכז הניהול. מארח נפרד מה-API, ולכן נמסר בנפרד.
    #
    # בלעדיו, מחשב שנחסם אינו יכול להגיע למסך שבו מסירים את החסימה.
    # ההורה נשאר מול מחשב נעול, והדרך היחידה החוצה עוברת במחשב אחר.
    [string] $PortalUrl   = "",
    [string] $EnrollToken = "",
    # התקנה ללא חשבון: המחשב נחסם לחלוטין, וההסרה מחייבת קוד מהמוקד.
    # דגל מפורש ולא אסימון ריק, כי אסימון ריק נראה בדיוק כמו אסימון
    # שנשכח בטעות — ושני מצבים שנראים זהים הם מצב אחד שלא נבדק.
    [switch] $Unmanaged,
    # תיקייה עם קבצים בנויים. כשהיא ניתנת, אין בנייה מהמקור —
    # זה המסלול שהמתקין מהאתר משתמש בו, כי אין לו קוד מקור.
    [string] $SourcePath  = "",
    [switch] $SkipBuild
)

$ErrorActionPreference = 'Stop'

<#
    הפלט יוצא ב-UTF-8.

    המתקין קורא את הפלט ושומר אותו ליומן ההתקנה. בלי השורה הזו
    PowerShell כותב לצינור בקידוד של חלון המסוף (862 בעברית), והמתקין
    קורא UTF-8: כל שורה בעברית הגיעה ליומן כסימני שאלה, ונשארו רק
    השגיאות באנגלית.

    בלי BOM, כי הוא היה נכנס ליומן כתו ראשון. ובתוך try, כי בהרצה
    בלי מסוף כלל ההגדרה נכשלת, וזו אינה סיבה לעצור התקנה.
#>
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$ServiceName  = 'FilterPlusAgent'
$DisplayName  = 'FilterPlus Agent'
$Description  = 'סוכן FilterPlus - אכיפת חיבור אינטרנט מסונן ומאושר.'
$RepoRoot     = Split-Path -Parent $PSScriptRoot

# ---------------------------------------------------------------- בדיקות מקדימות

$identity  = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)

if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "יש להריץ את הסקריפט כמנהל מערכת."
}

# שירות BFE הוא התשתית שעליה WFP רץ. בלעדיו אין אכיפה.
$bfe = Get-Service -Name 'BFE' -ErrorAction SilentlyContinue

if (-not $bfe) {
    throw "שירות Base Filtering Engine אינו קיים. לא ניתן להתקין."
}

if ($bfe.Status -ne 'Running') {
    Write-Host "מפעיל את שירות BFE..." -ForegroundColor Yellow
    Start-Service -Name 'BFE'
}

# ---------------------------------------------------------------- בנייה

if (-not $SkipBuild -and -not $SourcePath) {
    Write-Host "בונה את הפתרון..." -ForegroundColor Cyan

    $publishRoot = Join-Path $RepoRoot 'artifacts'
    Remove-Item -Recurse -Force $publishRoot -ErrorAction SilentlyContinue

    dotnet publish (Join-Path $RepoRoot 'src\FilterPlus.Service\FilterPlus.Service.csproj') `
        -c Release -r win-x64 --self-contained false -o $publishRoot | Out-Null

    dotnet publish (Join-Path $RepoRoot 'src\FilterPlus.TrayApp\FilterPlus.TrayApp.csproj') `
        -c Release -r win-x64 --self-contained false -o $publishRoot | Out-Null

    dotnet publish (Join-Path $RepoRoot 'src\FilterPlus.Uninstaller\FilterPlus.Uninstaller.csproj') `
        -c Release -r win-x64 --self-contained false -o $publishRoot | Out-Null

    if ($LASTEXITCODE -ne 0) { throw "הבנייה נכשלה." }
}

# ---------------------------------------------------------------- השהיית השומרים

<#
    מסמן לשומרים שלא יתערבו, לפני כל דבר אחר.

    שלושה רכיבים בסוכן נלחמים במתקין בלי הסימן הזה: שירות
    השומר מחזיר את הסוכן, הסוכן מחזיר את השומר, ו-IntegrityWorker
    מקשיח מחדש כל שלושים שניות. כל אחד מהם מספיק כדי ש-Stop-Service
    ו-sc delete ייכשלו והקבצים יישארו נעולים.

    הסימן נכתב בעדכון אוטומטי, ולא בהתקנה ידנית — ולכן הוא
    נכתב גם כאן. כל התקנה היא התקנה, והשומרים צריכים לעמוד
    בצד בשתיהן.

    לסימן יש תפוגה של חמש דקות, ולכן התקנה שנקטעה אינה
    משתיקה אותם לנצח.
#>

$markerDir  = Join-Path $env:ProgramData 'FilterPlus\state'
$markerPath = Join-Path $markerDir 'update.lock'

try {
    New-Item -ItemType Directory -Force -Path $markerDir | Out-Null
    [System.IO.File]::WriteAllText($markerPath, (Get-Date).ToUniversalTime().ToString('o'))
}
catch {
    Write-Host "  ! לא ניתן לסמן התקנה בעיצומה: $($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host "    השומרים עלולים להתערב. אם ההתקנה נכשלת, זו הסיבה הראשונה לבדוק." -ForegroundColor Yellow
}

# ---------------------------------------------------------------- רשת ביטחון

<#
    מהרגע שהשירותים נמחקים ועד שהם נרשמים מחדש, המחשב
    חשוף. כל כשל בדרך משאיר אותו כך.

    זה קרה בשטח בעדכון ל-1.1.27: המתקין מחק את שני
    השירותים, שומר שהתעורר החזיר אחד מהם תוך שתי שניות,
    הקבצים נעלו, ההעתקה נכשלה — והמחשב נשאר בלי שירות סוכן
    כלל, עד שמישהו רשם אותו ידנית.

    המלכודת כאן רושמת את השירותים בחזרה ממה שיש בתיקייה,
    גם אם אלה הקבצים הישנים. גרסה ישנה שעובדת עדיפה על היעדר
    הגנה, והעדכון ינוסה שוב מאוחר יותר.
#>

$script:ServicesRemoved = $false

function Restore-ServicesAfterFailure {
    if (-not $script:ServicesRemoved) { return }

    $svcExe = Join-Path $InstallPath 'FilterPlus.Service.exe'
    $gdExe  = Join-Path $InstallPath 'FilterPlus.Guardian.exe'

    Write-Host ""
    Write-Host "ההתקנה נכשלה. מחזיר את השירותים כדי שהמחשב לא יישאר חשוף..." -ForegroundColor Yellow

    if ((Test-Path $svcExe) -and -not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
        & sc.exe create $ServiceName binPath= "`"$svcExe`"" start= auto obj= "LocalSystem" `
            DisplayName= "$DisplayName" | Out-Null
        & sc.exe failure $ServiceName reset= 0 actions= restart/5000/restart/5000/restart/10000 | Out-Null
        Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
        Write-Host "  $ServiceName הוחזר." -ForegroundColor Green
    }

    if ((Test-Path $gdExe) -and -not (Get-Service -Name 'FilterPlusGuardian' -ErrorAction SilentlyContinue)) {
        & sc.exe create 'FilterPlusGuardian' binPath= "`"$gdExe`"" start= auto obj= "LocalSystem" `
            DisplayName= "FilterPlus Guardian" | Out-Null
        & sc.exe failure 'FilterPlusGuardian' reset= 0 actions= restart/5000/restart/5000/restart/10000 | Out-Null
        Start-Service -Name 'FilterPlusGuardian' -ErrorAction SilentlyContinue
        Write-Host "  FilterPlusGuardian הוחזר." -ForegroundColor Green
    }

    Write-Host "  המחשב מוגן בגרסה שהייתה מותקנת. נסה את העדכון שוב." -ForegroundColor Yellow
}

trap {
    Restore-ServicesAfterFailure
    break
}

<#
    עצירת שירות שאינה מפילה את הסקריפט.

    -ErrorAction SilentlyContinue אינו מספיק. השורה בראש הקובץ
    קובעת $ErrorActionPreference = 'Stop', וחריגות מסוימות של
    Stop-Service — "Cannot open <name> service on computer" —
    עולות ככשל קטלני למרות הדגל, ומפילות את כל ההתקנה.

    זה נצפה בשטח: ההתקנה הוצגה כ"נכשלה (קוד 1)" בגלל שירות
    שכבר לא היה שם. שירות חסר הוא בדיוק המצב הרגיל בהתקנה
    ראשונה, ואחרי הסרה שלא הושלמה.

    ההחזרה היא true/false כדי שהקורא יוכל להחליט. אף אחד מהם
    אינו מפיל.
#>
function Stop-FilterPlusService {
    param([Parameter(Mandatory)] [string] $Name)

    try {
        $svc = Get-Service -Name $Name -ErrorAction Stop
    }
    catch {
        # אין שירות כזה. אין מה לעצור, וזה אינו כשל.
        return $true
    }

    if ($svc.Status -eq 'Stopped') { return $true }

    try {
        Stop-Service -Name $Name -Force -ErrorAction Stop
        return $true
    }
    catch {
        Write-Host "  ! עצירת $Name נכשלה: $($_.Exception.Message)" -ForegroundColor Yellow
        return $false
    }
}

<#
    משחרר את הקשחת השירותים, כדי שאפשר יהיה לעצור ולמחוק אותם.

    ההתקנה אינה משאירה למנהלים את הזכות לשנות את הרשאות השירות
    (WD), ולכן sc sdset מתהליך של מנהל נכשל ב-Access Denied. רק
    SYSTEM יכול לשחרר.

    שני מסלולים:
      · העדכון האוטומטי רץ כ-SYSTEM ממילא, והפקודה הישירה מצליחה.
      · התקנה ידנית והסרה מאושרת רצות כמנהל. שם השחרור רץ דרך
        משימה מתוזמנת חד-פעמית כ-SYSTEM, שנמחקת מיד.

    זו אינה חומה, ואין להציג אותה ככזו: מנהל שיודע ליצור משימה
    כ-SYSTEM יכול לעשות את אותו הדבר ביד. מה שהשתנה הוא שפקודה
    אחת של sc כבר אינה מספיקה, ושיצירת משימה כזו משאירה רישום
    ביומן המשימות של Windows.

    הבדיקה היא על התוצאה ולא על קוד היציאה: sdshow אחרי השחרור
    צריך להראות שלמנהלים יש זכות עצירה (WP). פקודה שהצליחה ולא
    תפסה גרועה מכשל גלוי.
#>
function Unlock-FilterPlusService {
    param([Parameter(Mandatory)] [string] $Name)

    $default = 'D:(A;;CCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)'

    function Test-Released {
        $shown = ((& sc.exe sdshow $Name) -join '') -replace '\s', ''
        return $shown -match '\(A;;[A-Z]*WP[A-Z]*;;;BA\)'
    }

    & sc.exe sdset $Name $default | Out-Null

    if (Test-Released) { return $true }

    $task = 'FilterPlus-Unlock-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)

    try {
        $action    = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\sc.exe" `
                         -Argument "sdset $Name $default"
        $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -RunLevel Highest

        # ברירת המחדל של Windows אינה מפעילה משימה במחשב שרץ על סוללה.
        # בלי ההיתר, בנייד מנותק מהחשמל המשימה נרשמת ואינה רצה.
        $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

        Register-ScheduledTask -TaskName $task -Action $action -Principal $principal `
            -Settings $settings -Force | Out-Null
        Start-ScheduledTask -TaskName $task

        # המשימה היא פקודה אחת של sc. עשר שניות הן מרווח נדיב.
        for ($i = 0; $i -lt 20; $i++) {
            Start-Sleep -Milliseconds 500
            if (Test-Released) { break }
        }
    }
    catch {
        Write-Host "  ! שחרור הרשאות $Name כ-SYSTEM נכשל: $($_.Exception.Message)" -ForegroundColor Yellow
    }
    finally {
        Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
    }

    if (Test-Released) { return $true }

    Write-Host "  ! הרשאות $Name לא שוחררו. העצירה והמחיקה שלו ייכשלו." -ForegroundColor Yellow
    return $false
}

# ---------------------------------------------------------------- עצירת מופע קיים

$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue

if ($existing) {
    Write-Host "עוצר מופע קיים של השירות..." -ForegroundColor Yellow

    <#
        משחרר את ההקשחה לפני העצירה.

        התקנה קודמת הסירה ממנהלים את הזכות לעצור, ולכן בלי השחרור
        הזה ההתקנה מחדש הייתה נכשלת בשקט: Stop-Service עם
        SilentlyContinue אינו מתלונן, sc delete נכשל, ו-sc create
        נכשל אחריו — והמשתמש היה מקבל "ההתקנה נכשלה" בלי סיבה.

        השומר מוסר ראשון, כדי שלא יחזיר את הסוכן באמצע.
    #>
    <#
        שני השירותים משוחררים מראש, לפני שנוגעים באחד מהם.

        השחרור כ-SYSTEM לוקח שנייה או שתיים. כשהוא רץ בתוך הלולאה,
        השומר כבר נמחק בזמן שהסוכן עוד ממתין לשחרור שלו — והסוכן
        ראה שומר חסר ודיווח "שירות השומר הוסר מהמערכת" כחבלה.
        נצפה בהתקנה חוזרת של 1.1.61: התראת שווא לבעל החשבון על
        התקנה שהוא עצמו הריץ.
    #>
    foreach ($name in @('FilterPlusGuardian', $ServiceName)) {
        if (Get-Service -Name $name -ErrorAction SilentlyContinue) {
            [void](Unlock-FilterPlusService -Name $name)
        }
    }

    foreach ($name in @('FilterPlusGuardian', $ServiceName)) {
        if (Get-Service -Name $name -ErrorAction SilentlyContinue) {

            <#
                וגם ההקשחה על מפתח הרישום, לא רק על אובייקט השירות.
                
                הן שתי הרשאות נפרדות לגמרי, והשחרור טיפל רק באחת.
                sc create, sc description ו-sc failure כותבים כולם
                למפתח — ומנהל שאין לו SetValue מקבל Access denied.
                
                כלומר כל התקנה חוזרת התנגשה בהקשחה שההתקנה הקודמת
                יצרה. זה מה שהרג את העדכון ל-1.1.27 אחרי שהשירותים
                כבר נמחקו, והשאיר את המחשב בלי סוכן.
                
                הירושה מוחזרת והכללים המפורשים מוסרים; ההקשחה תוחל
                מחדש בסוף ההתקנה ממילא.
            #>
            try {
                $hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
                    [Microsoft.Win32.RegistryHive]::LocalMachine,
                    [Microsoft.Win32.RegistryView]::Default)

                $key = $hklm.OpenSubKey(
                    "SYSTEM\CurrentControlSet\Services\$name",
                    [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
                    [System.Security.AccessControl.RegistryRights]::ChangePermissions)

                if ($key) {
                    $acl = $key.GetAccessControl()
                    $acl.SetAccessRuleProtection($false, $true)
                    $key.SetAccessControl($acl)
                    $key.Close()
                }
            }
            catch {
                Write-Host "  ! שחרור הרשאות הרישום של $name נכשל: $($_.Exception.Message)" `
                    -ForegroundColor Yellow
            }

            [void](Stop-FilterPlusService -Name $name)
            & sc.exe delete $name | Out-Null
        }
    }

    Start-Sleep -Seconds 2

    [void](Stop-FilterPlusService -Name $ServiceName)
    Start-Sleep -Seconds 2

    & sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 2

    # מכאן והלאה המחשב חשוף עד ש-sc create ירוץ. המלכודת למעלה
    # מחזירה את השירותים אם משהו בדרך נכשל.
    $script:ServicesRemoved = $true
}

Get-Process -Name 'FilterPlus.TrayApp' -ErrorAction SilentlyContinue | Stop-Process -Force

<#
    פרטי הרישום שכבר שמורים במחשב, לפני שההעתקה דורסת אותם.

    עדכון אינו מקבל קוד התקנה, וההעתקה מחליפה את appsettings.json
    בקובץ של המטען, שבו הקוד ריק. הסוכן המשיך לעבוד עם אסימון המחשב
    שבידו, עד שזה פג — ואז ביקש להירשם מחדש בלי קוד, והשרת דחה אותו.

    נצפה בשטח: מחשב שעודכן איבד קשר שבוע אחרי הרישום ונשאר מנותק.

    נשמרים שלושת השדות שנכתבים רק בהתקנה ראשונה. ערך שנמסר במפורש
    בהרצה הזו גובר על השמור.
#>
$existingEnroll = @{}

$existingConfigForEnroll = Join-Path $InstallPath 'appsettings.json'

if (Test-Path $existingConfigForEnroll) {
    try {
        $prevServer = (Get-Content $existingConfigForEnroll -Raw | ConvertFrom-Json).Server

        foreach ($field in 'EnrollToken', 'NetworkFloor', 'UninstallPolicy') {
            if ($prevServer.$field) { $existingEnroll[$field] = $prevServer.$field }
        }
    }
    catch {
        Write-Host "  ! לא ניתן לקרוא את פרטי הרישום הקיימים: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

<#
    הכתובת שהמחשב כבר מכוון אליה, לפני שההעתקה דורסת אותה.

    appsettings.json נוסע במטען עם ברירת מחדל שאינה קיימת בפועל,
    וההעתקה מחליפה בו את הקובץ המותקן. השדרוג האוטומטי מריץ את
    המתקין עם --quiet בלבד ואינו מעביר -ServerUrl, ולכן בלי הלכידה
    הזו כל עדכון היה יכול להסיט את המחשב לכתובת ברירת המחדל.

    נצפה בשטח: אחרי עדכון שנקטע, appsettings הצביע על api.safeme.io,
    השם לא נפתר, וכל משיכת מדיניות נכשלה. מחשב שאיבד את הכתובת שלו
    אינו יכול גם לקבל את העדכון שיתקן אותה — הוא יוצא מהישג יד.

    שדרוג אינו הרגע לשנות שרת. אם נמסרה כתובת במפורש היא גוברת,
    ואחרת שומרים את מה שהיה.
#>
$existingServerUrl = $null

if (-not $PSBoundParameters.ContainsKey('ServerUrl')) {
    $existingConfig = Join-Path $InstallPath 'appsettings.json'

    if (Test-Path $existingConfig) {
        try {
            $prev = (Get-Content $existingConfig -Raw | ConvertFrom-Json).Server.BaseUrl

            if ($prev) {
                $existingServerUrl = $prev
                Write-Host "משמר את כתובת השרת הקיימת: $prev" -ForegroundColor DarkGray
            }
        }
        catch {
            Write-Host "  ! לא ניתן לקרוא את התצורה הקיימת: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

# ---------------------------------------------------------------- העתקת קבצים

Write-Host "מעתיק קבצים אל $InstallPath..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $InstallPath | Out-Null
$copyFrom = if ($SourcePath) { $SourcePath } else { Join-Path $RepoRoot 'artifacts' }

if (-not (Test-Path $copyFrom)) { throw "תיקיית המקור לא נמצאה: $copyFrom" }

<#
    ממתינים שהתהליכים באמת ייצאו, ולא רק שהשירות ידווח "עצור".

    Stop-Service חוזר כשמנהל השירותים מסמן את השירות כעצור, והתהליך
    עצמו יוצא רגע אחר כך. בפער הזה הקבצים עדיין נעולים, וההעתקה
    נופלת על "because it is being used by another process".

    נצפה בשטח: שתי הרצות רצופות נכשלו על FilterPlus.Core.dll, והשלישית
    הצליחה בלי ששונה דבר — הפער פשוט הספיק לחלוף. תקלה שנעלמת כשמנסים
    שוב היא בדיוק הסוג שנראה אקראי ומבזבז שעה על חיפוש במקום הלא נכון.
#>
$waitUntil = (Get-Date).AddSeconds(30)

while ((Get-Date) -lt $waitUntil) {
    $alive = @(Get-Process -Name 'FilterPlus.Service', 'FilterPlus.Guardian', 'FilterPlus.TrayApp', 'FilterPlus.Uninstaller' `
        -ErrorAction SilentlyContinue)

    if ($alive.Count -eq 0) { break }

    Start-Sleep -Milliseconds 500
}

$stillAlive = @(Get-Process -Name 'FilterPlus.Service', 'FilterPlus.Guardian', 'FilterPlus.TrayApp', 'FilterPlus.Uninstaller' `
    -ErrorAction SilentlyContinue)

if ($stillAlive.Count -gt 0) {
    Write-Host "  ! תהליכים שעדיין רצים: $(($stillAlive | ForEach-Object { $_.Name }) -join ', ')" `
        -ForegroundColor Yellow
}

<#
    וגם ניסיון חוזר, כי המתנה אינה ערובה.

    סורק אנטי-וירוס או אינדוקס יכולים להחזיק קובץ שנייה או שתיים
    אחרי שהתהליך שכתב אותו נגמר, וזה אינו משהו שאפשר להמתין לו
    בוודאות. שלושה ניסיונות עם שהייה ביניהם מכסים את זה, וכישלון
    אחרי כולם הוא כשל אמיתי שראוי שיעצור את ההתקנה.
#>
$copied = $false

foreach ($attempt in 1..3) {
    try {
        Copy-Item -Path (Join-Path $copyFrom '*') -Destination $InstallPath -Recurse -Force -ErrorAction Stop
        $copied = $true
        break
    }
    catch {
        if ($attempt -eq 3) { throw }

        Write-Host "  · העתקה נכשלה (ניסיון $attempt). ממתין ומנסה שוב..." -ForegroundColor DarkGray
        Start-Sleep -Seconds 3
    }
}

if (-not $copied) { throw "העתקת הקבצים נכשלה." }

# ---------------------------------------------------------------- קונפיגורציה

$configPath = Join-Path $InstallPath 'appsettings.json'
$config = Get-Content $configPath -Raw | ConvertFrom-Json

if ($existingServerUrl) { $ServerUrl = $existingServerUrl }

$config.Server.BaseUrl = $ServerUrl

<#
    כתיבה מיד, ולא רק בסוף.

    בין הנקודה הזו לכתיבה שבסוף יש עוד שלבים שעלולים להיכשל, וכל
    כשל כזה השאיר על הדיסק את appsettings של המטען — כלומר את
    ברירת המחדל שאינה קיימת. הקובץ נכתב שוב בסוף עם שאר השדות;
    הכתיבה כאן רק מבטיחה שהכתובת נכונה מהרגע הראשון.
#>
$config | ConvertTo-Json -Depth 10 | Out-File $configPath -Encoding utf8

# שני המארחים נשארים פתוחים גם בחסימה מלאה: ה-API כדי שהמחשב
# יוכל לדווח ולקבל שחרור, והפורטל כדי שיהיה מסך שאפשר לשחרר ממנו.
$allowHosts = @(([Uri]$ServerUrl).Host)

if ($PortalUrl) {
    $portalHost = ([Uri]$PortalUrl).Host

    if ($portalHost -and $allowHosts -notcontains $portalHost) {
        $allowHosts += $portalHost
    }
}

$config.Server.AlwaysAllowHosts = $allowHosts

if ($Unmanaged -and $EnrollToken) {
    throw "אי אפשר להעביר גם -Unmanaged וגם -EnrollToken. יש לבחור אחד."
}

# ---------------------------------------------------------------- שער הבטיחות
#
# חסימה מוחלטת בלי מפתח לאימות קודי הסרה היא חסימה לצמיתות.
#
# במסלול הרגיל המפתח מגיע מהשרת בתשובת הרישום. כאן אין רישום, ולכן
# הוא חייב להיות מוטבע בהתקנה. אם הוא חסר — עדיף להיכשל עכשיו, כשעוד
# לא נגענו במחשב, מאשר לחסום אותו ולגלות זאת אחר כך בטלפון.

if ($Unmanaged) {
    $embedded = $config.Server.UninstallPublicKeyPem

    if (-not $embedded -or $embedded -notmatch 'BEGIN PUBLIC KEY') {
        throw @"
התקנה ללא חשבון בוטלה: חסר מפתח ציבורי לאימות קודי הסרה.

בלעדיו המחשב היה נחסם בלי שום דרך לשחרר אותו, גם לא מהמוקד.
המפתח מוטבע בשלב האריזה. יש לארוז מחדש עם build/pack.ps1.
"@
    }
}

# פרטי הרישום שנשמרו מההתקנה הקודמת. לא בהתקנה ללא חשבון, שאין בה רישום.
if (-not $Unmanaged) {
    if (-not $EnrollToken -and $existingEnroll.EnrollToken) {
        $config.Server.EnrollToken = $existingEnroll.EnrollToken
    }

    if (-not $NetworkFloor)    { $NetworkFloor    = $existingEnroll.NetworkFloor }
    if (-not $UninstallPolicy) { $UninstallPolicy = $existingEnroll.UninstallPolicy }
}

if ($EnrollToken) { $config.Server.EnrollToken = $EnrollToken }

if ($NetworkFloor) {
    $config.Server | Add-Member -NotePropertyName NetworkFloor `
        -NotePropertyValue $NetworkFloor -Force
}

if ($UninstallPolicy) {
    $config.Server | Add-Member -NotePropertyName UninstallPolicy `
        -NotePropertyValue $UninstallPolicy -Force
}

# הסוכן קורא את הדגל הזה בעלייה ונכנס לחסימה מוחלטת. הוא נכתב
# לקובץ התצורה ולא נגזר מהיעדר אסימון: קובץ תצורה שנפגם והשמיט
# אסימון היה מפעיל חסימה מוחלטת בטעות.
$config.Server | Add-Member -NotePropertyName Unmanaged -NotePropertyValue ([bool]$Unmanaged) -Force

$config | ConvertTo-Json -Depth 10 | Out-File $configPath -Encoding utf8

# ---------------------------------------------------------------- הקשחת הרשאות

Write-Host "מקשיח הרשאות על תיקיית ההתקנה..." -ForegroundColor Cyan

# הסרת ירושה, ואז הענקת שליטה ל-SYSTEM ולמנהלים בלבד.
# למשתמשים נשארת הרשאת קריאה והרצה, שנדרשת להפעלת אייקון המגש.
& icacls.exe $InstallPath /inheritance:r | Out-Null
& icacls.exe $InstallPath /grant:r "*S-1-5-18:(OI)(CI)F" | Out-Null
& icacls.exe $InstallPath /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
& icacls.exe $InstallPath /grant:r "*S-1-5-32-545:(OI)(CI)RX" | Out-Null

# ---------------------------------------------------------------- רישום השירות

Write-Host "רושם את השירות..." -ForegroundColor Cyan

$exePath = Join-Path $InstallPath 'FilterPlus.Service.exe'

& sc.exe create $ServiceName binPath= "`"$exePath`"" start= auto obj= "LocalSystem" DisplayName= "$DisplayName" | Out-Null
& sc.exe description $ServiceName "$Description" | Out-Null

# התאוששות אוטומטית: הפעלה מחדש בכל כשל, ללא איפוס מונה הכשלים
& sc.exe failure $ServiceName reset= 0 actions= restart/5000/restart/5000/restart/10000 | Out-Null
& sc.exe failureflag $ServiceName 1 | Out-Null

# הרצה גם ב-Safe Mode, כדי שאתחול למצב בטוח לא יעקוף את האכיפה
foreach ($mode in @('Minimal', 'Network')) {
    $key = "HKLM:\SYSTEM\CurrentControlSet\Control\SafeBoot\$mode\$ServiceName"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(Default)' -Value 'Service'
}

# ---------------------------------------------------------------- שירות השומר

<#
    שני שירותים ששומרים זה על זה.

    שירות אינו יכול לשמור על עצמו: ברגע שהוא נעצר, כל קוד שבתוכו
    נעצר איתו. sc failure מחזיר שירות שקרס, אך עצירה בפקודה אינה כשל
    ומבחינת Windows לא קרה דבר.

    כדי לכבות את ההגנה צריך עכשיו לעצור את שניהם בתוך פחות משתי
    שניות — ואז המשימה המתוזמנת עוד ממתינה ברקע.
#>

Write-Host "רושם את שירות השומר..." -ForegroundColor Cyan

$guardianName = 'FilterPlusGuardian'
$guardianExe  = Join-Path $InstallPath 'FilterPlus.Guardian.exe'

& sc.exe create $guardianName binPath= "`"$guardianExe`"" start= auto obj= "LocalSystem" `
    DisplayName= "FilterPlus Guardian" | Out-Null
& sc.exe description $guardianName "מחזיר את שירות FilterPlus אם נעצר." | Out-Null
& sc.exe failure $guardianName reset= 0 actions= restart/5000/restart/5000/restart/10000 | Out-Null
& sc.exe failureflag $guardianName 1 | Out-Null

foreach ($mode in @('Minimal', 'Network')) {
    $key = "HKLM:\SYSTEM\CurrentControlSet\Control\SafeBoot\$mode\$guardianName"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(Default)' -Value 'Service'
}

# ---------------------------------------------------------------- הקשחת השירותים

<#
    מסיר ממנהלים את הזכות לעצור ולמחוק את השירותים.

    עד כאן כל מי שיש לו הרשאות מנהל יכול היה להריץ sc stop, והשומר
    היה מחזיר תוך שתי שניות. זה עבד, אבל זו הייתה תחרות — והדרך
    לנצח בה היא פשוט להריץ את הפקודה בלולאה.

    עכשיו הפקודה עצמה נכשלת ב-Access Denied. SYSTEM שומר על שליטה
    מלאה, ולכן העדכון האוטומטי, השומר וההסרה המסודרת ממשיכים לעבוד.

    מה זה **אינו**: חומה. מנהל יכול לקחת בעלות על האובייקט ולשכתב
    את ההרשאות. אבל זו כבר פעולה מכוונת בכמה שלבים, שמשאירה עקבות
    ביומן — ולא שורה אחת. זו כל המטרה הריאלית בלי מנהל התקן חתום.

    פירוט ההרשאות:
      CC  שאילתת הגדרות      LC  שאילתת מצב
      SW  מניית תלויות       RP  הפעלה
      WP  עצירה              DT  השהיה
      LO  תשאול              CR  פקודה מותאמת
      RC  קריאת הרשאות       SD  מחיקה
      WD  שינוי הרשאות       WO  שינוי בעלות

    למנהלים ניתנות שאילתה והפעלה בלבד — לא WP, לא SD, לא DC,
    ולא WD. היעדר DC הוא שעוצר את sc config, שהוא מסלול העקיפה
    השקט ביותר: החלפת נתיב ההרצה משאירה שירות בשם FilterPlus שמריץ
    משהו אחר, והכול נראה תקין.

    WD הוסר ממנהלים (גרסה 1.1.61). עד אז הוא נשאר כוויתור מחושב,
    כדי שהמתקין — שרץ כמנהל בהתקנה ידנית — יוכל לשחרר את ההקשחה
    בפקודת sc sdset אחת. המחיר היה שכל מנהל יכול היה לעשות אותו
    הדבר באותה פקודה.

    עכשיו רק SYSTEM משחרר. המתקין וההסרה עושים זאת דרך
    Unlock-FilterPlusService, שרץ כ-SYSTEM. מנהל עדיין יכול להגיע
    לשם — בנטילת בעלות או במשימה כ-SYSTEM — אבל לא בשורה אחת.
#>

Write-Host "מקשיח את הרשאות השירותים..." -ForegroundColor Cyan

$hardened = 'D:(A;;CCLCSWRPWPDTLOCRSDRCWDWO;;;SY)(A;;CCLCSWRPLOCRRC;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)'

foreach ($name in @($ServiceName, $guardianName)) {
    & sc.exe sdset $name $hardened | Out-Null

    # אימות בשטח: הרשאה שלא נתפסה גרועה מהרשאה שלא נוסתה, כי היא
    # יוצרת ביטחון שאינו קיים
    $applied = (& sc.exe sdshow $name) -join ''

    if (($applied -replace '\s', '') -notmatch '\(A;;CCLCSWRPLOCRRC;;;BA\)') {
        Write-Host "  ! הקשחת $name לא נתפסה. השירות עדיין ניתן לעצירה בידי מנהל." `
            -ForegroundColor Yellow
    }
}

# ---------------------------------------------------------------- הרשאות הרישום

<#
    מגן על מפתחות הרישום של השירותים.

    לא מפני sc config — אותו עוצרת הקשחת אובייקט השירות, שאינה
    מעניקה למנהלים את DC. sc config אינו כותב לרישום מהתהליך
    הקורא אלא שולח RPC ל-SCM, וה-SCM כותב כ-SYSTEM — כלומר ה-ACL
    כאן לא היה עוצר אותו בכל מקרה.

    מה שהוא כן עוצר: עריכה ישירה של המפתח, שעוקפת את SCM לגמרי.
    reg add על ImagePath, או regedit ביד. שם אין בקשת RPC ואין
    בדיקת זכויות על השירות — יש רק ההרשאות של המפתח עצמו.

    התוצאה של עקיפה כזו זהה בשני המסלולים, והיא שקטה במיוחד:
    שירות בשם FilterPlus שמריץ משהו אחר. הכול נראה מותקן ותקין,
    השירות "רץ", ובפועל אין הגנה.

    מנהלים מקבלים קריאה בלבד — ובנוסף שינוי הרשאות ובעלות, מאותה
    סיבה שהם קיבלו אותם על אובייקט השירות: בלעדיהם ההסרה וההתקנה
    מחדש היו נתקעות. שני צעדים במקום אחד, והשני מזוהה.
#>

Write-Host "מגן על מפתחות הרישום..." -ForegroundColor Cyan

<#
    פתיחה מפורשת עם ChangePermissions.

    Get-Item פותח את המפתח לקריאה בלבד, ו-SetAccessControl עליו נכשל
    ב-"Cannot write to the registry key" — גם כשמריצים כמנהל. זו
    הייתה התקלה: הבלוק רץ, נכשל, הדפיס אזהרה צהובה שאיש לא רואה
    בעדכון אוטומטי, וההגנה מעולם לא הוחלה.
#>

$hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
    [Microsoft.Win32.RegistryHive]::LocalMachine,
    [Microsoft.Win32.RegistryView]::Default)

foreach ($name in @($ServiceName, $guardianName)) {
    try {
        $key = $hklm.OpenSubKey(
            "SYSTEM\CurrentControlSet\Services\$name",
            [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
            [System.Security.AccessControl.RegistryRights]::ChangePermissions)

        if (-not $key) { throw "המפתח אינו קיים" }

        $acl = $key.GetAccessControl()
        $acl.SetAccessRuleProtection($true, $false)

        foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRule($rule) }

        $inherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit

        $acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule(
            'NT AUTHORITY\SYSTEM', 'FullControl', $inherit, 'None', 'Allow')))

        # קריאה, ושתי הזכויות שמאפשרות שחזור מכוון
        $acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule(
            'BUILTIN\Administrators',
            'ReadKey, ChangePermissions, TakeOwnership',
            $inherit, 'None', 'Allow')))

        <#
            קריאה למשתמשים רגילים — לא ויתור, תיקון.

            בלי הכלל הזה נשברת בדיקת מצב השירות מכל תהליך לא-מוסלם.
            SCM קורא את DisplayName מהמפתח בהתחזות לקורא, ולכן
            GetServiceDisplayName מחזיר Access denied — ו-ServiceController
            מתרגם את זה ל"השירות לא נמצא". אפליקציית המגש מסיקה שהסוכן
            הוסר, ומנסה להפעילו כל שתי דקות בלי סיכוי.

            קריאה אינה מחלישה דבר. מה שנחסם כאן הוא כתיבה ל-ImagePath,
            והתוכן עצמו גלוי ממילא לכל משתמש דרך sc qc. כך בדיוק בנויים
            שירותי המערכת: Spooler נותן ReadKey ל-BUILTIN\Users.

            השורה נוספה אחרי שההגנה הראשונה נבדקה רק מהצד שהוקשח.
            האימות למטה בודק מעכשיו גם את הצד שנשבר.
        #>
        $acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule(
            'BUILTIN\Users', 'ReadKey', $inherit, 'None', 'Allow')))

        $key.SetAccessControl($acl)
        $key.Close()

        <#
            אימות בקריאה חוזרת.

            הכתיבה יכולה להצליח ולא לתפוס. הגנה שלא נתפסה גרועה
            מהיעדר הגנה, כי היא יוצרת ביטחון שאינו קיים — ולכן
            נבדק כאן מה באמת יושב על המפתח.
        #>
        $check = (Get-Acl "HKLM:\SYSTEM\CurrentControlSet\Services\$name")

        $adminsWrite = $check.Access | Where-Object {
            $_.IdentityReference -like '*Administrators' -and
            $_.RegistryRights -band [System.Security.AccessControl.RegistryRights]::SetValue
        }

        if (-not $check.AreAccessRulesProtected -or $adminsWrite) {
            Write-Host "  ! הגנת הרישום של $name לא נתפסה. sc config עדיין אפשרי." `
                -ForegroundColor Yellow
        }

        # והצד השני: הקשחה שחוסמת גם קריאה שוברת את בדיקת המצב במגש
        $usersRead = $check.Access | Where-Object {
            $_.IdentityReference -like '*Users' -and
            $_.AccessControlType -eq 'Allow' -and
            $_.RegistryRights -band [System.Security.AccessControl.RegistryRights]::ReadKey
        }

        if (-not $usersRead) {
            Write-Host "  ! משתמשים רגילים אינם יכולים לקרוא את מפתח $name. בדיקת מצב השירות תיכשל." `
                -ForegroundColor Yellow
        }
    }
    catch {
        Write-Host "  ! הגנת הרישום של $name נכשלה: $($_.Exception.Message)" `
            -ForegroundColor Yellow
    }
}

# ---------------------------------------------------------------- משימת גיבוי

Write-Host "יוצר משימה מתוזמנת כשכבת גיבוי..." -ForegroundColor Cyan

<#
    השכבה השלישית.

    היא איטית — פעם ברבע שעה — ובכוונה: היא לא נועדה להיות ההגנה
    אלא הרשת שמתחתיה, למקרה ששני השירותים נעצרו יחד. היא מפעילה את
    שניהם, כי החזרת אחד מהם מספיקה להחזיר את השני.
#>
$action    = New-ScheduledTaskAction -Execute 'cmd.exe' `
                -Argument "/c sc start $ServiceName & sc start $guardianName"
$trigger   = New-ScheduledTaskTrigger -Once -At (Get-Date) `
                -RepetitionInterval (New-TimeSpan -Minutes 15) `
                -RepetitionDuration (New-TimeSpan -Days 3650)
$principalTask = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
                -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName 'FilterPlus\Guardian' -Action $action -Trigger $trigger `
    -Principal $principalTask -Settings $settings -Force | Out-Null

# ---------------------------------------------------------------- הפעלה

Write-Host "מפעיל את השירות..." -ForegroundColor Cyan

Start-Service -Name $ServiceName
Start-Service -Name $guardianName
Start-Sleep -Seconds 3

$service = Get-Service -Name $ServiceName

if ($service.Status -ne 'Running') {
    throw "השירות לא עלה. בדוק את יומן האירועים תחת המקור FilterPlus."
}

# ההתקנה הסתיימה, והשומרים חוזרים לתפקידם מיד ולא בעוד חמש דקות.
try { Remove-Item $markerPath -Force -ErrorAction SilentlyContinue } catch { }

Write-Host ""
Write-Host "ההתקנה הושלמה." -ForegroundColor Green
Write-Host "  שירות : $ServiceName ($($service.Status))"
Write-Host "  נתיב  : $InstallPath"
Write-Host "  שרת   : $ServerUrl"
Write-Host ""
Write-Host "אייקון המגש יעלה אוטומטית תוך כמה שניות בכל סשן משתמש מחובר."

# ---------------------------------------------------------------- המלצות

<#
    שתי ההמלצות האלה אינן קישוט.

    FilterPlus מגן על ההתקנה של Windows שהוא רץ בתוכה. שתי הדרכים שהוא
    אינו יכול לסגור בעצמו הן חשבון משתמש עם הרשאות מנהל, ואתחול
    ממערכת הפעלה אחרת — ושתיהן נסגרות בפעולה חד-פעמית של ההורה.

    עדיף שההורה יידע ויחליט, מאשר שיניח שהכול מכוסה.
#>

Write-Host ""
Write-Host "  כדי שההגנה תהיה מלאה:" -ForegroundColor Cyan
Write-Host ""

# בדיקת הרשאות של המשתמשים המקומיים
$adminGroup = (Get-LocalGroup -SID 'S-1-5-32-544' -ErrorAction SilentlyContinue).Name

$localAdmins = @()

if ($adminGroup) {
    $localAdmins = Get-LocalGroupMember -Group $adminGroup -ErrorAction SilentlyContinue |
        Where-Object { $_.ObjectClass -eq 'User' -and $_.PrincipalSource -eq 'Local' } |
        # שני לוכסנים: '\' לבדו הוא ביטוי רגולרי לא חוקי וזורק
        # "Illegal \ at end of pattern". זה קרה אחרי שההתקנה כבר
        # הצליחה, והפיל את קוד היציאה ל-1 — התקנה תקינה שנראתה כשל.
        ForEach-Object { ($_.Name -split '\\')[-1] } |
        Where-Object { $_ -notin @('Administrator', 'DefaultAccount', 'WDAGUtilityAccount') }
}

if ($localAdmins.Count -gt 0) {
    Write-Host "  [!] חשבונות עם הרשאות מנהל: $($localAdmins -join ', ')" -ForegroundColor Yellow
    Write-Host "      מנהל מערכת יכול לעצור את FilterPlus. אם זה החשבון שהילד"
    Write-Host "      משתמש בו, מומלץ להפוך אותו למשתמש רגיל:"
    Write-Host "        Settings > Accounts > Family & other users"
} else {
    Write-Host "  [OK] אין חשבונות משתמש עם הרשאות מנהל." -ForegroundColor Green
}

Write-Host ""
Write-Host "  [!] סיסמת BIOS וביטול אתחול מהתקן חיצוני" -ForegroundColor Yellow
Write-Host "      אתחול ממקל USB עם מערכת אחרת עוקף כל תוכנה שרצה"
Write-Host "      ב-Windows, כולל FilterPlus. זו פעולה חד-פעמית בהגדרות"
Write-Host "      ה-BIOS, וללא הסתמכות עליה נשארת דלת פתוחה."
Write-Host ""

<#
    קוד יציאה מפורש.

    בלעדיו powershell.exe -File מחזיר את $LASTEXITCODE של הפקודה
    הנייטיבית האחרונה, או 1 אם שגיאה כלשהי התרחשה בדרך. שני המצבים
    האלה אינם אומרים דבר על הצלחת ההתקנה — וכשל בשורת תצוגה הפך
    התקנה מוצלחת ל"נכשלה (קוד 1)".

    כשל אמיתי עוצר קודם, דרך throw, ומחזיר קוד שאינו אפס.
#>
exit 0
