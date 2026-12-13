function ConvertFrom-HolidayXml([xml]$Document, [int]$Year) {
    $body = $Document.response.body
    $items = @($body.items.item)
    if ($Document.response.header.resultCode -ne '00' -or $items.Count -ne [int]$body.totalCount) {
        throw 'Invalid or incomplete holiday response'
    }
    $days = @{}
    foreach ($item in $items) {
        if ($item.isHoliday -ne 'Y') { continue }
        $date = [datetime]::ParseExact($item.locdate, 'yyyyMMdd', $null)
        $name = $item.dateName.Trim()
        if ($date.Year -ne $Year -or !$name) { throw 'Invalid holiday' }
        $key = $date.ToString('yyyy-MM-dd')
        if ($days.ContainsKey($key)) { $name = $days[$key] + ' · ' + $name }
        $days[$key] = $name
    }
    if ($days.Count -lt 15 -or !$days["$Year-01-01"] -or !$days["$Year-12-25"]) {
        throw 'Incomplete holiday year'
    }
    return $days
}

if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = 'Stop'
if (!$env:KASI_SERVICE_KEY) { throw 'Missing KASI_SERVICE_KEY' }
$key = [uri]::EscapeDataString([uri]::UnescapeDataString($env:KASI_SERVICE_KEY.Trim()))
$year = [datetime]::UtcNow.AddHours(9).Year
$data = if (Test-Path holidays.json) { Get-Content holidays.json -Raw | ConvertFrom-Json -AsHashtable } else { @{} }
$updated = 0
foreach ($y in $year, ($year + 1)) {
    try {
        $url = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo?ServiceKey=$key&solYear=$y&numOfRows=100&pageNo=1"
        $file = Join-Path $env:RUNNER_TEMP "holidays-$y.xml"
        Invoke-WebRequest -Uri $url -TimeoutSec 30 -MaximumRedirection 0 -OutFile $file
        $xml = Get-Content $file -Raw -Encoding utf8
        $days = ConvertFrom-HolidayXml $xml $y
        $data["$y"] = $days
        $updated++
    } catch { Write-Warning "No validated data for $y" }
}
if (!$updated) { throw 'Holiday refresh failed' }
$data | ConvertTo-Json -Depth 4 | Set-Content holidays.json -Encoding utf8

