# 关掉 DSH 之后用这个洗会话。DSH 开着的时候用插件界面，那边有同样的功能。
#
# 用法：
#   .\wash-session.ps1               列出会话
#   .\wash-session.ps1 <会话id>      检测，只统计命中，不动文件
#   .\wash-session.ps1 <会话id> apply 修复，先备份再写
#
# 用的是插件当前的词表，不用另外输词。

param(
    [string]$SessionId,
    [string]$Mode = 'detect'
)

$ErrorActionPreference = 'Stop'
$node = if ($env:DSH_NODE_EXECUTABLE) { $env:DSH_NODE_EXECUTABLE } else { 'node' }
$script = Join-Path $PSScriptRoot 'wash-session.mjs'

if (-not (Test-Path $script)) { throw "找不到脚本：$script" }

if ([string]::IsNullOrEmpty($SessionId)) {
    & $node $script list
    exit $LASTEXITCODE
}

if ($Mode -eq 'apply') {
    & $node $script $SessionId apply
} else {
    & $node $script $SessionId
}
exit $LASTEXITCODE
