# Decode a single PNG from stdin; no image files or OCR transcript are emitted.
$ErrorActionPreference = 'Stop'

try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    Add-Type -AssemblyName System.Drawing
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
    $taskMethod = [System.WindowsRuntimeSystemExtensions].GetMethods() |
        Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
            $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
        Select-Object -First 1

    function Wait-WalkWinRtResult($Operation, [type]$ResultType) {
        $task = $taskMethod.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
        return $task.GetAwaiter().GetResult()
    }

    $source = New-Object System.IO.MemoryStream
    [Console]::OpenStandardInput().CopyTo($source)
    $source.Position = 0
    $bitmap = [System.Drawing.Bitmap]::FromStream($source)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { throw 'visual-ocr-language' }

    function Read-WalkBitmapWords([System.Drawing.Bitmap]$Image) {
        $encoded = New-Object System.IO.MemoryStream
        $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
        $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
        try {
            $Image.Save($encoded, [System.Drawing.Imaging.ImageFormat]::Png)
            $writer.WriteBytes($encoded.ToArray())
            $null = Wait-WalkWinRtResult ($writer.StoreAsync()) ([uint32])
            $null = $writer.DetachStream()
            $stream.Seek(0)
            $decoder = Wait-WalkWinRtResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $software = Wait-WalkWinRtResult ($decoder.GetSoftwareBitmapAsync(
                [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
                [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
            try { return Wait-WalkWinRtResult ($engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult]) }
            finally { $software.Dispose() }
        } finally {
            $writer.Dispose()
            $stream.Dispose()
            $encoded.Dispose()
        }
    }

    function Get-WalkKnownLabels($Result, [string]$BrokerPattern, [int]$Left,
        [int]$Top, [int]$Scale, [string]$Region) {
        foreach ($line in $Result.Lines) {
            $s = ($line.Text -replace '\s+', '').TrimEnd([char]':')
            $tag = if ($s -match ('^(?:' + $BrokerPattern + ')$')) { 'broker-label' }
                elseif ($s -match '^(Talk|Speak|\u4ea4\u8c08|\u4ea4\u8ac7|\u5bf9\u8bdd|\u5c0d\u8a71)$') { 'talk-action' }
                elseif ($s -match $BrokerPattern) { 'broker-reference' }
                elseif ($s -match '\u77a7\u77a7\u8fd9\u662f\u8c01|\u53bb\u628a\u9910\u533a|newface|kick.{0,36}tray') { 'broker-dialogue-line' }
                elseif ($s -match '^(?:\u2605?(?:\u4efb\u52a1|\u4efb\u52d9))?(\u884c\u5427|Alright|Baiklah|\u0e40\u0e2d\u0e32\u0e40\u0e16\u0e2d\u0e30)[.\u2026]{0,8}$') { 'broker-first-reply' }
                elseif ($s -match '^(\u70b9\u51fb\u8df3\u8fc7|\u9ede\u64ca\u8df3\u904e|TaptoSkip|ClicktoSkip)$') { 'intake-skip' }
                else { $null }
            if (!$tag -or $line.Words.Count -eq 0) { continue }
            $minX = [double]::PositiveInfinity
            $minY = [double]::PositiveInfinity
            $maxX = 0
            $maxY = 0
            foreach ($word in $line.Words) {
                $r = $word.BoundingRect
                $minX = [Math]::Min($minX,$r.X)
                $minY = [Math]::Min($minY,$r.Y)
                $maxX = [Math]::Max($maxX,$r.X+$r.Width)
                $maxY = [Math]::Max($maxY,$r.Y+$r.Height)
            }
            @{ tag=$tag; x=$Left+[int]($minX/$Scale); y=$Top+[int]($minY/$Scale);
                w=[int](($maxX-$minX)/$Scale); h=[int](($maxY-$minY)/$Scale); region=$Region }
        }
    }

    try {
        $watch = [System.Diagnostics.Stopwatch]::StartNew()
        $full = Read-WalkBitmapWords $bitmap
        $flat = $full.Text -replace '\s+', ''
        $known = [ordered]@{
            'inmate-dossier' = '\u5165\u72f1\u6863\u6848|\u5165\u7344\u6a94\u6848|InmateDossier|PrisonIntake|InmateFile'
            'brand-broker' = '\u70d9\u5370\u7ecf\u7eaa\u4eba|\u70d9\u5370\u7d93\u7d00\u4eba|BrandBroker|TattooBroker|TheBroker|Kolschik'
            'broadcast-camera' = '\u6311\u8845\u8f6c\u64ad\u955c\u5934|\u6311\u91c1\u8f49\u64ad\u93e1\u982d'
            'tray' = '\u8e22\u9910\u76d8|\u8e22\u9910\u76e4|Kick(?:the)?Tray'
            'boat-dock-objective' = '\u524d\u5f80\u5feb\u8247\u7801\u5934'
            'continue-story' = '\u7ee7\u7eed\u5267\u60c5|\u7e7c\u7e8c\u5287\u60c5'
            'performance-label' = '\d+FPS|FPS\d+'
        }
        $hits = @($known.Keys | Where-Object { $flat -match $known[$_] })
        $labels = @(Get-WalkKnownLabels $full $known['brand-broker'] 0 0 1 'full')
        if ($bitmap.Width -ge $bitmap.Height) {
            # The scene action rail starts to the right of the reticle.
            $ax = [int][Math]::Floor($bitmap.Width * 0.50)
            $ay = [int][Math]::Floor($bitmap.Height * 0.25)
            $aw = [int][Math]::Floor($bitmap.Width * 0.38)
            $ah = [int][Math]::Floor($bitmap.Height * 0.51)
            $rail = New-Object System.Drawing.Bitmap(($aw * 2),($ah * 2))
            $railGraphics = [System.Drawing.Graphics]::FromImage($rail)
            try {
                $railGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $railGraphics.DrawImage($bitmap,
                    [System.Drawing.Rectangle]::new(0,0,$rail.Width,$rail.Height),
                    [System.Drawing.Rectangle]::new($ax,$ay,$aw,$ah),[System.Drawing.GraphicsUnit]::Pixel)
                $zoom = Read-WalkBitmapWords $rail
                $labels += @(Get-WalkKnownLabels $zoom $known['brand-broker'] $ax $ay 2 'action-rail')
            } finally { $railGraphics.Dispose(); $rail.Dispose() }
        }
        $labels = @($labels | Select-Object -First 18)

        # The current mobile canvas compass, if present, is centered at the
        # top of the HUD. Enlarge that region for OCR without storing the crop.
        $cx = [int][Math]::Floor($bitmap.Width * 0.29)
        $cw = [int][Math]::Ceiling($bitmap.Width * 0.42)
        $ch = [int][Math]::Ceiling($bitmap.Height * 0.15)
        $crop = New-Object System.Drawing.Bitmap(($cw * 2), ($ch * 2))
        $graphics = [System.Drawing.Graphics]::FromImage($crop)
        try {
            $graphics.DrawImage($bitmap, [System.Drawing.Rectangle]::new(0,0,$crop.Width,$crop.Height),
                [System.Drawing.Rectangle]::new($cx,0,$cw,$ch), [System.Drawing.GraphicsUnit]::Pixel)
            $top = Read-WalkBitmapWords $crop
            $cardinals = @($top.Lines.Words | Where-Object { $_.Text -cmatch '^(N|NE|E|SE|S|SW|W|NW|\u5317|\u4e1c\u5317|\u4e1c|\u4e1c\u5357|\u5357|\u897f\u5357|\u897f|\u897f\u5317)$' })
            $numeric = @($top.Lines.Words | Where-Object {
                $_.Text -match '^\d{3}\u00b0?$' -and
                [Math]::Abs(($_.BoundingRect.X + $_.BoundingRect.Width / 2) / $crop.Width - 0.5) -lt 0.10 -and
                [int]($_.Text.TrimEnd([char]0x00B0)) -lt 360
            })
            # Candidate only. No generic numbers or raw OCR are retained.
            $candidate = if ($cardinals.Count -ge 2 -and $numeric.Count -eq 1) {
                [int]($numeric[0].Text.TrimEnd([char]0x00B0))
            } else { $null }
            [pscustomobject]@{
                width = $bitmap.Width
                height = $bitmap.Height
                language = $engine.RecognizerLanguage.LanguageTag
                uiHints = $hits
                knownLabels = $labels
                hasRecognizableText = [bool]$full.Text
                compassCardinalHits = $cardinals.Count
                compassReadingCandidateDeg = $candidate
                ocrMs = $watch.ElapsedMilliseconds
            } | ConvertTo-Json -Depth 3 -Compress
        } finally { $graphics.Dispose(); $crop.Dispose() }
    } finally { $bitmap.Dispose(); $source.Dispose() }
} catch {
    # Throw only a fixed label. Exception details may quote input or local paths.
    [Console]::Error.WriteLine('visual-ocr-failed')
    exit 1
}
